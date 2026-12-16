import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  ACTIVITY_CREATE_FIELDS,
  LEAD_MUTABLE_FIELDS,
  MAX_API_BODY_BYTES,
  QUOTATION_MUTABLE_FIELDS,
  REMINDER_CREATE_FIELDS,
  REMINDER_UPDATE_FIELDS,
  TASK_MUTABLE_FIELDS,
  VALID_API_QUOTATION_CLIENT_TYPES,
  assertCanonicalStaffName,
  buildSafeIlikeOrFilter,
  buildStaffScopeOrFilter,
  isPrivilegedApiRole,
  isReadOnlyApiRole,
  getIstDateString,
  getIstDayBoundsIso,
  isValidIsoDateOrTimestamp,
  isValidUuid,
  parseBearerToken,
  parsePagination,
  parseStrictPositiveInt,
  pickAllowedFields,
  quotePostgrestValue,
  sanitizeExternalActivityMetadata,
  toSafeApiError,
  validateLeadStatusTransition,
  validateQuotationStatusValue,
  validateReminderEntityType,
  validateTaskStatusValue,
  validateTaskPriorityValue,
  validateExternalActivityType,
} from "../_shared/apiHardening.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
};
const securityHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const RATE_LIMIT = 200;

type ApiClient = SupabaseClient<any, "public", any>;
type Actor = {
  keyId: string;
  userId: string;
  fullName: string;
  role: string;
};

class ApiHttpError extends Error {
  status: number;
  code: string;
  rejectedFields?: string[];

  constructor(status: number, code: string, message: string, rejectedFields?: string[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.rejectedFields = rejectedFields;
  }
}

function fail(status: number, code: string, message: string, rejectedFields?: string[]): never {
  throw new ApiHttpError(status, code, message, rejectedFields);
}

function jsonRes(
  data: unknown,
  status = 200,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      ...securityHeaders,
      "Content-Type": "application/json; charset=utf-8",
      ...extra,
    },
  });
}

function unwrap<T = any>(result: any): T {
  if (result?.error) throw result.error;
  return result?.data as T;
}

async function hashKey(key: string): Promise<string> {
  const encoded = new TextEncoder().encode(key);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function authenticateApiKey(
  supabase: ApiClient,
  authorization: string | null,
): Promise<Actor> {
  const token = parseBearerToken(authorization);
  if (!token) fail(401, "UNAUTHORIZED", "A valid Bearer API key is required.");

  const keyHash = await hashKey(token);
  const keyRecord = unwrap<any>(await supabase
    .from("api_keys")
    .select("id, user_id, is_active")
    .eq("key_hash", keyHash)
    .maybeSingle());

  if (!keyRecord || keyRecord.is_active !== true) {
    fail(403, "FORBIDDEN", "The API key is invalid or inactive.");
  }
  if (typeof keyRecord.user_id !== "string" || !isValidUuid(keyRecord.user_id)) {
    fail(403, "API_KEY_OWNER_INVALID", "The API key owner is not an active staff profile.");
  }

  const [profile, roleRecords] = await Promise.all([
    supabase.from("profiles").select("id, full_name, is_active")
      .eq("id", keyRecord.user_id).maybeSingle(),
    supabase.from("user_roles").select("role")
      .eq("user_id", keyRecord.user_id),
  ]);
  const profileData = unwrap<any>(profile);
  const roleRows = unwrap<any[]>(roleRecords) ?? [];
  const roles = roleRows
    .map((row) => typeof row?.role === "string" ? row.role.trim().toLowerCase() : "")
    .filter((role) => role.length > 0);
  const fullName = assertCanonicalStaffName(profileData?.full_name);
  if (!profileData || profileData.is_active !== true || fullName === null || roles.length === 0) {
    fail(403, "API_KEY_OWNER_INVALID", "The API key owner is not an active staff profile.");
  }
  const selectedRole = roles.includes("super_admin")
    ? "super_admin"
    : roles.includes("admin")
    ? "admin"
    : roles.find((role) => !isReadOnlyApiRole(role)) ??
      roles.find((role) => isReadOnlyApiRole(role));
  if (!selectedRole) {
    fail(403, "API_KEY_OWNER_INVALID", "The API key owner is not an active staff profile.");
  }

  return {
    keyId: keyRecord.id,
    userId: keyRecord.user_id,
    fullName,
    role: selectedRole,
  };
}

async function checkRateLimit(
  supabase: ApiClient,
  keyId: string,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setUTCMinutes(0, 0, 0);
  const resetAt = Math.floor((windowStart.getTime() + 3_600_000) / 1000);

  const existing = unwrap<any>(await supabase
    .from("api_rate_limits")
    .select("id, request_count")
    .eq("key_id", keyId)
    .eq("window_start", windowStart.toISOString())
    .maybeSingle());

  if (existing) {
    if (existing.request_count >= RATE_LIMIT) {
      return { allowed: false, remaining: 0, resetAt };
    }
    unwrap(await supabase
      .from("api_rate_limits")
      .update({ request_count: existing.request_count + 1 })
      .eq("id", existing.id));
    return {
      allowed: true,
      remaining: Math.max(0, RATE_LIMIT - existing.request_count - 1),
      resetAt,
    };
  }

  const windowStartIso = windowStart.toISOString();
  const insertRes = await supabase.from("api_rate_limits").insert({
    key_id: keyId,
    window_start: windowStartIso,
    request_count: 1,
  });
  if (!insertRes.error) return { allowed: true, remaining: RATE_LIMIT - 1, resetAt };
  if (insertRes.error.code === "23505") {
    const raced = unwrap<any>(await supabase.from("api_rate_limits")
      .select("id, request_count")
      .eq("key_id", keyId)
      .eq("window_start", windowStartIso)
      .maybeSingle());
    if (raced) {
      if (raced.request_count >= RATE_LIMIT) return { allowed: false, remaining: 0, resetAt };
      unwrap(await supabase.from("api_rate_limits")
        .update({ request_count: raced.request_count + 1 })
        .eq("id", raced.id));
      return { allowed: true, remaining: Math.max(0, RATE_LIMIT - raced.request_count - 1), resetAt };
    }
  }
  throw insertRes.error;
}

function rateLimitHeaders(
  remaining: number,
  resetAt: number,
): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(RATE_LIMIT),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(resetAt),
  };
}

