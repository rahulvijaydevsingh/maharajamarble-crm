import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendLeadMaterialInterests,
  buildCrossOwnerAttachmentPath,
  fillLeadSitePlusCodeIfEmpty,
  logCrossOwnerLeadActivity,
  manageLeadCollaborators,
  notifyTaskReassignmentBatch,
  requestLeadCollaboration,
  respondLeadCollaborationRequest,
} from "@/lib/leadCollaboration";

afterEach(() => { vi.restoreAllMocks(); });

const leadId = "50e43bde-9e0a-4520-84b2-a047198b6f38";
const userId = "c8ed3218-85f8-449c-8640-aad611da8bd1";
const makeClient = (data: unknown, error: { message: string; code?: string } | null = null) => ({
  rpc: vi.fn().mockResolvedValue({ data, error }),
});

describe("buildCrossOwnerAttachmentPath", () => {
  it("builds a scoped attachment path for valid UUIDs and a safe filename", () => {
    expect(buildCrossOwnerAttachmentPath(leadId, userId, "site-photo.jpg"))
      .toBe(`lead/${leadId}/cross-owner/${userId}/site-photo.jpg`);
  });

  it.each([
    ["invalid lead UUID", "bad-id", userId, "photo.jpg"],
    ["invalid user UUID", leadId, "bad-id", "photo.jpg"],
    ["parent traversal", leadId, userId, "../photo.jpg"],
    ["forward slash", leadId, userId, "folder/photo.jpg"],
    ["backslash", leadId, userId, "folder\\photo.jpg"],
  ])("rejects %s", (_label, invalidLeadId, invalidUserId, fileName) => {
    expect(() => buildCrossOwnerAttachmentPath(invalidLeadId, invalidUserId, fileName)).toThrow();
  });
});

describe("appendLeadMaterialInterests", () => {
  it("sends materials to the RPC and parses the updated response", async () => {
    const materials = ["Marble", "Granite"];
    const client = makeClient({ updated: true, material_interests: materials });

    await expect(appendLeadMaterialInterests(leadId, materials, client as never))
      .resolves.toEqual({ updated: true, materialInterests: materials });
    expect(client.rpc).toHaveBeenCalledWith("append_lead_material_interests", {
      p_lead_id: leadId,
      p_materials: materials,
    });
  });
});

describe("fillLeadSitePlusCodeIfEmpty", () => {
  it("returns updated=false for a valid RPC response that made no change", async () => {
    const client = makeClient({ updated: false });

    await expect(fillLeadSitePlusCodeIfEmpty(leadId, "8FVC9G8F+5W", client as never))
      .resolves.toEqual({ updated: false });
  });

  it("rejects when the RPC reports an error", async () => {
    const client = makeClient(null, { message: "RPC unavailable" });

    await expect(fillLeadSitePlusCodeIfEmpty(leadId, "8FVC9G8F+5W", client as never))
      .rejects.toThrow("RPC unavailable");
  });
});

describe("logCrossOwnerLeadActivity", () => {
  it("sends the activity payload and parses the RPC response", async () => {
    const client = makeClient({ activity_id: "activity-1", attachment_count: 2, plus_code_updated: true, request_id: "request-1", request_status: "pending" });
    await expect(logCrossOwnerLeadActivity({ leadId, activityType: "site_visit", title: "Site visit", attachments: [] }, client as never))
      .resolves.toEqual({ activityId: "activity-1", attachmentCount: 2, plusCodeUpdated: true, requestId: "request-1", requestStatus: "pending" });
    expect(client.rpc).toHaveBeenCalledWith("log_cross_owner_lead_activity", expect.objectContaining({ p_lead_id: leadId, p_title: "Site visit" }));
  });

  it("forwards the optional activity timestamp to the RPC", async () => {
    const activityTimestamp = "2026-12-19T02:30:00.000Z";
    const client = makeClient({ activity_id: "activity-1" });

    await logCrossOwnerLeadActivity({
      leadId,
      activityType: "site_visit",
      title: "Site visit",
      activityTimestamp,
    }, client as never);

    expect(client.rpc).toHaveBeenCalledWith("log_cross_owner_lead_activity", expect.objectContaining({
      p_activity_timestamp: activityTimestamp,
    }));
  });
});

describe("manageLeadCollaborators", () => {
  it("returns counts and skipped lead IDs from the RPC", async () => {
    const client = makeClient({ affected_leads: ["lead-a", "lead-b"], added_count: 3, removed_count: 0, skipped_lead_ids: ["lead-skip"] });
    await expect(manageLeadCollaborators([leadId], [userId], "add", "collaborator", client as never))
      .resolves.toEqual({ affectedLeads: 2, affectedLeadIds: ["lead-a", "lead-b"], addedCount: 3, removedCount: 0, skippedLeadIds: ["lead-skip"] });
  });

  it("derives alreadyPending from created=false when the legacy flag is absent", async () => {
    const client = makeClient({ request_id: "request-1", status: "pending", created: false });
    await expect(requestLeadCollaboration(leadId, "Please assist", client as never))
      .resolves.toEqual({ requestId: "request-1", status: "pending", alreadyPending: true });
  });

  it("prefers an explicit already_pending boolean over created", async () => {
    const client = makeClient({ request_id: "request-1", status: "pending", already_pending: false, created: false });
    await expect(requestLeadCollaboration(leadId, null, client as never))
      .resolves.toEqual({ requestId: "request-1", status: "pending", alreadyPending: false });
  });

  it("parses response lead and requester IDs and defaults missing IDs to empty strings", async () => {
    const client = makeClient({ request_id: "request-1", lead_id: leadId, requester_user_id: userId, status: "approved" });
    await expect(respondLeadCollaborationRequest("request-1", "approved", client as never))
      .resolves.toEqual({ requestId: "request-1", leadId, requesterUserId: userId, status: "approved" });
    const legacyClient = makeClient({ status: "denied" });
    await expect(respondLeadCollaborationRequest("request-2", "denied", legacyClient as never))
      .resolves.toEqual({ requestId: "request-2", leadId: "", requesterUserId: "", status: "denied" });
  });
});

describe("notifyTaskReassignmentBatch", () => {
  it("skips empty IDs and Unassigned names", async () => {
    const emptyIdsClient = makeClient({ notified: true });
    await expect(notifyTaskReassignmentBatch([], "Mandeep Singh", emptyIdsClient as never))
      .resolves.toEqual({ notified: false });
    expect(emptyIdsClient.rpc).not.toHaveBeenCalled();

    const unassignedClient = makeClient({ notified: true });
    await expect(notifyTaskReassignmentBatch(["task-1"], "Unassigned", unassignedClient as never))
      .resolves.toEqual({ notified: false });
    expect(unassignedClient.rpc).not.toHaveBeenCalled();
  });

  it("skips the internal unassigned sentinel", async () => {
    const client = makeClient({ notified: true });
    await expect(notifyTaskReassignmentBatch(["task-1"], "__unassigned__", client as never))
      .resolves.toEqual({ notified: false });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("swallows RPC errors", async () => {
    const client = makeClient(null, { message: "RPC unavailable" });
    await expect(notifyTaskReassignmentBatch(["task-1"], "Mandeep Singh", client as never))
      .resolves.toEqual({ notified: false });
  });
});
