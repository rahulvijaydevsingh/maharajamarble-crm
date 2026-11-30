import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { useRemindersChannel, RemindersRealtimePayload } from '@/contexts/RemindersContext';
import { realtimeRegistry } from "@/lib/realtimeRegistry";

export interface Reminder {
  id: string;
  title: string;
  description: string | null;
  reminder_datetime: string;
  is_dismissed: boolean;
  is_snoozed: boolean;
  snooze_until: string | null;
  entity_type: "lead" | "customer" | "professional" | "task" | "quotation";
  entity_id: string;
  is_recurring: boolean;
  recurrence_pattern: string | null; // Supports extended patterns
  // e.g. "weekly;interval:1;days:mon,wed" — DB CHECK constraint was
  // intentionally dropped in migration 20260501_fix_reminders_recurrence_pattern.sql
  recurrence_end_date: string | null;
  created_by: string;
  assigned_to: string;
  created_at: string;
  updated_at: string;
}

export interface ReminderInsert {
  title: string;
  description?: string | null;
  reminder_datetime: string;
  entity_type: "lead" | "customer" | "professional" | "task" | "quotation";
  entity_id: string;
  is_recurring?: boolean;
  recurrence_pattern?: string | null;
  recurrence_end_date?: string | null;
  created_by?: string;
  assigned_to: string;
}

