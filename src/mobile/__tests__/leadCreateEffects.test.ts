import { describe, expect, it, vi } from 'vitest';

import {
  LEAD_CREATE_STEPS,
  buildFirstFollowUpReminder,
  buildFirstFollowUpReminderTitle,
  buildFirstFollowUpTask,
  buildFirstFollowUpTaskTitle,
  computeReminderDatetime,
  normalizeReminderOffsetMinutes,
  describeFailedSteps,
  retryLeadCreateEffects,
  runLeadCreateEffects,
  shouldSendAssigneeNotification,
  type LeadCreateEffectsDeps,
  type LeadCreateEffectsInput,
  type LeadCreateNotificationPayload,
  type LeadCreateReminderPayload,
  type LeadCreateTaskPayload,
  type LeadCreateToastMessage,
} from '@/mobile/lib/leadCreateEffects';
import { toLeadInsert } from '@/mobile/lib/mappers';

/** The order every effect has to run in. */
const STEP_ORDER = ['professionals', 'referral', 'follow_up_task', 'reminder', 'notification'];

function baseInput(overrides: Partial<LeadCreateEffectsInput> = {}): LeadCreateEffectsInput {
  return {
    leadId: 'lead-1',
    leadName: 'Riya Sharma',
    assignedTo: 'Vijay Kumar',
    assignedToEmail: 'vijay.kumar@example.com',
    actorName: 'Meera Sharma',
    dueDate: '2026-11-27',
    dueTime: '10:30',
    reminderEnabled: true,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<LeadCreateEffectsDeps> = {}) {
  const calls: string[] = [];
  const tasks: LeadCreateTaskPayload[] = [];
  const reminders: LeadCreateReminderPayload[] = [];
  const notifications: LeadCreateNotificationPayload[] = [];
  const toasts: LeadCreateToastMessage[] = [];

  const deps: LeadCreateEffectsDeps = {
    addLead: vi.fn(async () => ({ id: 'lead-1' })),
    syncProfessionals: vi.fn(async () => {
      calls.push('professionals');
    }),
    linkReferral: vi.fn(async () => {
      calls.push('referral');
    }),
    addTask: vi.fn(async (task: LeadCreateTaskPayload) => {
      calls.push('follow_up_task');
      tasks.push(task);
      return { id: 'task-1' };
    }),
    addReminder: vi.fn(async (reminder: LeadCreateReminderPayload) => {
      calls.push('reminder');
      reminders.push(reminder);
    }),
    notifyAssignee: vi.fn(async (notification: LeadCreateNotificationPayload) => {
      calls.push('notification');
      notifications.push(notification);
    }),
    toast: vi.fn((message: LeadCreateToastMessage) => {
      toasts.push(message);
    }),
    ...overrides,
  };

  return { deps, calls, tasks, reminders, notifications, toasts };
}

describe('runLeadCreateEffects', () => {
  it('runs the desktop steps in the exact desktop order', async () => {
    const { deps, calls } = makeDeps();

    const result = await runLeadCreateEffects(baseInput(), deps);

    // The follow-up task owns the reminder row, so the "reminder" step is a
    // no-op: it never writes a second reminder.
    expect(calls).toEqual(['professionals', 'referral', 'follow_up_task', 'notification']);
    expect(result.completedSteps).toEqual(STEP_ORDER);
    expect(result.failedSteps).toEqual([]);
    expect(result.leadId).toBe('lead-1');
  });

  it('declares the same step order as the desktop flow', () => {
    expect([...LEAD_CREATE_STEPS]).toEqual(STEP_ORDER);
  });

  it('creates the "First Follow-up" task of type "Follow-up Call"', async () => {
    const { deps, tasks } = makeDeps();

    await runLeadCreateEffects(baseInput(), deps);

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: 'First Follow-up: Riya Sharma',
      type: 'Follow-up Call',
      status: 'Pending',
      due_date: '2026-11-27',
      due_time: '10:30',
      lead_id: 'lead-1',
      // INVARIANT-04 — staff full names, never an email or a UUID.
      assigned_to: 'Vijay Kumar',
      created_by: 'Meera Sharma',
      reminder: true,
    });
  });

  it('leaves the reminder to the follow-up task, so it is never written twice', async () => {
    const { deps, reminders, tasks } = makeDeps();

    const result = await runLeadCreateEffects(baseInput({ reminderEnabled: true }), deps);

    // The Postgres trigger turns the task fields into exactly one reminder.
    expect(reminders).toHaveLength(0);
    expect(tasks[0]).toMatchObject({ reminder: true, reminder_time: '30' });
    expect(result.createdTaskId).toBe('task-1');
  });

  it('writes a lead-scoped reminder only when there is no follow-up task', async () => {
    const { deps, reminders } = makeDeps({
      addTask: vi.fn(async () => {
        throw new Error('task insert rejected');
      }),
    });

    await runLeadCreateEffects(baseInput({ reminderEnabled: true }), deps);

    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({
      title: buildFirstFollowUpReminderTitle('Riya Sharma'),
      entity_type: 'lead',
      entity_id: 'lead-1',
      assigned_to: 'Vijay Kumar',
    });
  });

  it('creates NO reminder when the alarm is unchecked', async () => {
    const { deps, reminders, calls } = makeDeps();

    await runLeadCreateEffects(baseInput({ reminderEnabled: false }), deps);

    expect(reminders).toHaveLength(0);
    expect(calls).not.toContain('reminder');
  });

  it('notifies the assignee when the task is assigned to somebody else', async () => {
    const { deps, notifications } = makeDeps();

    await runLeadCreateEffects(baseInput(), deps);

    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      user_id: 'vijay.kumar@example.com',
      type: 'lead_assigned',
      entity_type: 'lead',
      entity_id: 'lead-1',
    });
  });

  it('does NOT notify the assignee when the signed-in actor is the assignee', async () => {
    const { deps, notifications } = makeDeps();

    await runLeadCreateEffects(
      baseInput({ assignedTo: 'Meera Sharma', actorName: 'Meera Sharma' }),
      deps,
    );

    expect(notifications).toHaveLength(0);
  });

  it('keeps the lead and names the failed step when a step throws', async () => {
    const { deps, toasts } = makeDeps({
      addTask: vi.fn(async () => {
        throw new Error('task insert rejected');
      }),
    });

    const result = await runLeadCreateEffects(baseInput(), deps);

    expect(result.failedSteps).toEqual(['follow_up_task']);
    expect(result.errors.follow_up_task).toContain('task insert rejected');
    // The other steps still ran — the lead was saved, so every effect is
    // still worth trying.
    expect(result.completedSteps).toEqual(['professionals', 'referral', 'reminder', 'notification']);
    expect(toasts).toHaveLength(1);
    expect(String(toasts[0].title)).toContain('follow-up task');
  });

  it('dismisses a prior lead-scoped fallback reminder after a retry creates the task', async () => {
    let failTask = true;
    const { deps, calls } = makeDeps({
      addTask: vi.fn(async () => {
        calls.push('follow_up_task');
        if (failTask) throw new Error('task insert failed');
        return { id: 'task-1' };
      }),
      dismissLeadFollowUpReminder: vi.fn(async (leadId: string) => {
        calls.push(`dismiss_fallback:${leadId}`);
      }),
    });

    const first = await runLeadCreateEffects(baseInput(), deps);
    expect(first.failedSteps).toEqual(['follow_up_task']);
    expect(deps.dismissLeadFollowUpReminder).not.toHaveBeenCalled();

    failTask = false;
    const start = calls.length;
    const retry = await retryLeadCreateEffects(baseInput(), deps, first.failedSteps);

    expect(retry.failedSteps).toEqual([]);
    expect(deps.dismissLeadFollowUpReminder).toHaveBeenCalledWith('lead-1');
    expect(calls.slice(start)).toEqual(['follow_up_task', 'dismiss_fallback:lead-1']);
  });

  it('retries ONLY the failed step and never creates a second lead', async () => {
    const addLead = vi.fn(async () => ({ id: 'lead-1' }));
    let failTask = true;
    const { deps, calls } = makeDeps();
    deps.addLead = addLead;
    deps.addTask = vi.fn(async (task: LeadCreateTaskPayload) => {
      calls.push('follow_up_task');
      if (failTask) throw new Error('network is down');
      return { id: 'task-1' };
    });

    const first = await runLeadCreateEffects(baseInput(), deps);
    expect(first.failedSteps).toEqual(['follow_up_task']);

    failTask = false;
    const callsBeforeRetry = calls.length;
    const retry = await retryLeadCreateEffects(baseInput(), deps, first.failedSteps);

    expect(retry.failedSteps).toEqual([]);
    expect(retry.completedSteps).toEqual(['follow_up_task']);
    // The retry only ran the failed step …
    expect(calls.slice(callsBeforeRetry)).toEqual(['follow_up_task']);
    // … and the lead was never re-created.
    expect(addLead).not.toHaveBeenCalled();
  });

  it('ignores an unknown step name on a retry', async () => {
    const { deps, calls } = makeDeps();

    const retry = await retryLeadCreateEffects(baseInput(), deps, ['not_a_step']);

    expect(retry.completedSteps).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('leadCreateEffects helpers', () => {
  it('names the failed steps for the toast', () => {
    expect(describeFailedSteps(['follow_up_task'])).toBe('follow-up task');
    expect(describeFailedSteps(['reminder', 'notification'])).toBe('reminder, assignee notification');
  });

  it('only notifies when the assignee is somebody else AND has an email', () => {
    expect(shouldSendAssigneeNotification(baseInput())).toBe(true);
    expect(
      shouldSendAssigneeNotification(baseInput({ assignedTo: 'Meera Sharma', actorName: 'Meera Sharma' })),
    ).toBe(false);
    expect(shouldSendAssigneeNotification(baseInput({ assignedToEmail: null }))).toBe(false);
    expect(shouldSendAssigneeNotification(baseInput({ assignedTo: '' }))).toBe(false);
  });

  it('builds the desktop task title', () => {
    expect(buildFirstFollowUpTaskTitle('Riya Sharma')).toBe('First Follow-up: Riya Sharma');
  });

  it('builds the canonical task and standalone reminder payloads', () => {
    const input = baseInput({ relatedEntityType: 'professional', relatedEntityId: 'pro-1' });
    const task = buildFirstFollowUpTask(input);
    const reminder = buildFirstFollowUpReminder(input);
    if (!reminder) throw new Error('Expected a valid reminder payload.');

    expect(task).toMatchObject({
      assigned_to: 'Vijay Kumar',
      created_by: 'Meera Sharma',
      reminder: true,
      reminder_time: '30',
      related_entity_type: 'professional',
      related_entity_id: 'pro-1',
    });
    expect(reminder).toMatchObject({
      title: 'Follow-up: Riya Sharma',
      description: 'Lead: Riya Sharma',
      entity_type: 'lead',
      entity_id: 'lead-1',
      assigned_to: 'Vijay Kumar',
    });
  });

  it('uses an explicit +05:30 reminder instant regardless of the device timezone', () => {
    try {
      vi.stubEnv('TZ', 'UTC');
      const utcResult = computeReminderDatetime('2026-12-10', '10:00', 30);
      vi.stubEnv('TZ', 'Asia/Kolkata');
      const istResult = computeReminderDatetime('2026-12-10', '10:00', 30);
      expect(utcResult).toBe('2026-12-10T04:00:00.000Z');
      expect(istResult).toBe(utcResult);
      expect(computeReminderDatetime('2026-12-10', '', 30)).toBe('2026-12-10T03:00:00.000Z');
      expect(computeReminderDatetime('2026-12-10', '10:00:00', 30)).toBe('2026-12-10T04:00:00.000Z');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('fails closed for invalid follow-up date or time', () => {
    expect(computeReminderDatetime('not-a-date', '10:00')).toBeNull();
    expect(computeReminderDatetime('2026-02-30', '10:00')).toBeNull();
    expect(computeReminderDatetime('2026-12-10', '25:90')).toBeNull();
    expect(buildFirstFollowUpReminder(baseInput({ dueDate: 'not-a-date' }))).toBeNull();
  });

  it('normalizes reminder offsets to whole non-negative minutes', () => {
    expect(normalizeReminderOffsetMinutes(undefined)).toBe(30);
    expect(normalizeReminderOffsetMinutes(null)).toBe(30);
    expect(normalizeReminderOffsetMinutes(-5)).toBe(0);
    expect(normalizeReminderOffsetMinutes(45.4)).toBe(45);
    expect(normalizeReminderOffsetMinutes(15)).toBe(15);
  });
});

describe('the follow-up date is owned by the database trigger', () => {
  it('never writes next_follow_up into the lead payload', () => {
    const payload = toLeadInsert(
      {
        full_name: 'Riya Sharma',
        phone: '9829112233',
        designation: 'owner',
        site_location: 'Civil Lines, Jaipur',
        material_interests: [],
        construction_stage: 'flooring_ready',
        lead_source: 'walk_in',
        priority: 3,
        next_action_at: '2026-11-27T10:30:00.000Z',
        reminder_enabled: true,
      },
      'Vijay Kumar',
      'Meera Sharma',
    );

    expect('next_follow_up' in payload).toBe(false);
    expect('last_follow_up' in payload).toBe(false);
  });
});
