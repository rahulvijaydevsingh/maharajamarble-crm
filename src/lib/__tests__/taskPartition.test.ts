import { describe, expect, it } from "vitest";
import {
  isActiveBoardTask,
  isCountableActiveTask,
  isLeadOwnedTask,
  isLostLeadTask,
  isLostLeadRevisitTask,
  isOrphanLeadTask,
  isRecycleBinTask,
  isRevisitTaskType,
  partitionDesktopTasks,
  type PartitionableTask,
} from "@/lib/taskPartition";
import { isTaskActiveAndNotOrphan, isTaskVisibleInHistory } from "@/mobile/lib/tasks";

interface TestTask extends PartitionableTask {
  id: string;
  title: string;
  type: string;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
}
const makeTask = (overrides: Partial<TestTask> = {}): TestTask => ({
  id: "task-default",
  title: "Sample task",
  type: "Follow-up Call",
  status: "Pending",
  lead_id: "lead-123",
  lead: { status: "in-progress" },
  is_deleted: false,
  ...overrides,
});
const expectBucket = (task: TestTask, bucket: "active" | "lost" | "recycle") => {
  expect(isActiveBoardTask(task)).toBe(bucket === "active");
  expect(isLostLeadTask(task)).toBe(bucket === "lost");
  expect(isRecycleBinTask(task)).toBe(bucket === "recycle");
};

describe("Desktop task partitioning", () => {
  it("keeps Narinder's completed Follow-up Call in Active", () => {
    expectBucket(makeTask({
      id: "dfd99849-3992-4609-899b-ee2f02efcf88",
      title: "Follow-up: Narinder singh",
      type: "Follow-up Call",
      status: "Completed",
      lead_id: "50e43bde-9e0a-4520-84b2-a047198b6f38",
      lead: { status: "in-progress" },
      related_entity_type: "professional",
      related_entity_id: "c8ed3218-85f8-449c-8640-aad611da8bd1",
    }), "active");
  });
  it("keeps Narinder's pending Re-visit required professional task in Active", () => {
    expectBucket(makeTask({
      id: "ba8d6164-88bf-4be7-bff8-2a0e722b4686",
      title: "Follow-up: Follow-up: Narinder singh",
      type: "Re-visit required",
      status: "Pending",
      lead_id: null,
      lead: null,
      related_entity_type: "professional",
      related_entity_id: "c8ed3218-85f8-449c-8640-aad611da8bd1",
    }), "active");
  });
  it.each(["Pending", "Completed"])("keeps Customer task (%s) in Active", (status) => {
    expectBucket(makeTask({
      id: `customer-${status}`, status, lead_id: null, lead: null,
      related_entity_type: "customer", related_entity_id: "customer-123",
    }), "active");
  });
  it("keeps a legacy customers-plural task in Active", () => {
    expectBucket(makeTask({
      id: "legacy-customers-task", lead_id: null, lead: null,
      related_entity_type: "customers", related_entity_id: "customer-legacy",
    }), "active");
  });
  it("identifies a true orphan only when lead_id is populated and lead is missing", () => {
    const task = makeTask({ lead_id: "lead-123", lead: null });
    expect(isOrphanLeadTask(task)).toBe(true);
    expectBucket(task, "recycle");
  });
  it("does not classify a null lead_id as orphaned", () => {
    const task = makeTask({ lead_id: null, lead: undefined });
    expect(isOrphanLeadTask(task)).toBe(false);
    expectBucket(task, "active");
  });
  it("puts soft-deleted tasks in Recycle Bin even when lead_id is null", () => {
    expectBucket(makeTask({ lead_id: null, lead: null, is_deleted: true }), "recycle");
  });
  it("puts Cancelled tasks in Recycle Bin with null or resolved lead", () => {
    expectBucket(makeTask({ lead_id: null, lead: null, status: "Cancelled" }), "recycle");
    expectBucket(makeTask({ status: "Cancelled" }), "recycle");
  });
  it("puts tasks with deleted parent leads in Recycle Bin", () => {
    expectBucket(makeTask({ lead: { status: "deleted" } }), "recycle");
  });
  it.each(["lost", "pending_lost"])("keeps %s lead tasks exclusively in Lost Lead Tasks", (status) => {
    expectBucket(makeTask({ lead: { status } }), "lost");
  });
  it("gives Recycle Bin precedence over a lost lead when soft-deleted", () => {
    expectBucket(makeTask({ lead: { status: "lost" }, is_deleted: true }), "recycle");
  });
  it("gives Recycle Bin precedence over a lost lead when Cancelled", () => {
    expectBucket(makeTask({ lead: { status: "pending_lost" }, status: "Cancelled" }), "recycle");
  });
  it("partitions a mixed fixture exhaustively with no duplicate IDs", () => {
    const tasks = [
      makeTask({ id: "narinder-completed", status: "Completed" }),
      makeTask({ id: "narinder-revisit", lead_id: null, lead: null, type: "Re-visit required", related_entity_type: "professional" }),
      makeTask({ id: "customer-pending", lead_id: null, lead: null, related_entity_type: "customer" }),
      makeTask({ id: "customer-completed", lead_id: null, lead: null, related_entity_type: "customer", status: "Completed" }),
      makeTask({ id: "legacy-customers", lead_id: null, lead: null, related_entity_type: "customers" }),
      makeTask({ id: "orphan", lead: null }),
      makeTask({ id: "soft-deleted", lead_id: null, lead: null, is_deleted: true }),
      makeTask({ id: "cancelled-null", lead_id: null, lead: null, status: "Cancelled" }),
      makeTask({ id: "cancelled-linked", status: "Cancelled" }),
      makeTask({ id: "deleted-parent", lead: { status: "deleted" } }),
      makeTask({ id: "lost", lead: { status: "lost" } }),
      makeTask({ id: "pending-lost", lead: { status: "pending_lost" } }),
      makeTask({ id: "lost-deleted", lead: { status: "lost" }, is_deleted: true }),
      makeTask({ id: "pending-lost-cancelled", lead: { status: "pending_lost" }, status: "Cancelled" }),
    ];
    const partition = partitionDesktopTasks(tasks);
    const rows = [...partition.active, ...partition.lostLead, ...partition.recycleBin];
    const ids = rows.map((task) => task.id);
    expect(partition.active.map((task) => task.id)).toEqual([
      "narinder-completed", "narinder-revisit", "customer-pending", "customer-completed", "legacy-customers",
    ]);
    expect(partition.lostLead.map((task) => task.id)).toEqual(["lost", "pending-lost"]);
    expect(partition.recycleBin.map((task) => task.id)).toEqual([
      "orphan", "soft-deleted", "cancelled-null", "cancelled-linked", "deleted-parent", "lost-deleted", "pending-lost-cancelled",
    ]);
    expect(partition.active.length + partition.lostLead.length + partition.recycleBin.length).toBe(tasks.length);
    expect(new Set(ids).size).toBe(tasks.length);
  });
});

