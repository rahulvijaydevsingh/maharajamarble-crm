import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { useRemindersChannel, RemindersRealtimePayload } from '@/contexts/RemindersContext';
import { realtimeRegistry } from "@/lib/realtimeRegistry";
import { resolveReminderAttribution } from "@/lib/staffAttribution";
import { resolveCanonicalActivityActorName } from "@/lib/activityAttribution";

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

/**
 * How a reminder list is scoped to an assignee.
 *
 * - `all`    — no assignee filter was requested.
 * - `none`   — an assignee list was requested but resolved to nothing, so
 *              nothing can match.
 * - `filter` — match one of the given aliases.
 */
export interface ReminderAssigneeScope {
  mode: "all" | "none" | "filter";
  rawList: string[];
  lowerSet: Set<string>;
  key: string;
}

/**
 * Normalises the `assignedTo` argument of `useReminders` into a stable scope.
 *
 * The previous implementation compared `reminder.assigned_to === assignedTo`
 * verbatim, so a reminder assigned to `"Mandeep Singh"` was evicted from the
 * list the moment it arrived as `"mandeep singh"` — and an array of aliases
 * never matched anything at all. The scope is now case-insensitive and the
 * matching is always done against the normalised alias set.
 */
export function normalizeReminderAssignees(
  assignedTo?: string | string[],
): ReminderAssigneeScope {
  if (assignedTo === undefined) {
    return { mode: "all", rawList: [], lowerSet: new Set(), key: "__all__" };
  }

  const list = (Array.isArray(assignedTo) ? assignedTo : [assignedTo])
    .map((value) => (value ?? "").trim())
    .filter(Boolean);

  if (list.length === 0) {
    return { mode: "none", rawList: [], lowerSet: new Set(), key: "__none__" };
  }

  const deduped = Array.from(new Set(list));
  const lowerList = Array.from(new Set(deduped.map((value) => value.toLowerCase()))).sort();

  return {
    mode: "filter",
    rawList: deduped,
    lowerSet: new Set(lowerList),
    key: lowerList.join("\0"),
  };
}

/**
 * True when a reminder belongs to the requested scope.
 *
 * The assignee comparison is case-insensitive so a realtime INSERT/UPDATE can
 * never evict the user's own reminder because the stored name differs in
 * casing from the alias the user is signed in with.
 */
export function matchesReminderScope(
  reminder: Pick<Reminder, "entity_type" | "entity_id" | "assigned_to">,
  scope: {
    entityType?: string;
    entityId?: string;
    assigneeMode: "all" | "none" | "filter";
    assigneeLowerSet: Set<string>;
  },
): boolean {
  const matchesEntity =
    !scope.entityType ||
    (reminder.entity_type === scope.entityType && reminder.entity_id === scope.entityId);
  if (!matchesEntity) return false;
  if (scope.assigneeMode === "all") return true;
  if (scope.assigneeMode === "none") return false;
  return scope.assigneeLowerSet.has((reminder.assigned_to ?? "").trim().toLowerCase());
}

/**
 * Escapes SQL LIKE metacharacters so an assignee alias is matched literally.
 *
 * Postgres treats backslash as the LIKE escape character; escaping it first
 * preserves literal backslashes while the following replacements neutralise
 * the wildcard meaning of percent and underscore.
 */