async function parseJsonObjectBody(
  req: Request,
  options: { allowEmpty?: boolean } = {},
): Promise<Record<string, unknown>> {
  const contentLength = req.headers.get("Content-Length");
  if (contentLength !== null) {
    const declaredBytes = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_API_BODY_BYTES) {
      fail(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 256 KiB limit.");
    }
  }

  const rawBody = await req.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_API_BODY_BYTES) {
    fail(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the 256 KiB limit.");
  }

  if (options.allowEmpty === true && rawBody.trim() === "") return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    fail(400, "INVALID_JSON", "Request body must contain valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(400, "INVALID_BODY", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function validateOptionalIsoDateField(
  data: Record<string, unknown>,
  field: string,
): void {
  const value = data[field];
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || !isValidIsoDateOrTimestamp(value)) {
    fail(400, "VALIDATION_ERROR", field + " must be a valid ISO date or timestamp.");
  }
}

function allowedFields(
  body: unknown,
  allowlist: ReadonlySet<string>,
  allowEmpty = false,
): Record<string, unknown> {
  const picked = pickAllowedFields(body, allowlist, { allowEmpty });
  if (picked.ok === false) {
    fail(picked.error.status, picked.error.code, picked.error.message, picked.error.rejected_fields);
  }
  return picked.data;
}

function staffScope(query: any, actor: Actor): any {
  if (isPrivilegedApiRole(actor.role)) return query;
  return query.or(buildStaffScopeOrFilter(actor.fullName));
}

function activityOwnerScope(query: any, actor: Actor): any {
  if (isPrivilegedApiRole(actor.role)) return query;
  const ownerFilter =
    "user_id.eq." + quotePostgrestValue(actor.userId) +
    ",user_name.eq." + quotePostgrestValue(actor.fullName);
  return query.or(ownerFilter);
}

async function resolveAssignee(
  supabase: ApiClient,
  rawValue: unknown,
  actor: Actor,
  creating: boolean,
): Promise<string | undefined> {
  if (rawValue === undefined) return creating ? actor.fullName : undefined;

  if (!isPrivilegedApiRole(actor.role)) {
    if (rawValue !== actor.fullName) {
      fail(403, "FORBIDDEN", "A non-admin API key can assign records only to its owner.");
    }
    return actor.fullName;
  }

  if (typeof rawValue !== "string" || !rawValue.trim()) {
    fail(400, "INVALID_ASSIGNEE", "assigned_to must identify an active staff member.");
  }
  const requestedName = assertCanonicalStaffName(rawValue);
  if (!requestedName) {
    fail(400, "INVALID_ASSIGNEE", "assigned_to must be an active staff full name.");
  }

  const profile = unwrap<any>(await supabase
    .from("profiles")
    .select("full_name, is_active")
    .eq("full_name", requestedName)
    .eq("is_active", true)
    .maybeSingle());
  const canonicalName = assertCanonicalStaffName(profile?.full_name);
  if (!profile || profile.is_active !== true || canonicalName === null) {
    fail(400, "INVALID_ASSIGNEE", "assigned_to must be an active staff full name.");
  }
  return canonicalName;
}

