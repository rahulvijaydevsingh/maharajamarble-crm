/**
 * Pure, runtime-agnostic hardening utilities for the public /v1 API.
 * Keep this module free of Deno-only imports so Vitest and Edge Functions
 * exercise the exact same validation and filtering logic.
 */
export const MAX_API_BODY_BYTES = 262_144;
export const MAX_API_PAGE_LIMIT = 100;
export const DEFAULT_API_PAGE_LIMIT = 50;
export const MAX_SEARCH_LENGTH = 100;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_STAFF_NAMES = new Set([
  "admin", "api", "staff", "unknown", "system", "automation", "unassigned",
  "super_admin", "n/a", "none", "null", "undefined",
]);
const PROTOTYPE_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const PRIVILEGED_API_ROLES = new Set(["admin", "super_admin"]);
export const READ_ONLY_API_ROLES = new Set(["sales_viewer"]);

export const VALID_API_LEAD_STATUSES: ReadonlySet<string> = new Set([
  "new",
  "in-progress",
  "quoted",
]);

export const WORKFLOW_GATED_LEAD_STATUSES: ReadonlySet<string> = new Set([
  "won",
  "pending_lost",
  "lost",
]);

export const VALID_API_REMINDER_ENTITY_TYPES: ReadonlySet<string> = new Set([
  "lead", "customer", "professional", "quotation",
]);

export const VALID_API_QUOTATION_STATUSES: ReadonlySet<string> = new Set([
  "draft", "sent", "viewed", "accepted", "rejected", "expired",
]);

export const VALID_API_QUOTATION_CLIENT_TYPES: ReadonlySet<string> = new Set([
  "lead", "customer",
]);

/**
 * Editable fields are intersected with the verified generated Database types.
 * Attribution, identity, soft-delete, conversion and lifecycle columns remain
 * server-controlled and are deliberately absent.
 */
export const LEAD_MUTABLE_FIELDS: ReadonlySet<string> = new Set([
  "name", "phone", "alternate_phone", "email", "designation", "firm_name",
  "address", "site_location", "site_plus_code", "construction_stage", "source",
  "status", "priority", "estimated_quantity", "material_interests", "notes",
  "assigned_to", "next_follow_up", "referred_by",
]);

export const TASK_MUTABLE_FIELDS: ReadonlySet<string> = new Set([
  "title", "description", "type", "priority", "status", "due_date", "due_time",
  "assigned_to", "lead_id", "related_entity_type", "related_entity_id",
  "reminder", "reminder_time", "completion_notes", "completion_status",
  "completion_outcome", "completion_key_points", "actual_time_spent_minutes",
]);

export const REMINDER_CREATE_FIELDS: ReadonlySet<string> = new Set([
  "title", "description", "reminder_datetime", "entity_type", "entity_id",
  "assigned_to", "is_recurring", "recurrence_pattern", "recurrence_end_date",
]);

export const REMINDER_UPDATE_FIELDS: ReadonlySet<string> = new Set([
  "title", "description", "reminder_datetime", "assigned_to", "is_dismissed",
  "is_snoozed", "snooze_until", "is_recurring", "recurrence_pattern",
  "recurrence_end_date",
]);

export const QUOTATION_MUTABLE_FIELDS: ReadonlySet<string> = new Set([
  "quotation_number", "client_name", "client_phone", "client_email",
  "client_address", "client_type", "client_id", "quotation_date", "valid_until",
  "status", "subtotal", "gst_percentage", "gst_amount", "total", "freight_amount",
  "freight_taxable", "notes", "terms_and_conditions", "assigned_to",
]);

export const ACTIVITY_CREATE_FIELDS: ReadonlySet<string> = new Set([
  "activity_type", "activity_category", "title", "description", "lead_id",
  "customer_id", "related_entity_type", "related_entity_id",
  "metadata",
]);

export const FORBIDDEN_EXTERNAL_ACTIVITY_METADATA_KEYS = [
  "visit_source", "location_audit", "watermark_applied",
] as const;

