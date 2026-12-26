// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpcMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: rpcMock,
  },
}));

import {
  buildDeterministicLinkMutationId,
  createTaskMutationId,
  executeTaskLifecycleAction,
  formatEntityFollowUpBadge,
  snoozeTaskViaLifecycle,
  shouldCreateRecurringContinuation,
  type TaskLifecycleAction,
  type TaskLifecycleInput,
} from "@/lib/taskLifecycleService";

describe("shouldCreateRecurringContinuation", () => {
  it.each([
    [{ isRecurring: true, hasExplicitFollowUp: true }, false],
    [{ isRecurring: true, hasExplicitFollowUp: false }, true],
    [{ isRecurring: false, hasExplicitFollowUp: false }, false],
    [{ isRecurring: true, hasExplicitFollowUp: false, createNextRecurring: false }, false],
    [{ isRecurring: false, hasExplicitFollowUp: true, createNextRecurring: true }, false],
  ] as const)("enforces the explicit-follow-up suppression rule", (params, expected) => {
    expect(shouldCreateRecurringContinuation(params)).toBe(expected);
  });
});

describe("executeTaskLifecycleAction", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it.each([
    "complete",
    "outcome_reschedule",
    "cancel",
    "reopen",
  ] as const)("maps the %s action to the exact RPC argument contract", async (action: TaskLifecycleAction) => {
    const task = { id: "task-1", status: "Pending" };
    rpcMock.mockResolvedValue({
      data: {
        ok: true,
        action,
        task,
        child_task_id: null,
        child_task_kind: null,
        idempotent_replay: false,
      },
      error: null,
    });

    const input: TaskLifecycleInput = {
      action,
      taskId: " task-1 ",
      clientMutationId: " mutation-1 ",
      completionStatus: "Reached",
      completionOutcome: "Positive",
      outcomeNotes: "Customer requested a callback.",
      newDueDate: "2026-12-30",
      newDueTime: "11:30",
      rescheduleReason: "Customer preference",
      followUp: {
        title: "Next follow-up",
        dueDate: "2027-01-02",
        dueTime: "10:00",
        priority: "High",
        assignedTo: "Amanpreet Singh",
        type: "Call",
        description: "Discuss quotation",
        reminder: true,
        reminderTime: "0",
      },
      source: "outbox",
      createNextRecurring: false,
      rescheduleReminder: {
        reminder: true,
        reminderTime: "60",
        reminderOffsetHours: 1,
        customReminderAt: "2026-12-30T09:30:00+05:30",
      },
      nextActionType: "reschedule",
      nextActionPayload: { due_date: "2026-12-30" },
      dealReady: true,
    };

    await executeTaskLifecycleAction(input);

    expect(rpcMock).toHaveBeenCalledWith("execute_task_lifecycle_action", {
      p_action: action,
      p_task_id: "task-1",
      p_client_mutation_id: "mutation-1",
      p_completion_status: "Reached",
      p_completion_outcome: "Positive",
      p_outcome_notes: "Customer requested a callback.",
      p_new_due_date: "2026-12-30",
      p_new_due_time: "11:30",
      p_reschedule_reason: "Customer preference",
      p_follow_up: {
        title: "Next follow-up",
        due_date: "2027-01-02",
        due_time: "10:00",
        priority: "High",
        assigned_to: "Amanpreet Singh",
        type: "Call",
        description: "Discuss quotation",
        reminder: true,
        reminder_time: "0",
        reminder_offset_hours: null,
        custom_reminder_at: null,
        is_starred: false,
        is_recurring: false,
        recurrence_frequency: null,
        recurrence_interval: 1,
        recurrence_days_of_week: null,
        recurrence_day_of_month: null,
        recurrence_reset_from_completion: false,
        recurrence_end_type: "never",
        recurrence_end_date: null,
        recurrence_occurrences_limit: null,
      },
      p_source: "outbox",
      p_create_next_recurring: false,
      p_reschedule_reminder: {
        reminder: true,
        reminder_time: "60",
        reminder_offset_hours: 1,
        custom_reminder_at: "2026-12-30T09:30:00+05:30",
      },
      p_next_action_type: "reschedule",
      p_next_action_payload: { due_date: "2026-12-30" },
      p_deal_ready: true,
    });
  });

  it("returns the server idempotent-replay flag without altering it", async () => {
    rpcMock.mockResolvedValue({
      data: {
        ok: true,
        action: "complete",
        task: { id: "task-1", status: "Completed" },
        child_task_id: "child-1",
        child_task_kind: "follow_up",
        idempotent_replay: true,
      },
      error: null,
    });

    const result = await executeTaskLifecycleAction({
      action: "complete",
      taskId: "task-1",
      clientMutationId: "mutation-1",
    });

    expect(result.idempotent_replay).toBe(true);
    expect(result.child_task_id).toBe("child-1");
  });

  it("surfaces structured RPC errors without dropping their code", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "Forbidden",
        details: "Task is assigned to another user.",
        hint: "Check task ownership.",
      },
    });

    await expect(executeTaskLifecycleAction({
      action: "complete",
      taskId: "task-1",
    })).rejects.toMatchObject({
      name: "TaskLifecycleServiceError",
      code: "42501",
      details: "Task is assigned to another user.",
      hint: "Check task ownership.",
    });
  });
});

