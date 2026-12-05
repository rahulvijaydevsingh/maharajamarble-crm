import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { Reminder } from '@/hooks/useReminders';
import type { Task } from '@/hooks/useTasks';
import type { Customer as LiveCustomer } from '@/hooks/useCustomers';
import type { Professional as LiveProfessional } from '@/hooks/useProfessionals';
import type { Customer, Lead, Professional } from '@/mobile/types/crmTypes';
import {
  MAX_CLEAR_FUTURE_SKEW_MS,
  computeSnoozeUntil,
  countDueUnclearedReminders,
  getEffectiveReminderTriggerMs,
  isReminderDueAndUncleared,
  partitionRemindersForBell,
  sanitizeClearedAtIso,
} from '@/lib/reminderBellState';
import { resolveReminderTarget } from '@/mobile/lib/mobileNotifications';
import {
  collectNewlyDueAlertReminders,
  evaluateAlertBatch,
} from '@/mobile/lib/notificationAlerts';

const NOW = Date.parse('2026-11-28T11:00:00.000Z');

function reminder(overrides: Partial<Reminder> = {}): Reminder {
  return {
    id: 'r1',
    title: 'Call back',
    description: null,
    reminder_datetime: '2026-11-28T08:00:00.000Z',
    is_dismissed: false,
    is_snoozed: false,
    snooze_until: null,
    entity_type: 'lead',
    entity_id: 'l1',
    is_recurring: false,
    recurrence_pattern: null,
    recurrence_end_date: null,
    created_by: 'staff',
    assigned_to: 'Staff',
    created_at: '2026-11-28T07:00:00.000Z',
    updated_at: '2026-11-28T07:00:00.000Z',
    ...overrides,
  };
}

const lead = { id: 'l1', full_name: 'Aarav Mehta', designation: 'Homeowner' } as Lead;
const customer = { id: 'c1', full_name: 'Nikhil Shah' } as Customer;
const professional = {
  id: 'p1',
  full_name: 'Riya Architects',
  professional_type: 'architect',
} as Professional;

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Share quartz samples',
    lead_id: 'l1',
    related_entity_type: null,
    related_entity_id: null,
    lead: { id: 'l1', name: 'Aarav Mehta', phone: '9999999999' },
    ...overrides,
  } as Task;
}

describe('reminder bell state', () => {
  const clearedAt = '2026-11-28T10:00:00.000Z';

  it('keeps cleared overdue reminders active without counting them as New', () => {
    const oldOverdue = reminder();
    expect(isReminderDueAndUncleared(oldOverdue, clearedAt, NOW)).toBe(false);
    const partition = partitionRemindersForBell([oldOverdue], clearedAt, NOW);
    expect(partition.newDue).toHaveLength(0);
    expect(partition.active).toEqual([oldOverdue]);
    expect(countDueUnclearedReminders([oldOverdue], clearedAt, NOW)).toBe(0);
  });

  it('keeps future reminders out of New', () => {
    const future = reminder({ reminder_datetime: '2026-11-28T12:00:00.000Z' });
    expect(isReminderDueAndUncleared(future, clearedAt, NOW)).toBe(false);
    expect(partitionRemindersForBell([future], clearedAt, NOW).active).toEqual([future]);
  });

  it('re-enters New when a snooze expires after the clear timestamp', () => {
    const expiredSnooze = reminder({
      is_snoozed: true,
      snooze_until: '2026-11-28T10:30:00.000Z',
    });
    expect(isReminderDueAndUncleared(expiredSnooze, clearedAt, NOW)).toBe(true);
    expect(partitionRemindersForBell([expiredSnooze], clearedAt, NOW).newDue).toEqual([expiredSnooze]);
  });

  it('re-enters New when an overdue reminder was created after the clear timestamp', () => {
    const newlyCreated = reminder({ created_at: '2026-11-28T10:30:00.000Z' });
    expect(isReminderDueAndUncleared(newlyCreated, clearedAt, NOW)).toBe(true);
    expect(partitionRemindersForBell([newlyCreated], clearedAt, NOW).newDue).toEqual([newlyCreated]);
  });

  it('excludes dismissed reminders from both New and Active Reminders', () => {
    const dismissed = reminder({ is_dismissed: true });
    const partition = partitionRemindersForBell([dismissed], null, NOW);
    expect(partition.newDue).toHaveLength(0);
    expect(partition.active).toHaveLength(0);
  });

  it('counts an expired snooze and a new overdue reminder, but not an old or future reminder', () => {
    expect(
      countDueUnclearedReminders(
        [
          reminder({ id: 'old' }),
          reminder({ id: 'future', reminder_datetime: '2026-11-28T12:00:00.000Z' }),
          reminder({ id: 'snooze', is_snoozed: true, snooze_until: '2026-11-28T10:30:00.000Z' }),
          reminder({ id: 'new', created_at: '2026-11-28T10:30:00.000Z' }),
          reminder({ id: 'dismissed', is_dismissed: true }),
        ],
        clearedAt,
        NOW,
      ),
    ).toBe(2);
  });
});

