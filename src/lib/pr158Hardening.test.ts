import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { formatIstDateAndTime, getIstTodayDateString } from "@/lib/dateRange";
import { resolveReminderRoute } from "@/lib/reminderRoutes";
import { buildNextRecurringTaskPayload } from "@/lib/taskRecurrence";
import { runSnoozeReminderFallback } from "@/lib/taskSnooze";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { completeTaskWithRecurrence } from "@/mobile/lib/taskActions";
import { buildReminderAssigneeOrFilter } from "@/hooks/useReminderFeed";

describe("PR #158 IST schedule helpers", () => {
  it.each([
    ["2026-12-08T18:30:00.000Z", "2026-12-09", "00:00"],
    ["2026-12-08T22:30:00.000Z", "2026-12-09", "04:00"],
    ["2026-12-08T23:59:00.000Z", "2026-12-09", "05:29"],
    ["2026-12-09T00:00:00.000Z", "2026-12-09", "05:30"],
  ])("formats %s as %s %s in Asia/Kolkata", (iso, dueDate, dueTime) => {
    expect(formatIstDateAndTime(new Date(iso))).toEqual({ dueDate, dueTime });
  });

  it("uses the current IST day at 02:00 when the UTC date is still yesterday", () => {
    expect(getIstTodayDateString(new Date("2026-12-08T20:30:00.000Z"))).toBe("2026-12-09");
  });
});

describe("PR #158 reminder route normalization", () => {
  it.each([
    ["task", "/tasks?view=task-1"],
    ["tasks", "/tasks?view=task-1"],
    ["lead", "/leads?view=lead-1&tab=reminders&highlightReminder=reminder-1"],
    ["leads", "/leads?view=lead-1&tab=reminders&highlightReminder=reminder-1"],
    ["customer", "/customers?view=customer-1&tab=reminders&highlightReminder=reminder-1"],
    ["customers", "/customers?view=customer-1&tab=reminders&highlightReminder=reminder-1"],
    ["professional", "/professionals?view=professional-1"],
    ["professionals", "/professionals?view=professional-1"],
  ])("resolves %s singular/plural aliases", (entityType, expected) => {
    const id = entityType.toLowerCase().startsWith("lead")
      ? "lead-1"
      : entityType.toLowerCase().startsWith("customer")
        ? "customer-1"
        : entityType.toLowerCase().startsWith("professional")
          ? "professional-1"
          : "task-1";
    expect(resolveReminderRoute(entityType, id, "reminder-1")).toBe(expected);
  });

  it("returns null when the entity type or id is missing", () => {
    expect(resolveReminderRoute("unknown", "entity-1")).toBeNull();
    expect(resolveReminderRoute("task", null)).toBeNull();
  });
});

describe("PR #158 recurring task payload and terminal guards", () => {
  it("copies reminder_offset_hours, clears custom_reminder_at, and writes canonical authorship", () => {
    const payload = buildNextRecurringTaskPayload(
      {
        id: "parent-task",
        title: "Client follow-up",
        type: "Call",
        priority: "High",
        assigned_to: "Unassigned",
        due_date: "2026-12-09",
        reminder: true,
        reminder_time: "60",
        reminder_offset_hours: 2,
        custom_reminder_at: "2026-12-09T10:00:00.000Z",
        created_by: "Legacy System",
        is_recurring: true,
        recurrence_frequency: "weekly",
        recurrence_interval: 1,
      } as any,
      "2026-12-16",
      "Current Staff Full Name",
    );

    expect(payload.reminder_offset_hours).toBe(2);
    expect(payload.custom_reminder_at).toBeNull();
    expect(payload.created_by).toBe("Current Staff Full Name");
    expect(payload.updated_by).toBe("Current Staff Full Name");
    expect(payload.assigned_to).toBe("Unassigned");
    expect(payload.parent_task_id).toBe("parent-task");
  });

  it.each(["Completed", "Cancelled", "Suspended", " suspended "])(
    "recognizes %s as terminal",
    (status) => {
      expect(isTerminalTaskStatus(status)).toBe(true);
    },
  );

  it("does not complete an already-terminal task or create another occurrence", async () => {
    const updateTask = vi.fn(async () => undefined);
    const createNextRecurringInstance = vi.fn(async () => undefined);
    const result = await completeTaskWithRecurrence(
      { id: "task-terminal", is_recurring: true, status: "Completed" },
      { updateTask, createNextRecurringInstance },
    );

    expect(result).toEqual({ ok: true, createdNextInstance: false });
    expect(updateTask).not.toHaveBeenCalled();
    expect(createNextRecurringInstance).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent completion calls for the same task id", async () => {
    let releaseUpdate: (() => void) | undefined;
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    const updateTask = vi.fn(async () => {
      await updateGate;
    });
    const createNextRecurringInstance = vi.fn(async () => undefined);
    const deps = { updateTask, createNextRecurringInstance };

    const first = completeTaskWithRecurrence(
      { id: "task-concurrent", is_recurring: true, status: "Pending" },
      deps,
    );
    const second = await completeTaskWithRecurrence(
      { id: "task-concurrent", is_recurring: true, status: "Pending" },
      deps,
    );

    expect(second).toEqual({ ok: true, createdNextInstance: false });
    expect(updateTask).toHaveBeenCalledTimes(1);
    expect(createNextRecurringInstance).not.toHaveBeenCalled();

    releaseUpdate?.();
    await expect(first).resolves.toEqual({ ok: true, createdNextInstance: true });
    expect(createNextRecurringInstance).toHaveBeenCalledTimes(1);
  });
});