function pageRange(url: URL): {
  page: number;
  perPage: number;
  from: number;
  to: number;
} {
  const rawPage = url.searchParams.get("page");
  const parsedPage = rawPage === null ? 1 : Number.parseInt(rawPage, 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1
    ? Math.min(parsedPage, 100_001)
    : 1;
  const requestedLimit =
    url.searchParams.get("per_page") ?? url.searchParams.get("limit") ?? "50";
  const limitOnly = parsePagination(new URL(
    "https://api.local/?limit=" + encodeURIComponent(requestedLimit),
  ));
  const requestedOffset = url.searchParams.get("offset") ??
    String((page - 1) * limitOnly.limit);
  const parsed = parsePagination(new URL(
    "https://api.local/?limit=" + encodeURIComponent(requestedLimit) +
      "&offset=" + encodeURIComponent(requestedOffset),
  ));
  return {
    page: Math.floor(parsed.offset / parsed.limit) + 1,
    perPage: parsed.limit,
    from: parsed.offset,
    to: parsed.offset + parsed.limit - 1,
  };
}

function throwIfInvalidStatus(
  result:
    | { ok: true; status: string }
    | { ok: false; error: { status: number; code: string; message: string } },
): string {
  if (result.ok === false) {
    fail(result.error.status, result.error.code, result.error.message);
  }
  return result.status;
}

async function assertEntityAccessible(
  supabase: ApiClient,
  table: "leads" | "customers" | "professionals" | "quotations",
  entityId: unknown,
  actor: Actor,
): Promise<void> {
  if (!isValidUuid(entityId)) fail(400, "INVALID_ID", "A referenced entity id must be a valid UUID.");
  let query = supabase.from(table).select("id, assigned_to, created_by").eq("id", entityId.trim());
  if (table === "leads") {
    query = query.is("deleted_at", null).neq("status", "deleted")
      .not("is_converted", "is", true);
  }
  query = staffScope(query, actor);
  const existing = unwrap<any>(await query.maybeSingle());
  if (!existing) fail(404, "NOT_FOUND", "The referenced entity was not found.");
}

const RELATED_ENTITY_TABLE_MAP: Record<string, "leads" | "customers" | "professionals" | "quotations"> = {
  lead: "leads", customer: "customers", professional: "professionals", quotation: "quotations",
};

async function verifyRelatedEntityReference(
  supabase: ApiClient,
  rawType: unknown,
  rawId: unknown,
  actor: Actor,
): Promise<{ entityType: string | null; entityId: string | null }> {
  const hasType = rawType !== undefined && rawType !== null && rawType !== "";
  const hasId = rawId !== undefined && rawId !== null && rawId !== "";
  if (!hasType && !hasId) return { entityType: null, entityId: null };
  if (!hasType || !hasId) fail(400, "VALIDATION_ERROR", "related_entity_type and related_entity_id must be provided together.");
  if (typeof rawType !== "string") fail(400, "INVALID_ENTITY_TYPE", "related_entity_type must be a string.");
  const normalizedType = rawType.trim().toLowerCase();
  const table = RELATED_ENTITY_TABLE_MAP[normalizedType];
  if (!table) fail(400, "INVALID_ENTITY_TYPE", "Unsupported related_entity_type. Allowed: lead, customer, professional, quotation.");
  await assertEntityAccessible(supabase, table, rawId, actor);
  return { entityType: normalizedType, entityId: String(rawId).trim() };
}

async function verifyActivityReferences(
  supabase: ApiClient,
  body: Record<string, unknown>,
  actor: Actor,
): Promise<void> {
  if (body.lead_id !== undefined && body.lead_id !== null) await assertEntityAccessible(supabase, "leads", body.lead_id, actor);
  if (body.customer_id !== undefined && body.customer_id !== null) await assertEntityAccessible(supabase, "customers", body.customer_id, actor);
  const related = await verifyRelatedEntityReference(supabase, body.related_entity_type, body.related_entity_id, actor);
  if (body.lead_id !== undefined && body.lead_id !== null && related.entityType !== null &&
    (related.entityType !== "lead" || related.entityId !== String(body.lead_id).trim())) {
    fail(400, "VALIDATION_ERROR", "Conflicting lead_id and related_entity reference.");
  }
  if (body.customer_id !== undefined && body.customer_id !== null && related.entityType !== null &&
    (related.entityType !== "customer" || related.entityId !== String(body.customer_id).trim())) {
    fail(400, "VALIDATION_ERROR", "Conflicting customer_id and related_entity reference.");
  }
}

async function handleLeads(
  supabase: ApiClient,
  method: string,
  id: string | undefined,
  subresource: string | undefined,
  url: URL,
  body: Record<string, unknown> | null,
  actor: Actor,
): Promise<unknown> {
  if (method === "GET" && !id && !subresource) {
    const range = pageRange(url);
    let query = supabase.from("leads").select("*", { count: "exact" })
      .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
    const status = url.searchParams.get("status");
    const assignedTo = url.searchParams.get("assigned_to");
    const search = url.searchParams.get("search");
    const priority = url.searchParams.get("priority");
    const createdAfter = url.searchParams.get("created_after");
    const createdBefore = url.searchParams.get("created_before");
    if (status) query = query.eq("status", status);
    if (assignedTo) query = query.eq("assigned_to", assignedTo);
    if (search) {
      const filter = buildSafeIlikeOrFilter(
        ["name", "phone", "email", "firm_name"],
        search,
      );
      if (filter === null) fail(400, "INVALID_SEARCH", "Search query is empty after sanitization.");
      query = query.or(filter);
    }
    if (priority !== null) {
      const parsedPriority = parseStrictPositiveInt(priority, 1, 5);
      if (parsedPriority === null) fail(400, "INVALID_PRIORITY", "priority must be an integer from 1 to 5.");
      query = query.eq("priority", parsedPriority);
    }
    if (createdAfter) query = query.gte("created_at", createdAfter);
    if (createdBefore) query = query.lte("created_at", createdBefore);
    query = staffScope(query, actor)
      .order("created_at", { ascending: false })
      .range(range.from, range.to);
    const result = await query;
    const data = unwrap<any[]>(result) ?? [];
    return {
      success: true,
      data,
      meta: { total: result.count ?? 0, page: range.page, per_page: range.perPage },
    };
  }

  if (method === "GET" && id && !subresource) {
    let query = supabase.from("leads").select("*").eq("id", id)
      .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
    query = staffScope(query, actor);
    const data = unwrap<any>(await query.maybeSingle());
    if (!data) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, data };
  }

  if (method === "POST" && !id) {
    const data = allowedFields(body, LEAD_MUTABLE_FIELDS);
    validateOptionalIsoDateField(data, "next_follow_up");
    if (typeof data.name !== "string" || !data.name.trim() ||
        typeof data.phone !== "string" || !data.phone.trim()) {
      fail(400, "VALIDATION_ERROR", "name and phone are required.");
    }
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateLeadStatusTransition(data.status));
    } else {
      data.status = "new";
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const insertPayload: Record<string, unknown> = {
      ...data,
      assigned_to: assignedTo,
      created_by: actor.fullName,
      source: data.source ?? "api",
      designation: data.designation ?? "customer",
      priority: data.priority ?? 3,
    };
    const result = unwrap<any>(await supabase.from("leads")
      .insert(insertPayload).select("*").single());
    return { success: true, data: result };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, LEAD_MUTABLE_FIELDS);
    validateOptionalIsoDateField(data, "next_follow_up");
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateLeadStatusTransition(data.status));
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    data.updated_by = actor.fullName;
    let query = supabase.from("leads").update(data).eq("id", id)
      .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    let existingQuery = supabase.from("leads").select("id, status").eq("id", id)
      .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
    existingQuery = staffScope(existingQuery, actor);
    const existing = unwrap<any>(await existingQuery.maybeSingle());
    if (!existing) fail(404, "NOT_FOUND", "Lead not found.");
    let updateQuery = supabase.from("leads").update({
      status: "deleted",
      deleted_at: new Date().toISOString(),
      deleted_by: actor.userId,
      previous_status: existing.status || "new",
      updated_by: actor.fullName,
    }).eq("id", id).is("deleted_at", null).neq("status", "deleted")
      .not("is_converted", "is", true);
    updateQuery = staffScope(updateQuery, actor);
    const result = unwrap<any>(await updateQuery.select("id").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Lead not found.");
    unwrap(await supabase.from("tasks").update({
      suspended_at: new Date().toISOString(),
      suspension_reason: "Lead deleted — moved to Recycle Bin",
      updated_by: actor.fullName,
    }).eq("lead_id", id).in("status", ["Pending", "In Progress", "Overdue"]).eq("is_deleted", false).is("suspended_at", null));
    return { success: true, message: "Lead moved to Recycle Bin" };
  }

  if (method === "PATCH" && id && subresource === "status") {
    const data = allowedFields(body, new Set(["status"]));
    const status = throwIfInvalidStatus(validateLeadStatusTransition(data.status));
    let query = supabase.from("leads")
      .update({ status, updated_by: actor.fullName })
      .eq("id", id).is("deleted_at", null).neq("status", "deleted")
      .not("is_converted", "is", true);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, data: result };
  }

  fail(404, "NOT_FOUND", "Not found.");
}