describe('reminder target resolution', () => {
  const lookups = {
    leads: [lead],
    customers: [customer],
    professionals: [professional],
    tasks: [
      task(),
      task({
        id: 't-customer',
        lead_id: null,
        related_entity_type: 'customer',
        related_entity_id: 'c1',
      }),
      task({
        id: 't-professional',
        lead_id: null,
        related_entity_type: 'professional',
        related_entity_id: 'p1',
      }),
    ],
  };

  it('opens the actual task while showing its linked lead', () => {
    const target = resolveReminderTarget(
      reminder({ entity_type: 'task', entity_id: 't1' }),
      lookups,
    );
    expect(target.entityName).toBe('Aarav Mehta');
    expect(target.route).toEqual({ name: 'work', taskId: 't1' });
    expect(target.taskId).toBe('t1');
  });

  it('resolves a task linked to a customer or professional', () => {
    expect(
      resolveReminderTarget(reminder({ entity_type: 'task', entity_id: 't-customer' }), lookups)
        .entityName,
    ).toBe('Nikhil Shah');
    expect(
      resolveReminderTarget(reminder({ entity_type: 'task', entity_id: 't-professional' }), lookups)
        .entityName,
    ).toBe('Riya Architects');
  });

  it('routes lead, customer and professional reminders to their profiles', () => {
    expect(resolveReminderTarget(reminder(), lookups).route).toEqual({
      name: 'entity_profile',
      entityType: 'lead',
      entityId: 'l1',
      initialTab: 'overview',
    });
    expect(
      resolveReminderTarget(reminder({ entity_type: 'customer', entity_id: 'c1' }), lookups).route,
    ).toEqual({
      name: 'entity_profile',
      entityType: 'customer',
      entityId: 'c1',
      initialTab: 'overview',
    });
    expect(
      resolveReminderTarget(reminder({ entity_type: 'professional', entity_id: 'p1' }), lookups)
        .route,
    ).toEqual({
      name: 'entity_profile',
      entityType: 'professional',
      entityId: 'p1',
      initialTab: 'overview',
    });
  });

  it('resolves legacy plural direct reminder types identically to singular types', () => {
    const cases = [
      { plural: 'leads', singular: 'lead', entityId: 'l1' },
      { plural: 'customers', singular: 'customer', entityId: 'c1' },
      { plural: 'professionals', singular: 'professional', entityId: 'p1' },
    ] as const;

    for (const item of cases) {
      expect(
        resolveReminderTarget(reminder({
          entity_type: item.plural as Reminder['entity_type'],
          entity_id: item.entityId,
        }), lookups),
      ).toEqual(
        resolveReminderTarget(reminder({
          entity_type: item.singular,
          entity_id: item.entityId,
        }), lookups),
      );
    }
  });

  it('resolves task reminders with a plural or mixed-case entity type identically to "task"', () => {
    const cases = [
      { variant: 'tasks', entityId: 't1' },
      { variant: 'Task', entityId: 't1' },
    ];

    const expected = resolveReminderTarget(
      reminder({ entity_type: 'task', entity_id: 't1' }),
      lookups,
    );

    for (const item of cases) {
      const resolved = resolveReminderTarget(
        reminder({
          entity_type: item.variant as Reminder['entity_type'],
          entity_id: item.entityId,
        }),
        lookups,
      );
      expect(resolved.route).toEqual({ name: 'work', taskId: 't1' });
      expect(resolved.taskId).toBe('t1');
      expect(resolved.route).toEqual(expected.route);
      expect(resolved.taskId).toEqual(expected.taskId);
    }
  });

  it('falls back to the Work list when the linked task is unavailable', () => {
    expect(
      resolveReminderTarget(reminder({ entity_type: 'task', entity_id: 'missing-task' }), lookups)
        .route,
    ).toEqual({ name: 'work' });
  });
});

