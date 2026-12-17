import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCrossOwnerAttachmentPath,
  logCrossOwnerLeadActivity,
  manageLeadCollaborators,
  notifyTaskReassignmentBatch,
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

describe("logCrossOwnerLeadActivity", () => {
  it("sends the activity payload and parses the RPC response", async () => {
    const client = makeClient({ activity_id: "activity-1", attachment_count: 2, plus_code_updated: true, request_id: "request-1", request_status: "pending" });
    await expect(logCrossOwnerLeadActivity({ leadId, activityType: "site_visit", title: "Site visit", attachments: [] }, client as never))
      .resolves.toEqual({ activityId: "activity-1", attachmentCount: 2, plusCodeUpdated: true, requestId: "request-1", requestStatus: "pending" });
    expect(client.rpc).toHaveBeenCalledWith("log_cross_owner_lead_activity", expect.objectContaining({ p_lead_id: leadId, p_title: "Site visit" }));
  });
});

describe("manageLeadCollaborators", () => {
  it("returns counts and skipped lead IDs from the RPC", async () => {
    const client = makeClient({ affected_leads: 2, added_count: 3, removed_count: 0, skipped_lead_ids: ["lead-skip"] });
    await expect(manageLeadCollaborators([leadId], [userId], "add", "collaborator", client as never))
      .resolves.toEqual({ affectedLeads: 2, addedCount: 3, removedCount: 0, skippedLeadIds: ["lead-skip"] });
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