async function handleTasks(
  supabase: ApiClient,
  method: string,
  id: string | undefined,
  subresource: string | undefined,
  url: URL,
  body: Record<string, unknown> | null,
  actor: Actor,
): Promise<unknown> {
  if (method === "GET" && !id && !subresource) {
    const range = pageRange(url);
    let query = supabase.from("tasks").select("*", { count: "exact" })
      .eq("is_deleted", false).is("deleted_at", null).neq("status", "deleted");
    const status = url.searchParams.get("status");
    const assignedTo = url.searchParams.get("assigned_to");
    const dueBefore = url.searchParams.get("due_before");
    const dueAfter = url.searchParams.get("due_after");
    const leadId = url.searchParams.get("lead_id");
    if (status) query = query.eq("status", throwIfInvalidStatus(validateTaskStatusValue(status)));
    if (assignedTo) query = query.eq("assigned_to", assignedTo);
    if (dueBefore) query = query.lte("due_date", dueBefore);
    if (dueAfter) query = query.gte("due_date", dueAfter);
    if (leadId) {
      if (!isValidUuid(leadId)) fail(400, "INVALID_ID", "lead_id must be a valid UUID.");
      query = query.or("lead_id.eq." + leadId + ",and(related_entity_type.eq.lead,related_entity_id.eq." + leadId + ")");
    }
    query = staffScope(query, actor)
      .order("created_at", { ascending: false })
      .range(range.from, range.to);
    const result = await query;
    return {
      success: true,
      data: unwrap<any[]>(result) ?? [],
      meta: { total: result.count ?? 0, page: range.page, per_page: range.perPage },
    };
  }

  if (method === "GET" && id && !subresource) {
    let query = supabase.from("tasks").select("*").eq("id", id)
      .eq("is_deleted", false).is("deleted_at", null).neq("status", "deleted");
    query = staffScope(query, actor);
    const data = unwrap<any>(await query.maybeSingle());
    if (!data) fail(404, "NOT_FOUND", "Task not found.");
    return { success: true, data };
  }

  if (method === "POST" && !id) {
    const data = allowedFields(body, TASK_MUTABLE_FIELDS);
    if (typeof data.title !== "string" || !data.title.trim()) {
      fail(400, "VALIDATION_ERROR", "title is required.");
    }
    if (typeof data.due_date !== "string" || !isValidIsoDateOrTimestamp(data.due_date)) {
      fail(400, "VALIDATION_ERROR", "due_date is required and must be a valid ISO date.");
    }
    const priorityResult = validateTaskPriorityValue(data.priority ?? "Medium");
    if (priorityResult.ok === false) {
      fail(priorityResult.error.status, priorityResult.error.code, priorityResult.error.message);
    }
    data.priority = priorityResult.priority;
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateTaskStatusValue(data.status));
    } else data.status = "Pending";
    if (data.lead_id !== undefined && data.lead_id !== null) {
      await assertEntityAccessible(supabase, "leads", data.lead_id, actor);
      const suppliedType = data.related_entity_type, suppliedId = data.related_entity_id;
      if ((suppliedType !== undefined && (typeof suppliedType !== "string" || suppliedType.trim().toLowerCase() !== "lead")) ||
          (suppliedId !== undefined && String(suppliedId).trim() !== String(data.lead_id).trim())) {
        fail(400, "VALIDATION_ERROR", "Conflicting lead_id and related_entity reference.");
      }
      data.related_entity_type = "lead";
      data.related_entity_id = String(data.lead_id).trim();
    } else if (data.related_entity_type !== undefined || data.related_entity_id !== undefined) {
      const related = await verifyRelatedEntityReference(supabase, data.related_entity_type, data.related_entity_id, actor);
      data.related_entity_type = related.entityType;
      data.related_entity_id = related.entityId;
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const insertPayload: Record<string, unknown> = {
      ...data,
      assigned_to: assignedTo,
      created_by: actor.fullName,
    };
    const result = unwrap<any>(await supabase.from("tasks")
      .insert(insertPayload).select("*").single());
    return { success: true, data: result };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, TASK_MUTABLE_FIELDS);
    validateOptionalIsoDateField(data, "due_date");
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateTaskStatusValue(data.status));
    }
    if (data.priority !== undefined) {
      const priorityResult = validateTaskPriorityValue(data.priority);
      if (priorityResult.ok === false) {
        fail(priorityResult.error.status, priorityResult.error.code, priorityResult.error.message);
      }
      data.priority = priorityResult.priority;
    }
    if (data.lead_id !== undefined && data.lead_id !== null) {
      await assertEntityAccessible(supabase, "leads", data.lead_id, actor);
      const suppliedType = data.related_entity_type, suppliedId = data.related_entity_id;
      if ((suppliedType !== undefined && (typeof suppliedType !== "string" || suppliedType.trim().toLowerCase() !== "lead")) ||
          (suppliedId !== undefined && String(suppliedId).trim() !== String(data.lead_id).trim())) {
        fail(400, "VALIDATION_ERROR", "Conflicting lead_id and related_entity reference.");
      }
      data.related_entity_type = "lead";
      data.related_entity_id = String(data.lead_id).trim();
    } else if (data.related_entity_type !== undefined || data.related_entity_id !== undefined) {
      let rawType = data.related_entity_type, rawId = data.related_entity_id;
      if (rawType === undefined || rawId === undefined) {
        let existingQuery = supabase.from("tasks")
          .select("related_entity_type, related_entity_id")
          .eq("id", id).eq("is_deleted", false).is("deleted_at", null).neq("status", "deleted");
        existingQuery = staffScope(existingQuery, actor);
        const existing = unwrap<any>(await existingQuery.maybeSingle());
        if (!existing) fail(404, "NOT_FOUND", "Task not found.");
        if (rawType === undefined) rawType = existing.related_entity_type;
        if (rawId === undefined) rawId = existing.related_entity_id;
      }
      const related = await verifyRelatedEntityReference(supabase, rawType, rawId, actor);
      data.related_entity_type = related.entityType;
      data.related_entity_id = related.entityId;
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    data.updated_by = actor.fullName;
    let query = supabase.from("tasks").update(data).eq("id", id)
      .eq("is_deleted", false).is("deleted_at", null).neq("status", "deleted");
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Task not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    let query = supabase.from("tasks").update({
      is_deleted: true,
      deleted_at: new Date().toISOString(),
      deleted_by: actor.fullName,
      updated_by: actor.fullName,
    }).eq("id", id).eq("is_deleted", false).is("deleted_at", null)
      .neq("status", "deleted");
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("id").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Task not found.");
    return { success: true, message: "Task deleted" };
  }

  if (method === "PATCH" && id && subresource === "complete") {
    allowedFields(body, new Set(), true);
    let query = supabase.from("tasks")
      .update({
        status: "Completed",
        completed_at: new Date().toISOString(),
        updated_by: actor.fullName,
      })
      .eq("id", id).eq("is_deleted", false).is("deleted_at", null)
      .neq("status", "deleted");
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Task not found.");
    return { success: true, data: result };
  }

  fail(404, "NOT_FOUND", "Not found.");
}

