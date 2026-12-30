import { supabase } from "@/integrations/supabase/client";

export type ShareEntityType = "lead" | "task";
export type ShareAccessPreset = "notify_only" | "24h" | "3d" | "7d" | "custom" | "permanent";

export interface ShareAccessConfig {
  preset: ShareAccessPreset;
  grantAccess: boolean;
  expiresAt: string | null;
}

export interface ShareCrmEntitiesInput {
  entityType: ShareEntityType;
  entityIds: string[];
  recipientUserIds: string[];
  note?: string | null;
  isUrgent?: boolean;
  preset: ShareAccessPreset;
  customDateIst?: string | null;
  customTimeIst?: string | null;
  now?: Date;
}

export interface ShareCrmEntitiesResult {
  success: boolean;
  entityType: ShareEntityType;
  sharedEntityCount: number;
  recipientCount: number;
  skippedRecipientCount: number;
  skippedRecipientIds: string[];
  accessGrantsSkipped: number;
  entityShareCount: number;
  messageCount: number;
  notificationCount: number;
}

export interface CrmShareCardItem {
  entityType: ShareEntityType;
  entityId: string;
  label: string;
  accessGranted: boolean;
  expiresAt: string | null;
}

export interface CrmShareCardPayload {
  kind: "crm_share";
  entityType: ShareEntityType;
  isUrgent: boolean;
  note: string | null;
  accessGranted: boolean;
  expiresAt: string | null;
  sharedByName: string;
  items: CrmShareCardItem[];
}

const IST_OFFSET = "+05:30";
const IST_TIME_ZONE = "Asia/Kolkata";
const MAX_SHARE_ENTITIES = 50;
const MAX_SHARE_RECIPIENTS = 25;
const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const TIME_PATTERN = /^([0-9]{2}):([0-9]{2})$/;

const HOUR_MS = 60 * 60 * 1000;
const DURATION_HOURS: Record<"24h" | "3d" | "7d", number> = {
  "24h": 24,
  "3d": 72,
  "7d": 168,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isShareEntityType(value: unknown): value is ShareEntityType {
  return value === "lead" || value === "task";
}

/** Parse an explicit IST (`+05:30`) date + time into a future deadline. */
export function parseCustomIstExpiry(
  customDateIst: string | null | undefined,
  customTimeIst: string | null | undefined,
  now: Date = new Date(),
): string {
  const date = (customDateIst ?? "").trim();
  const time = (customTimeIst ?? "").trim();
  if (!date) throw new Error("Choose an expiry date (IST).");
  if (!time) throw new Error("Choose an expiry time (IST).");

  const dateMatch = DATE_PATTERN.exec(date);
  if (!dateMatch) throw new Error("Enter a valid expiry date in YYYY-MM-DD format.");
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);

  const timeMatch = TIME_PATTERN.exec(time);
  if (!timeMatch) throw new Error("Enter a valid expiry time in HH:MM format.");
  const hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);
  if (hours > 23 || minutes > 59) throw new Error("Enter a valid expiry time in HH:MM format.");

  // Reject dates that do not exist (for example 2026-02-30).
  const calendarDate = new Date(`${date}T00:00:00.000Z`);
  if (
    Number.isNaN(calendarDate.getTime()) ||
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() + 1 !== month ||
    calendarDate.getUTCDate() !== day
  ) {
    throw new Error("Enter a valid expiry date in YYYY-MM-DD format.");
  }

  const parsedMs = Date.parse(
    `${date}T${timeMatch[1]}:${timeMatch[2]}:00${IST_OFFSET}`,
  );
  if (!Number.isFinite(parsedMs)) throw new Error("Enter a valid expiry date and time (IST).");
  if (parsedMs <= now.getTime()) {
    throw new Error("Expiry date and time must be in the future (IST).");
  }
  return new Date(parsedMs).toISOString();
}