export function escapeSqlLikePattern(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/**
 * Escapes a literal ILIKE value inside a quoted PostgREST logical filter.
 *
 * The SQL LIKE escapes are applied first; backslashes are then doubled for
 * PostgREST's quoted-value grammar, and double quotes are escaped last.
 */
export function escapePostgrestIlikeOrValue(value: string): string {
  return escapeSqlLikePattern(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * The part of a Supabase query builder that the assignee filter needs.
 *
 * Typing it structurally keeps the helper usable with every PostgREST builder
 * without falling back to `any`.
 */
export interface AssigneeFilterableQuery {
  or: (filters: string) => AssigneeFilterableQuery;
}

export function useReminders(entityType?: string, entityId?: string, assignedTo?: string | string[]) {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, profile, loading: authLoading } = useAuth();
  const remindersChannel = useRemindersChannel();

  // `assignedTo` is frequently an inline array, so it is normalised into a
  // primitive key first. Every effect and callback below depends on that key
  // instead of the array identity, which prevents an endless
  // fetch → setState → re-render loop.
  const assigneeKey = useMemo(
    () => normalizeReminderAssignees(assignedTo).key,
    [assignedTo],
  );

  // The scope is intentionally memoised on the primitive key: an inline array
  // with unchanged content must not produce a new scope object.
  const assigneeScope = useMemo(
    () => normalizeReminderAssignees(assignedTo),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assigneeKey],
  );

  /**
   * Applies the assignee filter to a reminders query.
   *
   * The comparison is case-insensitive on the database side via `ilike`, so a
   * row stored as `"Mandeep Singh"` still matches an alias list that contains
   * `"mandeep singh"`.
   */
  const applyAssigneeFilter = useCallback(
    <Q extends AssigneeFilterableQuery>(query: Q): Q => {
      if (assigneeScope.mode !== "filter") return query;
      if (assigneeScope.rawList.length === 0) return query;

      const orFilter = assigneeScope.rawList
        .map((value) => `assigned_to.ilike."${escapePostgrestIlikeOrValue(value)}"`)
        .join(",");
      if (!orFilter) return query;

      // PostgREST's `or()` returns the same builder, so the cast is exact.
      return query.or(orFilter) as Q;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assigneeScope.key],
  );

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
      return applyAssigneeFilter(query);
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
  }, [applyAssigneeFilter, entityId, entityType, toast]);

  const mirrorReminderActivity = async (
    activityType: "reminder_created" | "reminder_dismissed" | "reminder_snoozed" | "reminder_deleted",
    reminder: Reminder,
  ) => {
    try {
      let entityFields: Record<string, string> | null = null;
      if (reminder.entity_type === "lead") {
        entityFields = { lead_id: reminder.entity_id };
      } else if (reminder.entity_type === "customer") {
        entityFields = { customer_id: reminder.entity_id };
      } else if (reminder.entity_type === "professional") {
        entityFields = { related_entity_type: "professional", related_entity_id: reminder.entity_id };
      } else if (reminder.entity_type === "task") {
        const { data: task } = await supabase
          .from("tasks")
          .select("lead_id, related_entity_type, related_entity_id")
          .eq("id", reminder.entity_id)
          .maybeSingle();
        if (task?.lead_id) entityFields = { lead_id: task.lead_id };
        else if (task?.related_entity_type === "customer" && task.related_entity_id) {
          entityFields = { customer_id: task.related_entity_id };
        } else if (task?.related_entity_type && task.related_entity_id) {
          entityFields = {
            related_entity_type: task.related_entity_type,
            related_entity_id: task.related_entity_id,
          };
        }
      } else if (reminder.entity_type === "quotation") {
        const { data: quotation } = await supabase
          .from("quotations")
          .select("client_type, client_id")
          .eq("id", reminder.entity_id)
          .maybeSingle();
        if (quotation?.client_type === "lead" && quotation.client_id) {
          entityFields = { lead_id: quotation.client_id };
        } else if (quotation?.client_type === "customer" && quotation.client_id) {
          entityFields = { customer_id: quotation.client_id };
        }
      }
      if (!entityFields) return;

      const userName = await resolveCanonicalActivityActorName({
        userId: user?.id,
        userEmail: user?.email,
        profileFullName: profile?.full_name,
      });
      const titles: Record<typeof activityType, string> = {
        reminder_created: "Reminder Created",
        reminder_dismissed: "Reminder Dismissed",
        reminder_snoozed: "Reminder Snoozed",
        reminder_deleted: "Reminder Deleted",
      };
      const { error } = await supabase.from("activity_log" as any).insert({
        ...entityFields,
        activity_type: activityType,
        activity_category: "reminder",
        title: titles[activityType],
        description: reminder.title,
        user_id: user?.id ?? null,
        user_name: userName,
        metadata: {
          reminder_id: reminder.id,
          reminder_entity_type: reminder.entity_type,
          reminder_entity_id: reminder.entity_id,
          reminder_datetime: reminder.reminder_datetime,
          snooze_until: reminder.snooze_until ?? null,
        },
      });
      if (error) throw error;
    } catch (activityError) {
      console.warn("[reminders] Activity timeline mirror failed.", activityError);
    }
  };

  const mirrorReminderStaffActivity = async (
    action: "snooze_reminder" | "delete_reminder",
    reminder: Reminder,
  ) => {
    try {
      if (user) {
        const actionLabel = action === "snooze_reminder" ? "Snoozed" : "Deleted";
        await logToStaffActivity(
          action,
          user.email || "",
          user.id,
          `${actionLabel} reminder: ${reminder.title}`,
          reminder.entity_type,
          reminder.entity_id,
          {
            reminder_id: reminder.id,
            reminder_entity_type: reminder.entity_type,
            reminder_entity_id: reminder.entity_id,
            reminder_datetime: reminder.reminder_datetime,
          },
        );
      }
    } catch (staffLogError) {
      console.warn("[reminders] Staff activity mirror failed.", staffLogError);
    }
  };

  const addReminder = async (reminder: ReminderInsert) => {
    let attributionBlocked = false;
    try {
      // INVARIANT-04: `created_by` and `assigned_to` store a canonical staff
      // full name. The database default writes the signed-in user's EMAIL
      // address, so the attribution is resolved here instead — a manual
      // reminder never carries an email or a UUID.
      const attribution = resolveReminderAttribution({
        candidateCreatedBy: reminder.created_by,
        candidateAssignedTo: reminder.assigned_to,
        profileFullName: profile?.full_name ?? null,
      });
      if (!attribution) {
        attributionBlocked = true;
        const message = "Your staff profile needs a valid full name before reminders can be created.";
        toast({ title: "Unable to create reminder", description: message, variant: "destructive" });
        throw new Error(message);
      }
      const { created_by: _cb, assigned_to: _ab, ...reminderWithoutAttribution } = reminder;
      const { data, error } = await supabase
        .from("reminders")
        .insert([
          {
            ...reminderWithoutAttribution,
            created_by: attribution.created_by,
            assigned_to: attribution.assigned_to,
          },
        ])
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
      void mirrorReminderActivity("reminder_created", newReminder);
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
      if (!attributionBlocked) {
        toast({
          title: "Error adding reminder",
          description: error.message,
          variant: "destructive",
        });
      }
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
      if (reminderToDismiss) void mirrorReminderActivity("reminder_dismissed", reminderToDismiss);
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
      const reminderToSnooze = reminders.find((reminder) => reminder.id === id);
      await updateReminder(id, {
        is_snoozed: true,
        snooze_until: snoozeUntil.toISOString(),
      });
      if (reminderToSnooze) {
        void mirrorReminderActivity("reminder_snoozed", {
          ...reminderToSnooze,
          is_snoozed: true,
          snooze_until: snoozeUntil.toISOString(),
        });
        void mirrorReminderStaffActivity("snooze_reminder", reminderToSnooze);
      }
      toast({ title: "Reminder snoozed", description: `Until ${snoozeUntil.toLocaleString()}` });
    } catch (error) {
      // Error already handled in updateReminder
    }
  };

  const deleteReminder = async (id: string) => {
    try {
      const reminderToDelete = reminders.find((reminder) => reminder.id === id);
      // A delete that matches no row is NOT an error for PostgREST, so the
      // affected row is requested explicitly: an empty result means the RLS
      // policy blocked the write.
      const { data: deletedRows, error } = await supabase
        .from("reminders")
        .delete()
        .eq("id", id)
        .select("id");
      if (error) throw error;
      if (!deletedRows || deletedRows.length === 0) {
        throw new Error("You do not have permission to delete this reminder.");
      }
      setReminders((prev) => prev.filter((reminder) => reminder.id !== id));
      if (reminderToDelete) {
        void mirrorReminderActivity("reminder_deleted", reminderToDelete);
        void mirrorReminderStaffActivity("delete_reminder", reminderToDelete);
      }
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

    // An empty alias list means "no staff member can match" — typically the
    // profile has not loaded yet. The old implementation sent a magic
    // `__no_matching_staff_alias__` sentinel to the database; skipping the
    // query entirely is both correct and cheaper.
    if (assigneeScope.mode === "none" && (!entityType || !entityId)) {
      setReminders([]);
      setLoading(false);
      return;
    }

    fetchReminders();

    // Mount-time catch-up: in bell mode, fetch any reminders that fired in the
    // last 10 minutes (so snoozes that expired between polls still show on
    // page load / route change).
    if (!entityType || !entityId) {
      (async () => {
        try {
          const now = new Date();
          const tenMinAgo = new Date(now.getTime() - 10 * 60_000).toISOString();
          const q = applyAssigneeFilter(
            supabase
              .from('reminders')
              .select('*')
              .eq('is_dismissed', false)
              .gte('reminder_datetime', tenMinAgo)
              .lte('reminder_datetime', now.toISOString())
              .or(`is_snoozed.eq.false,snooze_until.lte.${now.toISOString()}`),
          );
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
    const scope = {
      entityType,
      entityId,
      assigneeMode: assigneeScope.mode,
      assigneeLowerSet: assigneeScope.lowerSet,
    };
    const reminderMatchesScope = (reminder: Reminder) =>
      matchesReminderScope(reminder, scope);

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
      // Fallback: use shared realtime registry (RemindersProvider not in tree).
      // The channel name must never contain a raw email or UUID, so only the
      // entity type and the assignee scope mode are used.
      const rawChannelName = `reminders-${entityType || 'all'}-${assigneeScope.mode}`;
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
    // `assigneeScope.key` stands in for `assigneeScope.mode` and
    // `assigneeScope.lowerSet`: it is derived from both, so the effect still
    // re-runs whenever the scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityType, entityId, assigneeScope.key, authLoading, user, fetchReminders, remindersChannel, applyAssigneeFilter]);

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