async function handleReminders(
  supabase: ApiClient,
  method: string,
  id: string | undefined,
  subresource: string | undefined,
  url: URL,
  body: Record<string, unknown> | null,
  actor: Actor,
): Promise<unknown> {
  if (method === "GET" && !id && !subresource) {
    const range = pageRange(url);
    let query = supabase.from("reminders").select("*", { count: "exact" });
    const assignedTo = url.searchParams.get("assigned_to");
    const fromDate = url.searchParams.get("from_date");
    const toDate = url.searchParams.get("to_date");
    const entityId = url.searchParams.get("lead_id") || url.searchParams.get("entity_id");
    if (assignedTo) query = query.eq("assigned_to", assignedTo);
    if (fromDate) query = query.gte("reminder_datetime", fromDate);
    if (toDate) query = query.lte("reminder_datetime", toDate);
    if (entityId) {
      if (!isValidUuid(entityId)) fail(400, "INVALID_ID", "entity_id must be a valid UUID.");
      query = query.eq("entity_id", entityId);
    }
    query = staffScope(query, actor)
      .order("reminder_datetime", { ascending: true })
      .range(range.from, range.to);
    const result = await query;
    return {
      success: true,
      data: unwrap<any[]>(result) ?? [],
      meta: { total: result.count ?? 0, page: range.page, per_page: range.perPage },
    };
  }

  if (method === "POST" && !id) {
    const data = allowedFields(body, REMINDER_CREATE_FIELDS);
    if (typeof data.title !== "string" || !data.title.trim() ||
        typeof data.reminder_datetime !== "string" || !data.reminder_datetime.trim()) {
      fail(400, "VALIDATION_ERROR", "title and reminder_datetime are required.");
    }
    validateOptionalIsoDateField(data, "reminder_datetime");
    validateOptionalIsoDateField(data, "recurrence_end_date");
    if (!isValidUuid(data.entity_id)) {
      fail(400, "INVALID_ID", "entity_id must be a valid UUID.");
    }
    const entityType = data.entity_type ?? "lead";
    const validatedEntity = validateReminderEntityType(entityType);
    if (validatedEntity.ok === false) {
      fail(validatedEntity.error.status, validatedEntity.error.code, validatedEntity.error.message);
    }
    const tableByType: Record<string, "leads" | "customers" | "professionals" | "quotations"> = {
      lead: "leads",
      customer: "customers",
      professional: "professionals",
      quotation: "quotations",
    };
    await assertEntityAccessible(supabase, tableByType[validatedEntity.entityType], data.entity_id, actor);
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const insertPayload: Record<string, unknown> = {
      ...data,
      entity_type: validatedEntity.entityType,
      assigned_to: assignedTo,
      created_by: actor.fullName,
      is_recurring: data.is_recurring ?? false,
    };
    const result = unwrap<any>(await supabase.from("reminders")
      .insert(insertPayload).select("*").single());
    return { success: true, data: result };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, REMINDER_UPDATE_FIELDS);
    validateOptionalIsoDateField(data, "reminder_datetime");
    validateOptionalIsoDateField(data, "snooze_until");
    validateOptionalIsoDateField(data, "recurrence_end_date");
    let existingQuery = supabase.from("reminders").select("id, entity_type, is_auto_task_reminder").eq("id", id);
    existingQuery = staffScope(existingQuery, actor);
    const existing = unwrap<any>(await existingQuery.maybeSingle());
    if (!existing) fail(404, "NOT_FOUND", "Reminder not found.");
    const entityType = String(existing.entity_type || "").trim().toLowerCase();
    if (entityType === "task" || entityType === "tasks" || existing.is_auto_task_reminder === true) {
      fail(400, "TASK_REMINDER_FORBIDDEN", "Task reminders are managed by the task lifecycle and cannot be modified or deleted via /v1/reminders.");
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    let query = supabase.from("reminders").update(data).eq("id", id)
      .neq("entity_type", "task").neq("entity_type", "tasks")
      .not("is_auto_task_reminder", "is", true);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Reminder not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    let existingQuery = supabase.from("reminders").select("id, entity_type, is_auto_task_reminder").eq("id", id);
    existingQuery = staffScope(existingQuery, actor);
    const existing = unwrap<any>(await existingQuery.maybeSingle());
    if (!existing) fail(404, "NOT_FOUND", "Reminder not found.");
    const entityType = String(existing.entity_type || "").trim().toLowerCase();
    if (entityType === "task" || entityType === "tasks" || existing.is_auto_task_reminder === true) {
      fail(400, "TASK_REMINDER_FORBIDDEN", "Task reminders are managed by the task lifecycle and cannot be modified or deleted via /v1/reminders.");
    }
    let query = supabase.from("reminders").delete().eq("id", id)
      .neq("entity_type", "task").neq("entity_type", "tasks")
      .not("is_auto_task_reminder", "is", true);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("id").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Reminder not found.");
    return { success: true, message: "Reminder deleted" };
  }

  fail(404, "NOT_FOUND", "Not found.");
}