describe('newly due alert collection', () => {
  it('seeds the initial load silently, then alerts only once per trigger key', () => {
    const alertedKeys = new Set<string>();
    const initiallyDue = [reminder()];
    expect(collectNewlyDueAlertReminders(initiallyDue, alertedKeys, false)).toEqual([]);
    expect(alertedKeys.size).toBe(1);
    expect(collectNewlyDueAlertReminders(initiallyDue, alertedKeys, true)).toEqual([]);

    const newlyDue = reminder({ id: 'r2' });
    expect(collectNewlyDueAlertReminders([newlyDue], alertedKeys, true)).toEqual([newlyDue]);
    expect(collectNewlyDueAlertReminders([newlyDue], alertedKeys, true)).toEqual([]);

    const snoozedAgain = reminder({
      id: 'r2',
      is_snoozed: true,
      snooze_until: '2026-11-28T10:45:00.000Z',
    });
    expect(collectNewlyDueAlertReminders([snoozedAgain], alertedKeys, true)).toEqual([
      snoozedAgain,
    ]);
  });
});

describe('effective reminder trigger math', () => {
  it('keeps a snoozed still-future reminder firing at its original reminder_datetime', () => {
    // Snoozing a future reminder must never make it fire EARLIER.
    const future = reminder({
      reminder_datetime: '2026-11-28T14:00:00.000Z',
      is_snoozed: true,
      snooze_until: '2026-11-28T12:00:00.000Z',
    });
    expect(getEffectiveReminderTriggerMs(future)).toBe(Date.parse('2026-11-28T14:00:00.000Z'));
  });

  it('fires a snoozed overdue reminder at its snooze_until', () => {
    const snoozed = reminder({
      reminder_datetime: '2026-11-28T08:00:00.000Z',
      is_snoozed: true,
      snooze_until: '2026-11-28T10:30:00.000Z',
    });
    expect(getEffectiveReminderTriggerMs(snoozed)).toBe(Date.parse('2026-11-28T10:30:00.000Z'));
  });

  it('falls back to reminder_datetime when the snooze timestamp is missing, empty or invalid', () => {
    const scheduled = Date.parse('2026-11-28T08:00:00.000Z');
    expect(getEffectiveReminderTriggerMs(reminder({ is_snoozed: true, snooze_until: null }))).toBe(scheduled);
    expect(getEffectiveReminderTriggerMs(reminder({ is_snoozed: true, snooze_until: '' }))).toBe(scheduled);
    expect(
      getEffectiveReminderTriggerMs(reminder({ is_snoozed: true, snooze_until: 'not-a-date' })),
    ).toBe(scheduled);
  });

  it('returns null when both the schedule and the snooze timestamp are invalid', () => {
    expect(
      getEffectiveReminderTriggerMs(
        reminder({ reminder_datetime: 'garbage', is_snoozed: true, snooze_until: 'also-garbage' }),
      ),
    ).toBeNull();
    expect(getEffectiveReminderTriggerMs(reminder({ reminder_datetime: '' }))).toBeNull();
  });
});

describe('computeSnoozeUntil', () => {
  it('snoozes a future reminder to trigger + 1 hour, never earlier', () => {
    const future = reminder({ reminder_datetime: '2026-11-28T14:00:00.000Z' });
    expect(computeSnoozeUntil(future, NOW).getTime()).toBe(Date.parse('2026-11-28T15:00:00.000Z'));
  });

  it('snoozes an overdue reminder to now + 1 hour', () => {
    const overdue = reminder({ reminder_datetime: '2026-11-28T08:00:00.000Z' });
    expect(computeSnoozeUntil(overdue, NOW).getTime()).toBe(Date.parse('2026-11-28T12:00:00.000Z'));
  });

  it('snoozes a snoozed overdue reminder from its expired snooze target', () => {
    const snoozed = reminder({
      reminder_datetime: '2026-11-28T08:00:00.000Z',
      is_snoozed: true,
      snooze_until: '2026-11-28T10:30:00.000Z',
    });
    expect(computeSnoozeUntil(snoozed, NOW).getTime()).toBe(Date.parse('2026-11-28T12:00:00.000Z'));
  });

  it('snoozes from now when no reminder is supplied', () => {
    expect(computeSnoozeUntil(null, NOW).getTime()).toBe(NOW + 60 * 60 * 1000);
  });
});

