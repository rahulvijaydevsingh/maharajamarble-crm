import { describe, expect, it } from "vitest";
import {
  buildBulkReschedulePlanItem,
  partitionBulkRescheduleTasks,
  validateBulkRescheduleInput,
  type BulkRescheduleTaskLike,
} from "@/lib/bulkReschedule";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const now = new Date("2026-12-04T12:00:00+05:30");

function makeTask(overrides: Partial<BulkRescheduleTaskLike> = {}): BulkRescheduleTaskLike {
  return {
    id: "task-1",
    title: "Follow-up",
    status: "Pending",
    completed_at: null,
    due_date: "2026-12-05",
    due_time: "09:30:00",
    snoozed_until: "2026-12-04T08:00:00.000Z",
    custom_reminder_at: "2026-12-04T09:00:00.000Z",
    reschedule_count: 2,
    lead_id: "lead-1",
    is_deleted: false,
    ...overrides,
  };
}

describe("validateBulkRescheduleInput", () => {
  it("rejects a missing or invalid calendar date", () => {
    expect(validateBulkRescheduleInput({
      dueDate: "",
      timeMode: "keep",
      reason: "Customer requested",
    }).valid).toBe(false);

    expect(validateBulkRescheduleInput({
      dueDate: "2026-02-31",
      timeMode: "keep",
      reason: "Customer requested",
    }).valid).toBe(false);
  });

  it("rejects blank/whitespace reasons and invalid set-mode times", () => {
    expect(validateBulkRescheduleInput({
      dueDate: "2026-12-10",
      timeMode: "keep",
      reason: "   ",
    }).error).toBe("Please provide a reason for rescheduling.");

    expect(validateBulkRescheduleInput({
      dueDate: "2026-12-10",
      timeMode: "set",
      dueTime: "25:30",
      reason: "Customer requested",
    }).error).toBe("Please select a valid new time (HH:mm).");
  });

  it("accepts keep mode without a time and set mode with HH:mm", () => {
    expect(validateBulkRescheduleInput({
      dueDate: "2026-12-10",
      timeMode: "keep",
      reason: "  Customer requested  ",
    })).toMatchObject({
      valid: true,
      normalizedDueDate: "2026-12-10",
      normalizedDueTime: null,
      normalizedReason: "Customer requested",
    });

    expect(validateBulkRescheduleInput({
      dueDate: "2026-12-10",
      timeMode: "set",
      dueTime: "16:45",
      reason: "Customer requested",
    })).toMatchObject({
      valid: true,
      normalizedDueTime: "16:45",
    });
  });
});

describe("partitionBulkRescheduleTasks", () => {
  it("keeps Pending, In Progress, and calculated Overdue tasks eligible", () => {
    const tasks = [
      makeTask({ id: "pending" }),
      makeTask({ id: "in-progress", status: "In Progress" }),
      makeTask({ id: "overdue", status: "Pending", due_date: "2026-12-03" }),
    ];

    const partition = partitionBulkRescheduleTasks(tasks, now);
    expect(partition.eligible.map((task) => task.id)).toEqual([
      "pending",
      "in-progress",
      "overdue",
    ]);
    expect(partition.skippedTerminal).toEqual([]);
  });

  it("skips Completed, stale completed_at, Cancelled, Suspended, and deleted tasks", () => {
    const tasks = [
      makeTask({ id: "completed", status: "Completed" }),
      makeTask({ id: "stale-completed", status: "Pending", completed_at: "2026-12-03T08:00:00.000Z" }),
      makeTask({ id: "cancelled", status: "Cancelled" }),
      makeTask({ id: "suspended", status: "Suspended" }),
      makeTask({ id: "soft-deleted", is_deleted: true }),
      makeTask({ id: "deleted-at", deleted_at: "2026-12-03T08:00:00.000Z" }),
    ];

    const partition = partitionBulkRescheduleTasks(tasks, now);
    expect(partition.eligible).toEqual([]);
    expect(partition.skippedTerminal.map((task) => task.id)).toEqual([
      "completed",
      "stale-completed",
      "cancelled",
      "suspended",
      "soft-deleted",
      "deleted-at",
    ]);
  });
});

