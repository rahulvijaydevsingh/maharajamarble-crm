import { MANUAL_ACTIVITY_TYPES } from "@/constants/activityLogConstants";
import { resolveCanonicalActivityActorName } from "@/lib/activityAttribution";
import { isRejectedAttachment, normalizeCanonicalMimeType, prepareAttachmentFile } from "@/lib/attachmentPreparation";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

export const MANUAL_ACTIVITY_MAX_FILES = 10;
export const MANUAL_ACTIVITY_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MANUAL_ACTIVITY_MIN_DESCRIPTION_LENGTH = 10;
export const MANUAL_ACTIVITY_ALLOWED_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
] as const;
export const MOBILE_QUICK_NOTE_CHIPS = [
  "Met on site",
  "Shared material samples",
  "Took site measurements",
  "Requested quotation",
  "Client will confirm soon",
  "Site visit completed",
] as const;

export type ManualActivityEntityType = "lead" | "customer" | "professional";

export interface ValidateManualActivityInput {
  activityType: string;
  description?: string | null;
  activityTimestamp?: string | Date | null;
  attachments?: readonly Pick<File, "name" | "type" | "size">[];
  allowShortDescription?: boolean;
  nowMs?: number;
  metadata?: Record<string, unknown> | null;
  allowUnverifiedSiteVisit?: boolean;
}

/**
 * The message shown when a site visit is filed without a live GPS audit.
 */
export const SITE_VISIT_REQUIRES_AUDIT_MESSAGE =
  "Site visits on mobile must be logged using Log Visit with live GPS and photo proof.";

/**
 * True when the payload carries a real, audited site visit.
 *
 * A verified visit is tagged `visit_source: 'mobile_log_visit'` and carries a
 * `location_audit` object with a non-empty Plus Code and a real boolean
 * `audit_flagged`. Anything else — a desktop manual entry, a legacy row, a
 * hand-written payload — is NOT a verified visit.
 *
 * The IST watermark is deliberately NOT required here: on some Android
 * WebViews `canvas.toBlob` fails, and the visit must still be submittable —
 * it just carries `watermark_applied: false` and never earns the badge (see
 * `hasVerifiedSiteVisitBadge`).
 */
export function hasVerifiedSiteVisitAudit(
  metadata: Record<string, unknown> | null | undefined,
  attachments?: readonly Pick<File, "name" | "type" | "size">[],
): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  if (metadata.visit_source !== "mobile_log_visit") return false;
  const audit = metadata.location_audit;
  if (!audit || typeof audit !== "object" || Array.isArray(audit)) return false;
  const record = audit as Record<string, unknown>;
  const plusCode = record.plus_code;
  if (typeof plusCode !== "string" || plusCode.trim().length === 0) return false;
  if (typeof record.audit_flagged !== "boolean") return false;
  return hasImageAttachment(attachments);
}

/**
 * True only for a visit that earns the "Verified on site" badge.
 *
 * Strictly narrower than `hasVerifiedSiteVisitAudit`: on top of a real
 * audited mobile visit it requires the IST watermark to have been burned
 * into the photo (`watermark_applied === true`) AND a real image
 * attachment. A row whose watermark failed (`watermark_applied: false`,
 * allowed to submit on some Android WebViews) is a valid visit but must
 * never be presented as verified.
 */
export function hasVerifiedSiteVisitBadge(
  metadata: Record<string, unknown> | null | undefined,
  attachments?: readonly Pick<File, "name" | "type" | "size">[],
): boolean {
  if (!hasVerifiedSiteVisitAudit(metadata, attachments)) return false;
  if (metadata?.watermark_applied !== true) return false;
  const audit = metadata?.location_audit as Record<string, unknown> | undefined;
  return Boolean(audit) && audit?.audit_flagged === false;
}

function hasImageAttachment(
  attachments?: readonly Pick<File, "name" | "type" | "size">[],
): boolean {
  return Array.isArray(attachments) && attachments.some((file) =>
    Boolean(file) &&
    typeof file.type === "string" &&
    file.type.toLowerCase().startsWith("image/") &&
    Number.isFinite(file.size) &&
    file.size > 0
  );
}

