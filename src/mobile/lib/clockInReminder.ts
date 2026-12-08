/**
 * Pure helpers for the mobile clock-in reminder.
 *
 * The desktop shows its clock-in prompt through
 * `src/components/hr/FirstLoginClockInPrompt.tsx` and the attendance screens:
 * the HR module has to be enabled, the role must not be a read-only
 * `sales_viewer`, and the day has to be missing a clock-in.
 *
 * The mobile banner mirrors those rules, but it is not tied to the first login
 * of the day — a field agent who never clocked in still gets one reminder.
 * The helper below keeps that decision pure and unit testable.
 */

/** The prefix of the per-day dismissal key in localStorage. */
export const MOBILE_CLOCK_IN_DISMISS_KEY_PREFIX = 'mm_mobile_clockin_reminder_dismissed_';

/** The time zone the CRM day boundaries follow. */
export const CRM_TIME_ZONE = 'Asia/Kolkata';

/** The roles that never see the clock-in reminder (mirrors the desktop gate). */
export const CLOCK_IN_EXEMPT_ROLES = ['sales_viewer'] as const;

/** The minimal storage surface the dismissal needs. */
export interface ClockInReminderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MobileClockInReminderState {
  /** The signed-in user already clocked in today. */
  isClockedIn: boolean;
  /** The signed-in user already clocked out today. */
  isClockedOut: boolean;
  /** The attendance row is still being read. */
  isLoading: boolean;
  /** The reminder was dismissed for the current CRM day. */
  isDismissedToday: boolean;
  /** The role never has to clock in. */
  isExemptRole: boolean;
  /** The HR module is disabled for this workspace. */
  isHrEnabled?: boolean;
}

/**
 * The single gate of the mobile clock-in reminder.
 *
 * The banner is only shown when the day is genuinely missing a clock-in, the
 * attendance row is known, the HR module is enabled, the role is not exempt
 * and the user did not dismiss it for today.
 */
export function shouldShowMobileClockInReminder(
  state: MobileClockInReminderState,
): boolean {
  if (state.isLoading) return false;
  if (state.isExemptRole) return false;
  if (state.isHrEnabled === false) return false;
  if (state.isClockedIn) return false;
  if (state.isClockedOut) return false;
  if (state.isDismissedToday) return false;
  return true;
}

/** True when the role never has to clock in. */
export function isClockInExemptRole(role?: string | null): boolean {
  if (typeof role !== 'string') return false;
  const normalized = role.trim().toLowerCase();
  return (CLOCK_IN_EXEMPT_ROLES as readonly string[]).includes(normalized);
}

/**
 * The CRM calendar date of an instant (`YYYY-MM-DD`).
 *
 * The parts are read one by one, so the value never depends on the locale
 * formatting of the runtime.
 */
export function getCrmDateKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CRM_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${read('year')}-${read('month')}-${read('day')}`;
}

/** The localStorage key that suppresses the banner for one CRM day. */
export function getMobileClockInDismissKey(
  userId: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!userId) return null;
  return `${MOBILE_CLOCK_IN_DISMISS_KEY_PREFIX}${userId}_${getCrmDateKey(now)}`;
}

/** True when the banner was already dismissed for the current CRM day. */
export function isMobileClockInDismissedToday(
  storage: ClockInReminderStorage | null | undefined,
  userId: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!storage || !userId) return false;
  const key = getMobileClockInDismissKey(userId, now);
  if (!key) return false;
  try {
    return storage.getItem(key) === 'true';
  } catch {
    // A blocked storage must never crash the Today screen.
    return false;
  }
}

/** Suppresses the banner for the rest of the current CRM day. */
export function dismissMobileClockInReminderToday(
  storage: ClockInReminderStorage | null | undefined,
  userId: string | null | undefined,
  now: Date = new Date(),
): void {
  if (!storage || !userId) return;
  const key = getMobileClockInDismissKey(userId, now);
  if (!key) return;
  try {
    storage.setItem(key, 'true');
  } catch {
    // Best effort: the banner simply comes back on the next render.
  }
}
