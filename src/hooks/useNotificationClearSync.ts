import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { sanitizeClearedAtIso } from '@/lib/reminderBellState';

const STORAGE_PREFIX = 'mm_notif_cleared_at_v1:';
const REFRESH_THROTTLE_MS = 10_000;
const SYNC_EVENT = 'mm:notifications-cleared-sync';

export function notificationClearedStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

function validIso(value: string | null | undefined): string | null {
  // Reuses the bell-state sanitizer: an invalid string or a timestamp from a
  // phone clock running more than MAX_CLEAR_FUTURE_SKEW_MS fast is rejected.
  return sanitizeClearedAtIso(value);
}

function pickLaterIso(a: string | null, b: string | null): string | null {
  const left = validIso(a);
  const right = validIso(b);
  if (!left) return right;
  if (!right) return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

function readLocalClearedAt(userId: string | undefined): string | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    return validIso(window.localStorage.getItem(notificationClearedStorageKey(userId)));
  } catch {
    return null;
  }
}

function writeLocalClearedAt(userId: string | undefined, iso: string): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(notificationClearedStorageKey(userId), iso);
  } catch {
    // Storage may be unavailable in private browsing; the in-memory state remains useful.
  }
}

function readMetadataTimestamp(metadata: Record<string, unknown> | undefined): string | null {
  const value = metadata?.notifications_cleared_at;
  return typeof value === 'string' ? validIso(value) : null;
}

export function useNotificationClearSync() {
  const { user } = useAuth();
  const userId = user?.id;
  const metaClearedAt = readMetadataTimestamp(user?.user_metadata);
  const [clearedAt, setClearedAt] = useState<string | null>(() =>
    pickLaterIso(metaClearedAt, readLocalClearedAt(userId)),
  );
  const [isClearing, setIsClearing] = useState(false);
  const lastRemoteFetchRef = useRef(0);
  const clearedAtRef = useRef(clearedAt);
  clearedAtRef.current = clearedAt;
  /** Tracks which account `clearedAt` currently belongs to. */
  const clearedAtUserIdRef = useRef<string | undefined>(userId);
  /**
   * Stale-closure guard for a shared phone: after any `await`, the signed-in
   * account may already have changed. State, localStorage and updateUser are
   * only touched while the id captured at call time still matches.
   */
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  useEffect(() => {
    if (!userId) {
      setClearedAt(null);
      return;
    }
    const merged = pickLaterIso(metaClearedAt, readLocalClearedAt(userId));
    const previousUserId = clearedAtUserIdRef.current;
    clearedAtUserIdRef.current = userId;
    if (previousUserId !== userId) {
      // A different account signed in: adopt that account's merged value
      // instead of mixing in the previous user's timestamp.
      setClearedAt(merged);
      if (merged) writeLocalClearedAt(userId, merged);
      return;
    }
    // Same account, fresher metadata (for example after another device's clear
    // synced through auth): merge, never regressing a locally newer timestamp.
    setClearedAt((prev) => pickLaterIso(prev, merged));
    if (merged) writeLocalClearedAt(userId, merged);
  }, [userId, metaClearedAt]);

  useEffect(() => {
    if (!userId || typeof window === 'undefined') return;

    // A newly signed-in user on a shared phone must never inherit the previous
    // account's 10s refresh window: reset the throttle so this user's first
    // foreground/online refresh reaches the server immediately.
    lastRemoteFetchRef.current = 0;

    const refreshFromServer = async () => {
      if (userIdRef.current !== userId) return;
      if (document.visibilityState === 'hidden') return;
      // A retry while offline can only fail; wait for the 'online' event.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastRemoteFetchRef.current < REFRESH_THROTTLE_MS) return;

      try {
        const { data, error } = await supabase.auth.getUser();
        if (userIdRef.current !== userId) return;
        if (error) return;
        // The throttle only counts a round trip that actually succeeded, so a
        // failed refresh is retried on the very next foreground/online event.
        lastRemoteFetchRef.current = Date.now();

        const remoteIso = readMetadataTimestamp(data.user?.user_metadata);
        const currentIso = clearedAtRef.current;
        const merged = pickLaterIso(currentIso, remoteIso);
        if (merged) {
          setClearedAt(merged);
          writeLocalClearedAt(userId, merged);
        }

        // A previous offline update is retried when the server is reachable
        // again — but never over a newer clear that arrived from elsewhere.
        if (
          currentIso &&
          userIdRef.current === userId &&
          (!remoteIso || Date.parse(currentIso) > Date.parse(remoteIso))
        ) {
          if (userIdRef.current !== userId) return;
          const { error: updateError } = await supabase.auth.updateUser({
            data: { notifications_cleared_at: currentIso },
          });
          if (userIdRef.current !== userId) return;
          if (!updateError) {
            setClearedAt((previous) => pickLaterIso(previous, currentIso));
          }
        }
      } catch {
        // A transient/offline metadata refresh must not block the CRM.
      }
    };

    const onCustomSync = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string; iso: string }>).detail;
      if (detail?.userId !== userId || !validIso(detail.iso)) return;
      setClearedAt((previous) => pickLaterIso(previous, detail.iso));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== notificationClearedStorageKey(userId) || !event.newValue) return;
      const next = validIso(event.newValue);
      if (next) setClearedAt((previous) => pickLaterIso(previous, next));
    };
    const handleForeground = () => void refreshFromServer();

    window.addEventListener(SYNC_EVENT, onCustomSync);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', handleForeground);
    window.addEventListener('focus', handleForeground);
    // A clear that failed while offline is retried automatically on reconnect.
    window.addEventListener('online', handleForeground);

    // Cold reload catch-up: a Desktop or Mobile tab opened after the other
    // device cleared must immediately pick up that clear.
    void refreshFromServer();

    return () => {
      window.removeEventListener(SYNC_EVENT, onCustomSync);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', handleForeground);
      window.removeEventListener('focus', handleForeground);
      window.removeEventListener('online', handleForeground);
    };
  }, [userId]);

  const clearAllNotifications = useCallback(async (): Promise<{ synced: boolean }> => {
    if (!userId) return { synced: false };
    const nowIso = new Date().toISOString();
    // Never regress a newer timestamp that was merged from another device.
    const nextIso = pickLaterIso(clearedAtRef.current, nowIso) ?? nowIso;
    setIsClearing(true);
    clearedAtRef.current = nextIso;
    setClearedAt(nextIso);
    if (userIdRef.current !== userId) {
      setIsClearing(false);
      return { synced: false };
    }
    writeLocalClearedAt(userId, nextIso);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { userId, iso: nextIso } }));
    }

    try {
      const { error } = await supabase.auth.updateUser({
        data: { notifications_cleared_at: nextIso },
      });
      if (userIdRef.current !== userId) {
        return { synced: false };
      }
      if (error) throw error;
      return { synced: true };
    } catch {
      // The local clear remains in effect and will be retried on the next
      // foreground/online refresh; the UI shows a "will sync" toast.
      return { synced: false };
    } finally {
      setIsClearing(false);
    }
  }, [userId]);

  return { clearedAt, clearAllNotifications, isClearing };
}