describe("buildBulkReschedulePlanItem", () => {
  it("keeps each original time, clears snooze, increments the count, and writes the full-name actor", () => {
    const plan = buildBulkReschedulePlanItem(
      makeTask(),
      {
        dueDate: "2026-12-12",
        timeMode: "keep",
        reason: "  Customer requested  ",
      },
      "Nipun Tantia",
      true,
    );

    expect(plan.unchanged).toBe(false);
    expect(plan.oldDueTime).toBe("09:30");
    expect(plan.newDueTime).toBe("09:30");
    expect(plan.updatePayload).not.toHaveProperty("due_time");
    expect(plan.updatePayload).toMatchObject({
      due_date: "2026-12-12",
      snoozed_until: null,
      custom_reminder_at: null,
      reschedule_count: 3,
      reschedule_reason: "Customer requested",
      updated_by: "Nipun Tantia",
    });
  });

  it("sets a new time and treats same-date time changes as a real reschedule", () => {
    const plan = buildBulkReschedulePlanItem(
      makeTask(),
      {
        dueDate: "2026-12-05",
        timeMode: "set",
        dueTime: "10:15",
        reason: "Meeting moved",
      },
      "Nipun Tantia",
      true,
    );

    expect(plan.unchanged).toBe(false);
    expect(plan.updatePayload).toMatchObject({
      due_date: "2026-12-05",
      due_time: "10:15",
    });
  });

  it("marks same-date keep and same-date/same-time set plans unchanged", () => {
    const keepPlan = buildBulkReschedulePlanItem(
      makeTask({ custom_reminder_at: null }),
      { dueDate: "2026-12-05", timeMode: "keep", reason: "No change" },
      "Nipun Tantia",
      true,
    );
    const setPlan = buildBulkReschedulePlanItem(
      makeTask(),
      { dueDate: "2026-12-05", timeMode: "set", dueTime: "09:30", reason: "No change" },
      "Nipun Tantia",
      true,
    );

    expect(keepPlan.unchanged).toBe(true);
    expect(setPlan.unchanged).toBe(true);
  });

  it("resets an available stale custom reminder and normalizes legacy Overdue storage", () => {
    const plan = buildBulkReschedulePlanItem(
      makeTask({ status: "Overdue", due_date: "2026-12-03" }),
      { dueDate: "2026-12-12", timeMode: "keep", reason: "Moved forward" },
      "Nipun Tantia",
      true,
    );

    expect(plan.updatePayload).toMatchObject({
      custom_reminder_at: null,
      status: "Pending",
    });
  });

  it("does not include custom_reminder_at when the schema lacks that column", () => {
    const plan = buildBulkReschedulePlanItem(
      makeTask(),
      { dueDate: "2026-12-12", timeMode: "keep", reason: "Moved" },
      "Nipun Tantia",
      false,
    );

    expect(plan.updatePayload).not.toHaveProperty("custom_reminder_at");
  });
});

describe("source-level task UI parity", () => {
  const testFileDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(testFileDir, "..", "..");
  const readRepoFile = (relativePath: string) =>
    fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

  it("uses calculated task status in the detail header and selects count predicate inputs", () => {
    const taskDetail = readRepoFile("src/components/tasks/TaskDetailView.tsx");
    const sidebar = readRepoFile("src/components/shared/Sidebar.tsx");
    const dashboard = readRepoFile("src/hooks/useDashboardStats.ts");

    expect(taskDetail).toContain("const displayStatus = task ? calculateTaskStatus(task) : null;");
    expect(taskDetail).toContain("{displayStatus}");
    const selectedFields = "type, lead_id, related_entity_type, related_entity_id";
    expect(sidebar).toContain(selectedFields);
    expect(dashboard).toContain(selectedFields);
  });

  it("preserves the PR #161 assigned_to/reschedule branches and sentinel guard order", () => {
    const table = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");
    expect(table).toContain('bulkActionType === "assigned_to"');
    expect(table).toContain('bulkActionType === "reschedule"');
    const guardIndex = table.indexOf("bulkActionValue === UNASSIGNED_FILTER_VALUE");
    const updateIndex = table.indexOf('if (bulkActionType === "assigned_to")');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(updateIndex).toBeGreaterThan(guardIndex);
  });
});