export interface SafeApiError {
  status: number;
  code: string;
  message: string;
  rejected_fields?: string[];
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isPrivilegedApiRole(role: string | null | undefined): boolean {
  return typeof role === "string" &&
    PRIVILEGED_API_ROLES.has(role.trim().toLowerCase());
}

export function isReadOnlyApiRole(role: string | null | undefined): boolean {
  return typeof role === "string" &&
    READ_ONLY_API_ROLES.has(role.trim().toLowerCase());
}

/** Accept only a canonical, human profile name for attribution columns. */
export function assertCanonicalStaffName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 120) return null;
  if (trimmed.includes("@") || UUID_REGEX.test(trimmed)) return null;
  if (FORBIDDEN_STAFF_NAMES.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

export function parseBearerToken(authHeader: string | null): string | null {
  if (typeof authHeader !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1];
  if (token.length < 16 || token.length > 256) return null;
  return token;
}

export function parsePagination(
  url: URL,
  defaults: { limit?: number; maxLimit?: number } = {},
): { limit: number; offset: number } {
  const configuredDefault = defaults.limit ?? DEFAULT_API_PAGE_LIMIT;
  const maxLimit = Math.max(1, Math.min(
    defaults.maxLimit ?? MAX_API_PAGE_LIMIT,
    MAX_API_PAGE_LIMIT,
  ));
  const defaultLimit = Math.max(1, Math.min(configuredDefault, maxLimit));
  const rawLimit = url.searchParams.get("limit");
  const rawOffset = url.searchParams.get("offset");
  const parsedLimit = rawLimit === null ? defaultLimit : Number.parseInt(rawLimit, 10);
  const parsedOffset = rawOffset === null ? 0 : Number.parseInt(rawOffset, 10);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), maxLimit)
    : defaultLimit;
  const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0
    ? Math.min(parsedOffset, 100_000)
    : 0;
  return { limit, offset };
}

/** Quote a literal value for use inside a PostgREST .or() expression. */
export function quotePostgrestValue(raw: string): string {
  const escaped = raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return '"' + escaped + '"';
}

/** Build a bounded ilike filter without allowing PostgREST filter breakout. */
export function buildSafeIlikeOrFilter(
  columns: readonly string[],
  rawSearch: string | null | undefined,
): string | null {
  if (typeof rawSearch !== "string") return null;
  const safeColumns = columns.filter((column) => /^[a-z_][a-z0-9_]*$/i.test(column));
  const cleaned = rawSearch
    .replace(/[\x00-\x1f\x7f*%]/g, "")
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);
  if (!cleaned || safeColumns.length === 0) return null;
  const escaped = cleaned.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return safeColumns.map((column) =>
    column + '.ilike."%' + escaped + '%"'
  ).join(",");
}

export function buildStaffScopeOrFilter(staffFullName: string): string {
  const quoted = quotePostgrestValue(staffFullName);
  return "assigned_to.eq." + quoted + ",created_by.eq." + quoted;
}

export function pickAllowedFields(
  body: unknown,
  allowlist: ReadonlySet<string>,
  options: { allowEmpty?: boolean } = {},
):
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: SafeApiError } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_BODY",
        message: "Request body must be a JSON object.",
      },
    };
  }
  const input = body as Record<string, unknown>;
  const rejectedFields: string[] = [];
  const data: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key) || !allowlist.has(key)) {
      rejectedFields.push(key);
      continue;
    }
    if (input[key] !== undefined) data[key] = input[key];
  }
  if (rejectedFields.length > 0) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "DISALLOWED_FIELDS",
        message: "Request contains protected or unsupported fields.",
        rejected_fields: rejectedFields,
      },
    };
  }
  if (options.allowEmpty !== true && Object.keys(data).length === 0) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "EMPTY_PAYLOAD",
        message: "Request body must contain at least one editable field.",
      },
    };
  }
  return { ok: true, data };
}