describe('cleared-at sanitisation', () => {
  it('treats clearedAt equal to the trigger as already cleared', () => {
    const trigger = '2026-11-28T08:00:00.000Z';
    const dueReminder = reminder({ reminder_datetime: trigger });
    expect(isReminderDueAndUncleared(dueReminder, trigger, NOW)).toBe(false);
  });

  it('handles created_at: null safely', () => {
    const overdue = reminder({ created_at: null as unknown as string });
    // created_at: null disables the created-after-clear escape: the reminder is
    // "new" exactly when its trigger fired after the clear (or no clear).
    expect(isReminderDueAndUncleared(overdue, null, NOW)).toBe(true);
    expect(isReminderDueAndUncleared(overdue, '2026-11-28T06:00:00.000Z', NOW)).toBe(true);
    expect(isReminderDueAndUncleared(overdue, '2026-11-28T10:00:00.000Z', NOW)).toBe(false);
  });

  it('ignores a cleared-at timestamp more than MAX_CLEAR_FUTURE_SKEW_MS in the future', () => {
    const overdue = reminder();
    const skewed = '2027-06-01T00:00:00.000Z';
    expect(Date.parse(skewed)).toBeGreaterThan(NOW + MAX_CLEAR_FUTURE_SKEW_MS);
    // The poisoned value must not silence the bell.
    expect(isReminderDueAndUncleared(overdue, skewed, NOW)).toBe(true);
    expect(sanitizeClearedAtIso(skewed, NOW)).toBeNull();
  });

  it('accepts timestamps within the small clock-skew window and rejects invalid strings', () => {
    expect(sanitizeClearedAtIso('2026-11-28T11:02:00.000Z', NOW)).toBe('2026-11-28T11:02:00.000Z');
    expect(sanitizeClearedAtIso('2026-11-28T11:20:00.000Z', NOW)).toBeNull();
    expect(sanitizeClearedAtIso('garbage', NOW)).toBeNull();
    expect(sanitizeClearedAtIso(null, NOW)).toBeNull();
    expect(sanitizeClearedAtIso(undefined, NOW)).toBeNull();
  });
});

describe('reminder target resolution parity', () => {
  const phoneLinkedProfessional = {
    id: 'p9',
    full_name: 'Riya Architects',
    professional_type: 'architect',
    phone: '9876543210',
    alternate_phone: null,
    status: 'active',
  } as unknown as LiveProfessional;

  it("resolves a phone-linked professional lead's role even when professional_id is null", () => {
    const proLead = {
      id: 'l2',
      full_name: 'Site Contact',
      designation: 'architect',
      phone: '9876543210',
    } as Lead;
    const target = resolveReminderTarget(reminder({ entity_type: 'lead', entity_id: 'l2' }), {
      leads: [proLead],
      customers: [],
      professionals: [phoneLinkedProfessional as unknown as Professional],
    });
    expect(target.entityName).toBe('Site Contact');
    expect(target.entityRole).toBe('architect');
    expect(target.route).toEqual({
      name: 'entity_profile',
      entityType: 'lead',
      entityId: 'l2',
      initialTab: 'overview',
    });
  });

  it('preserves the customer role from profession / customer_type', () => {
    const liveCustomer = {
      id: 'c1',
      name: 'Nikhil Shah',
      profession: 'Builder',
      customer_type: 'Individual',
    } as LiveCustomer;
    const target = resolveReminderTarget(reminder({ entity_type: 'customer', entity_id: 'c1' }), {
      leads: [],
      customers: [{ id: 'c1', full_name: 'Nikhil Shah' } as Customer],
      professionals: [],
      customersLive: [liveCustomer],
    });
    expect(target.entityRole).toBe('Builder');
    expect(target.entityName).toBe('Nikhil Shah');
  });

  it('falls back to customer_type when profession is empty', () => {
    const liveCustomer = {
      id: 'c1',
      name: 'Nikhil Shah',
      profession: '   ',
      customer_type: 'Dealer',
    } as LiveCustomer;
    const target = resolveReminderTarget(reminder({ entity_type: 'customer', entity_id: 'c1' }), {
      leads: [],
      customers: [{ id: 'c1', full_name: 'Nikhil Shah' } as Customer],
      professionals: [],
      customersLive: [liveCustomer],
    });
    expect(target.entityRole).toBe('Dealer');
  });

  it('returns no route for an unknown entity_type such as quotation', () => {
    const target = resolveReminderTarget(reminder({ entity_type: 'quotation', entity_id: 'q1' }), {
      leads: [],
      customers: [],
      professionals: [],
    });
    expect(target.route).toBeUndefined();
    expect(target.entityKind).toBeNull();
    expect(target.entityRole).toBe('Follow-up');
  });

  it('falls back to the Work list for a missing task', () => {
    const target = resolveReminderTarget(reminder({ entity_type: 'task', entity_id: 'gone' }), {
      leads: [],
      customers: [],
      professionals: [],
      tasks: [],
    });
    expect(target.route).toEqual({ name: 'work' });
    expect(target.taskId).toBeUndefined();
  });
});

