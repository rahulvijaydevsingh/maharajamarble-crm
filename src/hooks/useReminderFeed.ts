import { useCallback, useEffect, useRef, useState } from 'react';

import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useRemindersChannel, type RemindersRealtimePayload } from '@/contexts/RemindersContext';
import { useToast } from '@/hooks/use-toast';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import type { Reminder } from '@/hooks/useReminders';
import { getEffectiveReminderTriggerMs } from '@/lib/reminderBellState';

function sortReminders(reminders: Reminder[]): Reminder[] {
  return [...reminders].sort((left, right) => {
    const leftMs = getEffectiveReminderTriggerMs(left) ?? Number.MAX_SAFE_INTEGER;
    const rightMs = getEffectiveReminderTriggerMs(right) ?? Number.MAX_SAFE_INTEGER;
    return leftMs - rightMs;
  });
}

/** Hard cap for the personal feed query — the bell never scans the whole table. */
const FEED_QUERY_LIMIT = 500;
/** Focus / visibility refetches are throttled so a tab return fires one query, not two. */
const REFETCH_THROTTLE_MS = 10_000;
/** Catch-up poll for reminders that became due while no realtime event arrived. */
const POLL_INTERVAL_MS = 60_000;

/**
 * The single personal reminder feed shared by the mobile shell (TodayPage,
 * PersistentTopBar, NotificationsDrawer) and the Desktop notification dropdown.
 *
 * - The query is always scoped to the signed-in user's `profile.full_name`, so
 *   an admin never sees the whole team's reminders in the bell.
 * - `loading` stays true and `ready` stays false until the first successful
 *   scoped query lands, so downstream alert watchers can never mistake an
 *   empty feed for "no reminders" and chime-storm when real data arrives.
 * - Rows are mutated optimistically: Done removes the row and Snooze patches
 *   it immediately, with a refetch + destructive toast on failure.
 * - Realtime updates ride the app's single RemindersProvider channel; this
 *   hook never opens another Supabase subscription.
 */
