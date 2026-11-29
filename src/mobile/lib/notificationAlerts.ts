import { useCallback, useEffect, useRef, useState } from 'react';

import type { Reminder } from '@/hooks/useReminders';
import { partitionRemindersForBell, getReminderAlertKey } from '@/lib/reminderBellState';

let sharedAudioContext: AudioContext | null = null;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const windowWithWebkit = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? windowWithWebkit.webkitAudioContext ?? null;
}

/** Must be called directly by a user gesture so browsers unlock audio playback. */
export function unlockNotificationAudio(): void {
  const AudioContextConstructor = getAudioContextConstructor();
  if (!AudioContextConstructor) return;
  try {
    if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
      sharedAudioContext = new AudioContextConstructor();
    }
    // Covers 'suspended' (autoplay policy) and 'interrupted' (iOS phone call):
    // any non-running context is resumed so later chimes are audible.
    if (sharedAudioContext.state !== 'running') {
      void sharedAudioContext.resume().catch(() => undefined);
    }
  } catch {
    // Audio is an enhancement; a blocked or unavailable context is non-fatal.
  }
}

function playTone(context: AudioContext, frequency: number, startsAt: number, duration: number): void {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(frequency, startsAt);
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(0.2, startsAt + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);
  // A chime that is never disconnected leaks nodes per alert on long shifts.
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
}

/** Schedules the two-tone chime on a context that is known to be running. */
function scheduleChimeTones(context: AudioContext): void {
  try {
    const now = context.currentTime;
    playTone(context, 880, now, 0.15);
    playTone(context, 1174.66, now + 0.16, 0.16);
  } catch {
    // Browsers may suspend audio between visibility changes.
  }
}

/** A crisp two-tone chime made entirely with Web Audio (no bundled audio file). */
export function playNotificationChime(): void {
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') return;
  if (sharedAudioContext.state !== 'running') {
    // A context suspended between visibility changes is resumed FIRST, and the
    // tones are only scheduled once the resume actually resolved. Scheduling
    // them against a suspended clock would either drop them silently or fire
    // them all at once when the context finally woke up.
    void sharedAudioContext
      .resume()
      .then(() => {
        if (sharedAudioContext && sharedAudioContext.state === 'running') {
          scheduleChimeTones(sharedAudioContext);
        }
      })
      .catch(() => undefined);
    return;
  }
  scheduleChimeTones(sharedAudioContext);
}

export function isAndroidDevice(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    (!window.isSecureContext && window.location.hostname !== 'localhost')
  ) {
    return null;
  }

  try {
    return await navigator.serviceWorker.register('/sw-notifications.js');
  } catch {
    return null;
  }
}

/** Invoke from a button click. Audio unlock runs synchronously before permission prompting. */
export function requestAndroidNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  unlockNotificationAudio();
  void registerNotificationServiceWorker();
  if (
    typeof Notification === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return Promise.resolve('unsupported');
  }
  return Notification.requestPermission();
}

export async function dispatchAndroidBackgroundNotification(
  title: string,
  body: string,
  tag: string,
  url: string,
  muted = false,
): Promise<void> {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }

  try {
    // `navigator.serviceWorker.ready` can hang forever when registration
    // failed; a 5s ceiling keeps the alert path bounded.
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 5000)),
    ]);
    if (!registration) return;
    await registration.showNotification(title, {
      body,
      tag,
      silent: muted,
      // A full-color 192px icon renders as a solid square in the Android
      // status bar, so only the notification icon is passed.
      icon: '/android-chrome-192x192.png',
      data: { url },
    });
  } catch {
    // Background notifications can fail when Android revokes permission or the SW is updating.
  }
}

/**
 * Seeds the first visible batch silently, then returns each new due trigger
 * exactly once. A changed snooze timestamp creates a fresh alert key.
 */
export function collectNewlyDueAlertReminders(
  newDueReminders: readonly Reminder[],
  alertedKeys: Set<string>,
  initialized: boolean,
): Reminder[] {
  if (!initialized) {
    newDueReminders.forEach((reminder) => alertedKeys.add(getReminderAlertKey(reminder)));
    return [];
  }

  return newDueReminders.filter((reminder) => {
    const key = getReminderAlertKey(reminder);
    if (alertedKeys.has(key)) return false;
    alertedKeys.add(key);
    return true;
  });
}

/** Ticking clock for leaf components (top bar, drawer) — never for the whole `/m` tree. */
export function useNow(intervalMs = 30_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(interval);
  }, [intervalMs]);
  return nowMs;
}

export interface ReminderAlertWatcherOptions {
  reminders: readonly Reminder[];
  clearedAt: string | null;
  userId: string | undefined;
  muted: boolean;
  /** True only after the shared feed's first successful scoped query. */
  ready: boolean;
  resolveBody: (reminder: Reminder) => string;
  resolveUrl: (reminder: Reminder) => string;
}

/**
 * Pure evaluation of a single alert tick.
 *
 * Partitions the feed at `nowMs`, prunes alert keys whose reminders are no
 * longer due, and returns the reminders that just became due. `alertedKeys`
 * is updated in place so every trigger fires exactly once.
 */
