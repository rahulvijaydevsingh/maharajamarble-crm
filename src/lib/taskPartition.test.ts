import { describe, expect, it } from "vitest";
import {
  isActiveBoardTask,
  isCountableActiveTask,
  isLeadOwnedTask,
  isLostLeadTask,
  isOrphanLeadTask,
  isRecycleBinTask,
  isRevisitTaskType,
} from "@/lib/taskPartition";

const now = new Date("2026-12-04T12:00:00+05:30");

interface TestTask {
  id: string;
  title?: string;
  type: string;
  status: string;
  completed_at: string | null;
  due_date: string | null;
  due_time: string | null;
  is_deleted: boolean;
  lead_id: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  lead: { status: string | null; deleted_at: string | null } | null;
}

function makeTask(overrides: Partial<TestTask> = {}): TestTask {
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
  it("keeps a Taliwan-style Professional revisit linked to a lost lead active and countable", () => {
    const task = makeTask({
      title: "Taliwan",
      type: "Re-visit required",
      related_entity_type: "professional",
      related_entity_id: "professional-1",
    });

    expect(isLeadOwnedTask(task)).toBe(false);
    expect(isLostLeadTask(task, now)).toBe(false);
    expect(isActiveBoardTask(task, now)).toBe(true);
    expect(isCountableActiveTask(task, now)).toBe(true);
  });

  it("keeps a Manish Kapoor-style Professional task with lost lead lineage active and countable", () => {
    const task = makeTask({
      title: "Manish Kapoor",
      type: "Site Visit",
      due_date: "2026-12-20",
      related_entity_type: "professional",
      related_entity_id: "professional-2",
    });

    expect(isLeadOwnedTask(task)).toBe(false);
    expect(isLostLeadTask(task, now)).toBe(false);
    expect(isActiveBoardTask(task, now)).toBe(true);
    expect(isCountableActiveTask(task, now)).toBe(true);
  });

  it("keeps an open Re-visit required task on a lost Lead in Active Tasks and counts", () => {
    const task = makeTask({
      related_entity_type: "lead",
      type: "Re-visit required",
      status: "Pending",
    });

    expect(isLeadOwnedTask(task)).toBe(true);
    expect(isLostLeadTask(task, now)).toBe(false);
    expect(isActiveBoardTask(task, now)).toBe(true);
    expect(isCountableActiveTask(task, now)).toBe(true);
  });

  it("keeps completed revisit tasks for pure lost Leads in Lost Lead Tasks", () => {
    const task = makeTask({
      related_entity_type: "lead",
      type: "Re-visit required",
      status: "Completed",
      completed_at: "2026-12-04T08:00:00.000Z",
    });

    expect(isLostLeadTask(task, now)).toBe(true);
    expect(isActiveBoardTask(task, now)).toBe(false);
    expect(isCountableActiveTask(task, now)).toBe(false);
  });

  it("keeps non-revisit open tasks for pure lost Leads in Lost Lead Tasks", () => {
    const task = makeTask({
      related_entity_type: "lead",
      type: "Follow-up Call",
      status: "Pending",
    });

    expect(isLostLeadTask(task, now)).toBe(true);
    expect(isActiveBoardTask(task, now)).toBe(false);
    expect(isCountableActiveTask(task, now)).toBe(false);
  });

  it("does not recycle Professional tasks when their historical Lead is deleted or RLS-masked", () => {
    const deletedLead = makeTask({
      related_entity_type: "professional",
      lead: { status: "deleted", deleted_at: "2026-11-01T00:00:00.000Z" },
    });
    const maskedLead = makeTask({
      related_entity_type: "professional",
      lead: null,
    });

    expect(isLeadOwnedTask(deletedLead)).toBe(false);
    expect(isOrphanLeadTask(deletedLead)).toBe(false);
    expect(isRecycleBinTask(deletedLead)).toBe(false);
    expect(isActiveBoardTask(deletedLead, now)).toBe(true);
    expect(isCountableActiveTask(deletedLead, now)).toBe(true);

    expect(isLeadOwnedTask(maskedLead)).toBe(false);
    expect(isOrphanLeadTask(maskedLead)).toBe(false);
    expect(isRecycleBinTask(maskedLead)).toBe(false);
    expect(isActiveBoardTask(maskedLead, now)).toBe(true);
  });

  it("recognizes a missing Lead join as an orphan only for a Lead-owned task", () => {
    const leadTask = makeTask({ related_entity_type: "lead", lead: null });
    const professionalTask = makeTask({ related_entity_type: "professional", lead: null });

    expect(isOrphanLeadTask(leadTask)).toBe(true);
    expect(isRecycleBinTask(leadTask)).toBe(true);
    expect(isOrphanLeadTask(professionalTask)).toBe(false);
    expect(isRecycleBinTask(professionalTask)).toBe(false);
  });

  it("excludes Lead-owned tasks whose joined Lead is soft-deleted from active counts", () => {
    const task = makeTask({
      related_entity_type: "lead",
      lead: { status: "active", deleted_at: "2026-11-01T00:00:00.000Z" },
    });

    expect(isCountableActiveTask(task, now)).toBe(false);
  });

  it("normalizes revisit type spelling and casing", () => {
    expect(isRevisitTaskType("Re-visit required")).toBe(true);
    expect(isRevisitTaskType("Revisit required")).toBe(true);
    expect(isRevisitTaskType(" RE_VISIT ")).toBe(true);
    expect(isRevisitTaskType("Follow-up Call")).toBe(false);
  });
});
