import { describe, expect, it } from 'vitest';

import {
  CLOCK_IN_EXEMPT_ROLES,
  dismissMobileClockInReminderToday,
  getCrmDateKey,
  getMobileClockInDismissKey,
  isClockInExemptRole,
  isMobileClockInDismissedToday,
  shouldShowMobileClockInReminder,
  type ClockInReminderStorage,
} from '@/mobile/lib/clockInReminder';

function createStorage(): ClockInReminderStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

/** 2026-12-08 10:00 IST. */
const MORNING = new Date('2026-12-08T04:30:00.000Z');
/** 2026-12-09 01:30 IST — the next CRM day. */
const NEXT_DAY_EARLY = new Date('2026-12-08T20:00:00.000Z');
/** 2026-12-10 01:30 IST. */
const TWO_DAYS_LATER = new Date('2026-12-09T20:00:00.000Z');

const ready = {
  isClockedIn: false,
  isClockedOut: false,
  isLoading: false,
  isDismissedToday: false,
  isExemptRole: false,
  isHrEnabled: true,
};

describe('shouldShowMobileClockInReminder', () => {
  it('shows when the user has neither clocked in nor clocked out', () => {
    expect(shouldShowMobileClockInReminder(ready)).toBe(true);
  });

  it('hides once the user clocked in', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isClockedIn: true })).toBe(false);
  });

  it('hides once the user clocked out', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isClockedOut: true })).toBe(false);
  });

  it('hides while attendanceStatus is error', () => {
    const attendanceStatus: 'error' = 'error';
    expect(shouldShowMobileClockInReminder({
      ...ready,
      isLoading: attendanceStatus === 'error',
    })).toBe(false);
  });

  it('hides while the attendance row is still loading', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isLoading: true })).toBe(false);
  });

  it('hides for an exempt role', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isExemptRole: true })).toBe(false);
    expect(CLOCK_IN_EXEMPT_ROLES).toContain('sales_viewer');
    expect(isClockInExemptRole('sales_viewer')).toBe(true);
    expect(isClockInExemptRole('Sales_Viewer')).toBe(true);
    expect(isClockInExemptRole('manager')).toBe(false);
    expect(isClockInExemptRole(null)).toBe(false);
  });

  it('hides when the HR module is disabled', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isHrEnabled: false })).toBe(false);
  });

  it('hides when the banner was dismissed for today', () => {
    expect(shouldShowMobileClockInReminder({ ...ready, isDismissedToday: true })).toBe(false);
  });
});

describe('the per-day dismissal', () => {
  it('uses the CRM date in the key', () => {
    expect(getCrmDateKey(MORNING)).toBe('2026-12-08');
    expect(getMobileClockInDismissKey('user-a', MORNING)).toBe(
      'mm_mobile_clockin_reminder_dismissed_user-a_2026-12-08',
    );
    expect(getMobileClockInDismissKey(null, MORNING)).toBeNull();
  });

  it('rolls over at midnight IST, not at midnight UTC', () => {
    // 20:00 UTC is already the NEXT day in IST.
    expect(getCrmDateKey(NEXT_DAY_EARLY)).toBe('2026-12-09');
  });

  it('suppresses the banner for the rest of the day', () => {
    const storage = createStorage();
    dismissMobileClockInReminderToday(storage, 'user-a', MORNING);
    expect(isMobileClockInDismissedToday(storage, 'user-a', MORNING)).toBe(true);
    expect(storage.values.get('mm_mobile_clockin_reminder_dismissed_user-a_2026-12-08')).toBe('true');
  });

  it('resets cleanly on the next CRM day', () => {
    const storage = createStorage();
    dismissMobileClockInReminderToday(storage, 'user-a', MORNING);

    expect(isMobileClockInDismissedToday(storage, 'user-a', MORNING)).toBe(true);
    expect(isMobileClockInDismissedToday(storage, 'user-a', NEXT_DAY_EARLY)).toBe(false);
    expect(isMobileClockInDismissedToday(storage, 'user-a', TWO_DAYS_LATER)).toBe(false);
  });

  it('keeps a user A dismissal from suppressing user B', () => {
    const storage = createStorage();
    dismissMobileClockInReminderToday(storage, 'user-a', MORNING);

    expect(isMobileClockInDismissedToday(storage, 'user-a', MORNING)).toBe(true);
    expect(isMobileClockInDismissedToday(storage, 'user-b', MORNING)).toBe(false);
    expect(isMobileClockInDismissedToday(storage, null, MORNING)).toBe(false);
  });

  it('never crashes on a blocked storage', () => {
    const broken: ClockInReminderStorage = {
      getItem: () => {
        throw new Error('storage disabled');
      },
      setItem: () => {
        throw new Error('storage disabled');
      },
    };

    expect(isMobileClockInDismissedToday(broken, 'user-a', MORNING)).toBe(false);
    expect(() => dismissMobileClockInReminderToday(broken, 'user-a', MORNING)).not.toThrow();
    expect(isMobileClockInDismissedToday(null, 'user-a', MORNING)).toBe(false);
    expect(() => dismissMobileClockInReminderToday(createStorage(), null, MORNING)).not.toThrow();
  });
});
