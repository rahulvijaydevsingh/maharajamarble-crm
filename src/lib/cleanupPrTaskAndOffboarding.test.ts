// @vitest-environment node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findExistingOpenTasksForEntity,
  validateFutureFollowUpDateTime,
} from "@/lib/followUpGuards";
import { isTaskSoftDeleted } from "@/lib/taskPartition";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const originalTimezone = process.env.TZ;

afterEach(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});

describe("surgical task cleanup and offboarding guards", () => {
  it("recognizes both soft-delete markers and leaves active tasks visible", () => {
    expect(isTaskSoftDeleted({ is_deleted: true })).toBe(true);
    expect(isTaskSoftDeleted({ deleted_at: "2026-12-26T00:00:00Z" })).toBe(true);
    expect(isTaskSoftDeleted({ is_deleted: false, deleted_at: null })).toBe(false);
    expect(isTaskSoftDeleted(null)).toBe(false);
  });

  it("filters soft-deleted tasks at the base of all entity task lists, including reminders", () => {
    const lead = source("src/components/leads/detail-tabs/LeadTasksTab.tsx");
    const customer = source("src/components/customers/detail-tabs/CustomerTasksTab.tsx");
    const professional = source("src/components/professionals/ProfessionalDetailView.tsx");
    expect(lead).toContain("!isTaskSoftDeleted(task)");
    expect(customer).toContain("!isTaskSoftDeleted(t)");
    expect(professional).toContain("!isTaskSoftDeleted(t)");
  });

  it("validates strict IST future times identically in UTC and Asia/Kolkata", () => {
    const now = new Date("2026-12-26T05:32:46.000Z"); // 11:02:46 IST
    for (const timezone of ["Asia/Kolkata", "UTC"]) {
      process.env.TZ = timezone;
      expect(validateFutureFollowUpDateTime("2026-12-25", "10:00", now)).toMatchObject({
        valid: false, reason: "in_past",
      });
      expect(validateFutureFollowUpDateTime("2026-12-26", "00:00", now)).toMatchObject({
        valid: false, reason: "in_past",
      });
      expect(validateFutureFollowUpDateTime("2026-12-26", "", now)).toMatchObject({
        valid: false, reason: "missing_time",
      });
      expect(validateFutureFollowUpDateTime("2026-12-26", "25:00", now)).toMatchObject({
        valid: false, reason: "invalid_time",
      });
      expect(validateFutureFollowUpDateTime("2026-02-31", "14:00", now)).toMatchObject({
        valid: false, reason: "invalid_date",
      });
      expect(validateFutureFollowUpDateTime("2026-12-26", "12:00", now)).toEqual({ valid: true });
      expect(validateFutureFollowUpDateTime("2026-12-27", "10:00", now)).toEqual({ valid: true });
    }
  });

  it("rejects missing dates and malformed clock strings", () => {
    const now = new Date("2026-12-26T05:32:46.000Z");
    expect(validateFutureFollowUpDateTime("", "10:00", now)).toMatchObject({
      valid: false, reason: "missing_date",
    });
    expect(validateFutureFollowUpDateTime("2026-12-26", "9:00", now)).toMatchObject({
      valid: false, reason: "invalid_time",
    });
    expect(validateFutureFollowUpDateTime("2026-12-26", "10:60", now)).toMatchObject({
      valid: false, reason: "invalid_time",
    });
  });

  it("finds open entity tasks, supports plural legacy leads, excludes terminal/deleted rows, and sorts by due date/time", () => {
    const tasks = [
      { id: "late", related_entity_type: "lead", related_entity_id: "lead-1", status: "Pending", due_date: "2026-12-30", due_time: "10:00" },
      { id: "early", related_entity_type: "leads", related_entity_id: "lead-1", status: "Pending", due_date: "2026-12-29", due_time: "09:00" },
      { id: "legacy", lead_id: "lead-1", status: "Pending", due_date: "2026-12-29", due_time: "10:00" },
      { id: "moved", lead_id: "lead-1", related_entity_type: "professional", related_entity_id: "prof-1", status: "Pending", due_date: "2026-12-29" },
      { id: "deleted-flag", related_entity_type: "lead", related_entity_id: "lead-1", status: "Pending", is_deleted: true, due_date: "2026-12-27" },
      { id: "deleted-at", related_entity_type: "lead", related_entity_id: "lead-1", status: "Pending", deleted_at: "2026-12-26", due_date: "2026-12-27" },
      { id: "completed-at", related_entity_type: "lead", related_entity_id: "lead-1", status: "Pending", completed_at: "2026-12-26", due_date: "2026-12-27" },
      { id: "completed", related_entity_type: "lead", related_entity_id: "lead-1", status: "Completed", due_date: "2026-12-27" },
      { id: "cancelled", related_entity_type: "lead", related_entity_id: "lead-1", status: "Cancelled", due_date: "2026-12-27" },
      { id: "suspended", related_entity_type: "lead", related_entity_id: "lead-1", status: "Suspended", due_date: "2026-12-27" },
      { id: "other-entity", related_entity_type: "customer", related_entity_id: "lead-1", status: "Pending", due_date: "2026-12-27" },
    ];
    const leads = findExistingOpenTasksForEntity(tasks, "lead", "lead-1");
    expect(leads.map((task) => task.id)).toEqual(["early", "legacy", "late"]);
    expect(findExistingOpenTasksForEntity([
      { id: "c1", related_entity_type: "customers", related_entity_id: "customer-1", status: "Pending", due_date: "2026-12-29" },
    ], "customer", "customer-1").map((task) => task.id)).toEqual(["c1"]);
    expect(findExistingOpenTasksForEntity([
      { id: "p1", related_entity_type: "professional", related_entity_id: "professional-1", status: "Pending", due_date: "2026-12-29" },
    ], "professional", "professional-1").map((task) => task.id)).toEqual(["p1"]);
  });

  it("preserves created_by, removes collaborator access, and permanently bans instead of deleting Auth", () => {
    const edge = source("supabase/functions/delete-staff-user/index.ts");
    expect(edge).not.toContain("creatorTables");
    expect(edge).not.toContain(".update({ created_by:");
    expect(edge).toContain('.from("lead_collaborators")');
    expect(edge).toContain('.eq("user_id", targetUserId)');
    expect(edge).toContain('.from("lead_collaboration_requests")');
    expect(edge).toContain('.eq("requester_user_id", targetUserId)');
    expect(edge).toContain('.eq("status", "pending")');
    expect(edge).toContain('status: "cancelled"');
    expect(edge).toContain('ban_duration: "876000h"');
    expect(edge).toContain("supabase.auth.admin.updateUserById");
    expect(edge).not.toContain("auth.admin.deleteUser");
    expect(edge).toContain("collaborators_removed: collaboratorsRemoved");
    expect(edge).toContain("created_by_preserved: true");
    expect(edge).toContain('if (targetUserId === requestingUser.id)');
    expect(edge).toContain('if (adminProfile?.is_active !== true)');
    expect(edge).toContain('if (reassignProfile.is_active !== true)');
    expect(edge).toContain("Another active staff member shares this full name");
  });

  it("counts collaborator memberships fail-closed and describes offboarding accurately", () => {
    const panel = source("src/components/settings/StaffManagementPanel.tsx");
    expect(panel).toContain('.from("lead_collaborators")');
    expect(panel).toContain("if (collaboratorCountError) throw collaboratorCountError;");
    expect(panel).toContain("Collaborator memberships");
    expect(panel).toContain("Historical created_by attribution, activity history, and attendance records will be preserved.");
  });
});
