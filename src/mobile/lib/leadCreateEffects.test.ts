import { describe, expect, it, vi } from 'vitest';

import {
  buildFirstFollowUpReminder,
  buildFirstFollowUpTask,
  computeReminderDatetime,
  normalizeReminderOffsetMinutes,
  runLeadCreateEffects,
  type LeadCreateEffectsDeps,
  type LeadCreateEffectsInput,
  type LeadCreateNotificationPayload,
  type LeadCreateReminderPayload,
  type LeadCreateTaskPayload,
} from '@/mobile/lib/leadCreateEffects';

function createDeps() {
  const addTask = vi.fn(async (task: LeadCreateTaskPayload) => ({ id: 'task-1' }));
  const addReminder = vi.fn(async (reminder: LeadCreateReminderPayload) => undefined);
  const notifyAssignee = vi.fn(async (notification: LeadCreateNotificationPayload) => undefined);

  const deps: LeadCreateEffectsDeps = {
    syncProfessionals: vi.fn(async () => undefined),
    linkReferral: vi.fn(async () => undefined),
    addTask,
    addReminder,
    notifyAssignee,
  };

  return { deps, addTask, addReminder, notifyAssignee };
}

function createInput(overrides: Partial<LeadCreateEffectsInput> = {}): LeadCreateEffectsInput {
  return {
    leadId: 'lead-1',
    leadName: 'Aarav Mehta',
    assignedTo: 'Nipun Tanti',
    assignedToEmail: 'nipuntantia@maharajamarble.com',
    actorName: 'Mandeep Singh',
    dueDate: '2026-12-10',
    dueTime: '10:00',
    reminderEnabled: true,
    reminderOffsetMinutes: 30,
    taskPriority: 'Medium',
    ...overrides,
  };
}

describe('the lead creation follow-up task', () => {
  it('carries the reminder fields, so the trigger writes the single reminder', async () => {
    const { deps, addTask, addReminder } = createDeps();

    const result = await runLeadCreateEffects(createInput(), deps);

    expect(result.failedSteps).toEqual([]);
    expect(result.createdTaskId).toBe('task-1');
    expect(addTask).toHaveBeenCalledTimes(1);

    const task = addTask.mock.calls[0][0];
    expect(task.title).toBe('First Follow-up: Aarav Mehta');
    expect(task.reminder).toBe(true);
    expect(task.reminder_time).toBe('30');
    expect(task.due_date).toBe('2026-12-10');
    expect(task.due_time).toBe('10:00');
    expect(task.lead_id).toBe('lead-1');
    expect(task.type).toBe('Follow-up Call');
    // INVARIANT-04: the attribution columns carry a canonical staff full name.
    expect(task.assigned_to).toBe('Nipun Tanti');
    expect(task.created_by).toBe('Mandeep Singh');

    // ZERO direct reminder inserts — the task owns the reminder row.
    expect(addReminder).not.toHaveBeenCalled();
  });

  it('writes no reminder row at all when the reminder is disabled', async () => {
    const { deps, addTask, addReminder } = createDeps();

    const result = await runLeadCreateEffects(
      createInput({ reminderEnabled: false }),
      deps,
    );

    expect(result.failedSteps).toEqual([]);
    expect(addTask).toHaveBeenCalledTimes(1);
    expect(addTask.mock.calls[0][0].reminder).toBe(false);
    expect(addReminder).not.toHaveBeenCalled();
  });

  it('falls back to a standalone lead reminder when the task could not be created', async () => {
    const { deps, addTask, addReminder } = createDeps();
    addTask.mockRejectedValueOnce(new Error('task insert failed'));

    const result = await runLeadCreateEffects(createInput(), deps);

    expect(result.failedSteps).toEqual(['follow_up_task']);
    expect(addReminder).toHaveBeenCalledTimes(1);

    const reminder = addReminder.mock.calls[0][0];
    // A lead without a follow-up task keeps its own reminder.
    expect(reminder.entity_type).toBe('lead');
    expect(reminder.entity_id).toBe('lead-1');
    expect(reminder.assigned_to).toBe('Nipun Tanti');
  });
});

describe('the reminder payload', () => {
  it('is never attached to a task', () => {
    const reminder = buildFirstFollowUpReminder(createInput());

    expect(reminder.entity_type).toBe('lead');
    expect(reminder.entity_id).toBe('lead-1');
    expect(reminder.title).toBe('Follow-up: Aarav Mehta');
    expect(reminder.description).toBe('Lead: Aarav Mehta');
  });

  it('fires the configured number of minutes before the follow-up', () => {
    // The follow-up time is read in the device's own timezone, so the
    // assertion is written the same way and holds under every timezone.
    const followUpMs = new Date('2026-12-10T10:00:00').getTime();
    const reminderMs = new Date(computeReminderDatetime('2026-12-10', '10:00', 30)).getTime();

    expect(reminderMs).toBe(followUpMs - 30 * 60 * 1000);
  });

  it('normalises the offset to whole minutes', () => {
    expect(normalizeReminderOffsetMinutes(undefined)).toBe(30);
    expect(normalizeReminderOffsetMinutes(null)).toBe(30);
    expect(normalizeReminderOffsetMinutes(-5)).toBe(0);
    expect(normalizeReminderOffsetMinutes(45.4)).toBe(45);
    expect(normalizeReminderOffsetMinutes(15)).toBe(15);
  });
});

describe('the follow-up task payload', () => {
  it('always carries the canonical staff names', () => {
    const task = buildFirstFollowUpTask(createInput());

    expect(task.assigned_to).toBe('Nipun Tanti');
    expect(task.created_by).toBe('Mandeep Singh');
    expect(task.reminder).toBe(true);
    expect(task.reminder_time).toBe('30');
  });

  it('keeps the related professional link when there is one', () => {
    const task = buildFirstFollowUpTask(
      createInput({ relatedEntityType: 'professional', relatedEntityId: 'pro-1' }),
    );

    expect(task.related_entity_type).toBe('professional');
    expect(task.related_entity_id).toBe('pro-1');
  });
});
