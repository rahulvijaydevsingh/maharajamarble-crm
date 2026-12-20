import { describe, expect, it } from "vitest";
import {
  AUTOMATION_ALLOWED_ROLE_TAGS,
  computeActivityCrossOwnerFields,
  isAutomationSelfAdd,
  pickHighestPrivilegeRole,
  resolveLeadAutomationRecipients,
} from "@/lib/automationCrossOwner";

describe("pickHighestPrivilegeRole", () => {
  it("orders super_admin above every other role", () => {
    expect(pickHighestPrivilegeRole(["sales_user", "admin", "super_admin", "manager"])).toBe("super_admin");
  });

  it("falls through the full privilege ladder", () => {
    expect(pickHighestPrivilegeRole(["field_agent", "manager"])).toBe("manager");
    expect(pickHighestPrivilegeRole(["sales_viewer", "field_agent"])).toBe("field_agent");
    expect(pickHighestPrivilegeRole(["sales_user"])).toBe("sales_user");
    expect(pickHighestPrivilegeRole(["sales_viewer"])).toBe("sales_viewer");
  });

  it("ignores unknown roles and empty input", () => {
    expect(pickHighestPrivilegeRole(["intern", "ghost"])).toBeNull();
    expect(pickHighestPrivilegeRole([])).toBeNull();
    expect(pickHighestPrivilegeRole(null)).toBeNull();
    expect(pickHighestPrivilegeRole(undefined)).toBeNull();
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(pickHighestPrivilegeRole(["  Super_Admin "])).toBe("super_admin");
  });
});

describe("computeActivityCrossOwnerFields", () => {
  const lead = { id: "lead-1", name: "Sharma Residence", assigned_to: "Vijay Kumar" };

  it("marks the actor as the owner when the profile id matches", () => {
    const fields = computeActivityCrossOwnerFields({
      record: { lead_id: "lead-1", entity_name: "" },
      lead,
      collaborators: [{ user_id: "u-collab" }],
      actor: { profileId: "u-owner", fullName: "Vijay Kumar", email: "vijay@x.in", roles: ["sales_user"] },
      ownerProfileId: "u-owner",
    });
    expect(fields.actor_is_lead_owner).toBe(true);
    expect(fields.actor_is_approved_collaborator).toBe(false);
    expect(fields.cross_owner_activity).toBe(false);
    expect(fields.lead_owner_name).toBe("Vijay Kumar");
    expect(fields.actor_role).toBe("sales_user");
    expect(fields.is_cross_owner_activity).toBe(false);
    expect(fields.lead_owner_role).toBeNull();
  });

  it("marks an approved collaborator and keeps entity_name from the lead", () => {
    const fields = computeActivityCrossOwnerFields({
      record: { lead_id: "lead-1", entity_name: "  " },
      lead,
      collaborators: [{ user_id: "u-collab" }],
      actor: { profileId: "u-collab", fullName: "Priya S.", email: null, roles: ["field_agent"] },
      ownerProfileId: "u-owner",
    });
    expect(fields.actor_is_approved_collaborator).toBe(true);
    expect(fields.cross_owner_activity).toBe(false);
    expect(fields.entity_name).toBe("Sharma Residence");
    expect(fields.is_cross_owner_activity).toBe(false);
  });

  it("flags a true cross-owner (blind drop) author", () => {
    const fields = computeActivityCrossOwnerFields({
      record: { lead_id: "lead-1", entity_name: "" },
      lead,
      collaborators: [],
      actor: { profileId: "u-stranger", fullName: "Other Staff", email: null, roles: ["sales_user"] },
      ownerProfileId: "u-owner",
    });
    expect(fields.cross_owner_activity).toBe(true);
    expect(fields.is_cross_owner_activity).toBe(true);
    expect(fields.actor_is_lead_owner).toBe(false);
    expect(fields.actor_is_approved_collaborator).toBe(false);
  });

  it("picks the highest privilege role from several assignments", () => {
    const fields = computeActivityCrossOwnerFields({
      record: { lead_id: "lead-1" },
      collaborators: [],
      actor: { profileId: "u-admin", fullName: null, email: null, roles: ["manager", "super_admin"] },
      ownerProfileId: "u-owner",
      leadOwnerRole: "manager",
      lead: { ...lead, status: "pending_lost" },
    });
    expect(fields.actor_role).toBe("super_admin");
    expect(fields.lead_owner_role).toBe("manager");
    expect(fields.lead_status).toBe("pending_lost");
  });

  it("does not mark an unresolved actor as cross-owner when a lead exists", () => {
    const fields = computeActivityCrossOwnerFields({
      record: { lead_id: "lead-1" },
      lead,
      collaborators: [],
      actor: null,
      ownerProfileId: null,
    });
    expect(fields.cross_owner_activity).toBe(false);
    expect(fields.actor_role).toBeNull();
    expect(fields.is_cross_owner_activity).toBe(false);
    expect(fields.lead_owner_role).toBeNull();
    expect(fields.lead_status).toBeNull();
  });
});

