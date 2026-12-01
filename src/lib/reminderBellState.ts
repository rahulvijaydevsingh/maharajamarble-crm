import type { Reminder } from '@/hooks/useReminders';

/** A reminder's effective due state: the later of its schedule and its snooze target. */
export type ReminderTriggerFields = Pick<
  Reminder,
  'reminder_datetime' | 'is_snoozed' | 'snooze_until'
>;

/** A phone clock running minutes fast must never permanently poison the bell. */
export const MAX_CLEAR_FUTURE_SKEW_MS = 5 * 60 * 1000;

export interface SnoozePreset {
  label: string;
  shortLabel: string;
  getSnoozeUntil: (
    nowMs?: number,
    reminder?: ReminderTriggerFields | null,
  ) => Date;
}

function parseIsoMs(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The timestamp at which this reminder most recently became due.
 *
 * A reminder is due at the LATER of `reminder_datetime` and `snooze_until`:
 * snoozing a still-future reminder must never make it fire early (matching the
 * legacy `useReminders.ts` window filter). An invalid or missing snooze value
 * falls back to the scheduled time.
 */
export function getEffectiveReminderTriggerMs(reminder: ReminderTriggerFields): number | null {
  const scheduled = parseIsoMs(reminder.reminder_datetime);
  const snoozed = reminder.is_snoozed ? parseIsoMs(reminder.snooze_until) : null;
  if (scheduled === null) return snoozed;
  return snoozed === null ? scheduled : Math.max(scheduled, snoozed);
}

/**
 * Computes the snooze target. The +1h runs from the LATER of now and the
 * reminder's effective trigger, so snoozing a future reminder never moves it
 * earlier, and snoozing an overdue one runs from now.
 */
export function computeSnoozeUntil(
  reminder?: ReminderTriggerFields | null,
  nowMs: number = Date.now(),
  durationMs: number = 60 * 60 * 1000,
): Date {
  const triggerMs = reminder ? getEffectiveReminderTriggerMs(reminder) : null;
  const baseMs = triggerMs !== null ? Math.max(nowMs, triggerMs) : nowMs;
  return new Date(baseMs + durationMs);
}

/**
 * Accepts only a valid ISO timestamp that is not more than
 * {@link MAX_CLEAR_FUTURE_SKEW_MS} in the future, so a skewed phone clock can
 * never write a "cleared at" that silences the bell for months.
 */
export function sanitizeClearedAtIso(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  if (ms > nowMs + MAX_CLEAR_FUTURE_SKEW_MS) return null;
  return iso;
}

/** Desktop currently exposes exactly one snooze action: one hour. */
export const REMINDER_SNOOZE_PRESETS: readonly SnoozePreset[] = [
  {
    label: '1 hour',
    shortLabel: '+1h',
    getSnoozeUntil: (nowMs = Date.now(), reminder = null) =>
      computeSnoozeUntil(reminder, nowMs, 60 * 60 * 1000),
  },
];

/**
 * A due reminder is new to the bell when it fired after the user's last clear,
 * or when it was created after that clear even if its scheduled time is older.
 */
export function isReminderDueAndUncleared(
  reminder: Pick<
    Reminder,
    'is_dismissed' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until' | 'created_at'
  >,
  clearedAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (reminder.is_dismissed) return false;
  const triggerMs = getEffectiveReminderTriggerMs(reminder);
  if (triggerMs === null || triggerMs > nowMs) return false;

  // A cleared-at timestamp far in the future (skewed phone clock) is ignored
  // entirely instead of silently hiding every reminder until it elapses.
  const clearedAtMs = parseIsoMs(sanitizeClearedAtIso(clearedAtIso, nowMs));
  if (clearedAtMs === null) return true;

  const createdMs = parseIsoMs(reminder.created_at) ?? 0;
  return Math.max(triggerMs, createdMs) > clearedAtMs;
}

export function getActiveReminders<
  T extends Pick<Reminder, 'is_dismissed' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until'>,
>(reminders: readonly T[] | null | undefined): T[] {
  if (!Array.isArray(reminders)) return [];
  return reminders
    .filter((reminder) => !reminder.is_dismissed)
    .sort((left, right) => {
      const leftMs = getEffectiveReminderTriggerMs(left) ?? Number.MAX_SAFE_INTEGER;
      const rightMs = getEffectiveReminderTriggerMs(right) ?? Number.MAX_SAFE_INTEGER;
      return leftMs - rightMs;
    });
}

/**
 * Reminders currently due (or overdue) for Bell surfaces (Desktop & Mobile).
 * Strictly excludes dismissed reminders and future / snoozed-future reminders.
 * Preserves ascending effective-trigger order so oldest overdue items stay first.
 */
export function getDueReminders<
  T extends Pick<
    Reminder,
    'is_dismissed' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until'
  >,
>(
  reminders: readonly T[] | null | undefined,
  nowMs: number = Date.now(),
): T[] {
  return getActiveReminders(reminders).filter((reminder) => {
    const triggerMs = getEffectiveReminderTriggerMs(reminder);
    return triggerMs !== null && triggerMs <= nowMs;
  });
}

export function partitionRemindersForBell<
  T extends Pick<
    Reminder,
    'is_dismissed' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until' | 'created_at'
  >,
>(
  reminders: readonly T[] | null | undefined,
  clearedAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): { newDue: T[]; active: T[] } {
  const active = getActiveReminders(reminders);
  const newDue = active
    .filter((reminder) => isReminderDueAndUncleared(reminder, clearedAtIso, nowMs))
    .sort((left, right) => {
      const leftMs = getEffectiveReminderTriggerMs(left) ?? 0;
      const rightMs = getEffectiveReminderTriggerMs(right) ?? 0;
      return rightMs - leftMs;
    });
  return { newDue, active };
}

export function countDueUnclearedReminders(
  reminders:
    | readonly Pick<
        Reminder,
        'is_dismissed' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until' | 'created_at'
      >[]
    | null
    | undefined,
  clearedAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): number {
  return partitionRemindersForBell(reminders, clearedAtIso, nowMs).newDue.length;
}

/** Changes when a reminder is snoozed to a different trigger timestamp. */
export function getReminderAlertKey(
  reminder: Pick<Reminder, 'id' | 'reminder_datetime' | 'is_snoozed' | 'snooze_until'>,
): string {
  const triggerMs = getEffectiveReminderTriggerMs(reminder) ?? 0;
  return `${reminder.id}:${triggerMs}`;
}