describe("buildDeterministicLinkMutationId", () => {
  it("is stable across contact ordering and common phone formatting", () => {
    const first = buildDeterministicLinkMutationId("lead-1", [
      { id: "contact-b", phone: "+91 98765-43210", role: "Designer" },
      { id: "contact-a", phone: "09876 543211", role: "Architect" },
    ]);
    const second = buildDeterministicLinkMutationId("lead-1", [
      { id: "contact-a", phone: "+91-98765-43211", role: "ARCHITECT" },
      { id: "contact-b", phone: "9876543210", role: "designer" },
    ]);

    expect(first).toBe(second);
    expect(first).toMatch(/^link-professionals:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("distinguishes different referral ids when no professional contacts exist", () => {
    const first = buildDeterministicLinkMutationId("lead-1", [], "professional-1");
    const second = buildDeterministicLinkMutationId("lead-1", [], "professional-2");
    const withoutReferral = buildDeterministicLinkMutationId("lead-1", []);

    expect(first).not.toBe(second);
    expect(first).not.toBe(withoutReferral);
    expect(buildDeterministicLinkMutationId("lead-1", [], "  Professional-1  ")).toBe(first);
  });
});

describe("formatEntityFollowUpBadge", () => {
  it("shows snoozed and legacy snooze as a badge", () => {
    expect(formatEntityFollowUpBadge("snoozed")).toBe("Snoozed");
    expect(formatEntityFollowUpBadge("snooze")).toBe("Snoozed");
    expect(formatEntityFollowUpBadge("outcome")).toBeNull();
    expect(formatEntityFollowUpBadge("activity")).toBeNull();
    expect(formatEntityFollowUpBadge(null)).toBeNull();
    expect(formatEntityFollowUpBadge(undefined)).toBeNull();
  });
});


describe("createTaskMutationId", () => {
  it("creates a prefixed UUID mutation key suitable for retries", () => {
    const first = createTaskMutationId("desktop-task");
    const second = createTaskMutationId("desktop-task");

    expect(first).toMatch(/^desktop-task:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });
});

describe("snoozeTaskViaLifecycle", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it("uses the compatibility snooze RPC and maps the full argument contract", async () => {
    rpcMock.mockResolvedValue({ data: { id: "task-1", status: "Pending" }, error: null });

    await snoozeTaskViaLifecycle({
      taskId: " task-1 ",
      snoozedUntil: "2026-12-26T10:00:00.000Z",
      dueDate: "2026-12-26",
      dueTime: "10:00",
      hoursAdded: 4,
      userId: "user-1",
      userName: "Amanpreet Singh",
      leadId: "lead-1",
      relatedEntityType: "lead",
      relatedEntityId: "lead-1",
      taskTitle: "Call customer",
    });

    expect(rpcMock).toHaveBeenCalledWith("snooze_task", {
      p_task_id: "task-1",
      p_snoozed_until: "2026-12-26T10:00:00.000Z",
      p_due_date: "2026-12-26",
      p_due_time: "10:00",
      p_hours_added: 4,
      p_user_id: "user-1",
      p_user_name: "Amanpreet Singh",
      p_lead_id: "lead-1",
      p_related_entity_type: "lead",
      p_related_entity_id: "lead-1",
      p_task_title: "Call customer",
    });
  });
});

describe("follow-up recurring continuation boundary", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it("forces automatic recurring rollover off whenever an explicit follow-up is provided", async () => {
    rpcMock.mockResolvedValue({
      data: {
        ok: true,
        action: "complete",
        task: { id: "task-1", status: "Completed" },
        child_task_id: "child-1",
        child_task_kind: "follow_up",
        idempotent_replay: false,
      },
      error: null,
    });

    await executeTaskLifecycleAction({
      action: "complete",
      taskId: "task-1",
      followUp: { title: "Follow-up", dueDate: "2027-01-02" },
      createNextRecurring: true,
    });

    expect(rpcMock).toHaveBeenCalledWith("execute_task_lifecycle_action", expect.objectContaining({
      p_follow_up: expect.objectContaining({ title: "Follow-up", due_date: "2027-01-02" }),
      p_create_next_recurring: false,
    }));
  });
});