describe("resolveLeadAutomationRecipients", () => {
  it("resolves lead_owner and deduplicates collaborators", () => {
    const result = resolveLeadAutomationRecipients({
      recipients: ["lead_owner", "lead_collaborators"],
      lead: { id: "lead-1", assigned_to: "Vijay Kumar" },
      ownerProfileId: "u-owner",
      collaboratorIds: ["u-c1", "u-owner", "u-c2", "u-inactive", "u-c1"],
      inactiveCollaboratorIds: ["u-inactive"],
    });
    expect(result.profileIds).toEqual(["u-owner", "u-c1", "u-c2"]);
    expect(result.needsAdminFallback).toBe(false);
  });

  it("filters inactive owner and collaborator profiles, using active admin fallback", () => {
    const result = resolveLeadAutomationRecipients({
      recipients: ["lead_owner", "lead_collaborators"],
      lead: { id: "lead-1" },
      ownerProfileId: "u-inactive-owner",
      ownerProfileIsActive: false,
      collaboratorIds: ["u-active", "u-inactive"],
      inactiveCollaboratorIds: ["u-inactive"],
      adminProfileIds: ["u-admin"],
    });
    expect(result.profileIds).toEqual(["u-active", "u-admin"]);
    expect(result.needsAdminFallback).toBe(true);
  });

  it("falls back to active admins when the lead is unassigned", () => {
    const result = resolveLeadAutomationRecipients({
      recipients: ["lead_owner"],
      lead: { id: "lead-1", assigned_to: "Unassigned" },
      ownerProfileId: null,
      collaboratorIds: [],
      adminProfileIds: ["admin-1", "admin-2"],
    });
    expect(result.needsAdminFallback).toBe(true);
    expect(result.profileIds).toEqual(["admin-1", "admin-2"]);
  });

  it("returns no ids for non-lead recipient tokens", () => {
    const result = resolveLeadAutomationRecipients({
      recipients: ["all_admins", "trigger.assigned_to"],
      lead: null,
      ownerProfileId: "u-owner",
      collaboratorIds: ["u-c1"],
    });
    expect(result.profileIds).toEqual([]);
    expect(result.needsAdminFallback).toBe(false);
  });
});

describe("isAutomationSelfAdd", () => {
  it("skips when the actor already owns the lead by profile id", () => {
    expect(isAutomationSelfAdd({
      ownerId: "u-owner",
      actorProfileId: "u-owner",
      actorFullName: null,
      actorEmail: null,
      leadAssignedTo: "Vijay Kumar",
    })).toBe(true);
  });

  it("skips when the actor name matches the assigned owner", () => {
    expect(isAutomationSelfAdd({
      ownerId: null,
      actorProfileId: "u-any",
      actorFullName: " vijay kumar ",
      actorEmail: null,
      leadAssignedTo: "Vijay Kumar",
    })).toBe(true);
  });

  it("skips when the actor email matches the assigned owner", () => {
    expect(isAutomationSelfAdd({
      ownerId: "u-other",
      actorProfileId: "u-actor",
      actorFullName: "Different Name",
      actorEmail: "Owner@X.in",
      leadAssignedTo: "owner@x.in",
    })).toBe(true);
  });

  it("keeps a genuine cross-owner actor", () => {
    expect(isAutomationSelfAdd({
      ownerId: "u-owner",
      actorProfileId: "u-stranger",
      actorFullName: "Priya S.",
      actorEmail: "priya@x.in",
      leadAssignedTo: "Vijay Kumar",
    })).toBe(false);
  });
});

describe("AUTOMATION_ALLOWED_ROLE_TAGS", () => {
  it("stays aligned with the lead_collaborators CHECK constraint", () => {
    expect([...AUTOMATION_ALLOWED_ROLE_TAGS]).toEqual(["collaborator", "field_support", "showroom_assist"]);
  });
});