export interface SubmitManualActivityParams {
  entityType: ManualActivityEntityType;
  entityId: string;
  entityName: string;
  activityType: string;
  description: string;
  activityTimestamp?: string;
  attachments?: File[];
  metadata?: Record<string, unknown>;
  userId: string | null;
  userEmail: string | null;
  profileFullName: string | null;
  skipPreparation?: boolean;
  allowShortDescription?: boolean;
  /**
   * Desktop-only escape hatch for a site visit without a live GPS audit.
   *
   * It is never set on mobile: a mobile site visit has to go through the
   * audited Log Visit sheet. When it is used the row is tagged
   * `visit_source: 'desktop_manual'` so the timeline can tell an audited
   * visit from an unverified one.
   */
  allowUnverifiedSiteVisit?: boolean;
}

export function validateManualActivityInput(input: ValidateManualActivityInput): { valid: boolean; message?: string } {
  if (!input.activityType || !input.activityType.trim()) return { valid: false, message: "Please select an activity type." };
  if (
    input.activityType === "site_visit" &&
    input.allowUnverifiedSiteVisit !== true &&
    !hasVerifiedSiteVisitAudit(input.metadata, input.attachments)
  ) {
    return { valid: false, message: SITE_VISIT_REQUIRES_AUDIT_MESSAGE };
  }
  if (!input.allowShortDescription && (input.description || "").trim().length < MANUAL_ACTIVITY_MIN_DESCRIPTION_LENGTH) {
    return { valid: false, message: "Description must be at least " + MANUAL_ACTIVITY_MIN_DESCRIPTION_LENGTH + " characters." };
  }
  if ((input.attachments || []).length > MANUAL_ACTIVITY_MAX_FILES) {
    return { valid: false, message: "Maximum " + MANUAL_ACTIVITY_MAX_FILES + " files allowed." };
  }
  const timestamp = input.activityTimestamp instanceof Date
    ? input.activityTimestamp.getTime()
    : input.activityTimestamp ? new Date(input.activityTimestamp).getTime() : Date.now();
  if (!Number.isFinite(timestamp)) return { valid: false, message: "Activity date/time is invalid." };
  if (timestamp > (input.nowMs === undefined ? Date.now() : input.nowMs) + 2 * 60 * 1000) {
    return { valid: false, message: "Activity date/time cannot be more than two minutes in the future." };
  }
  for (const file of input.attachments || []) {
    if (!file || !Number.isFinite(file.size) || file.size <= 0) return { valid: false, message: "Empty files cannot be attached." };
    if (file.size > MANUAL_ACTIVITY_MAX_FILE_BYTES) return { valid: false, message: file.name + " exceeds the 5 MB attachment limit." };
  }
  return { valid: true };
}

export function buildManualActivityEntityColumns(entityType: ManualActivityEntityType, entityId: string): Record<string, string | null> {
  if (entityType === "lead") return { lead_id: entityId, customer_id: null, related_entity_type: null, related_entity_id: null };
  if (entityType === "customer") return { lead_id: null, customer_id: entityId, related_entity_type: null, related_entity_id: null };
  return { lead_id: null, customer_id: null, related_entity_type: "professional", related_entity_id: entityId };
}

function safeFileName(name: string): string {
  return name.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 120) || "file";
}

async function hasPdfHeader(file: File): Promise<boolean> {
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) return true;
  const bytes = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return bytes.length === 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

async function prepareManualFiles(files: File[], skipPreparation: boolean): Promise<Array<{ file: File; mime: string }>> {
  const prepared: Array<{ file: File; mime: string }> = [];
  for (const file of files) {
    if (skipPreparation) {
      const mime = normalizeCanonicalMimeType(file.type, file.name);
      if (!(MANUAL_ACTIVITY_ALLOWED_MIMES as readonly string[]).includes(mime)) throw new Error(file.name + ": unsupported attachment type.");
      if (file.size <= 0 || file.size > MANUAL_ACTIVITY_MAX_FILE_BYTES) throw new Error(file.name + ": attachment must be between 1 byte and 5 MB.");
      if (!(await hasPdfHeader(file))) throw new Error(file.name + ": PDF signature check failed.");
      prepared.push({ file, mime });
      continue;
    }
    const result = await prepareAttachmentFile(file, {
      allowedMimes: [...MANUAL_ACTIVITY_ALLOWED_MIMES],
      maxBytes: MANUAL_ACTIVITY_MAX_FILE_BYTES,
      compressionPreset: "standard",
      verifyPdfMagicBytes: true,
    });
    if (isRejectedAttachment(result)) throw new Error(file.name + ": " + result.message);
    prepared.push({ file: result.file, mime: result.canonicalMime });
  }
  return prepared;
}