function quotationItemsPayload(rawItems: unknown): Record<string, unknown>[] {
  if (rawItems === undefined) return [];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    fail(400, "INVALID_QUOTATION_ITEMS", "items must be an array of at most 100 entries.");
  }
  const itemFields = new Set([
    "item_name", "name", "quantity", "rate", "unit", "amount", "description",
  ]);
  return rawItems.map((rawItem) => {
    const item = allowedFields(rawItem, itemFields);
    const itemName = item.item_name ?? item.name;
    if (typeof itemName !== "string" || !itemName.trim()) {
      fail(400, "INVALID_QUOTATION_ITEMS", "Each quotation item requires an item name.");
    }
    const quantity = item.quantity ?? 1;
    const rate = item.rate ?? 0;
    const amount = item.amount ?? (Number(quantity) * Number(rate));
    if (
      typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0 ||
      typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 ||
      typeof amount !== "number" || !Number.isFinite(amount) || amount < 0
    ) {
      fail(400, "INVALID_QUOTATION_ITEMS", "Quotation item quantities and amounts must be valid numbers.");
    }
    return {
      item_name: itemName.trim(),
      quantity,
      rate,
      unit: typeof item.unit === "string" ? item.unit : "pcs",
      amount,
      description: typeof item.description === "string" ? item.description : null,
    };
  });
}

async function handleQuotations(
  supabase: ApiClient,
  method: string,
  id: string | undefined,
  subresource: string | undefined,
  url: URL,
  body: Record<string, unknown> | null,
  actor: Actor,
): Promise<unknown> {
  if (method === "GET" && !id && !subresource) {
    const range = pageRange(url);
    let query = supabase.from("quotations")
      .select("*, quotation_items(*)", { count: "exact" });
    const status = url.searchParams.get("status");
    const createdAfter = url.searchParams.get("created_after");
    const clientId = url.searchParams.get("lead_id") || url.searchParams.get("client_id");
    if (status) query = query.eq("status", status);
    if (createdAfter) query = query.gte("created_at", createdAfter);
    if (clientId) {
      if (!isValidUuid(clientId)) fail(400, "INVALID_ID", "client_id must be a valid UUID.");
      query = query.eq("client_id", clientId);
    }
    query = staffScope(query, actor)
      .order("created_at", { ascending: false })
      .range(range.from, range.to);
    const result = await query;
    return {
      success: true,
      data: unwrap<any[]>(result) ?? [],
      meta: { total: result.count ?? 0, page: range.page, per_page: range.perPage },
    };
  }

  if (method === "GET" && id && !subresource) {
    let query = supabase.from("quotations")
      .select("*, quotation_items(*)").eq("id", id);
    query = staffScope(query, actor);
    const data = unwrap<any>(await query.maybeSingle());
    if (!data) fail(404, "NOT_FOUND", "Quotation not found.");
    return { success: true, data };
  }

  if (method === "POST" && !id) {
    const rawBody = body as Record<string, unknown>;
    const items = quotationItemsPayload(rawBody.items);
    const rowBody = { ...rawBody };
    delete rowBody.items;
    const data = allowedFields(rowBody, QUOTATION_MUTABLE_FIELDS);
    validateOptionalIsoDateField(data, "quotation_date");
    validateOptionalIsoDateField(data, "valid_until");
    if (typeof data.client_name !== "string" || !data.client_name.trim()) {
      fail(400, "VALIDATION_ERROR", "client_name is required.");
    }
    const status = data.status === undefined
      ? "draft"
      : throwIfInvalidStatus(validateQuotationStatusValue(data.status));
    const clientTypeRaw = data.client_type ?? "lead";
    if (typeof clientTypeRaw !== "string" || !VALID_API_QUOTATION_CLIENT_TYPES.has(clientTypeRaw.trim().toLowerCase())) {
      fail(400, "INVALID_CLIENT_TYPE", "client_type must be lead or customer.");
    }
    const clientType = clientTypeRaw.trim().toLowerCase();
    if (data.client_id !== undefined && data.client_id !== null) {
      await assertEntityAccessible(supabase, clientType === "customer" ? "customers" : "leads", data.client_id, actor);
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const insertPayload: Record<string, unknown> = {
      ...data,
      status,
      assigned_to: assignedTo,
      created_by: actor.fullName,
      client_type: clientType,
      quotation_date: data.quotation_date ?? getIstDateString(),
      subtotal: data.subtotal ?? 0,
      gst_percentage: data.gst_percentage ?? 18,
      gst_amount: data.gst_amount ?? 0,
      total: data.total ?? 0,
      freight_amount: data.freight_amount ?? 0,
      freight_taxable: data.freight_taxable ?? false,
    };
    const quotation = unwrap<any>(await supabase.from("quotations")
      .insert(insertPayload).select("*").single());

    if (items.length > 0) {
      try {
        unwrap(await supabase.from("quotation_items").insert(items.map((item, index) => ({
          ...item,
          quotation_id: quotation.id,
          sort_order: index,
        }))));
      } catch (error) {
        try {
          const rollback = await supabase.from("quotations").delete().eq("id", quotation.id);
          if (rollback.error) console.error("[api] quotation header rollback failed", {
            method,
            path: url.pathname,
            code: typeof rollback.error.code === "string" ? rollback.error.code : undefined,
          });
        } catch (rollbackError) {
          const rollbackErrorRecord = rollbackError && typeof rollbackError === "object"
            ? rollbackError as { code?: unknown }
            : null;
          console.error("[api] quotation header rollback failed", {
            method,
            path: url.pathname,
            code: typeof rollbackErrorRecord?.code === "string" ? rollbackErrorRecord.code : undefined,
          });
        }
        throw error;
      }
    }
    return { success: true, data: quotation };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, QUOTATION_MUTABLE_FIELDS);
    validateOptionalIsoDateField(data, "quotation_date");
    validateOptionalIsoDateField(data, "valid_until");
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateQuotationStatusValue(data.status));
    }
    if (data.client_id !== undefined || data.client_type !== undefined) {
      let existingQuery = supabase.from("quotations").select("client_type, client_id").eq("id", id);
      existingQuery = staffScope(existingQuery, actor);
      const existing = unwrap<any>(await existingQuery.maybeSingle());
      if (!existing) fail(404, "NOT_FOUND", "Quotation not found.");
      const effectiveClientType = data.client_type !== undefined ? data.client_type : existing.client_type;
      if (typeof effectiveClientType !== "string" ||
          !VALID_API_QUOTATION_CLIENT_TYPES.has(effectiveClientType.trim().toLowerCase())) {
        fail(400, "INVALID_CLIENT_TYPE", "client_type must be lead or customer.");
      }
      const normalizedClientType = effectiveClientType.trim().toLowerCase();
      const effectiveClientId = data.client_id !== undefined ? data.client_id : existing.client_id;
      if (effectiveClientId !== undefined && effectiveClientId !== null) {
        await assertEntityAccessible(supabase, normalizedClientType === "customer" ? "customers" : "leads", effectiveClientId, actor);
      }
      if (data.client_type !== undefined) data.client_type = normalizedClientType;
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    let query = supabase.from("quotations").update(data).eq("id", id);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Quotation not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    let query = supabase.from("quotations").delete().eq("id", id);
    query = staffScope(query, actor);
    const deleted = unwrap<any>(await query.select("id").maybeSingle());
    if (!deleted) fail(404, "NOT_FOUND", "Quotation not found.");
    return { success: true, message: "Quotation deleted" };
  }

  fail(404, "NOT_FOUND", "Not found.");
}

