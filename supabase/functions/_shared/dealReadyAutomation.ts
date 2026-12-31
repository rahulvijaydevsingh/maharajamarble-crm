/**
 * Pure Deal Ready automation helpers.
 *
 * Zero Deno dependencies: this module is imported by the
 * `run-automations` Edge Function AND by the Vitest unit tests, so both
 * sides run the exact same skip, token and lead-resolution rules.
 */

export interface LeadFieldUpdateGuard {
  /** True when the updated field is the lead `status` column. */
  isLeadStatus?: boolean;
  /** `leads.deleted_at` of the target row. */
  deletedAt?: unknown;
  /** `leads.is_converted` of the target row. */
  isConverted?: unknown;
}

function normalizeToken(value: unknown): string {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "number" || typeof value === "boolean") return String(value).trim().toLowerCase();
  return "";
}

/**
 * True when a field update must be skipped.
 *
 * The current value is compared case-insensitively (trimmed) against the
 * configured `skip_if_current_values` list. When `isLeadStatus` is true the
 * update is also skipped for soft-deleted or already-converted leads, so an
 * automation can never overwrite `won`, `lost`, `deleted` or a converted lead.
 */
export function shouldSkipFieldUpdate(
  currentValue: unknown,
  skipValues: unknown,
  extraGuard?: LeadFieldUpdateGuard,
): boolean {
  if (extraGuard?.isLeadStatus) {
    if (extraGuard.deletedAt !== null && extraGuard.deletedAt !== undefined && extraGuard.deletedAt !== "") {
      return true;
    }
    if (extraGuard.isConverted === true) {
      return true;
    }
  }

  const skipList = Array.isArray(skipValues)
    ? skipValues
    : typeof skipValues === "string"
      ? skipValues.split(",")
      : [];
  const current = normalizeToken(currentValue);
  if (!current && currentValue !== 0 && currentValue !== false) return false;
  if (!current) return false;

  for (const candidate of skipList) {
    const normalizedCandidate = normalizeToken(candidate);
    if (normalizedCandidate && normalizedCandidate === current) return true;
  }
  return false;
}

export interface LeadTokenContext {
  leadName?: string | null;
  entityName?: string | null;
}

function pickTokenName(context: LeadTokenContext | null | undefined): string {
  const leadName = typeof context?.leadName === "string" ? context.leadName.trim() : "";
  if (leadName) return leadName;
  const entityName = typeof context?.entityName === "string" ? context.entityName.trim() : "";
  if (entityName) return entityName;
  return "Lead";
}

/**
 * Replaces `{{lead_name}}` and `{{entity_name}}` (and the single-brace legacy
 * forms) with the trimmed lead name, then the entity name, then `Lead`.
 */
export function interpolateLeadTokens(
  template: string,
  context: LeadTokenContext | null | undefined,
): string {
  if (typeof template !== "string" || !template) return template ?? "";
  const name = pickTokenName(context);
  return template
    .replace(/\{\{\s*lead_name\s*\}\}/gi, name)
    .replace(/\{\{\s*entity_name\s*\}\}/gi, name)
    .replace(/\{lead_name\}/gi, name)
    .replace(/\{entity_name\}/gi, name);
}

/**
 * Resolves the lead id linked to a trigger row.
 *
 * Order: `row.lead_id`, then `row.related_entity_id` when
 * `related_entity_type` is `lead`/`leads`, then the trigger id itself when
 * the trigger entity already is a lead.
 */
export function resolveLinkedLeadIdFromRow(
  entityType: string,
  entityId: string,
  row: Record<string, unknown> | null | undefined,
): string | null {
  const source = row ?? {};
  const direct = typeof source.lead_id === "string" ? source.lead_id.trim() : "";
  if (direct) return direct;

  const relatedType = typeof source.related_entity_type === "string"
    ? source.related_entity_type.trim().toLowerCase()
    : "";
  if (relatedType === "lead" || relatedType === "leads") {
    const relatedId = typeof source.related_entity_id === "string" ? source.related_entity_id.trim() : "";
    if (relatedId) return relatedId;
  }

  if (entityType === "leads") {
    const selfId = typeof entityId === "string" ? entityId.trim() : "";
    if (selfId) return selfId;
  }
  return null;
}
