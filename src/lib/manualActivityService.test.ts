import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storageFrom: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  attachmentInsert: vi.fn(),
  attachmentSingle: vi.fn(),
  activityInsert: vi.fn(),
  activitySingle: vi.fn(),
  deleteEqId: vi.fn(),
  deleteEqType: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: mocks.storageFrom },
    from: mocks.from,
  },
}));
vi.mock("@/lib/activityAttribution", () => ({
  resolveCanonicalActivityActorName: vi.fn(async () => "Meera"),
}));
vi.mock("@/lib/attachmentPreparation", () => ({
  isRejectedAttachment: (result: any) => result && result.ok === false,
  normalizeCanonicalMimeType: (mime: string) => mime,
  prepareAttachmentFile: vi.fn(async (file: File) => ({ ok: true, file, canonicalMime: file.type })),
}));
vi.mock("@/lib/staffActivityLogger", () => ({
  logToStaffActivity: vi.fn(),
}));

import {
  SITE_VISIT_REQUIRES_AUDIT_MESSAGE,
  buildManualActivityEntityColumns,
  hasVerifiedSiteVisitAudit,
  hasVerifiedSiteVisitBadge,
  submitManualActivity,
  validateManualActivityInput,
} from "@/lib/manualActivityService";
import { logToStaffActivity } from "@/lib/staffActivityLogger";