async function handleActivity(
  supabase: ApiClient,
  method: string,
  url: URL,
  body: Record<string, unknown> | null,
  actor: Actor,
): Promise<unknown> {
  if (method === "GET") {
    const range = pageRange(url);
    let query = supabase.from("activity_log").select("*", { count: "exact" });
    const leadId = url.searchParams.get("lead_id");
    const activityType = url.searchParams.get("activity_type");
    const fromDate = url.searchParams.get("from_date");
    const toDate = url.searchParams.get("to_date");
    if (leadId) {
      if (!isValidUuid(leadId)) fail(400, "INVALID_ID", "lead_id must be a valid UUID.");
      query = query.eq("lead_id", leadId);
    }
    if (activityType) query = query.eq("activity_type", activityType);
    if (fromDate) query = query.gte("activity_timestamp", fromDate);
    if (toDate) query = query.lte("activity_timestamp", toDate);
    query = activityOwnerScope(query, actor)
      .order("activity_timestamp", { ascending: false })
      .range(range.from, range.to);
    const result = await query;
    return {
      success: true,
      data: unwrap<any[]>(result) ?? [],
      meta: { total: result.count ?? 0, page: range.page, per_page: range.perPage },
    };
  }

  if (method === "POST") {
    const data = allowedFields(body, ACTIVITY_CREATE_FIELDS);
    if (
      typeof data.title !== "string" || !data.title.trim() ||
      typeof data.activity_type !== "string" || !data.activity_type.trim()
    ) {
      fail(400, "VALIDATION_ERROR", "title and activity_type are required.");
    }
    const activityType = validateExternalActivityType(data.activity_type);
    if (activityType.ok === false) fail(activityType.error.status, activityType.error.code, activityType.error.message);
    data.activity_type = activityType.activityType;
    await verifyActivityReferences(supabase, data, actor);
    const insertPayload: Record<string, unknown> = {
      ...data,
      activity_category: data.activity_category ?? "general",
      metadata: sanitizeExternalActivityMetadata(data.metadata),
      user_id: actor.userId,
      user_name: actor.fullName,
    };
    const result = unwrap<any>(await supabase.from("activity_log")
      .insert(insertPayload).select("*").single());
    return { success: true, data: result };
  }

  fail(404, "NOT_FOUND", "Not found.");
}

async function handleStaff(supabase: ApiClient, actor: Actor): Promise<unknown> {
  let query = supabase.from("profiles")
    .select("id, email, full_name, phone, is_active")
    .eq("is_active", true);
  if (!isPrivilegedApiRole(actor.role)) query = query.eq("id", actor.userId);
  const data = unwrap<any[]>(await query);
  return { success: true, data: data ?? [] };
}

async function handleSearch(
  supabase: ApiClient,
  url: URL,
  actor: Actor,
): Promise<unknown> {
  const rawSearch = url.searchParams.get("q");
  if (!rawSearch) fail(400, "VALIDATION_ERROR", "q parameter is required.");
  const filter = buildSafeIlikeOrFilter(
    ["name", "phone", "email", "firm_name"],
    rawSearch,
  );
  if (filter === null) fail(400, "INVALID_SEARCH", "Search query is empty after sanitization.");

  let query = supabase.from("leads")
    .select("id, name, phone, email, firm_name, status, assigned_to")
    .is("deleted_at", null).neq("status", "deleted")
    .not("is_converted", "is", true)
    .or(filter);
  query = staffScope(query, actor).limit(20);
  return { success: true, data: unwrap<any[]>(await query) ?? [] };
}

