import { describe, it, expect, vi, beforeEach } from "vitest";

const rpcMock = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => rpcMock(...args) },
}));

import {
  shareCrmEntities,
  computeShareAccessConfig,
  parseCrmShareMessageMetadata,
  isCollaboratorExpired,
  formatCollaboratorExpiryIst,
  canActorGrantShareAccess,
} from "./crmShare";

const NOW = new Date("2026-12-30T06:30:00.000Z"); // 12:00 PM IST

beforeEach(() => {
  rpcMock.mockReset();
});

describe("computeShareAccessConfig", () => {
  it("returns notify_only without granting access", () => {
    expect(computeShareAccessConfig("notify_only", null, null, NOW)).toEqual({
      preset: "notify_only",
      grantAccess: false,
      expiresAt: null,
    });
  });

  it("computes 24h, 3d and 7d expiries from now", () => {
    expect(computeShareAccessConfig("24h", null, null, NOW).expiresAt).toBe("2026-12-31T06:30:00.000Z");
    expect(computeShareAccessConfig("3d", null, null, NOW).expiresAt).toBe("2027-01-02T06:30:00.000Z");
    expect(computeShareAccessConfig("7d", null, null, NOW).expiresAt).toBe("2027-01-06T06:30:00.000Z");
  });

  it("parses custom IST date+time with explicit +05:30", () => {
    const config = computeShareAccessConfig("custom", "2026-12-31", "14:00", NOW);
    expect(config.grantAccess).toBe(true);
    expect(config.expiresAt).toBe("2026-12-31T08:30:00.000Z");
  });

  it("rejects past, invalid calendar dates and bad times", () => {
    expect(() => computeShareAccessConfig("custom", "2026-12-30", "11:00", NOW)).toThrow(/future/i);
    expect(() => computeShareAccessConfig("custom", "2026-02-30", "12:00", NOW)).toThrow(/valid expiry date/i);
    expect(() => computeShareAccessConfig("custom", "2026-12-31", "25:00", NOW)).toThrow(/valid expiry time/i);
  });

  it("supports permanent grants", () => {
    expect(computeShareAccessConfig("permanent", null, null, NOW)).toEqual({
      preset: "permanent",
      grantAccess: true,
      expiresAt: null,
    });
  });
});

describe("isCollaboratorExpired / formatCollaboratorExpiryIst", () => {
  it("treats null/undefined as permanent and past dates as expired", () => {
    expect(isCollaboratorExpired(null, NOW)).toBe(false);
    expect(isCollaboratorExpired(undefined, NOW)).toBe(false);
    expect(isCollaboratorExpired("2026-12-30T06:30:00.000Z", NOW)).toBe(true);
    expect(isCollaboratorExpired("2026-12-30T06:31:00.000Z", NOW)).toBe(false);
  });

  it("formats IST expiry chips", () => {
    expect(formatCollaboratorExpiryIst("2026-12-31T08:30:00.000Z")).toBe(
      "Temp · expires 31 Dec, 2:00 PM IST",
    );
    expect(formatCollaboratorExpiryIst(null)).toBeNull();
    expect(formatCollaboratorExpiryIst("not-a-date")).toBeNull();
  });
});

describe("parseCrmShareMessageMetadata", () => {
  it("parses a valid payload", () => {
    const payload = parseCrmShareMessageMetadata({
      kind: "crm_share",
      entity_type: "lead",
      is_urgent: true,
      note: "Please call today",
      access_granted: true,
      expires_at: "2026-12-31T08:30:00.000Z",
      shared_by_name: "Riya Shah",
      items: [
        { entity_type: "lead", entity_id: "lead-1", label: "Aarav Mehta", access_granted: true, expires_at: "2026-12-31T08:30:00.000Z" },
      ],
    });
    expect(payload).not.toBeNull();
    expect(payload?.isUrgent).toBe(true);
    expect(payload?.items).toHaveLength(1);
    expect(payload?.items[0].label).toBe("Aarav Mehta");
  });

  it("returns null on legacy or malformed payloads without throwing", () => {
    expect(parseCrmShareMessageMetadata(null)).toBeNull();
    expect(parseCrmShareMessageMetadata("text")).toBeNull();
    expect(parseCrmShareMessageMetadata({ kind: "other" })).toBeNull();
    expect(parseCrmShareMessageMetadata({ kind: "crm_share", entity_type: "customer", items: [] })).toBeNull();
    expect(parseCrmShareMessageMetadata({ kind: "crm_share", entity_type: "lead", items: [{}] })).toBeNull();
  });
});

