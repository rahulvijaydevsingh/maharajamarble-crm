import { describe, expect, it } from 'vitest';
import { getDueReminders } from './reminderBellState';

type TestReminder = {
  id: string;
  is_dismissed: boolean;
  reminder_datetime: string;
  is_snoozed: boolean;
  snooze_until: string | null;
};

const NOW = Date.parse('2026-11-30T12:00:00.000Z');

function reminder(
  id: string,
  reminder_datetime: string,
  overrides: Partial<TestReminder> = {},
): TestReminder {
  return {
    id,
    is_dismissed: false,
    reminder_datetime,
    is_snoozed: false,
    snooze_until: null,
    ...overrides,
  };
}

describe('getDueReminders', () => {
  it('includes overdue and due-now active reminders, but excludes future reminders', () => {
    const overdue = reminder('overdue', '2026-11-30T10:00:00.000Z');
    const dueNow = reminder('due-now', '2026-11-30T12:00:00.000Z');
    const future = reminder('future', '2026-11-30T12:00:01.000Z');

    expect(getDueReminders([future, dueNow, overdue], NOW).map((item) => item.id)).toEqual([
      'overdue',
      'due-now',
    ]);
  });

  it('excludes dismissed reminders', () => {
    const dismissed = reminder('dismissed', '2026-11-30T09:00:00.000Z', {
      is_dismissed: true,
    });
    expect(getDueReminders([dismissed], NOW)).toEqual([]);
  });

  it('excludes reminders snoozed into the future', () => {
    const snoozedFuture = reminder('snoozed-future', '2026-11-30T09:00:00.000Z', {
      is_snoozed: true,
      snooze_until: '2026-11-30T12:30:00.000Z',
    });
    expect(getDueReminders([snoozedFuture], NOW)).toEqual([]);
  });

  it('includes expired snoozes in ascending effective-trigger order', () => {
    const laterOverdue = reminder('later-overdue', '2026-11-30T11:00:00.000Z', {
      is_snoozed: true,
      snooze_until: '2026-11-30T11:45:00.000Z',
    });
    const expiredSnooze = reminder('expired-snooze', '2026-11-30T09:00:00.000Z', {
      is_snoozed: true,
      snooze_until: '2026-11-30T10:30:00.000Z',
    });
    const earlierOverdue = reminder('earlier-overdue', '2026-11-30T10:00:00.000Z');

    expect(
      getDueReminders([laterOverdue, expiredSnooze, earlierOverdue], NOW).map((item) => item.id),
    ).toEqual(['earlier-overdue', 'expired-snooze', 'later-overdue']);
  });
});