/** Access duration presets: notify-only, timed, custom IST, or permanent. */
export function computeShareAccessConfig(
  preset: ShareAccessPreset,
  customDateIst?: string | null,
  customTimeIst?: string | null,
  now: Date = new Date(),
): ShareAccessConfig {
  if (preset === "notify_only") {
    return { preset, grantAccess: false, expiresAt: null };
  }
  if (preset === "permanent") {
    return { preset, grantAccess: true, expiresAt: null };
  }
  if (preset === "custom") {
    const expiresAt = parseCustomIstExpiry(customDateIst, customTimeIst, now);
    return { preset, grantAccess: true, expiresAt };
  }
  const hours = DURATION_HOURS[preset];
  if (typeof hours !== "number") {
    throw new Error("Choose a valid access duration.");
  }
  const baseMs = now.getTime();
  if (!Number.isFinite(baseMs)) throw new Error("Invalid current time.");
  return {
    preset,
    grantAccess: true,
    expiresAt: new Date(baseMs + hours * HOUR_MS).toISOString(),
  };
}

function normalizeEntityIds(entityIds: unknown): string[] {
  if (!Array.isArray(entityIds)) throw new Error("Select at least one item to share.");
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of entityIds) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  if (unique.length < 1 || unique.length > MAX_SHARE_ENTITIES) {
    throw new Error(`Share between 1 and ${MAX_SHARE_ENTITIES} items at a time.`);
  }
  return unique;
}

function normalizeRecipientIds(recipientUserIds: unknown): string[] {
  if (!Array.isArray(recipientUserIds)) throw new Error("Select at least one recipient.");
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of recipientUserIds) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  if (unique.length < 1 || unique.length > MAX_SHARE_RECIPIENTS) {
    throw new Error(`Select between 1 and ${MAX_SHARE_RECIPIENTS} recipients.`);
  }
  return unique;
}

/** Typed wrapper around the atomic `share_crm_entities` RPC. */
export async function shareCrmEntities(input: ShareCrmEntitiesInput): Promise<ShareCrmEntitiesResult> {
  if (!isShareEntityType(input?.entityType)) {
    throw new Error("Choose a lead or a task to share.");
  }
  const entityIds = normalizeEntityIds(input.entityIds);
  const recipientUserIds = normalizeRecipientIds(input.recipientUserIds);
  const access = computeShareAccessConfig(
    input.preset,
    input.customDateIst,
    input.customTimeIst,
    input.now,
  );
  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;
  const isUrgent = input.isUrgent === true;

  // The generated Supabase types are locked (Tier-2); the RPC is newer than
  // the generated schema, so the cast stays localized to this call.
  const { data, error } = await (supabase.rpc as any)("share_crm_entities", {
    p_entity_type: input.entityType,
    p_entity_ids: entityIds,
    p_recipient_user_ids: recipientUserIds,
    p_note: note,
    p_is_urgent: isUrgent,
    p_grant_access: access.grantAccess === true,
    p_expires_at: access.grantAccess === true ? access.expiresAt : null,
  });
  if (error) {
    throw new Error(error.message || "Could not share. Please try again.");
  }
  const payload = isRecord(data) ? data : {};
  const skippedIds = Array.isArray(payload.skipped_recipient_ids)
    ? payload.skipped_recipient_ids.filter((id): id is string => typeof id === "string")
    : [];
  const asCount = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;

  return {
    success: payload.success === true,
    entityType: isShareEntityType(payload.entity_type) ? payload.entity_type : input.entityType,
    sharedEntityCount: asCount(payload.shared_entity_count),
    recipientCount: asCount(payload.recipient_count),
    skippedRecipientCount: asCount(payload.skipped_recipient_count),
    skippedRecipientIds: skippedIds,
    accessGrantsSkipped: asCount(payload.access_grants_skipped),
    entityShareCount: asCount(payload.entity_share_count),
    messageCount: asCount(payload.message_count),
    notificationCount: asCount(payload.notification_count),
  };
}