export function validateLeadStatusTransition(
  status: unknown,
): { ok: true; status: string } | { ok: false; error: SafeApiError } {
  if (typeof status !== "string" || !status.trim()) {
    return { ok: false, error: { status: 400, code: "INVALID_LEAD_STATUS", message: "Lead status must be a non-empty string." } };
  }
  const normalized = status.trim().toLowerCase();
  if (normalized === "deleted") {
    return { ok: false, error: { status: 400, code: "INVALID_LEAD_STATUS", message: "Lead status cannot be set to 'deleted' directly; use the delete endpoint." } };
  }
  if (WORKFLOW_GATED_LEAD_STATUSES.has(normalized)) {
    return {
      ok: false,
      error: {
        status: 422,
        code: "USE_CRM_WORKFLOW",
        message: "Lead status '" + normalized + "' requires the CRM conversion or lost-approval workflow and cannot be set directly via API.",
      },
    };
  }
  if (!VALID_API_LEAD_STATUSES.has(normalized)) {
    return { ok: false, error: { status: 400, code: "INVALID_LEAD_STATUS", message: "Unsupported lead status value." } };
  }
  return { ok: true, status: normalized };
}

const CANONICAL_TASK_STATUS_MAP: Record<string, string> = {
  "pending": "Pending",
  "in progress": "In Progress",
  "in_progress": "In Progress",
  "in-progress": "In Progress",
  "completed": "Completed",
  "cancelled": "Cancelled",
  "canceled": "Cancelled",
};

export function validateTaskStatusValue(
  status: unknown,
): { ok: true; status: string } | { ok: false; error: SafeApiError } {
  if (typeof status !== "string" || !status.trim()) {
    return { ok: false, error: { status: 400, code: "INVALID_TASK_STATUS", message: "Task status must be a non-empty string." } };
  }
  const normalized = status.trim().toLowerCase().replace(/\s+/g, " ");
  if (normalized === "deleted") {
    return { ok: false, error: { status: 400, code: "INVALID_TASK_STATUS", message: "Task status cannot be set to 'deleted' directly; use the delete endpoint." } };
  }
  const canonical = CANONICAL_TASK_STATUS_MAP[normalized];
  if (!canonical) {
    return { ok: false, error: { status: 400, code: "INVALID_TASK_STATUS", message: "Unsupported task status. Allowed: Pending, In Progress, Completed, Cancelled." } };
  }
  return { ok: true, status: canonical };
}

export function validateTaskPriorityValue(
  priority: unknown,
): { ok: true; priority: string } | { ok: false; error: SafeApiError } {
  if (typeof priority !== "string" || !priority.trim()) {
    return { ok: false, error: { status: 400, code: "INVALID_TASK_PRIORITY", message: "Task priority must be a non-empty string." } };
  }
  const normalized = priority.trim().toLowerCase();
  const canonicalPriorities: Record<string, string> = {
    low: "Low",
    medium: "Medium",
    high: "High",
    urgent: "Urgent",
  };
  const canonical = canonicalPriorities[normalized];
  if (!canonical) {
    return { ok: false, error: { status: 400, code: "INVALID_TASK_PRIORITY", message: "Unsupported task priority. Allowed: Low, Medium, High, Urgent." } };
  }
  return { ok: true, priority: canonical };
}

export function validateExternalActivityType(
  activityType: unknown,
): { ok: true; activityType: string } | { ok: false; error: SafeApiError } {
  if (typeof activityType !== "string" || !activityType.trim()) {
    return { ok: false, error: { status: 400, code: "VALIDATION_ERROR", message: "activity_type is required." } };
  }
  const trimmed = activityType.trim();
  if (trimmed.toLowerCase() === "site_visit") {
    return { ok: false, error: { status: 400, code: "SITE_VISIT_FORBIDDEN", message: "Site visits must be recorded through verified CRM mobile flows and cannot be created via /v1/activity." } };
  }
  return { ok: true, activityType: trimmed };
}

export function validateReminderEntityType(
  entityType: unknown,
): { ok: true; entityType: string } | { ok: false; error: SafeApiError } {
  if (typeof entityType !== "string" || !entityType.trim()) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ENTITY_TYPE",
        message: "Reminder entity_type is required.",
      },
    };
  }
  const normalized = entityType.trim().toLowerCase();
  if (normalized === "task" || normalized === "tasks") {
    return {
      ok: false,
      error: {
        status: 400,
        code: "TASK_REMINDER_FORBIDDEN",
        message: "Task reminders are managed by the task lifecycle and cannot be created via /v1/reminders.",
      },
    };
  }
  if (!VALID_API_REMINDER_ENTITY_TYPES.has(normalized)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_ENTITY_TYPE",
        message: "Unsupported reminder entity_type. Allowed: lead, customer, professional, quotation.",
      },
    };
  }
  return { ok: true, entityType: normalized };
}