export function evaluateAlertBatch(
  reminders: readonly Reminder[],
  clearedAt: string | null,
  nowMs: number,
  alertedKeys: Set<string>,
  initialized: boolean,
): Reminder[] {
  const { newDue } = partitionRemindersForBell(reminders, clearedAt, nowMs);

  // Keys whose reminders are no longer due (dismissed, snoozed away, or
  // removed) are pruned so the set cannot grow unbounded across a shift.
  const currentKeys = new Set(newDue.map((reminder) => getReminderAlertKey(reminder)));
  alertedKeys.forEach((key) => {
    if (!currentKeys.has(key)) alertedKeys.delete(key);
  });

  return collectNewlyDueAlertReminders(newDue, alertedKeys, initialized);
}

/**
 * Watches due reminders on every mounted mobile route, not only in the drawer.
 *
 * Returns void and holds no state: the 30-second tick lives in a private
 * interval (plus a visibility catch-up) that reads the latest options from a
 * ref, so the whole `/m` tree never re-renders every 30 seconds while
 * scheduled and snoozed reminders still alert when they cross their due time.
 */
export function useReminderAlertWatcher({
  reminders,
  clearedAt,
  userId,
  muted,
  ready,
  resolveBody,
  resolveUrl,
}: ReminderAlertWatcherOptions): void {
  const alertedKeysRef = useRef(new Set<string>());
  const initializedRef = useRef(false);
  const activeUserRef = useRef(userId);

  /**
   * The latest options, read by the timer so a tick never evaluates against a
   * stale closure. Written during render so the first interval tick already
   * sees the current feed, mute flag and resolvers.
   */
  const latestRef = useRef<ReminderAlertWatcherOptions>({
    reminders,
    clearedAt,
    userId,
    muted,
    ready,
    resolveBody,
    resolveUrl,
  });
  latestRef.current = {
    reminders,
    clearedAt,
    userId,
    muted,
    ready,
    resolveBody,
    resolveUrl,
  };

  /**
   * Evaluates the due reminders against `Date.now()` and the latest options.
   * Stable across renders, so the reactive effect, the 30s interval and the
   * visibility catch-up all share one implementation.
   */
  const evaluateDueReminders = useCallback(() => {
    const {
      reminders: currentReminders,
      clearedAt: currentClearedAt,
      userId: currentUserId,
      muted: currentMuted,
      ready: currentReady,
      resolveBody: currentResolveBody,
      resolveUrl: currentResolveUrl,
    } = latestRef.current;

    // A different account signed in on this device: every remembered alert key
    // belongs to the previous user and is dropped, so the new user's feed
    // starts from a clean slate.
    if (activeUserRef.current !== currentUserId) {
      activeUserRef.current = currentUserId;
      alertedKeysRef.current.clear();
      initializedRef.current = false;
      return;
    }
    if (!currentUserId) {
      alertedKeysRef.current.clear();
      initializedRef.current = false;
      return;
    }

    // An unloaded feed (auth pending, profile missing, or a failed fetch) is
    // NOT an empty feed: the watcher stays uninitialised so the first real
    // batch is seeded silently and a cold load or error can never chime-storm.
    if (!currentReady) {
      initializedRef.current = false;
      return;
    }

    const nowMs = Date.now();
    const isVisible = document.visibilityState === 'visible';
    const canNotifyInBackground =
      !isVisible &&
      isAndroidDevice() &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted';

    // Nothing can be surfaced right now (a hidden tab on a platform without
    // background notifications). The alert keys are left untouched so the
    // reminder still alerts when the user comes back — otherwise the
    // visibility catch-up would find nothing left to report.
    if (!isVisible && !canNotifyInBackground) return;

    const newlyDue = evaluateAlertBatch(
      currentReminders,
      currentClearedAt,
      nowMs,
      alertedKeysRef.current,
      initializedRef.current,
    );

    if (!initializedRef.current) {
      // The first real batch is seeded silently (the keys were just recorded).
      initializedRef.current = true;
      return;
    }

    if (newlyDue.length === 0) return;

    if (isVisible) {
      // One chime per tick, no matter how many reminders became due together.
      if (!currentMuted) playNotificationChime();
    } else if (canNotifyInBackground) {
      if (newlyDue.length > 3) {
        const body = newlyDue
          .slice(0, 3)
          .map((reminder) => reminder.title)
          .join(' · ');
        void dispatchAndroidBackgroundNotification(
          `${newlyDue.length} reminders due`,
          body,
          'mm-reminders-summary',
          '/m/today',
          currentMuted,
        );
      } else {
        newlyDue.forEach((reminder) => {
          const body = currentResolveBody(reminder);
          const url = currentResolveUrl(reminder);
          const tag = getReminderAlertKey(reminder);
          void dispatchAndroidBackgroundNotification(
            reminder.title,
            body,
            tag,
            url,
            currentMuted,
          );
        });
      }
    }
  }, []);

  useEffect(() => {
    if (isAndroidDevice()) void registerNotificationServiceWorker();
  }, []);

  // Reactive pass: a new feed, a new clear stamp, a mute toggle or a user
  // switch re-evaluates immediately.
  useEffect(() => {
    evaluateDueReminders();
  }, [
    clearedAt,
    evaluateDueReminders,
    muted,
    ready,
    reminders,
    resolveBody,
    resolveUrl,
    userId,
  ]);

  // Private 30s tick plus a visibility catch-up. Both call the same stable
  // evaluator, so neither re-renders the `/m` tree, and a reminder that
  // crosses its due time while the feed is unchanged still fires.
  useEffect(() => {
    const interval = window.setInterval(evaluateDueReminders, 30_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') evaluateDueReminders();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [evaluateDueReminders]);
}