export function useReminderFeed() {
  const { user, profile, loading: authLoading } = useAuth();
  const channel = useRemindersChannel();
  const { toast } = useToast();
  const assignedTo = profile?.full_name?.trim() || '';
  const userId = user?.id;

  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set<string>());

  /** Monotonic query generation: stale responses are never allowed to write state. */
  const requestGenRef = useRef(0);
  const lastFetchAtRef = useRef(0);
  const remindersRef = useRef<Reminder[]>([]);
  remindersRef.current = reminders;
  /** Synchronous mirror of `pendingIds` so double taps are guarded without stale closures. */
  const pendingIdsRef = useRef<Set<string>>(new Set());

  const markPending = useCallback((id: string) => {
    if (pendingIdsRef.current.has(id)) return;
    pendingIdsRef.current.add(id);
    setPendingIds(new Set(pendingIdsRef.current));
  }, []);

  const unmarkPending = useCallback((id: string) => {
    if (!pendingIdsRef.current.delete(id)) return;
    setPendingIds(new Set(pendingIdsRef.current));
  }, []);

  const fetchReminders = useCallback(
    async (options?: { force?: boolean }) => {
      if (authLoading || !userId || !assignedTo) return;
      const now = Date.now();
      if (!options?.force && now - lastFetchAtRef.current < REFETCH_THROTTLE_MS) return;
      lastFetchAtRef.current = now;

      const gen = ++requestGenRef.current;
      const buildQuery = () =>
        supabase
          .from('reminders')
          .select('*')
          .eq('assigned_to', assignedTo)
          .eq('is_dismissed', false)
          .order('reminder_datetime', { ascending: true })
          .limit(FEED_QUERY_LIMIT);

      try {
        let { data, error } = await buildQuery();

        // A stale access token can occasionally be rejected by PostgREST when
        // its issued-at time is ahead of the database clock. Refreshing creates
        // a new token, then the original request is retried once without
        // surfacing a misleading error to the user.
        if (error?.message.toLowerCase().includes('jwt issued at future')) {
          const { error: refreshError } = await supabase.auth.refreshSession();
          if (!refreshError) {
            ({ data, error } = await buildQuery());
          }
        }

        if (gen !== requestGenRef.current) return;
        if (error) throw error;
        if (gen !== requestGenRef.current) return;

        setReminders(sortReminders((data ?? []) as Reminder[]));
        // Only a successful scoped query flips these — never an empty guard,
        // never a failed fetch.
        setReady(true);
        setLoading(false);
      } catch (error) {
        console.warn('[reminder feed] Could not refresh the reminder feed.', error);
      }
    },
    [assignedTo, authLoading, userId],
  );

  const dismissReminder = useCallback(
    async (id: string) => {
      if (pendingIdsRef.current.has(id)) return;
      const reminder = remindersRef.current.find((item) => item.id === id);
      markPending(id);
      // Optimistic removal: the row leaves the bell immediately.
      setReminders((previous) => previous.filter((item) => item.id !== id));

      try {
        const { error } = await supabase
          .from('reminders')
          .update({ is_dismissed: true })
          .eq('id', id)
          .select()
          .maybeSingle();
        if (error) throw error;

        toast({ title: 'Reminder dismissed' });
        try {
          const session = await supabase.auth.getSession();
          const u = session.data.session?.user;
          if (u) {
            // The feed holds future reminders too, so the activity log carries
            // the real title/entity — never a raw UUID.
            await logToStaffActivity(
              'dismiss_reminder',
              u.email || '',
              u.id,
              `Dismissed reminder: ${reminder?.title || id}`,
              reminder?.entity_type,
              reminder?.entity_id,
            );
          }
        } catch (_) {
          /* Activity logging is best-effort. */
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not dismiss the reminder.';
        toast({
          title: 'Error dismissing reminder',
          description: message,
          variant: 'destructive',
        });
        // Refetch restores the row exactly as the server has it.
        void fetchReminders({ force: true });
      } finally {
        unmarkPending(id);
      }
    },
    [fetchReminders, markPending, toast, unmarkPending],
  );

  const snoozeReminder = useCallback(
    async (id: string, snoozeUntil: Date) => {
      if (pendingIdsRef.current.has(id)) return;
      markPending(id);
      const snoozeIso = snoozeUntil.toISOString();
      // Optimistic patch: the row re-fires at the new target immediately.
      setReminders((previous) =>
        previous.map((item) =>
          item.id === id ? { ...item, is_snoozed: true, snooze_until: snoozeIso } : item,
        ),
      );

      try {
        const { data, error } = await supabase
          .from('reminders')
          .update({ is_snoozed: true, snooze_until: snoozeIso })
          .eq('id', id)
          .select()
          .maybeSingle();
        if (error) throw error;
        if (data) {
          const updated = data as Reminder;
          setReminders((previous) =>
            previous.map((item) => (item.id === id ? updated : item)),
          );
        }

        toast({
          title: 'Reminder snoozed',
          description: `Until ${snoozeUntil.toLocaleString()}`,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not snooze the reminder.';
        toast({
          title: 'Error snoozing reminder',
          description: message,
          variant: 'destructive',
        });
        // Refetch reverts the optimistic patch to the server state.
        void fetchReminders({ force: true });
      } finally {
        unmarkPending(id);
      }
    },
    [fetchReminders, markPending, toast, unmarkPending],
  );

  useEffect(() => {
    if (authLoading) return;
    if (!userId || !assignedTo) {
      // Shared phone: the previous account's rows must never linger in the
      // bell. The feed is explicitly emptied and reset to "not loaded" so the
      // next account starts from a spotless state.
      setReminders([]);
      setReady(false);
      setLoading(true);
      return;
    }

    setReady(false);
    setLoading(true);

    const onPayload = (payload: RemindersRealtimePayload) => {
      if (payload.eventType === 'DELETE') {
        const deletedId = payload.old.id;
        if (typeof deletedId === 'string') {
          setReminders((previous) => previous.filter((reminder) => reminder.id !== deletedId));
        }
        return;
      }

      const updated = payload.new as unknown as Reminder;
      if (!updated?.id) return;
      if (updated.assigned_to !== assignedTo || updated.is_dismissed) {
        setReminders((previous) => previous.filter((reminder) => reminder.id !== updated.id));
        return;
      }
      setReminders((previous) => {
        const next = previous.filter((reminder) => reminder.id !== updated.id);
        return sortReminders([...next, updated]);
      });
    };

    channel?.addListener(onPayload);

    void fetchReminders({ force: true });

    const poll = window.setInterval(() => {
      // No battery-wasting queries while the tab is hidden; realtime plus the
      // visibility handler cover the catch-up when it returns.
      if (document.hidden) return;
      void fetchReminders();
    }, POLL_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void fetchReminders();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      // Invalidate any in-flight query from this scope before tearing down.
      requestGenRef.current += 1;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      channel?.removeListener(onPayload);
    };
  }, [assignedTo, authLoading, channel, fetchReminders, userId]);

  return {
    reminders,
    loading,
    ready,
    refetch: fetchReminders,
    dismissReminder,
    snoozeReminder,
    pendingIds,
  };
}