export function validateQuotationStatusValue(
  status: unknown,
): { ok: true; status: string } | { ok: false; error: SafeApiError } {
  if (typeof status !== "string" || !status.trim()) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_QUOTATION_STATUS",
        message: "Quotation status must be a non-empty string.",
      },
    };
  }
  const normalized = status.trim().toLowerCase();
  if (!VALID_API_QUOTATION_STATUSES.has(normalized)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "INVALID_QUOTATION_STATUS",
        message: "Unsupported quotation status value.",
      },
    };
  }
  return { ok: true, status: normalized };
}

/** Return the CRM business date in Asia/Kolkata, independent of host timezone. */
export function getIstDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

export function getIstDayBoundsIso(now: Date = new Date()): {
  date: string; startIso: string; endIso: string;
} {
  const date = getIstDateString(now);
  const [year, month, day] = date.split("-").map(Number);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  return {
    date,
    startIso: `${date}T00:00:00+05:30`,
    endIso: `${nextDate}T00:00:00+05:30`,
  };
}

export function isValidIsoDateOrTimestamp(value: string): boolean {
  const trimmed = value.trim();
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!dateMatch) return false;
  const year = Number(dateMatch[1]), month = Number(dateMatch[2]), day = Number(dateMatch[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  if (trimmed === `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`) return true;
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(trimmed)) return false;
  return Number.isFinite(Date.parse(trimmed));
}

export function parseStrictPositiveInt(value: string, min = 1, max = 5): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

/** Remove mobile visit-verification claims from external activity metadata. */
export function sanitizeExternalActivityMetadata(
  rawMetadata: unknown,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    rawMetadata && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)
      ? { ...(rawMetadata as Record<string, unknown>) }
      : {};
  for (const key of FORBIDDEN_EXTERNAL_ACTIVITY_METADATA_KEYS) delete base[key];
  for (const key of PROTOTYPE_POLLUTION_KEYS) delete base[key];
  base.source = "public_api";
  return base;
}

/** Convert database failures to stable, non-leaking HTTP errors. */
export function toSafeApiError(
  err: unknown,
  fallbackMessage = "An unexpected error occurred.",
): SafeApiError {
  const record = err && typeof err === "object"
    ? err as { code?: unknown; message?: unknown; details?: unknown }
    : null;
  const code = typeof record?.code === "string" ? record.code.trim() : "";
  const message = typeof record?.message === "string" ? record.message : "";
  const details = typeof record?.details === "string" ? record.details : "";
  if (code === "23505") {
    const combined = (message + " " + details).toLowerCase();
    if (
      combined.includes("phone") ||
      combined.includes("uq_leads_active_phone") ||
      combined.includes("active lead")
    ) {
      return {
        status: 409,
        code: "DUPLICATE_ACTIVE_LEAD_PHONE",
        message: "An active lead with this phone number already exists.",
      };
    }
    return {
      status: 409,
      code: "DUPLICATE_RESOURCE",
      message: "A record with the same unique identifier already exists.",
    };
  }
  if (code === "22P02" || code === "22007" || code === "22008" || code === "22003") {
    return { status: 400, code: "INVALID_INPUT", message: "One or more fields or filters have an invalid format." };
  }
  if (code === "42501") {
    return { status: 403, code: "FORBIDDEN", message: "You do not have permission to perform this action." };
  }
  if (code === "23503") {
    return {
      status: 400,
      code: "INVALID_REFERENCE",
      message: "A referenced record does not exist.",
    };
  }
  if (code === "23514" || code === "23502") {
    return {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Request violates required field or value constraints.",
    };
  }
  if (code === "PGRST116") {
    return {
      status: 404,
      code: "NOT_FOUND",
      message: "The requested resource was not found.",
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: fallbackMessage,
  };
}
