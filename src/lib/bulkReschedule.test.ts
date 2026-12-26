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

/* -------------------------------------------------------------------------- */
/* PR #164: bounded-concurrency batch runner accounting                        */
/* -------------------------------------------------------------------------- */

import {
  BULK_RESCHEDULE_CHUNK_SIZE,
  runBulkRescheduleBatch,
} from "@/lib/bulkReschedule";

describe("runBulkRescheduleBatch commit-vs-audit accounting", () => {
  const makeEntry = (id: string) => ({
    task: {
      id,
      title: "Task " + id,
      lead_id: "lead-1",
      related_entity_type: null as string | null,
      related_entity_id: null as string | null,
    },
    plan: {
      taskId: id,
      unchanged: false,
      oldDueDate: "2026-12-05",
      oldDueTime: "09:30",
      newDueDate: "2026-12-12",
      newDueTime: "09:30",
      nextRescheduleCount: 3,
      updatePayload: { due_date: "2026-12-12", updated_by: "Nipun Tantia" },
    },
  });

  it("counts a committed row as updated and an audit-log failure as a warning, never a failure", async () => {
    const result = await runBulkRescheduleBatch([makeEntry("task-1")], {
      commitTask: async () => ({ id: "task-1" }),
      runPostCommitWrites: async () => {
        throw new Error("activity_log insert failed");
      },
    });

    expect(result.updatedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(result.auditWarningCount).toBe(1);
    expect(result.failedTaskIds).toEqual([]);
  });

  it("records a failed tasks.update as failed, adds the id to failedTaskIds, and skips all post-commit work", async () => {
    let postCommitRan = false;
    const result = await runBulkRescheduleBatch([makeEntry("task-1")], {
      commitTask: async () => {
        throw new Error("tasks.update failed");
      },
      runPostCommitWrites: async () => {
        postCommitRan = true;
      },
    });

    expect(postCommitRan).toBe(false);
    expect(result.updatedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(result.failedTaskIds).toEqual(["task-1"]);
    expect(result.auditWarningCount).toBe(0);
  });

  it("treats a commit that returns no row as a failure", async () => {
    const result = await runBulkRescheduleBatch([makeEntry("task-2")], {
      commitTask: async () => null,
      runPostCommitWrites: async () => {},
    });

    expect(result.updatedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(result.failedTaskIds).toEqual(["task-2"]);
    expect(result.auditWarningCount).toBe(0);
  });

  it("processes every entry and never exceeds BULK_RESCHEDULE_CHUNK_SIZE concurrent commits", async () => {
    const concurrency = { current: 0, max: 0 };
    const entries = Array.from({ length: 13 }, (_, i) => makeEntry("task-" + i));
    const result = await runBulkRescheduleBatch(
      entries,
      {
        commitTask: async (entry) => {
          concurrency.current += 1;
          concurrency.max = Math.max(concurrency.max, concurrency.current);
          await new Promise((resolve) => setTimeout(resolve, 5));
          concurrency.current -= 1;
          return { id: entry.task.id };
        },
        runPostCommitWrites: async () => {},
      },
      BULK_RESCHEDULE_CHUNK_SIZE,
    );

    expect(result.updatedCount).toBe(13);
    expect(result.failedCount).toBe(0);
    expect(result.failedTaskIds).toEqual([]);
    expect(result.auditWarningCount).toBe(0);
    expect(concurrency.max).toBeLessThanOrEqual(BULK_RESCHEDULE_CHUNK_SIZE);
    expect(concurrency.max).toBeGreaterThan(1);
  });

  it("honors a smaller explicit chunk size", async () => {
    const concurrency = { current: 0, max: 0 };
    const entries = Array.from({ length: 7 }, (_, i) => makeEntry("task-" + i));
    const result = await runBulkRescheduleBatch(
      entries,
      {
        commitTask: async (entry) => {
          concurrency.current += 1;
          concurrency.max = Math.max(concurrency.max, concurrency.current);
          await new Promise((resolve) => setTimeout(resolve, 3));
          concurrency.current -= 1;
          return { id: entry.task.id };
        },
        runPostCommitWrites: async () => {},
      },
      2,
    );

    expect(result.updatedCount).toBe(7);
    expect(result.failedCount).toBe(0);
    expect(concurrency.max).toBeLessThanOrEqual(2);
  });

  it("keeps later chunks running after a mid-batch failure and still caps concurrency", async () => {
    const concurrency = { current: 0, max: 0 };
    const entries = Array.from({ length: 12 }, (_, i) => makeEntry("task-" + i));
    const result = await runBulkRescheduleBatch(
      entries,
      {
        commitTask: async (entry) => {
          concurrency.current += 1;
          concurrency.max = Math.max(concurrency.max, concurrency.current);
          await new Promise((resolve) => setTimeout(resolve, 2));
          concurrency.current -= 1;
          if (entry.task.id === "task-5") throw new Error("tasks.update failed");
          return { id: entry.task.id };
        },
        runPostCommitWrites: async () => {},
      },
      BULK_RESCHEDULE_CHUNK_SIZE,
    );

    expect(result.updatedCount).toBe(11);
    expect(result.failedCount).toBe(1);
    expect(result.failedTaskIds).toEqual(["task-5"]);
    expect(concurrency.max).toBeLessThanOrEqual(BULK_RESCHEDULE_CHUNK_SIZE);
  });
});

/* -------------------------------------------------------------------------- */
/* PR #164: source-level regression locks                                      */
/* -------------------------------------------------------------------------- */

describe("source-level bulk reschedule UX locks (PR #164)", () => {
  const testFileDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(testFileDir, "..", "..");
  const readRepoFile = (relativePath: string) =>
    fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

  it("EnhancedTaskTable never passes bare partition predicates to .filter", () => {
    const table = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");

    expect(table).not.toContain(".filter(isActiveBoardTask)");
    expect(table).not.toContain(".filter(isLostLeadTask)");
    expect(table).toContain("isActiveBoardTask(task, now)");
    expect(table).toContain("isLostLeadTask(task, now)");
    expect(table).toContain("isRecycleBinTask(task)");
  });

  it("EnhancedTaskTable disables the confirm and cancel buttons while submitting and guards dialog close", () => {
    const table = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");

    expect(table).toContain("const [bulkActionSubmitting, setBulkActionSubmitting] = useState(false);");
    expect(table).toContain("if (bulkActionSubmitting) return;");
    expect(table).toContain("disabled={bulkActionSubmitting}");
    expect(table).toMatch(/disabled=\{\s*bulkActionSubmitting \|\|/);
    expect(table).toContain("setBulkActionSubmitting(true);");
    expect(table).toContain("setBulkActionSubmitting(false);");
  });

  it("EnhancedTaskTable clears selectedTasks on boardMode change and narrows to failedTaskIds on partial failure", () => {
    const table = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");

    expect(table).toMatch(
      /useEffect\(\(\) => \{\s*setSelectedTasks\(\[\]\);\s*\}, \[boardMode\]\);/,
    );
    expect(table).toContain("setSelectedTasks(result.failedTaskIds)");
    expect(table).toContain("result.auditWarningCount > 0");
  });

  it("useTasks bulkRescheduleTasks uses the canonical customer matcher and the staff audit log", () => {
    const useTasks = readRepoFile("src/hooks/useTasks.ts");
    const bulkStart = useTasks.indexOf("const bulkRescheduleTasks = async (");
    const bulkEnd = useTasks.indexOf("const completeRecurringTask");
    expect(bulkStart).toBeGreaterThan(-1);
    expect(bulkEnd).toBeGreaterThan(bulkStart);
    const bulkBlock = useTasks.slice(bulkStart, bulkEnd);

    expect(bulkBlock).toContain("runBulkRescheduleBatch");
    expect(bulkBlock).toContain('isEntityTypeMatch(task.related_entity_type, "customer")');
    expect(bulkBlock).not.toContain('=== "customer"');
    expect(bulkBlock).toMatch(/logToStaffActivity\(\s*"task_rescheduled"/);
    expect(bulkBlock).toContain('throw new Error("A bulk reschedule is already in progress.")');
    expect(bulkBlock).toContain("missedRealtimeDuringBatchRef");
    expect(bulkBlock).toContain("scheduled_time: plan.newDueTime");
    expect(bulkBlock).toContain("refreshLeadsByIds");
    expect(bulkBlock).not.toContain("syncLeadFollowUpDates");
    expect(bulkBlock).not.toContain("syncCustomerFollowUpDates");
  });
});