/** Parse a structured `crm_share` message payload; malformed data returns null. */
export function parseCrmShareMessageMetadata(metadata: unknown): CrmShareCardPayload | null {
  if (!isRecord(metadata)) return null;
  if (metadata.kind !== "crm_share") return null;
  if (!isShareEntityType(metadata.entity_type)) return null;
  const sharedByName =
    typeof metadata.shared_by_name === "string" ? metadata.shared_by_name.trim() : "";
  const rawItems = metadata.items;
  if (!Array.isArray(rawItems)) return null;
  const items: CrmShareCardItem[] = [];
  for (const rawItem of rawItems) {
    if (!isRecord(rawItem)) return null;
    if (!isShareEntityType(rawItem.entity_type)) return null;
    const entityId = typeof rawItem.entity_id === "string" ? rawItem.entity_id.trim() : "";
    if (!entityId) return null;
    const label = typeof rawItem.label === "string" && rawItem.label.trim()
      ? rawItem.label.trim()
      : rawItem.entity_type === "lead" ? "Lead" : "Task";
    items.push({
      entityType: rawItem.entity_type,
      entityId,
      label,
      accessGranted: rawItem.access_granted === true,
      expiresAt: typeof rawItem.expires_at === "string" && rawItem.expires_at ? rawItem.expires_at : null,
    });
  }
  const note = typeof metadata.note === "string" && metadata.note.trim() ? metadata.note.trim() : null;
  return {
    kind: "crm_share",
    entityType: metadata.entity_type,
    isUrgent: metadata.is_urgent === true,
    note,
    accessGranted: metadata.access_granted === true,
    expiresAt: typeof metadata.expires_at === "string" && metadata.expires_at ? metadata.expires_at : null,
    sharedByName,
    items,
  };
}

/** True when a temporary collaborator deadline has passed. */
export function isCollaboratorExpired(
  expiresAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!expiresAt) return false;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return false;
  return expiresMs <= nowMs;
}

function pickPart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((part) => part.type === type)?.value ?? "";
}

/** `"Temp · expires 31 Dec, 2:00 PM IST"`, or null for missing/invalid input. */
export function formatCollaboratorExpiryIst(
  expiresAt: string | null | undefined,
): string | null {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const day = pickPart(parts, "day");
  const month = pickPart(parts, "month");
  const hour = pickPart(parts, "hour");
  const minute = pickPart(parts, "minute");
  const period = pickPart(parts, "dayPeriod").toUpperCase();
  if (!day || !month || !hour || !minute) return null;
  return `Temp · expires ${day} ${month}, ${hour}:${minute} ${period || "PM"} IST`;
}

export interface ShareAccessActor {
  role?: string | null;
  isActive?: boolean | null;
  isTaskAssignee?: boolean | null;
  isTaskCreator?: boolean | null;
  isLeadOwner?: boolean | null;
}

export interface ShareAccessParams {
  actor: ShareAccessActor | null | undefined;
  entityType: ShareEntityType;
  /** For a task: true when the task is linked to a lead (primary or related entity). */
  isLeadLinkedTask?: boolean | null;
}

/**
 * Mirrors the SQL 4A rule: admins / active managers; the lead owner for leads
 * and lead-linked tasks; a task's assignee or creator only for non-lead tasks.
 * A `sales_viewer` can never grant access.
 */
export function canActorGrantShareAccess(params: ShareAccessParams): boolean {
  const actor = params?.actor;
  if (!actor) return false;
  const role = String(actor.role ?? "").trim().toLowerCase();
  if (role === "sales_viewer") return false;
  if (actor.isActive === false) return false;
  if (role === "admin" || role === "super_admin") return true;
  if (role === "manager") return true;

  if (params.entityType === "lead") {
    return actor.isLeadOwner === true;
  }
  if (params.isLeadLinkedTask === true) {
    return actor.isLeadOwner === true;
  }
  return actor.isTaskAssignee === true || actor.isTaskCreator === true;
}

/** Active working roles eligible to receive a share (excludes viewers). */
export const SHAREABLE_STAFF_ROLES = new Set([
  "admin",
  "super_admin",
  "manager",
  "sales_user",
  "field_agent",
]);