export async function submitManualActivity(params: SubmitManualActivityParams) {
  const validation = validateManualActivityInput({
    activityType: params.activityType,
    description: params.description,
    activityTimestamp: params.activityTimestamp,
    attachments: params.attachments,
    allowShortDescription: params.allowShortDescription,
    metadata: params.metadata,
    allowUnverifiedSiteVisit: params.allowUnverifiedSiteVisit,
  });
  if (!validation.valid) throw new Error(validation.message || "Activity details are invalid.");
  if (!params.entityId) throw new Error("Choose a related record before saving the activity.");
  if (!params.userId) throw new Error("A signed-in staff account is required to record an activity.");

  const userName = await resolveCanonicalActivityActorName({
    userId: params.userId,
    userEmail: params.userEmail,
    profileFullName: params.profileFullName,
  });
  if (!userName || userName === "System" || userName === "Staff" || userName === "Unknown") {
    throw new Error("Your staff profile needs a valid full name before this activity can be saved.");
  }

  const activityId = crypto.randomUUID();
  const activityLabel = MANUAL_ACTIVITY_TYPES.find((type) => type.value === params.activityType)?.label || params.activityType;
  const entityColumns = buildManualActivityEntityColumns(params.entityType, params.entityId);
  const uploadedFiles: Array<{ id: string; file_path: string; file_name: string; mime_type: string | null; file_size: number }> = [];
  const uploadedPaths: string[] = [];

  try {
    const preparedFiles = await prepareManualFiles(params.attachments || [], params.skipPreparation === true);
    for (const item of preparedFiles) {
      const filePath = params.entityType + "/" + params.entityId + "/" + crypto.randomUUID() + "-" + safeFileName(item.file.name);
      const uploaded = await supabase.storage.from("crm-attachments").upload(filePath, item.file, {
        contentType: item.mime,
        upsert: false,
      });
      if (uploaded.error) throw uploaded.error;
      uploadedPaths.push(filePath);

      const attachmentResult = await supabase
        .from("entity_attachments")
        .insert({
          entity_type: params.entityType,
          entity_id: params.entityId,
          file_name: item.file.name,
          file_path: filePath,
          mime_type: item.mime,
          file_size: item.file.size,
          source_type: "activity",
          source_id: activityId,
          source_label: "Via activity: " + activityLabel,
          uploaded_by: userName,
          storage_missing: false,
        })
        .select("id, file_path, file_name, mime_type, file_size")
        .single();
      if (attachmentResult.error || !attachmentResult.data) throw attachmentResult.error || new Error("Attachment metadata could not be saved.");
      uploadedFiles.push(attachmentResult.data as typeof uploadedFiles[number]);
    }

    const activity = {
      id: activityId,
      ...entityColumns,
      activity_type: params.activityType,
      activity_category: "manual",
      title: activityLabel,
      description: params.description.trim(),
      activity_timestamp: params.activityTimestamp || new Date().toISOString(),
      is_manual: true,
      is_editable: false,
      user_id: params.userId,
      user_name: userName,
      attachments: uploadedFiles,
      metadata: {
        ...(params.metadata || {}),
        ...(params.activityType === "site_visit" && params.allowUnverifiedSiteVisit === true
          ? { visit_source: "desktop_manual" }
          : {}),
        entity_name: params.entityName,
      } as Json,
    };
    const activityResult = await supabase.from("activity_log").insert(activity).select("*").single();
    if (activityResult.error || !activityResult.data) throw activityResult.error || new Error("Activity log entry could not be saved.");

    try {
      await logToStaffActivity(
        params.activityType === "site_visit" ? "log_site_visit" : "log_activity",
        params.userEmail || "",
        params.userId,
        activityLabel + ": " + params.description.trim(),
        params.entityType,
        params.entityId,
        { activity_id: activityId, activity_type: params.activityType, entity_name: params.entityName },
      );
    } catch (mirrorError) {
      console.warn("[manual activity] Staff activity mirror failed.", mirrorError);
    }
    return activityResult.data;
  } catch (error) {
    const cleanup: Promise<unknown>[] = [];
    if (uploadedPaths.length) cleanup.push(supabase.storage.from("crm-attachments").remove(uploadedPaths));
    cleanup.push(Promise.resolve(
      supabase.from("entity_attachments").delete().eq("source_id", activityId).eq("source_type", "activity"),
    ));
    await Promise.allSettled(cleanup);
    throw error;
  }
}