describe("PR #158 snooze Step-2 compatibility bridge", () => {
  it("makes zero fallback updates when the RPC already returns reminder=true", async () => {
    const fallback = vi.fn(async () => undefined);
    await expect(runSnoozeReminderFallback({ reminder: true }, fallback)).resolves.toBe(false);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("runs the legacy fallback when the RPC returns reminder=false", async () => {
    const fallback = vi.fn(async () => undefined);
    await expect(runSnoozeReminderFallback({ reminder: false }, fallback)).resolves.toBe(true);
    expect(fallback).toHaveBeenCalledTimes(1);
  });
});

describe("PR #158 calendar reminder ownership", () => {
  const calendarSource = readFileSync(
    new URL("../components/calendar/AddCalendarEventDialog.tsx", import.meta.url),
    "utf8",
  );

  it("does not write reminders directly or create orphan reminder UUIDs", () => {
    expect(calendarSource).not.toMatch(/\.from\(\s*["']reminders["']\s*\)/);
    expect(calendarSource).not.toContain("crypto.randomUUID()");
    expect(calendarSource).toContain("reminder: data.setReminder");
    expect(calendarSource).toContain("reminder_time: data.setReminder ? data.reminderTime : null");
  });
});


describe("PR #168 shell-audit rectifications", () => {
  it("builds a scoped PostgREST assignee filter with trimming, dedupe and escaping", () => {
    expect(buildReminderAssigneeOrFilter([])).toBeNull();
    const aliases = ["  Alice_Smith ", "alice_smith", "A% B", "A\\B", 'A"B'];
    expect(buildReminderAssigneeOrFilter(aliases)).toBe(
      [
        'assigned_to.ilike."Alice\\_Smith"',
        'assigned_to.ilike."A\\% B"',
        'assigned_to.ilike."A\\\\B"',
        'assigned_to.ilike."A\\"B"',
      ].join(","),
    );
  });

  it("keeps the legacy snooze RPC arguments populated for pre-cutover Production", () => {
    const source = readFileSync(new URL("../hooks/useTasks.ts", import.meta.url), "utf8");
    expect(source).toContain("p_user_id: user?.id ?? null");
    expect(source).toContain("p_user_name: actorFullName");
    expect(source).toContain("p_lead_id: task.lead_id ?? null");
    expect(source).toContain("p_related_entity_type: task.related_entity_type ?? null");
    expect(source).toContain("p_related_entity_id: task.related_entity_id ?? null");
    expect(source).toContain("p_task_title: task.title");
  });

  it("guards terminal task completion and reports non-duplicate recurring creation errors", () => {
    const source = readFileSync(new URL("../components/tasks/TaskCompletionDialog.tsx", import.meta.url), "utf8");
    expect(source).toContain("if (!task || isTerminalTaskStatus(task.status)) return;");
    expect(source).toContain('title: "Recurring task follow-up not created"');
    expect(source).toContain('variant: "destructive"');
    expect(source).toContain('error?.code !== "23505"');
  });

  it("excludes task entity aliases from the Lead/Customer/Professional lookup", () => {
    const source = readFileSync(new URL("../components/tasks/EditTaskDialog.tsx", import.meta.url), "utf8");
    expect(source).toContain('normalizedEntityType && normalizedEntityType !== "task"');
  });

  it("keeps the CallOutcomeSheet assignee and snoozed_until values null-safe/typed", () => {
    const source = readFileSync(new URL("../mobile/screens/DailyWorkScreens.tsx", import.meta.url), "utf8");
    expect(source).toContain('setFollowUpAssignee(init.staffName ?? "")');
    expect(source).toContain("snoozed_until?: string | null");
  });
});