/* -------------------------------------------------------------------------- */
/* Merged from src/lib/taskPartition.test.ts (duplicate file removed in        */
/* favor of this canonical __tests__ location).                                */
/* -------------------------------------------------------------------------- */

const probeNow = new Date("2026-12-04T12:00:00+05:30");

interface LeadProbeTask {
  id: string;
  title?: string;
  type: string;
  status: string;
  completed_at: string | null;
  due_date: string | null;
  due_time: string | null;
  is_deleted: boolean;
  suspended_at?: string | null;
  lead_id: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  lead: { status: string | null; deleted_at: string | null } | null;
}

function makeLeadProbeTask(overrides: Partial<LeadProbeTask> = {}): LeadProbeTask {
  return {
    id: "task-1",
    type: "Follow-up Call",
    status: "Pending",
    completed_at: null,
    due_date: "2026-12-05",
    due_time: "10:00",
    is_deleted: false,
    lead_id: "lead-1",
    related_entity_type: "lead",
    related_entity_id: "lead-1",
    lead: { status: "lost", deleted_at: null },
    ...overrides,
  };
}

describe("shared Lead/Professional/Customer task partition", () => {
  it("excludes Completed and Suspended from active work while preserving history", () => {
    for (const status of ["Completed", "Suspended"]) {
      const task = makeLeadProbeTask({
        related_entity_type: "professional",
        status,
        completed_at: status === "Completed" ? "2026-12-04T08:00:00.000Z" : null,
      });
      expect(isCountableActiveTask(task, probeNow)).toBe(false);
      expect(isTaskActiveAndNotOrphan(task as unknown as Parameters<typeof isTaskActiveAndNotOrphan>[0])).toBe(false);
      expect(isTaskVisibleInHistory(task as unknown as Parameters<typeof isTaskVisibleInHistory>[0])).toBe(true);
    }
  });

  it("keeps a Taliwan-style Professional revisit linked to a lost lead active and countable", () => {
    const task = makeLeadProbeTask({
      title: "Taliwan",
      type: "Re-visit required",
      related_entity_type: "professional",
      related_entity_id: "professional-1",
    });

    expect(isLeadOwnedTask(task)).toBe(false);
    expect(isLostLeadTask(task, probeNow)).toBe(false);
    expect(isActiveBoardTask(task, probeNow)).toBe(true);
    expect(isCountableActiveTask(task, probeNow)).toBe(true);
  });

  it("keeps a Manish Kapoor-style Professional task with lost lead lineage active and countable", () => {
    const task = makeLeadProbeTask({
      title: "Manish Kapoor",
      type: "Site Visit",
      due_date: "2026-12-20",
      related_entity_type: "professional",
      related_entity_id: "professional-2",
    });

    expect(isLeadOwnedTask(task)).toBe(false);
    expect(isLostLeadTask(task, probeNow)).toBe(false);
    expect(isActiveBoardTask(task, probeNow)).toBe(true);
    expect(isCountableActiveTask(task, probeNow)).toBe(true);
  });

  it("keeps an open Re-visit required task on a lost Lead in Active Tasks and counts", () => {
    const task = makeLeadProbeTask({
      related_entity_type: "lead",
      type: "Re-visit required",
      status: "Pending",
    });

    expect(isLeadOwnedTask(task)).toBe(true);
    expect(isLostLeadTask(task, probeNow)).toBe(false);
    expect(isActiveBoardTask(task, probeNow)).toBe(true);
    expect(isCountableActiveTask(task, probeNow)).toBe(true);
  });

  it("keeps completed revisit tasks for pure lost Leads in Lost Lead Tasks", () => {
    const task = makeLeadProbeTask({
      related_entity_type: "lead",
      type: "Re-visit required",
      status: "Completed",
      completed_at: "2026-12-04T08:00:00.000Z",
    });

    expect(isLostLeadTask(task, probeNow)).toBe(true);
    expect(isActiveBoardTask(task, probeNow)).toBe(false);
    expect(isCountableActiveTask(task, probeNow)).toBe(false);
  });

  it("keeps non-revisit open tasks for pure lost Leads in Lost Lead Tasks", () => {
    const task = makeLeadProbeTask({
      related_entity_type: "lead",
      type: "Follow-up Call",
      status: "Pending",
    });

    expect(isLostLeadTask(task, probeNow)).toBe(true);
    expect(isActiveBoardTask(task, probeNow)).toBe(false);
    expect(isCountableActiveTask(task, probeNow)).toBe(false);
  });

  it("does not recycle Professional tasks when their historical Lead is deleted or RLS-masked", () => {
    const deletedLead = makeLeadProbeTask({
      related_entity_type: "professional",
      lead: { status: "deleted", deleted_at: "2026-11-01T00:00:00.000Z" },
    });
    const maskedLead = makeLeadProbeTask({
      related_entity_type: "professional",
      lead: null,
    });

    expect(isLeadOwnedTask(deletedLead)).toBe(false);
    expect(isOrphanLeadTask(deletedLead)).toBe(false);
    expect(isRecycleBinTask(deletedLead)).toBe(false);
    expect(isActiveBoardTask(deletedLead, probeNow)).toBe(true);
    expect(isCountableActiveTask(deletedLead, probeNow)).toBe(true);

    expect(isLeadOwnedTask(maskedLead)).toBe(false);
    expect(isOrphanLeadTask(maskedLead)).toBe(false);
    expect(isRecycleBinTask(maskedLead)).toBe(false);
    expect(isActiveBoardTask(maskedLead, probeNow)).toBe(true);
  });

  it("recognizes a missing Lead join as an orphan only for a Lead-owned task", () => {
    const leadTask = makeLeadProbeTask({ related_entity_type: "lead", lead: null });
    const professionalTask = makeLeadProbeTask({ related_entity_type: "professional", lead: null });

    expect(isOrphanLeadTask(leadTask)).toBe(true);
    expect(isRecycleBinTask(leadTask)).toBe(true);
    expect(isOrphanLeadTask(professionalTask)).toBe(false);
    expect(isRecycleBinTask(professionalTask)).toBe(false);
  });

  it("excludes Lead-owned tasks whose joined Lead is soft-deleted from active counts", () => {
    const task = makeLeadProbeTask({
      related_entity_type: "lead",
      lead: { status: "active", deleted_at: "2026-11-01T00:00:00.000Z" },
    });

    expect(isCountableActiveTask(task, probeNow)).toBe(false);
  });

  it("normalizes revisit type spelling and casing", () => {
    expect(isRevisitTaskType("Re-visit required")).toBe(true);
    expect(isRevisitTaskType("Revisit required")).toBe(true);
    expect(isRevisitTaskType(" RE_VISIT ")).toBe(true);
    expect(isRevisitTaskType("Follow-up Call")).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* PR #164 regression locks                                                    */
/* -------------------------------------------------------------------------- */

describe("PR #164 partition regression locks", () => {
  it("isLeadOwnedTask trusts a present lead object without lead_id or related_entity_type, and never claims Professional tasks with a historical lead", () => {
    expect(isLeadOwnedTask({ lead: { status: "lost" } })).toBe(true);
    expect(isLeadOwnedTask({ lead_id: null, lead: { status: "lost" } })).toBe(true);
    expect(isLeadOwnedTask({ lead_id: "lead-1", lead: null })).toBe(true);

    expect(
      isLeadOwnedTask({
        related_entity_type: "professional",
        lead_id: "lead-1",
        lead: { status: "lost" },
      }),
    ).toBe(false);
    expect(
      isLeadOwnedTask({
        related_entity_type: "customer",
        lead: { status: "lost" },
      }),
    ).toBe(false);
  });

  it("isRecycleBinTask recycles a Lead-owned task whose lead carries deleted_at even when status is new", () => {
    const task = makeLeadProbeTask({
      related_entity_type: "lead",
      lead: { status: "new", deleted_at: "2026-11-01T00:00:00.000Z" },
    });

    expect(isRecycleBinTask(task)).toBe(true);
  });

  it.each<{ label: string; overrides: Partial<LeadProbeTask> }>([
    { label: "status Suspended", overrides: { type: "Re-visit required", status: "Suspended" } },
    { label: "suspended_at set", overrides: { type: "Re-visit required", suspended_at: "2026-12-01T00:00:00.000Z" } },
  ])("keeps a suspended Re-visit required task on a lost lead ($label) in Lost Lead Tasks and out of active counts", ({ overrides }) => {
    const task = makeLeadProbeTask({ ...overrides });

    expect(isLostLeadTask(task, probeNow)).toBe(true);
    expect(isActiveBoardTask(task, probeNow)).toBe(false);
    expect(isCountableActiveTask(task, probeNow)).toBe(false);
  });

  it("callback-style filters over an open lost-lead revisit run without throwing", () => {
    const openLostLeadRevisit = makeLeadProbeTask({
      related_entity_type: "lead",
      type: "Re-visit required",
      status: "Pending",
    });

    expect(() => [openLostLeadRevisit].filter((t) => isActiveBoardTask(t, probeNow))).not.toThrow();
    expect(() => [openLostLeadRevisit].filter((t) => isLostLeadTask(t, probeNow))).not.toThrow();
    expect([openLostLeadRevisit].filter((t) => isActiveBoardTask(t, probeNow))).toHaveLength(1);
    expect([openLostLeadRevisit].filter((t) => isLostLeadTask(t, probeNow))).toHaveLength(0);
  });

  describe("mobile isTaskActiveAndNotOrphan parity", () => {
    const makeCrmProbeTask = (
      overrides: Partial<{
        id: string;
        title: string;
        task_type: string;
        due_at: string;
        status: string;
        is_recurring: boolean;
        reminder_enabled: boolean;
        lead_id: string | null;
        customer_id: string | null;
        professional_id: string | null;
        related_entity_type: string | null;
        related_entity_id: string | null;
        lead: { id: string; full_name: string; phone: string; status?: string | null } | null;
        assigned_to: string;
        created_by: string;
        updated_by: string;
        created_at: string;
        updated_at: string;
      }> = {},
    ) => ({
      id: "mobile-task-1",
      title: "Mobile follow-up",
      task_type: "Follow-up Call",
      due_at: "2026-12-05T10:00:00.000Z",
      status: "Pending",
      is_recurring: false,
      reminder_enabled: false,
      lead_id: "lead-9",
      customer_id: null,
      professional_id: null,
      related_entity_type: "lead",
      related_entity_id: "lead-9",
      lead: { id: "lead-9", full_name: "Lead Nine", phone: "", status: "in-progress" },
      assigned_to: "Mandeep Singh",
      created_by: "System",
      updated_by: "System",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      ...overrides,
    });

    it("retains Professional and Customer tasks whose historical lead is RLS-masked", () => {
      const professionalMasked = makeCrmProbeTask({
        related_entity_type: "professional",
        professional_id: "professional-1",
        lead: null,
      });
      const customerMasked = makeCrmProbeTask({
        related_entity_type: "customer",
        customer_id: "customer-1",
        lead: null,
      });

      expect(isTaskActiveAndNotOrphan(professionalMasked)).toBe(true);
      expect(isTaskActiveAndNotOrphan(customerMasked)).toBe(true);
    });

    it("retains Professional and Customer tasks whose historical lead is deleted", () => {
      const professionalDeletedLead = makeCrmProbeTask({
        related_entity_type: "professional",
        professional_id: "professional-1",
        lead: { id: "lead-9", full_name: "Lead Nine", phone: "", status: "deleted" },
      });
      const customerDeletedLead = makeCrmProbeTask({
        related_entity_type: "customer",
        customer_id: "customer-1",
        lead: { id: "lead-9", full_name: "Lead Nine", phone: "", status: "deleted" },
      });

      expect(isTaskActiveAndNotOrphan(professionalDeletedLead)).toBe(true);
      expect(isTaskActiveAndNotOrphan(customerDeletedLead)).toBe(true);
    });

    it("still excludes orphaned and deleted-lead Lead-owned tasks", () => {
      const leadTaskOrphaned = makeCrmProbeTask({ lead: null });
      const leadTaskDeletedLead = makeCrmProbeTask({
        lead: { id: "lead-9", full_name: "Lead Nine", phone: "", status: "deleted" },
      });

      expect(isTaskActiveAndNotOrphan(leadTaskOrphaned)).toBe(false);
      expect(isTaskActiveAndNotOrphan(leadTaskDeletedLead)).toBe(false);
    });
  });
});


describe("terminal orphan and lost-lead revisit regressions", () => {
  it("recycles an open missing-lead task but not a completed missing-lead task", () => {
    const openOrphan = makeLeadProbeTask({ status: "Pending", lead: null });
    const completedOrphan = makeLeadProbeTask({ status: "Completed", completed_at: "2026-12-04T08:00:00.000Z", lead: null });
    expect(isOrphanLeadTask(openOrphan, probeNow)).toBe(true);
    expect(isOrphanLeadTask(completedOrphan, probeNow)).toBe(false);
  });

  it("recognizes only open, unsuspended lost Lead revisit tasks", () => {
    const openLostRevisit = makeLeadProbeTask({ type: "Re-visit required", status: "Pending" });
    expect(isLostLeadRevisitTask(openLostRevisit, probeNow)).toBe(true);
    const openPendingLostRevisit = makeLeadProbeTask({
      type: "Re-visit required",
      status: "Pending",
      lead: { status: "pending_lost", deleted_at: null },
    });
    expect(isLostLeadRevisitTask(openPendingLostRevisit, probeNow)).toBe(true);
    expect(isLostLeadRevisitTask(makeLeadProbeTask({ type: "Re-visit required", status: "Completed", completed_at: "2026-12-04T08:00:00.000Z" }), probeNow)).toBe(false);
    expect(isLostLeadRevisitTask(makeLeadProbeTask({ type: "Re-visit required", status: "Pending", suspended_at: "2026-12-03T00:00:00Z" }), probeNow)).toBe(false);
    expect(isLostLeadRevisitTask(makeLeadProbeTask({ type: "Re-visit required", status: "Pending", lead: { status: "in-progress", deleted_at: null } }), probeNow)).toBe(false);
    expect(isLostLeadRevisitTask(makeLeadProbeTask({ type: "Follow-up Call", status: "Pending" }), probeNow)).toBe(false);
  });

  it("keeps mobile orphan classification in parity for completed null-lead tasks", () => {
    const completedOrphan = {
      lead_id: "lead-1",
      lead: null,
      related_entity_type: "lead",
      status: "Completed",
      is_deleted: false,
    } as Parameters<typeof isTaskActiveAndNotOrphan>[0];
    const openOrphan = { ...completedOrphan, status: "Pending" };
    expect(isTaskActiveAndNotOrphan(completedOrphan)).toBe(false);
    expect(isTaskVisibleInHistory(completedOrphan)).toBe(true);
    expect(isTaskActiveAndNotOrphan(openOrphan)).toBe(false);
  });
});