describe("canActorGrantShareAccess", () => {
  it("allows admin, super_admin and active manager", () => {
    expect(canActorGrantShareAccess({ actor: { role: "admin" }, entityType: "lead" })).toBe(true);
    expect(canActorGrantShareAccess({ actor: { role: "super_admin" }, entityType: "task" })).toBe(true);
    expect(canActorGrantShareAccess({ actor: { role: "manager", isActive: true }, entityType: "task" })).toBe(true);
  });

  it("allows lead owner for leads and lead-linked tasks", () => {
    expect(canActorGrantShareAccess({ actor: { role: "sales_user", isLeadOwner: true }, entityType: "lead" })).toBe(true);
    expect(canActorGrantShareAccess({ actor: { role: "sales_user", isLeadOwner: true }, entityType: "task", isLeadLinkedTask: true })).toBe(true);
  });

  it("restricts non-lead task access to assignee/creator", () => {
    expect(canActorGrantShareAccess({ actor: { role: "sales_user", isTaskAssignee: true }, entityType: "task", isLeadLinkedTask: false })).toBe(true);
    expect(canActorGrantShareAccess({ actor: { role: "sales_user", isTaskCreator: true }, entityType: "task", isLeadLinkedTask: false })).toBe(true);
    expect(canActorGrantShareAccess({ actor: { role: "sales_user" }, entityType: "task", isLeadLinkedTask: false })).toBe(false);
    expect(canActorGrantShareAccess({ actor: { role: "sales_user", isTaskAssignee: true }, entityType: "task", isLeadLinkedTask: true })).toBe(false);
  });

  it("denies sales_viewer and inactive accounts", () => {
    expect(canActorGrantShareAccess({ actor: { role: "sales_viewer" }, entityType: "lead" })).toBe(false);
    expect(canActorGrantShareAccess({ actor: { role: "manager", isActive: false }, entityType: "lead" })).toBe(false);
  });
});

describe("shareCrmEntities RPC contract", () => {
  it("validates inputs and calls the RPC once", async () => {
    await expect(shareCrmEntities({ entityType: "lead", entityIds: [], recipientUserIds: ["u1"], preset: "notify_only" })).rejects.toThrow(/at least one|1 and 50/i);
    await expect(shareCrmEntities({ entityType: "lead", entityIds: ["l1"], recipientUserIds: [], preset: "notify_only" })).rejects.toThrow(/recipient/i);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("maps the RPC payload into camelCase", async () => {
    rpcMock.mockResolvedValue({
      data: {
        success: true,
        entity_type: "task",
        shared_entity_count: 2,
        recipient_count: 1,
        skipped_recipient_count: 1,
        skipped_recipient_ids: ["u9"],
        access_grants_skipped: 0,
        entity_share_count: 2,
        message_count: 1,
        notification_count: 1,
      },
      error: null,
    });
    const result = await shareCrmEntities({
      entityType: "task",
      entityIds: ["t1", "t2"],
      recipientUserIds: ["u1"],
      note: "  hello ",
      isUrgent: true,
      preset: "custom",
      customDateIst: "2026-12-31",
      customTimeIst: "14:00",
      now: NOW,
    });
    expect(rpcMock).toHaveBeenCalledWith("share_crm_entities", {
      p_entity_type: "task",
      p_entity_ids: ["t1", "t2"],
      p_recipient_user_ids: ["u1"],
      p_note: "hello",
      p_is_urgent: true,
      p_grant_access: true,
      p_expires_at: "2026-12-31T08:30:00.000Z",
    });
    expect(result).toEqual({
      success: true,
      entityType: "task",
      sharedEntityCount: 2,
      recipientCount: 1,
      skippedRecipientCount: 1,
      skippedRecipientIds: ["u9"],
      accessGrantsSkipped: 0,
      entityShareCount: 2,
      messageCount: 1,
      notificationCount: 1,
    });
  });
});