export function useReminders(entityType?: string, entityId?: string, assignedTo?: string | string[]) {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();
  const remindersChannel = useRemindersChannel();

  const fetchReminders = useCallback(async () => {
    const buildQuery = () => {
      const nowISO = new Date().toISOString();
      let query = supabase
        .from("reminders")
        .select("*")
        .eq("is_dismissed", false);

      // Only filter by datetime if we're NOT in entity-specific tab mode
      if (!entityType || !entityId) {
        query = query
          .lte("reminder_datetime", nowISO)
          .or(`is_snoozed.eq.false,snooze_until.lte.${nowISO}`);
      }

      if (entityType && entityId) {
        return query
          .eq("entity_type", entityType)
          .eq("entity_id", entityId)
          .order("is_snoozed", { ascending: true })
          .order("reminder_datetime", { ascending: true });
      }

      query = query.order("reminder_datetime", { ascending: true });
      if (Array.isArray(assignedTo)) {
        return query.in(
          "assigned_to",
          assignedTo.length > 0 ? assignedTo : ["__no_matching_staff_alias__"],
        );
      }
      return assignedTo ? query.eq("assigned_to", assignedTo) : query;
    };

    try {
      setLoading(true);
      let { data, error } = await buildQuery();

      // A stale access token can occasionally be rejected by PostgREST when
      // its issued-at time is ahead of the database clock. Refreshing creates
      // a new token, then the original request is retried once without showing
      // the user a misleading reminder error.
      if (error?.message.toLowerCase().includes("jwt issued at future")) {
        const { error: refreshError } = await supabase.auth.refreshSession();
        if (!refreshError) {
          ({ data, error } = await buildQuery());
        }
      }

      if (error) throw error;
      setReminders(data as Reminder[] || []);
    } catch (error: any) {
      toast({
        title: "Error fetching reminders",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [assignedTo, entityId, entityType, toast]);

  const addReminder = async (reminder: ReminderInsert) => {
    try {
      // Don't pass created_by — let DB default handle it
      const { created_by: _cb, ...reminderWithoutCb } = reminder;
      const { data, error } = await supabase
        .from("reminders")
        .insert([reminderWithoutCb])
        .select()
        .single();

      if (error) throw error;

      const newReminder = data as Reminder;
      const isDue = new Date(newReminder.reminder_datetime) <= new Date();

      // Add to local state if in entity-tab mode OR if it's already due
      if ((entityType && entityId) || isDue) {
        setReminders((prev) => {
          if (prev.some((r) => r.id === newReminder.id)) return prev;
          return [...prev, newReminder].sort((a, b) =>
            a.reminder_datetime.localeCompare(b.reminder_datetime)
          );
        });
      }

      toast({ title: "Reminder created" });
      // Log to staff activity
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity("create_reminder", u.email || "", u.id, `Created reminder: ${reminder.title}`, reminder.entity_type, reminder.entity_id);
        }
      } catch (_) {}
      return data;
    } catch (error: any) {
      toast({
        title: "Error adding reminder",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const updateReminder = async (id: string, updates: Partial<Reminder>) => {
    try {
      const { data, error } = await supabase
        .from("reminders")
        .update(updates)
        .eq("id", id)
        .select()
        .maybeSingle();

      if (error) throw error;

      if (data) {
        setReminders((prev) =>
          prev.map((reminder) => (reminder.id === id ? (data as Reminder) : reminder))
        );
      } else {
        // 0 rows returned (RLS or stale id). Optimistically apply locally so
        // the UI reflects the user's intent without surfacing a red toast.
        setReminders((prev) =>
          prev.map((reminder) =>
            reminder.id === id ? ({ ...reminder, ...updates } as Reminder) : reminder
          )
        );
      }
      return data;
    } catch (error: any) {
      toast({
        title: "Error updating reminder",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const dismissReminder = async (id: string) => {
    try {
      const reminderToDismiss = reminders.find(r => r.id === id);
      await updateReminder(id, { is_dismissed: true });
      setReminders((prev) => prev.filter((r) => r.id !== id));
      toast({ title: "Reminder dismissed" });
      // Log to staff activity
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity("dismiss_reminder", u.email || "", u.id, `Dismissed reminder: ${reminderToDismiss?.title || id}`, reminderToDismiss?.entity_type, reminderToDismiss?.entity_id);
        }
      } catch (_) {}
    } catch (error) {
      // Error already handled in updateReminder
    }
  };

  const snoozeReminder = async (id: string, snoozeUntil: Date) => {
    try {
      await updateReminder(id, {
        is_snoozed: true,
        snooze_until: snoozeUntil.toISOString(),
      });
      toast({ title: "Reminder snoozed", description: `Until ${snoozeUntil.toLocaleString()}` });
    } catch (error) {
      // Error already handled in updateReminder
    }
  };

  const deleteReminder = async (id: string) => {
    try {
      const { error } = await supabase.from("reminders").delete().eq("id", id);
      if (error) throw error;
      setReminders((prev) => prev.filter((reminder) => reminder.id !== id));
      toast({ title: "Reminder deleted" });
    } catch (error: any) {
      toast({
        title: "Error deleting reminder",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  useEffect(() => {
    // Wait for the initial auth check before querying (avoids pre-login errors).
    if (authLoading || !user) return;

    fetchReminders();

    // Mount-time catch-up: in bell mode, fetch any reminders that fired in the
    // last 10 minutes (so snoozes that expired between polls still show on
    // page load / route change).
    if (!entityType || !entityId) {
      (async () => {
        try {
          const now = new Date();
          const tenMinAgo = new Date(now.getTime() - 10 * 60_000).toISOString();
          let q = supabase
            .from('reminders')
            .select('*')
            .eq('is_dismissed', false)
            .gte('reminder_datetime', tenMinAgo)
            .lte('reminder_datetime', now.toISOString())
            .or(`is_snoozed.eq.false,snooze_until.lte.${now.toISOString()}`);
          if (assignedTo) q = q.eq('assigned_to', assignedTo);
          const { data } = await q;
          if (data && data.length) {
            setReminders((prev) => {
              const seen = new Set(prev.map((r) => r.id));
              const merged = [...prev];
              for (const r of data as Reminder[]) {
                if (!seen.has(r.id)) merged.push(r);
              }
              return merged.sort((a, b) =>
                a.reminder_datetime.localeCompare(b.reminder_datetime)
              );
            });
          }
        } catch (_) { /* non-critical */ }
      })();
    }

    // Poll every 60s when in bell/global mode so newly-due reminders appear without page reload
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    if (!entityType || !entityId) {
      pollInterval = setInterval(() => {
        fetchReminders();
      }, 60_000);
    }

    // Handler logic shared between context path and fallback path
    const reminderMatchesScope = (reminder: Reminder) => {
      const matchesEntity =
        !entityType ||
        (reminder.entity_type === entityType && reminder.entity_id === entityId);
      const matchesAssignee = !assignedTo || reminder.assigned_to === assignedTo;
      return matchesEntity && matchesAssignee;
    };

    const handlePayload = (payload: RemindersRealtimePayload) => {
      if (payload.eventType === 'INSERT') {
        const newReminder = payload.new as Reminder;
        const isDue =
          new Date(newReminder.reminder_datetime) <= new Date();
        const shouldAdd = (entityType && entityId) || isDue;

        if (reminderMatchesScope(newReminder) && shouldAdd) {
          setReminders((prev) => {
            if (prev.some((r) => r.id === newReminder.id)) return prev;
            return [...prev, newReminder].sort((a, b) =>
              a.reminder_datetime.localeCompare(b.reminder_datetime)
            );
          });
        }
      } else if (payload.eventType === 'UPDATE') {
        const updatedReminder = payload.new as Reminder;
        setReminders((prev) => {
          const exists = prev.some((reminder) => reminder.id === updatedReminder.id);
          if (!reminderMatchesScope(updatedReminder)) {
            return prev.filter((reminder) => reminder.id !== updatedReminder.id);
          }
          return exists
            ? prev.map((reminder) => reminder.id === updatedReminder.id ? updatedReminder : reminder)
            : prev;
        });
      } else if (payload.eventType === 'DELETE') {
        setReminders((prev) =>
          prev.filter((reminder) => reminder.id !== payload.old.id)
        );
      }
    };

    if (remindersChannel) {
      // Use shared context channel — no new Supabase subscription
      remindersChannel.addListener(handlePayload);
      return () => {
        if (pollInterval) clearInterval(pollInterval);
        remindersChannel.removeListener(handlePayload);
      };
    } else {
      // Fallback: use shared realtime registry (RemindersProvider not in tree)
      const rawChannelName = `reminders-${entityType || 'global'}-${entityId || assignedTo || 'all'}`;
      const sanitizedChannelName = rawChannelName.replace(/[^a-zA-Z0-9_:-]/g, '_');
      const unsubscribe = realtimeRegistry.subscribe(
        sanitizedChannelName,
        { event: '*', schema: 'public', table: 'reminders' },
        (payload) => handlePayload(payload as RemindersRealtimePayload)
      );
      return () => {
        if (pollInterval) clearInterval(pollInterval);
        unsubscribe();
      };
    }
  }, [entityType, entityId, assignedTo, authLoading, user, fetchReminders, remindersChannel]);

  return {
    reminders,
    loading,
    addReminder,
    updateReminder,
    dismissReminder,
    snoozeReminder,
    deleteReminder,
    refetch: fetchReminders,
  };
}