describe("manual activity service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValue("fixed-uuid") });
    mocks.storageFrom.mockReturnValue({ upload: mocks.upload, remove: mocks.remove });
    mocks.upload.mockResolvedValue({ error: null });
    mocks.remove.mockResolvedValue({ error: null });
    mocks.attachmentSingle.mockResolvedValue({
      data: { id: "attachment-1", file_path: "lead/L1/file.jpg", file_name: "photo.jpg", mime_type: "image/jpeg", file_size: 20 },
      error: null,
    });
    mocks.activitySingle.mockResolvedValue({ data: { id: "activity-1" }, error: null });
    mocks.deleteEqType.mockResolvedValue({ error: null });
    mocks.deleteEqId.mockReturnValue({ eq: mocks.deleteEqType });
    mocks.from.mockImplementation((table: string) => {
      if (table === "entity_attachments") {
        return {
          insert: mocks.attachmentInsert,
          delete: vi.fn(() => ({ eq: mocks.deleteEqId })),
        };
      }
      return { insert: mocks.activityInsert };
    });
    mocks.attachmentInsert.mockReturnValue({ select: vi.fn(() => ({ single: mocks.attachmentSingle })) });
    mocks.activityInsert.mockReturnValue({ select: vi.fn(() => ({ single: mocks.activitySingle })) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("validates activity type, description, future time, file count and size", () => {
    expect(validateManualActivityInput({ activityType: "", description: "long enough" }).valid).toBe(false);
    expect(validateManualActivityInput({ activityType: "meeting", description: "short" }).valid).toBe(false);
    expect(validateManualActivityInput({ activityType: "meeting", description: "long enough", activityTimestamp: new Date(10 * 60_000).toISOString(), nowMs: 0 }).valid).toBe(false);
    expect(validateManualActivityInput({ activityType: "meeting", description: "long enough", attachments: Array.from({ length: 11 }, () => ({ name: "a", type: "image/jpeg", size: 10 })) }).valid).toBe(false);
    expect(validateManualActivityInput({ activityType: "meeting", description: "long enough", attachments: [{ name: "a", type: "image/jpeg", size: 6 * 1024 * 1024 }] }).valid).toBe(false);
    // A site visit without a live GPS audit is no longer accepted.
    expect(validateManualActivityInput({ activityType: "site_visit", description: "x", allowShortDescription: true }).valid).toBe(false);
  });

  it("maps lead, customer and professional records to the correct activity columns", () => {
    expect(buildManualActivityEntityColumns("lead", "L1")).toEqual({ lead_id: "L1", customer_id: null, related_entity_type: null, related_entity_id: null });
    expect(buildManualActivityEntityColumns("customer", "C1")).toEqual({ lead_id: null, customer_id: "C1", related_entity_type: null, related_entity_id: null });
    expect(buildManualActivityEntityColumns("professional", "P1")).toEqual({ lead_id: null, customer_id: null, related_entity_type: "professional", related_entity_id: "P1" });
  });

  it("rolls back uploaded objects and attachment rows when activity insert fails", async () => {
    const file = new File(["photo"], "photo.jpg", { type: "image/jpeg" });
    mocks.activitySingle.mockResolvedValue({ data: null, error: new Error("activity insert failed") });
    await expect(submitManualActivity({
      entityType: "lead", entityId: "L1", entityName: "Lead One", activityType: "meeting",
      description: "Discussed kitchen counters", attachments: [file], userId: "user-1",
      userEmail: "meera@example.com", profileFullName: "Meera",
    })).rejects.toThrow("activity insert failed");
    expect(mocks.remove).toHaveBeenCalled();
    expect(mocks.deleteEqType).toHaveBeenCalledWith("source_type", "activity");
    expect(logToStaffActivity).not.toHaveBeenCalled();
  });

  it("refuses a site visit that carries no live GPS audit", () => {
    const auditedMetadata = {
      visit_source: "mobile_log_visit",
      watermark_applied: true,
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: false },
    };
    const photoProof = [{ name: "visit.jpg", type: "image/jpeg", size: 20 }];
    const refused = validateManualActivityInput({
      activityType: "site_visit",
      description: "Visited the site and met the owner",
      allowShortDescription: true,
    });
    expect(refused.valid).toBe(false);
    expect(refused.message).toBe(SITE_VISIT_REQUIRES_AUDIT_MESSAGE);

    // A real audit passes the guard.
    expect(validateManualActivityInput({
      activityType: "site_visit",
      description: "Visited the site and met the owner",
      allowShortDescription: true,
      metadata: auditedMetadata,
      attachments: photoProof,
    }).valid).toBe(true);
    expect(validateManualActivityInput({
      activityType: "site_visit",
      description: "Visited the site and met the owner",
      allowShortDescription: true,
      metadata: auditedMetadata,
    }).valid).toBe(false);
    // A failed watermark no longer blocks submission: some Android WebViews
    // cannot run canvas.toBlob, so the visit goes through unbadged.
    expect(validateManualActivityInput({
      activityType: "site_visit",
      description: "Visited the site and met the owner",
      allowShortDescription: true,
      metadata: { ...auditedMetadata, watermark_applied: false },
      attachments: photoProof,
    }).valid).toBe(true);

    // The desktop escape hatch has to be explicit.
    expect(validateManualActivityInput({
      activityType: "site_visit",
      description: "Visited the site and met the owner",
      allowShortDescription: true,
      allowUnverifiedSiteVisit: true,
    }).valid).toBe(true);
  });

  it("never accepts a falsified location audit or missing photo proof", () => {
    expect(hasVerifiedSiteVisitAudit(null)).toBe(false);
    expect(hasVerifiedSiteVisitAudit({ visit_source: "desktop_manual" })).toBe(false);
    // A string "false" is not a boolean flag.
    expect(hasVerifiedSiteVisitAudit({
      visit_source: "mobile_log_visit",
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: "false" },
    })).toBe(false);
    // An empty Plus Code is no audit at all.
    expect(hasVerifiedSiteVisitAudit({
      visit_source: "mobile_log_visit",
      location_audit: { plus_code: "   ", audit_flagged: false },
    })).toBe(false);
    expect(hasVerifiedSiteVisitAudit({
      visit_source: "mobile_log_visit",
      watermark_applied: true,
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: false },
    }, [{ name: "proof.jpg", type: "image/jpeg", size: 10 }])).toBe(true);
    expect(hasVerifiedSiteVisitAudit({
      visit_source: "mobile_log_visit",
      watermark_applied: true,
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: false },
    }, [])).toBe(false);
    // A failed watermark is still a real audited visit.
    expect(hasVerifiedSiteVisitAudit({
      visit_source: "mobile_log_visit",
      watermark_applied: false,
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: false },
    }, [{ name: "proof.jpg", type: "image/jpeg", size: 10 }])).toBe(true);
  });

  it("grants the verified badge only to watermarked audited visits with photo proof", () => {
    const auditedMetadata = {
      visit_source: "mobile_log_visit",
      location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: false },
    };
    const photoProof = [{ name: "proof.jpg", type: "image/jpeg", size: 10 }];

    // Watermarked audit with a real image earns the badge.
    expect(hasVerifiedSiteVisitBadge(
      { ...auditedMetadata, watermark_applied: true },
      photoProof,
    )).toBe(true);
    // A flagged visit (e.g. EXIF mismatch, impossible travel, or stale GPS)
    // never earns the verified badge even when watermarked with photo proof.
    expect(hasVerifiedSiteVisitBadge(
      {
        visit_source: "mobile_log_visit",
        watermark_applied: true,
        location_audit: { plus_code: "7J9X+2R Churu", audit_flagged: true },
      },
      photoProof,
    )).toBe(false);
    // A failed watermark is a valid visit but never earns the badge.
    expect(hasVerifiedSiteVisitBadge(
      { ...auditedMetadata, watermark_applied: false },
      photoProof,
    )).toBe(false);
    // No attachments → no badge, even with the watermark flag.
    expect(hasVerifiedSiteVisitBadge(
      { ...auditedMetadata, watermark_applied: true },
      [],
    )).toBe(false);
    // Non-image attachments do not count as photo proof.
    expect(hasVerifiedSiteVisitBadge(
      { ...auditedMetadata, watermark_applied: true },
      [{ name: "notes.pdf", type: "application/pdf", size: 10 }],
    )).toBe(false);
    // Falsified or missing audits are refused outright.
    expect(hasVerifiedSiteVisitBadge(null, photoProof)).toBe(false);
    expect(hasVerifiedSiteVisitBadge(
      { visit_source: "desktop_manual", watermark_applied: true },
      photoProof,
    )).toBe(false);
  });

  it("mirrors successful activity inserts to staff_activity_log", async () => {
    const file = new File(["photo"], "photo.jpg", { type: "image/jpeg" });
    await expect(submitManualActivity({
      entityType: "lead", entityId: "L1", entityName: "Lead One", activityType: "meeting",
      description: "Discussed kitchen counters", attachments: [file], userId: "user-1",
      userEmail: "meera@example.com", profileFullName: "Meera",
    })).resolves.toMatchObject({ id: "activity-1" });
    expect(logToStaffActivity).toHaveBeenCalledWith("log_activity", "meera@example.com", "user-1", expect.any(String), "lead", "L1", expect.any(Object));
  });
});