describe('alert batch evaluation', () => {
  it('catches a reminder that crosses its due time without any feed change', () => {
    const alertedKeys = new Set<string>();
    // The reminder is scheduled for 12:00 — still in the future at 11:00.
    const scheduled = reminder({
      id: 'scheduled',
      reminder_datetime: '2026-11-28T12:00:00.000Z',
    });

    // First tick (11:00): nothing is due yet, so nothing is seeded.
    expect(evaluateAlertBatch([scheduled], null, NOW, alertedKeys, false)).toEqual([]);
    expect(alertedKeys.size).toBe(0);

    // Second tick (12:00): the SAME reminders array now yields a due reminder.
    // The array identity never changed — only the clock moved.
    const later = Date.parse('2026-11-28T12:00:00.000Z');
    expect(evaluateAlertBatch([scheduled], null, later, alertedKeys, true)).toEqual([scheduled]);

    // A third tick does not re-alert the same trigger.
    expect(evaluateAlertBatch([scheduled], null, later + 1000, alertedKeys, true)).toEqual([]);
  });

  it('catches a snoozed reminder once its snooze target passes', () => {
    const alertedKeys = new Set<string>();
    const snoozed = reminder({
      id: 'snoozed',
      reminder_datetime: '2026-11-28T08:00:00.000Z',
      is_snoozed: true,
      snooze_until: '2026-11-28T12:00:00.000Z',
    });

    expect(evaluateAlertBatch([snoozed], null, NOW, alertedKeys, false)).toEqual([]);
    const afterSnooze = Date.parse('2026-11-28T12:00:01.000Z');
    expect(evaluateAlertBatch([snoozed], null, afterSnooze, alertedKeys, true)).toEqual([snoozed]);
  });

  it('prunes alert keys whose reminders are no longer due', () => {
    const alertedKeys = new Set<string>();
    const due = reminder({ id: 'due' });
    expect(evaluateAlertBatch([due], null, NOW, alertedKeys, true)).toEqual([due]);
    expect(alertedKeys.size).toBe(1);

    // The reminder is dismissed: its key must be pruned, not retained forever.
    const dismissed = reminder({ id: 'due', is_dismissed: true });
    expect(evaluateAlertBatch([dismissed], null, NOW, alertedKeys, true)).toEqual([]);
    expect(alertedKeys.size).toBe(0);
  });
});

describe('reminder alert watcher wiring', () => {
  const alertsPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../lib/notificationAlerts.ts',
  );
  const alertsSource = readFileSync(alertsPath, 'utf8');

  it('keeps a private 30s timer and a visibility catch-up inside the watcher', () => {
    const watcherStart = alertsSource.indexOf('export function useReminderAlertWatcher');
    expect(watcherStart).toBeGreaterThan(-1);
    const watcherSource = alertsSource.slice(watcherStart);

    // The watcher must tick on its own so a scheduled/snoozed reminder alerts
    // when it crosses its due time, even though the feed never changes.
    expect(watcherSource).toContain('window.setInterval(evaluateDueReminders, 30_000)');
    expect(watcherSource).toContain("window.clearInterval(interval)");
    // ...and catch up when the app comes back to the foreground.
    expect(watcherSource).toContain("addEventListener('visibilitychange'");
    expect(watcherSource).toContain("removeEventListener('visibilitychange'");
    // The timer must not re-render the whole /m tree.
    expect(watcherSource).toContain('latestRef.current');
  });
});

describe('sw-notifications static safety', () => {  const swPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../public/sw-notifications.js',
  );
  const swSource = readFileSync(swPath, 'utf8');

  it('registers no fetch handler, no cache storage and no importScripts', () => {
    expect(swSource).not.toContain("addEventListener('fetch'");
    expect(swSource).not.toContain('addEventListener("fetch"');
    expect(swSource).not.toContain('caches.');
    expect(swSource).not.toContain('importScripts');
  });

  it('validates notification URLs against the worker origin and routes via postMessage', () => {
    expect(swSource).toContain('self.location.origin');
    expect(swSource).toContain('parsed.origin === self.location.origin');
    // SPA navigation, never a full-document client.navigate() reload.
    expect(swSource).toContain("type: 'mm:open-route'");
    expect(swSource).not.toContain('navigate(');
  });
});
