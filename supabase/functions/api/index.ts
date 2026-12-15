import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  ACTIVITY_CREATE_FIELDS,
  LEAD_MUTABLE_FIELDS,
  MAX_API_BODY_BYTES,
  QUOTATION_MUTABLE_FIELDS,
  REMINDER_CREATE_FIELDS,
  REMINDER_UPDATE_FIELDS,
  TASK_MUTABLE_FIELDS,
  assertCanonicalStaffName,
  buildSafeIlikeOrFilter,
  buildStaffScopeOrFilter,
  isPrivilegedApiRole,
  isReadOnlyApiRole,
  isValidUuid,
  parseBearerToken,
  parsePagination,
  pickAllowedFields,
  quotePostgrestValue,
  sanitizeExternalActivityMetadata,
  toSafeApiError,
  validateLeadStatusTransition,
  validateQuotationStatusValue,
  validateReminderEntityType,
  validateTaskStatusValue,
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

type ApiClient = ReturnType<typeof createClient>;
type Actor = {
  keyId: string;
  userId: string;
  fullName: string;
  role: string;
};

class ApiHttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status: number, code: string, message: string): never {
  throw new ApiHttpError(status, code, message);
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

  const [profile, roleRecord] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, is_active")
      .eq("id", keyRecord.user_id)
      .maybeSingle(),
    supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", keyRecord.user_id)
      .maybeSingle(),
  ]);

  const profileData = unwrap<any>(profile);
  const roleData = unwrap<any>(roleRecord);
  const fullName = assertCanonicalStaffName(profileData?.full_name);
  if (
    !profileData ||
    profileData.is_active !== true ||
    fullName === null ||
    !roleData ||
    typeof roleData.role !== "string" ||
    !roleData.role.trim()
  ) {
    fail(403, "API_KEY_OWNER_INVALID", "The API key owner is not an active staff profile.");
  }

  return {
    keyId: keyRecord.id,
    userId: keyRecord.user_id,
    fullName,
    role: roleData.role.trim(),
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

  unwrap(await supabase.from("api_rate_limits").insert({
    key_id: keyId,
    window_start: windowStart.toISOString(),
    request_count: 1,
  }));
  return { allowed: true, remaining: RATE_LIMIT - 1, resetAt };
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

async function parseJsonObjectBody(req: Request): Promise<Record<string, unknown>> {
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

function allowedFields(
  body: unknown,
  allowlist: ReadonlySet<string>,
  allowEmpty = false,
): Record<string, unknown> {
  const picked = pickAllowedFields(body, allowlist, { allowEmpty });
  if (picked.ok === false) {
    fail(picked.error.status, picked.error.code, picked.error.message);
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
  if (rawValue.trim() === "Unassigned") return "Unassigned";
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
  if (!isValidUuid(entityId)) {
    fail(400, "INVALID_ID", "A referenced entity id must be a valid UUID.");
  }

  const makeQuery = (scoped: boolean) => {
    let query = supabase.from(table).select("id, assigned_to, created_by").eq("id", entityId);
    if (table === "leads") {
      query = query.is("deleted_at", null).neq("status", "deleted");
    }
    if (scoped && !isPrivilegedApiRole(actor.role)) {
      query = query.or(buildStaffScopeOrFilter(actor.fullName));
    }
    return query.maybeSingle();
  };

  const existing = unwrap<any>(await makeQuery(false));
  if (!existing) fail(404, "NOT_FOUND", "The referenced entity was not found.");
  if (!isPrivilegedApiRole(actor.role)) {
    const accessible = unwrap<any>(await makeQuery(true));
    if (!accessible) fail(403, "FORBIDDEN", "The referenced entity is not accessible to this API key.");
  }
}

async function verifyActivityReferences(
  supabase: ApiClient,
  body: Record<string, unknown>,
  actor: Actor,
): Promise<void> {
  if (body.lead_id !== undefined && body.lead_id !== null) {
    await assertEntityAccessible(supabase, "leads", body.lead_id, actor);
  }
  if (body.customer_id !== undefined && body.customer_id !== null) {
    await assertEntityAccessible(supabase, "customers", body.customer_id, actor);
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
      .is("deleted_at", null).neq("status", "deleted");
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
    if (priority) query = query.eq("priority", Number.parseInt(priority, 10));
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
      .is("deleted_at", null).neq("status", "deleted");
    query = staffScope(query, actor);
    const data = unwrap<any>(await query.maybeSingle());
    if (!data) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, data };
  }

  if (method === "POST" && !id) {
    const data = allowedFields(body, LEAD_MUTABLE_FIELDS);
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
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateLeadStatusTransition(data.status));
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    data.updated_by = actor.fullName;
    let query = supabase.from("leads").update(data).eq("id", id)
      .is("deleted_at", null).neq("status", "deleted");
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    const result = unwrap<any>(await supabase.from("leads").delete()
      .eq("id", id).is("deleted_at", null).neq("status", "deleted")
      .select("id").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Lead not found.");
    return { success: true, message: "Lead deleted" };
  }

  if (method === "PATCH" && id && subresource === "status") {
    const data = allowedFields(body, new Set(["status"]));
    const status = throwIfInvalidStatus(validateLeadStatusTransition(data.status));
    let query = supabase.from("leads")
      .update({ status, updated_by: actor.fullName })
      .eq("id", id).is("deleted_at", null).neq("status", "deleted");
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
    if (status) query = query.eq("status", status);
    if (assignedTo) query = query.eq("assigned_to", assignedTo);
    if (dueBefore) query = query.lte("due_date", dueBefore);
    if (dueAfter) query = query.gte("due_date", dueAfter);
    if (leadId) {
      if (!isValidUuid(leadId)) fail(400, "INVALID_ID", "lead_id must be a valid UUID.");
      query = query.eq("related_entity_id", leadId);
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
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateTaskStatusValue(data.status));
    } else {
      data.status = "pending";
    }
    if (data.lead_id !== undefined && data.lead_id !== null) {
      await assertEntityAccessible(supabase, "leads", data.lead_id, actor);
      data.related_entity_id = data.related_entity_id ?? data.lead_id;
      data.related_entity_type = "lead";
    }
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const insertPayload: Record<string, unknown> = {
      ...data,
      assigned_to: assignedTo,
      created_by: actor.fullName,
      priority: data.priority ?? "medium",
    };
    const result = unwrap<any>(await supabase.from("tasks")
      .insert(insertPayload).select("*").single());
    return { success: true, data: result };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, TASK_MUTABLE_FIELDS);
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateTaskStatusValue(data.status));
    }
    if (data.lead_id !== undefined && data.lead_id !== null) {
      await assertEntityAccessible(supabase, "leads", data.lead_id, actor);
      data.related_entity_id = data.related_entity_id ?? data.lead_id;
      data.related_entity_type = "lead";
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
    const result = unwrap<any>(await supabase.from("tasks").delete()
      .eq("id", id).eq("is_deleted", false).is("deleted_at", null)
      .neq("status", "deleted").select("id").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Task not found.");
    return { success: true, message: "Task deleted" };
  }

  if (method === "PATCH" && id && subresource === "complete") {
    allowedFields(body, new Set(), true);
    let query = supabase.from("tasks")
      .update({
        status: "completed",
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
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, false);
    if (assignedTo !== undefined) data.assigned_to = assignedTo;
    let query = supabase.from("reminders").update(data).eq("id", id);
    query = staffScope(query, actor);
    const result = unwrap<any>(await query.select("*").maybeSingle());
    if (!result) fail(404, "NOT_FOUND", "Reminder not found.");
    return { success: true, data: result };
  }

  if (method === "DELETE" && id && !subresource) {
    const result = unwrap<any>(await supabase.from("reminders").delete()
      .eq("id", id).select("id").maybeSingle());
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
    if (typeof data.client_name !== "string" || !data.client_name.trim()) {
      fail(400, "VALIDATION_ERROR", "client_name is required.");
    }
    const status = data.status === undefined
      ? "draft"
      : throwIfInvalidStatus(validateQuotationStatusValue(data.status));
    const assignedTo = await resolveAssignee(supabase, data.assigned_to, actor, true);
    const quotationNumber = data.quotation_number ??
      ("QT-" + Date.now().toString(36).toUpperCase());
    const insertPayload: Record<string, unknown> = {
      ...data,
      quotation_number: quotationNumber,
      status,
      assigned_to: assignedTo,
      created_by: actor.fullName,
      client_type: data.client_type ?? "lead",
      quotation_date: data.quotation_date ?? new Date().toISOString().slice(0, 10),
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
      unwrap(await supabase.from("quotation_items").insert(items.map((item, index) => ({
        ...item,
        quotation_id: quotation.id,
        sort_order: index,
      }))));
    }
    return { success: true, data: quotation };
  }

  if (method === "PUT" && id && !subresource) {
    const data = allowedFields(body, QUOTATION_MUTABLE_FIELDS);
    if (data.status !== undefined) {
      data.status = throwIfInvalidStatus(validateQuotationStatusValue(data.status));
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
    const existing = unwrap<any>(await supabase.from("quotations")
      .select("id").eq("id", id).maybeSingle());
    if (!existing) fail(404, "NOT_FOUND", "Quotation not found.");
    unwrap(await supabase.from("quotation_items").delete().eq("quotation_id", id));
    unwrap(await supabase.from("quotations").delete().eq("id", id));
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
    .or(filter);
  query = staffScope(query, actor).limit(20);
  return { success: true, data: unwrap<any[]>(await query) ?? [] };
}

async function handleStats(supabase: ApiClient, actor: Actor): Promise<unknown> {
  let leadsQuery = supabase.from("leads").select("status", { count: "exact" })
    .is("deleted_at", null).neq("status", "deleted");
  leadsQuery = staffScope(leadsQuery, actor);

  let tasksQuery = supabase.from("tasks").select("id")
    .eq("status", "pending").eq("is_deleted", false)
    .is("deleted_at", null).neq("status", "deleted");
  tasksQuery = staffScope(tasksQuery, actor);

  const today = new Date().toISOString().slice(0, 10);
  let remindersQuery = supabase.from("reminders").select("id")
    .eq("is_dismissed", false).gte("reminder_datetime", today);
  remindersQuery = staffScope(remindersQuery, actor);

  const [leadsResult, tasksResult, remindersResult] = await Promise.all([
    leadsQuery,
    tasksQuery,
    remindersQuery,
  ]);
  const leads = unwrap<any[]>(leadsResult) ?? [];
  const tasks = unwrap<any[]>(tasksResult) ?? [];
  const reminders = unwrap<any[]>(remindersResult) ?? [];
  const statusCounts: Record<string, number> = {};
  for (const lead of leads) {
    const status = typeof lead.status === "string" ? lead.status : "unknown";
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }

  return {
    success: true,
    data: {
      total_leads: leadsResult.count ?? 0,
      leads_by_status: statusCounts,
      pending_tasks: tasks.length,
      reminders_today: reminders.length,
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
    const pathParts = path.split("/").filter(Boolean);
    const v1Index = pathParts.lastIndexOf("v1");
    if (v1Index === -1) {
      fail(404, "NOT_FOUND", "Invalid API path. Use /v1/...");
    }
    const normalizedParts = pathParts.slice(v1Index);
    const resource = normalizedParts[1];
    const id = normalizedParts[2];
    const subresource = normalizedParts[3];

    if (!resource) fail(404, "NOT_FOUND", "Not found.");
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      fail(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
    }

    const idResources = new Set(["leads", "tasks", "reminders", "quotations"]);
    if (id && idResources.has(resource) && !isValidUuid(id)) {
      fail(400, "INVALID_ID", "Path id must be a valid UUID.");
    }
    if (
      subresource !== undefined &&
      !((resource === "leads" && subresource === "status") ||
        (resource === "tasks" && subresource === "complete"))
    ) {
      fail(404, "NOT_FOUND", "Not found.");
    }
    if (normalizedParts.length > 4) fail(404, "NOT_FOUND", "Not found.");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );
    const actor = await authenticateApiKey(supabase, req.headers.get("Authorization"));

    if (isReadOnlyApiRole(actor.role) && req.method !== "GET") {
      fail(403, "READ_ONLY_KEY", "This API key is read-only.");
    }
    if (req.method === "DELETE" && !isPrivilegedApiRole(actor.role)) {
      fail(403, "ADMIN_REQUIRED", "Administrator access is required for DELETE.");
    }

    unwrap(await supabase.from("api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", actor.keyId));

    const rateResult = await checkRateLimit(supabase, actor.keyId);
    rateHeaders = rateLimitHeaders(rateResult.remaining, rateResult.resetAt);
    if (!rateResult.allowed) {
      return jsonRes({
        success: false,
        error: "Rate limit exceeded.",
        code: "RATE_LIMITED",
        retry_after: Math.max(1, rateResult.resetAt - Math.floor(Date.now() / 1000)),
      }, 429, rateHeaders);
    }

    const body = ["POST", "PUT", "PATCH"].includes(req.method)
      ? await parseJsonObjectBody(req)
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