async function handleStats(supabase: ApiClient, actor: Actor): Promise<unknown> {
  let leadsQuery = supabase.from("leads")
    .select("id", { count: "exact", head: true })
    .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
  leadsQuery = staffScope(leadsQuery, actor);
  const leadStatuses = ["new", "in-progress", "quoted", "on-hold", "pending_lost", "lost"];
  const statusQueries = leadStatuses.map(async (status) => {
    let query = supabase.from("leads")
      .select("id", { count: "exact", head: true })
      .eq("status", status)
      .is("deleted_at", null).neq("status", "deleted").not("is_converted", "is", true);
    query = staffScope(query, actor);
    const result = await query;
    if (result.error) throw result.error;
    return [status, result.count ?? 0] as const;
  });
  let tasksQuery = supabase.from("tasks")
    .select("id", { count: "exact", head: true })
    .in("status", ["Pending", "In Progress"])
    .eq("is_deleted", false).is("deleted_at", null).neq("status", "deleted");
  tasksQuery = staffScope(tasksQuery, actor);
  const { startIso, endIso } = getIstDayBoundsIso();
  let remindersQuery = supabase.from("reminders")
    .select("id", { count: "exact", head: true })
    .eq("is_dismissed", false)
    .gte("reminder_datetime", startIso).lt("reminder_datetime", endIso);
  remindersQuery = staffScope(remindersQuery, actor);
  const [leadsResult, tasksResult, remindersResult, statusResults] = await Promise.all([
    leadsQuery, tasksQuery, remindersQuery, Promise.all(statusQueries),
  ]);
  if (leadsResult.error) throw leadsResult.error;
  if (tasksResult.error) throw tasksResult.error;
  if (remindersResult.error) throw remindersResult.error;
  const leadsByStatus: Record<string, number> = {};
  for (const [status, count] of statusResults) {
    if (count > 0) leadsByStatus[status] = count;
  }
  return {
    success: true,
    data: {
      total_leads: leadsResult.count ?? 0,
      leads_by_status: leadsByStatus,
      pending_tasks: tasksResult.count ?? 0,
      reminders_today: remindersResult.count ?? 0,
    },
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: { ...corsHeaders, ...securityHeaders },
    });
  }

  const url = new URL(req.url);
  const path = url.pathname;
  let rateHeaders: Record<string, string> = {};

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );
    const actor = await authenticateApiKey(supabase, req.headers.get("Authorization"));
    const rateResult = await checkRateLimit(supabase, actor.keyId);
    rateHeaders = rateLimitHeaders(rateResult.remaining, rateResult.resetAt);
    if (!rateResult.allowed) {
      return jsonRes({
        success: false, error: "Rate limit exceeded.", code: "RATE_LIMITED",
        retry_after: Math.max(1, rateResult.resetAt - Math.floor(Date.now() / 1000)),
      }, 429, rateHeaders);
    }
    try {
      unwrap(await supabase.from("api_keys")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", actor.keyId));
    } catch (lastUsedError) {
      const lastUsedErrorRecord = lastUsedError && typeof lastUsedError === "object"
        ? lastUsedError as { code?: unknown }
        : null;
      console.error("[api] api key last_used_at update failed", {
        method: req.method,
        path,
        code: typeof lastUsedErrorRecord?.code === "string" ? lastUsedErrorRecord.code : undefined,
      });
    }

    if (isReadOnlyApiRole(actor.role) && req.method !== "GET") fail(403, "READ_ONLY_KEY", "This API key is read-only.");
    if (req.method === "DELETE" && !isPrivilegedApiRole(actor.role)) fail(403, "ADMIN_REQUIRED", "Administrator access is required for DELETE.");

    const pathParts = path.split("/").filter(Boolean);
    const v1Index = pathParts.lastIndexOf("v1");
    if (v1Index === -1) fail(404, "NOT_FOUND", "Invalid API path. Use /v1/...");
    const normalizedParts = pathParts.slice(v1Index);
    const resource = normalizedParts[1];
    const id = normalizedParts[2];
    const subresource = normalizedParts[3];

    if (!resource) fail(404, "NOT_FOUND", "Not found.");
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(req.method)) fail(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
    const idResources = new Set(["leads", "tasks", "reminders", "quotations"]);
    if (id && idResources.has(resource) && !isValidUuid(id)) fail(400, "INVALID_ID", "Path id must be a valid UUID.");
    if (subresource !== undefined &&
        !((resource === "leads" && subresource === "status") || (resource === "tasks" && subresource === "complete"))) {
      fail(404, "NOT_FOUND", "Not found.");
    }
    if (normalizedParts.length > 4) fail(404, "NOT_FOUND", "Not found.");

    for (const parameter of ["created_after", "created_before", "due_before", "due_after", "from_date", "to_date"]) {
      const value = url.searchParams.get(parameter);
      if (value !== null && !isValidIsoDateOrTimestamp(value)) {
        fail(400, "INVALID_DATE", `${parameter} must be a valid ISO date or timestamp.`);
      }
    }

    const body = ["POST", "PUT", "PATCH"].includes(req.method)
      ? await parseJsonObjectBody(req, {
        allowEmpty: resource === "tasks" && subresource === "complete" && req.method === "PATCH",
      })
      : null;

    let result: unknown;
    switch (resource) {
      case "leads":
        result = await handleLeads(supabase, req.method, id, subresource, url, body, actor);
        break;
      case "tasks":
        result = await handleTasks(supabase, req.method, id, subresource, url, body, actor);
        break;
      case "reminders":
        result = await handleReminders(supabase, req.method, id, subresource, url, body, actor);
        break;
      case "quotations":
        result = await handleQuotations(supabase, req.method, id, subresource, url, body, actor);
        break;
      case "activity":
        if (id) fail(404, "NOT_FOUND", "Not found.");
        result = await handleActivity(supabase, req.method, url, body, actor);
        break;
      case "staff":
        if (id) fail(404, "NOT_FOUND", "Not found.");
        if (req.method !== "GET") fail(404, "NOT_FOUND", "Not found.");
        result = await handleStaff(supabase, actor);
        break;
      case "search":
        if (id) fail(404, "NOT_FOUND", "Not found.");
        if (req.method !== "GET") fail(404, "NOT_FOUND", "Not found.");
        result = await handleSearch(supabase, url, actor);
        break;
      case "stats":
        if (id) fail(404, "NOT_FOUND", "Not found.");
        if (req.method !== "GET") fail(404, "NOT_FOUND", "Not found.");
        result = await handleStats(supabase, actor);
        break;
      default:
        fail(404, "NOT_FOUND", "Not found.");
    }

    return jsonRes(result, 200, rateHeaders);
  } catch (error) {
    const record = error && typeof error === "object"
      ? error as { code?: unknown }
      : null;
    const code = error instanceof ApiHttpError
      ? error.code
      : typeof record?.code === "string" ? record.code : undefined;
    console.error("[api]", { method: req.method, path, code });

    if (error instanceof ApiHttpError) {
      return jsonRes({
        success: false,
        error: error.message,
        code: error.code,
        ...(error.rejectedFields ? { rejected_fields: error.rejectedFields } : {}),
      }, error.status, rateHeaders);
    }

    const safeError = toSafeApiError(error);
    return jsonRes({
      success: false,
      error: safeError.message,
      code: safeError.code,
    }, safeError.status, rateHeaders);
  }
});
