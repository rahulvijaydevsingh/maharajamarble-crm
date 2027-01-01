import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyInternalSecret } from "../_shared/internalSecretAuth.ts";
import { toAuditFlaggedBoolean } from "../_shared/siteVisitAudit.ts";
import { resolveActiveProfilesByRoles } from "../_shared/staffRecipients.ts";
import {
  interpolateLeadTokens,
  resolveLinkedLeadIdFromRow,
  shouldSkipFieldUpdate,
} from "../_shared/dealReadyAutomation.ts";

// Leads in these statuses, or a soft-deleted/converted lead, must never
// receive new Delivery tasks or Deal Ready notifications.
const TERMINAL_LEAD_SKIP_STATUSES = ["won", "lost", "pending_lost", "deleted"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-internal-secret, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// Entity type mapping from automation rule config to DB table names
const ENTITY_TABLE_MAP: Record<string, string> = {
  leads: "leads",
  tasks: "tasks",
  customers: "customers",
  professionals: "professionals",
  quotations: "quotations",
  staff_activity: "staff_activity_log",
  kit: "kit_subscriptions",
  activity: "activity_log",
};

interface AutomationPayload {
  entity_type: string; // DB table name
  entity_id: string;
  operation: "INSERT" | "UPDATE";
  new_row: Record<string, unknown>;
  old_row: Record<string, unknown> | null;
}

interface TriggerCondition {
  id?: string;
  triggerType: string;
  triggerConfig: {
    when?: string;
    field?: string;
    operator?: string;
    value?: string | number | boolean;
    from_value?: string | number | boolean;
    to_value?: string | number | boolean;
  };
}

interface AutomationAction {
  id: string;
  type: string;
  config: Record<string, unknown>;
  order: number;
  delay_minutes?: number;
}

// Reverse map: DB table name -> automation entity_type
const TABLE_ENTITY_MAP: Record<string, string> = {};
for (const [key, val] of Object.entries(ENTITY_TABLE_MAP)) {
  TABLE_ENTITY_MAP[val] = key;
}
TABLE_ENTITY_MAP.activity_log = "activity";

function evaluateCondition(
  condition: TriggerCondition,
  newRow: Record<string, unknown>,
  oldRow: Record<string, unknown> | null,
  operation: string,
  entityType: string
): boolean {
  const cfg = condition.triggerConfig;
  const field = cfg.field;
  const when = cfg.when || "field_matches";

  // Record-created triggers may also carry a field/value filter, used by
  // Site Visit Activity to ignore every activity_log insert except site_visit.
  if (when === "record_created") {
    if (operation !== "INSERT") return false;
    if (entityType === "activity" && field) {
      return compareValues(String(newRow[field] ?? ""), String(cfg.value ?? ""), cfg.operator || "equals");
    }
    return true;
  }
  if (!field) return false;

  const newVal = String(newRow[field] ?? "");
  const oldVal = oldRow ? String(oldRow[field] ?? "") : "";
  const targetVal = String(cfg.value ?? cfg.to_value ?? "");
  const operator = cfg.operator || "equals";

  // For "field_changes_to" / "changes_to", the field must have changed to the target value
  if (when === "field_changes_to") {
    if (operation === "INSERT") {
      return compareValues(newVal, targetVal, operator);
    }
    // On UPDATE, value must have changed
    return newVal !== oldVal && compareValues(newVal, targetVal, operator);
  }

  // For "field_changes_from_to"
  if (when === "field_changes_from_to") {
    const fromTarget = String(cfg.from_value ?? "");
    return compareValues(oldVal, fromTarget, "equals") && compareValues(newVal, targetVal, "equals");
  }

  // For "any_field_updated"
  if (when === "any_field_updated") {
    return operation === "UPDATE";
  }

  // Default: "field_matches" - just check current value
  return compareValues(newVal, targetVal, operator);
}

function compareValues(actual: string, expected: string, operator: string): boolean {
  const a = actual.toLowerCase();
  const e = expected.toLowerCase();

  switch (operator) {
    case "equals":
      return a === e;
    case "not_equals":
      return a !== e;
    case "contains":
      return a.includes(e);
    case "starts_with":
      return a.startsWith(e);
    case "ends_with":
      return a.endsWith(e);
    case "greater_than":
      return parseFloat(actual) > parseFloat(expected);
    case "greater_than_or_equal":
    case "greater_or_equal":
      return parseFloat(actual) >= parseFloat(expected);
    case "less_than":
      return parseFloat(actual) < parseFloat(expected);
    case "less_than_or_equal":
    case "less_or_equal":
      return parseFloat(actual) <= parseFloat(expected);
    case "is_empty":
      return a === "" || a === "null" || a === "undefined";
    case "is_not_empty":
      return a !== "" && a !== "null" && a !== "undefined";
    default:
      return a === e;
  }
}

// ---------------------------------------------------------------------------
// W2 (NEW-12): IST calendar-day helpers.
// The old UTC `new Date().toISOString().split("T")[0]` produced the wrong
// calendar date around the IST (UTC+05:30) midnight boundary (e.g. a task
// created at 02:00 IST landed on the previous UTC day). All automated task
// due dates are now computed with pure IST calendar-day arithmetic.
// ---------------------------------------------------------------------------
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar date (YYYY-MM-DD) of an instant in Asia/Kolkata, host-TZ independent. */
function getIstDateString(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Timezone-independent calendar day arithmetic on a YYYY-MM-DD string. */
function addDaysToIstDateString(dateOnly: string, deltaDays: number): string {
  const match = DATE_ONLY_REGEX.exec(dateOnly.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date string: ${dateOnly}`);
  }
  const utcMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + deltaDays,
  );
  return new Date(utcMs).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// W3 (NEW-12): INVARIANT-04 staff-attribution resolver for automation writes.
// Any raw identifier (UUID, email, or name) is resolved against
// public.profiles (id, email, full_name) so tasks/reminders created by
// automations store the canonical staff full_name — never a raw email or
// UUID. Approved sentinels ("system") pass through; unresolvable
// email/UUID values fall back to "Unassigned".
// ---------------------------------------------------------------------------
type AutomationSupabaseClient = {
  from: (table: string) => any;
};

const UUID_LIKE_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveAutomationStaffFullName(
  supabase: AutomationSupabaseClient,
  raw: string,
  fallback = "Unassigned",
): Promise<string> {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;

  // Plain staff names (and approved sentinels like "system") are already
  // INVARIANT-04-safe — keep them exactly as configured.
  if (!trimmed.includes("@") && !UUID_LIKE_REGEX.test(trimmed)) {
    return trimmed;
  }

  // Branch explicitly on identifier shape. A shared
  // `.or("id.eq...,email.ilike...")` filter makes PostgREST cast the `id`
  // column to UUID for every lookup, so any email value fails with
  // PostgreSQL 22P02 (invalid UUID input). UUID-like values resolve by id;
  // everything else (emails) resolves by case-insensitive email match.
  const baseQuery = supabase.from("profiles").select("id, email, full_name").limit(1);
  const { data: profile } = UUID_LIKE_REGEX.test(trimmed)
    ? await baseQuery.eq("id", trimmed).maybeSingle()
    : await baseQuery.ilike("email", trimmed).maybeSingle();

  const fullName = String(profile?.full_name || "").trim();
  if (fullName && !fullName.includes("@") && !UUID_LIKE_REGEX.test(fullName)) {
    return fullName;
  }

  // Never write a raw email or UUID into assigned_to/created_by.
  return fallback;
}

// ---------------------------------------------------------------------------
// Commit 3 (PR #179): cross-owner lead automation helpers.
//
// These are the DB-aware counterparts of the pure helpers in
// `src/lib/automationCrossOwner.ts` (a Deno Edge Function cannot import from
// src/, so the logic is mirrored here and pinned by the shared unit tests).
//
// `profiles` and `user_roles` have NO foreign key between them, so every
// lookup below is a separate query — an embedded `profiles!inner(user_roles)`
// join would fail with PGRST200 exactly like the recipient resolver above.
// ---------------------------------------------------------------------------

/** Highest-privilege CRM role picker (mirror of the pure helper). */
const ROLE_PRIVILEGE_ORDER = ["super_admin", "admin", "manager", "sales_user", "field_agent", "sales_viewer"];

function pickHighestPrivilegeRole(roles: unknown): string | null {
  if (!Array.isArray(roles)) return null;
  let best: string | null = null;
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const role of roles) {
    if (typeof role !== "string") continue;
    const normalized = role.trim().toLowerCase();
    const index = ROLE_PRIVILEGE_ORDER.indexOf(normalized);
    if (index !== -1 && index < bestIndex) {
      bestIndex = index;
      best = normalized;
    }
  }
  return best;
}

function sameTrimmedCaseInsensitive(a: unknown, b: unknown): boolean {
  const left = String(a ?? "").trim().toLowerCase();
  const right = String(b ?? "").trim().toLowerCase();
  return Boolean(left) && Boolean(right) && left === right;
}

interface AutomationLeadOwnerProfile {
  id: string;
  email: string;
  full_name: string;
}

interface AutomationLead {
  id: string;
  name: string | null;
  assigned_to: string | null;
  status?: string | null;
  deleted_at?: string | null;
  is_converted?: boolean | null;
}

/**
 * Resolves the lead owner profile from `lead.assigned_to`.
 *
 * REVIEW FIX #3 (Commit 3 review): the lookup is CASE-INSENSITIVE and
 * wildcard-safe. Postgres `ILIKE` treats `%`, `_` and `\` as pattern
 * characters, so an owner literally named "a_b" or "100% site" would
 * otherwise match the wrong profile (or every profile). The name is escaped
 * before the ILIKE, active profiles are preferred over inactive ones, and an
 * email fallback covers legacy leads whose `assigned_to` still stores an
 * email instead of the canonical full name.
 */
async function resolveAutomationLeadOwnerProfile(
  supabase: any,
  lead: AutomationLead | null,
): Promise<AutomationLeadOwnerProfile | null> {
  const ownerName = String(lead?.assigned_to ?? "").trim();
  if (!ownerName) return null;
  const escaped = ownerName.replace(/[\\%_]/g, "\\$&");

  try {
    const { data: byName, error: nameError } = await supabase
      .from("profiles")
      .select("id, email, full_name, is_active")
      .eq("is_active", true)
      .ilike("full_name", escaped)
      .order("is_active", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!nameError && byName?.id) return byName as AutomationLeadOwnerProfile;

    const { data: byEmail, error: emailError } = await supabase
      .from("profiles")
      .select("id, email, full_name, is_active")
      .eq("is_active", true)
      .ilike("email", escaped)
      .order("is_active", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!emailError && byEmail?.id) return byEmail as AutomationLeadOwnerProfile;
  } catch (ownerError) {
    console.error("[Automation] Could not resolve the lead owner profile:", ownerError);
  }
  return null;
}

/** Approved `lead_collaborators` user ids of a lead, de-duplicated and ordered. */
async function resolveAutomationCollaboratorIds(
  supabase: any,
  leadId: string,
): Promise<string[]> {
  if (!leadId) return [];
  try {
    const { data, error } = await supabase
      .from("lead_collaborators")
      .select("user_id")
      .eq("lead_id", leadId);
    if (error) throw error;
    const ids: string[] = [];
    for (const row of Array.isArray(data) ? data : []) {
      const id = String(row?.user_id ?? "").trim();
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  } catch (collabError) {
    console.error("[Automation] Could not load lead collaborators:", collabError);
    return [];
  }
}

/** Profile id + email pairs for a list of user ids (single query). */
async function resolveProfilesByIds(
  supabase: any,
  userIds: string[],
): Promise<{ id: string; email: string }[]> {
  const ids = userIds.filter((id) => id && id.trim());
  if (ids.length === 0) return [];
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, email, is_active")
      .eq("is_active", true)
      .in("id", ids);
    if (error) throw error;
    const profiles: { id: string; email: string }[] = [];
    for (const row of Array.isArray(data) ? data : []) {
      if (row?.id && !profiles.some((p) => p.id === row.id)) {
        profiles.push({ id: row.id, email: String(row.email ?? "") });
      }
    }
    return profiles;
  } catch (profileError) {
    console.error("[Automation] Could not load recipient profiles:", profileError);
    return [];
  }
}

/**
 * REVIEW FIX #2: resolves the lead id for `lead_owner` / `lead_collaborators`
 * recipients from ANY trigger entity. An activity/task row carries
 * `lead_id`; a leads row IS the lead, so its own `id` is used. Empty string
 * (never `undefined`) keeps `.trim()` safe for non-lead entities.
 */
function resolveAutomationLeadId(
  newRow: Record<string, unknown>,
  entityType: string,
): string {
  return String(newRow.lead_id ?? (entityType === "leads" ? newRow.id : "")).trim();
}

interface AutomationLeadContext {
  leadId: string | null;
  lead: AutomationLead | null;
  ownerProfile: AutomationLeadOwnerProfile | null;
  collaboratorIds: string[];
}

async function fetchAutomationUserRoles(supabase: any, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  try {
    const { data, error } = await supabase.from("user_roles").select("role").eq("user_id", userId);
    if (error) return null;
    return pickHighestPrivilegeRole((Array.isArray(data) ? data : []).map((row: { role?: unknown }) => row?.role));
  } catch (error) {
    console.error("[Automation] Could not load user roles:", error);
    return null;
  }
}

/** One-shot lead context (lead row, owner profile, approved collaborators). */
async function resolveAutomationLeadContext(
  supabase: any,
  entityType: string,
  newRow: Record<string, unknown>,
): Promise<AutomationLeadContext> {
  const leadId = resolveAutomationLeadId(newRow, entityType);
  if (!leadId) return { leadId: null, lead: null, ownerProfile: null, collaboratorIds: [] };

  let lead: AutomationLead | null = null;
  if (entityType === "leads") {
    lead = {
      id: leadId,
      name: typeof newRow.name === "string" ? newRow.name : null,
      assigned_to: typeof newRow.assigned_to === "string" ? newRow.assigned_to : null,
      status: typeof newRow.status === "string" ? newRow.status : null,
      deleted_at: typeof newRow.deleted_at === "string" ? newRow.deleted_at : null,
      is_converted: newRow.is_converted === true,
    };
  } else {
    try {
      const { data, error } = await supabase
        .from("leads")
        .select("id, name, assigned_to, status, deleted_at, is_converted")
        .eq("id", leadId)
        .maybeSingle();
      if (error) throw error;
      lead = data ? { id: data.id, name: data.name ?? null, assigned_to: data.assigned_to ?? null, status: data.status ?? null, deleted_at: data.deleted_at ?? null, is_converted: data.is_converted ?? null } : null;
    } catch (leadError) {
      console.error("[Automation] Could not load the trigger lead:", leadError);
    }
  }

  const ownerProfile = await resolveAutomationLeadOwnerProfile(supabase, lead);
  const collaboratorIds = await resolveAutomationCollaboratorIds(supabase, leadId);
  return { leadId, lead, ownerProfile, collaboratorIds };
}

/**
 * Resolves the `lead_owner` / `lead_collaborators` recipient tokens.
 *
 * Mirrors `resolveLeadAutomationRecipients` in `src/lib/automationCrossOwner.ts`:
 * an Unassigned lead degrades the `lead_owner` token to the active admins
 * (never a silent no-op), collaborators are de-duplicated, and the owner
 * comes first in the result order.
 */
async function resolveLeadOwnerAndCollaboratorProfiles(
  supabase: any,
  recipients: string[],
  leadContext: AutomationLeadContext,
): Promise<{ id: string; email: string }[]> {
  const profiles: { id: string; email: string }[] = [];
  const pushUnique = (profile: { id: string; email: string } | null | undefined) => {
    if (!profile?.id) return;
    if (!profiles.some((p) => p.id === profile.id)) profiles.push(profile);
  };

  if (recipients.includes("lead_owner")) {
    if (leadContext.ownerProfile) {
      pushUnique(leadContext.ownerProfile);
    } else {
      // Unassigned lead: notify the active admins instead of nobody.
      for (const admin of await resolveActiveProfilesByRoles(supabase, ["admin", "super_admin"])) {
        pushUnique(admin);
      }
    }
  }
  if (recipients.includes("lead_collaborators")) {
    for (const profile of await resolveProfilesByIds(supabase, leadContext.collaboratorIds)) {
      pushUnique(profile);
    }
  }
  return profiles;
}

/**
 * REVIEW FIX #3: merges the cross-owner facts of an ACTIVITY row into the
 * evaluation record. Mirrors `computeActivityCrossOwnerFields` in
 * `src/lib/automationCrossOwner.ts` and additionally guarantees that
 * `entity_name` is never blank — a blank entity name made every notification
 * template render "logged a site visit for ." (review finding).
 */
async function enrichActivityCrossOwnerFields(
  supabase: any,
  record: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    const leadId = String(record.lead_id ?? "").trim();
    let lead: AutomationLead | null = null;
    if (leadId) {
      const { data, error } = await supabase
        .from("leads")
        .select("id, name, assigned_to, status, deleted_at, is_converted")
        .eq("id", leadId)
        .maybeSingle();
      if (error) throw error;
      lead = data ? { id: data.id, name: data.name ?? null, assigned_to: data.assigned_to ?? null, status: data.status ?? null, deleted_at: data.deleted_at ?? null, is_converted: data.is_converted ?? null } : null;
    }

    const collaboratorIds = leadId ? await resolveAutomationCollaboratorIds(supabase, leadId) : [];
    const ownerProfile = await resolveAutomationLeadOwnerProfile(supabase, lead);

    // The actor: activity_log carries user_id directly; legacy rows only
    // carry the canonical user_name, so fall back to a case-insensitive
    // full_name lookup (never an email/UUID — INVARIANT-04).
    let actorProfileId = String(record.user_id ?? "").trim() || null;
    let actorRoles: string[] = [];
    const actorName = String(record.user_name ?? "").trim();
    if (!actorProfileId && actorName) {
      const escapedActor = actorName.replace(/[\\%_]/g, "\\$&");
      const { data: actorProfile } = await supabase
        .from("profiles")
        .select("id")
        .ilike("full_name", escapedActor)
        .order("is_active", { ascending: false })
        .limit(1)
        .maybeSingle();
      actorProfileId = actorProfile?.id ?? null;
    }
    if (actorProfileId) {
      const { data: roleRows, error: roleError } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", actorProfileId);
      if (!roleError && Array.isArray(roleRows)) {
        actorRoles = roleRows.map((row: { role?: unknown }) => String(row?.role ?? ""));
      }
    }

    const isOwner = Boolean(actorProfileId && ownerProfile?.id && actorProfileId === ownerProfile.id);
    const isCollaborator = Boolean(actorProfileId && collaboratorIds.includes(actorProfileId));

    return {
      ...record,
      // REVIEW FIX #3: fall back to the lead name when entity_name is blank.
      entity_name: !String(record.entity_name ?? "").trim() && lead?.name
        ? String(lead.name)
        : String(record.entity_name ?? ""),
      lead_id: leadId || null,
      lead_name: String(lead?.name ?? "").trim() || null,
      lead_owner_name: String(lead?.assigned_to ?? "").trim() || null,
      actor_user_id: actorProfileId,
      actor_is_lead_owner: isOwner,
      actor_is_approved_collaborator: isCollaborator,
      actor_role: pickHighestPrivilegeRole(actorRoles),
      cross_owner_activity: Boolean(actorProfileId) && !isOwner && !isCollaborator,
      is_cross_owner_activity: Boolean(actorProfileId) && !isOwner && !isCollaborator,
      lead_owner_role: await fetchAutomationUserRoles(supabase, ownerProfile?.id),
      lead_status: lead?.status ?? null,
    };
  } catch (enrichError) {
    // Enrichment is best-effort: a failed lookup must never fail the whole
    // automation run, so the un-enriched record is evaluated as-is.
    console.error("[Automation] Cross-owner enrichment failed:", enrichError);
    return record;
  }
}

function evaluateAllConditions(
  conditions: TriggerCondition[],
  logic: string,
  newRow: Record<string, unknown>,
  oldRow: Record<string, unknown> | null,
  operation: string,
  entityType: string
): boolean {
  if (!conditions || conditions.length === 0) return true;

  if (logic === "or") {
    return conditions.some((c) => evaluateCondition(c, newRow, oldRow, operation, entityType));
  }
  // Default: AND
  return conditions.every((c) => evaluateCondition(c, newRow, oldRow, operation, entityType));
}

// Helper: resolve a profile by full_name (new standard) or email (legacy)
async function resolveProfileByNameOrEmail(
  supabase: any,
  value: string
): Promise<{ id: string; email: string } | null> {
  if (!value) return null;
  // Try by full_name first (new standard)
  const { data: byName } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("full_name", value)
    .maybeSingle();
  if (byName) return { id: byName.id, email: byName.email };
  // Fallback: try by email (old records)
  const { data: byEmail } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("email", value)
    .maybeSingle();
  if (byEmail) return { id: byEmail.id, email: byEmail.email };
  return null;
}

function enrichSiteVisitActivityRecord(record: Record<string, unknown>): Record<string, unknown> {
  const metadata = record.metadata && typeof record.metadata === "object"
    ? record.metadata as Record<string, unknown>
    : {};
  const audit = metadata.location_audit && typeof metadata.location_audit === "object"
    ? metadata.location_audit as Record<string, unknown>
    : {};

  return {
    ...record,
    audit_flagged: toAuditFlaggedBoolean(audit.audit_flagged),
    audit_severity: String(audit.audit_severity ?? "clean"),
    audit_reasons: Array.isArray(audit.audit_reasons) ? audit.audit_reasons.join(", ") : "",
    distance_from_site_m: typeof audit.distance_from_site_m === "number" ? audit.distance_from_site_m : null,
    travel_speed_kmh: typeof audit.travel_speed_kmh === "number" ? audit.travel_speed_kmh : null,
    plus_code: typeof audit.plus_code === "string" ? audit.plus_code : "",
    entity_name: typeof metadata.entity_name === "string" ? metadata.entity_name : "",
  };
}

function interpolateActivityTemplate(template: string, record: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, key: string) => {
    const field = key.startsWith("trigger.") ? key.slice("trigger.".length) : key;
    const value = record[field];
    return value === null || value === undefined ? "" : String(value);
  });
}

async function executeAction(
  supabase: any,
  action: AutomationAction,
  newRow: Record<string, unknown>,
  oldRow: Record<string, unknown> | null,
  entityType: string,
  entityId: string,
  ruleId: string
): Promise<{ status: "success" | "failed"; details?: string; error?: string; created_record_id?: string; skipped?: boolean; reason?: string }> {
  try {
    const config = action.config;

    switch (action.type) {
      case "send_notification": {
        // Resolve recipients
        const recipients = config.recipients as string[] | undefined;
        const specificUsers = config.specific_users as string | undefined;
        const rawTitle = String(config.title || "Automation Notification");
        const rawMessage = String(config.message || "");
        // Resolve the linked lead once so {{lead_name}} tokens and the
        // notification deep link point at the same lead.
        const notificationLeadId = resolveLinkedLeadIdFromRow(entityType, entityId, newRow);
        let notificationLeadName: string | null = null;
        if (notificationLeadId) {
          try {
            const leadContext = await resolveAutomationLeadContext(supabase, entityType, newRow);
            notificationLeadName = leadContext.lead?.name ?? null;
          } catch (leadError) {
            console.error("[Automation] Could not load the lead for the notification:", leadError);
          }
        }
        const notificationTokenContext = {
          leadName: notificationLeadName ?? (entityType === "leads" ? String(newRow.name ?? "") : null),
          entityName: String(newRow.entity_name ?? newRow.name ?? newRow.title ?? "") || null,
        };
        const usedLeadToken = /\{\{\s*lead_name\s*\}\}|\{lead_name\}/i.test(rawTitle) ||
          /\{\{\s*lead_name\s*\}\}|\{lead_name\}/i.test(rawMessage);
        const title = interpolateLeadTokens(
          entityType === "activity" ? interpolateActivityTemplate(rawTitle, newRow) : rawTitle,
          notificationTokenContext,
        );
        const message = interpolateLeadTokens(
          entityType === "activity" ? interpolateActivityTemplate(rawMessage, newRow) : rawMessage,
          notificationTokenContext,
        );
        const leadScopedNotification = entityType === "tasks" &&
          Boolean(notificationLeadId) &&
          usedLeadToken;
        const activityLeadId = entityType === "activity" && String(newRow.lead_id ?? "").trim()
          ? String(newRow.lead_id)
          : "";
        const notificationEntityType = activityLeadId
          ? "lead"
          : leadScopedNotification ? "lead" : entityType;
        const notificationEntityId = activityLeadId
          ? activityLeadId
          : leadScopedNotification ? String(notificationLeadId) : entityId;

        // Terminal, soft-deleted and converted leads never receive Deal Ready
        // delivery notifications. The lead lookup fails closed.
        if (entityType === "tasks" && notificationLeadId && usedLeadToken) {
          const { data: guardLeadRow, error: guardLeadError } = await supabase
            .from("leads")
            .select("status, deleted_at, is_converted")
            .eq("id", notificationLeadId)
            .maybeSingle();
          if (guardLeadError) return { status: "failed", error: guardLeadError.message };
          const leadGuard = (guardLeadRow ?? {}) as Record<string, unknown>;
          if (shouldSkipFieldUpdate(leadGuard.status, TERMINAL_LEAD_SKIP_STATUSES, {
            isLeadStatus: true,
            deletedAt: leadGuard.deleted_at,
            isConverted: leadGuard.is_converted,
          })) {
            return { status: "success", skipped: true, reason: "lead_terminal_or_converted" };
          }
        }

        // Find user IDs to notify — store as { id (UUID), email } for correct notification user_id
        let resolvedProfiles: { id: string; email: string }[] = [];

        if (specificUsers) {
          const entries = specificUsers.split(",").map((e: string) => e.trim());
          for (const entry of entries) {
            const resolved = await resolveProfileByNameOrEmail(supabase, entry);
            if (resolved) resolvedProfiles.push(resolved);
          }
        }

        const recordActor = entityType === "activity" ? newRow.user_name : undefined;
        const assignedRecipient = newRow.assigned_to || recordActor;
        const createdByRecipient = newRow.created_by || recordActor;

        if (recipients?.includes("trigger.assigned_to") && assignedRecipient) {
          const resolved = await resolveProfileByNameOrEmail(supabase, String(assignedRecipient));
          if (resolved) resolvedProfiles.push(resolved);
        }

        if (recipients?.includes("trigger.created_by") && createdByRecipient) {
          const resolved = await resolveProfileByNameOrEmail(supabase, String(createdByRecipient));
          if (resolved) resolvedProfiles.push(resolved);
        }

        // Handle role-based recipient types
        const roleRecipients: string[] = [];
        if (recipients?.includes('all_managers') || recipients?.includes('manager')) {
          roleRecipients.push('manager', 'admin', 'super_admin');
        }
        if (recipients?.includes('admin')) {
          roleRecipients.push('admin', 'super_admin');
        }
        if (recipients?.includes("all_admins")) {
          // Two plain queries: `profiles` and `user_roles` have no foreign key
          // between them, so an embedded role relation on the profile
          // query would fail with PGRST200.
          const adminProfiles = await resolveActiveProfilesByRoles(supabase, ["admin", "super_admin"]);
          for (const profile of adminProfiles) {
            if (!resolvedProfiles.some((entry) => entry.id === profile.id)) {
              resolvedProfiles.push({ id: profile.id, email: profile.email });
            }
          }
        }
        if (recipients?.includes('all_sales_team')) {
          roleRecipients.push('sales_user', 'field_agent');
        }
        if (recipients?.includes('all_staff')) {
          roleRecipients.push('manager', 'admin', 'super_admin', 'sales_user', 'field_agent', 'sales_viewer');
        }

        if (roleRecipients.length > 0) {
          // Same two-step lookup as `all_admins` — no embedded relation.
          const roleProfiles = await resolveActiveProfilesByRoles(supabase, roleRecipients);
          for (const profile of roleProfiles) {
            if (!resolvedProfiles.some((entry) => entry.id === profile.id)) {
              resolvedProfiles.push({ id: profile.id, email: profile.email });
            }
          }
        }

        // Commit 3: cross-owner lead recipients. `lead_owner` resolves to the
        // lead's assigned profile (falling back to the active admins when the
        // lead is Unassigned) and `lead_collaborators` to every approved
        // collaborator. The lead id works for BOTH trigger shapes — an
        // activity row carries `lead_id`, a leads row IS the lead.
        if (recipients?.includes("lead_owner") || recipients?.includes("lead_collaborators")) {
          const leadContext = await resolveAutomationLeadContext(supabase, entityType, newRow);
          if (!leadContext.leadId) {
            console.warn("[Automation] lead_owner/lead_collaborators requested but the trigger row has no lead id");
          } else {
            const leadRecipientProfiles = await resolveLeadOwnerAndCollaboratorProfiles(
              supabase,
              recipients as string[],
              leadContext,
            );
            for (const profile of leadRecipientProfiles) {
              if (!resolvedProfiles.some((entry) => entry.id === profile.id)) {
                resolvedProfiles.push(profile);
              }
            }
          }
        }

        const seenProfileIds = new Set<string>();
        resolvedProfiles = resolvedProfiles.filter((profile) => {
          if (!profile.id || seenProfileIds.has(profile.id)) return false;
          seenProfileIds.add(profile.id);
          return true;
        });

        console.log(`[Automation] send_notification: resolved ${resolvedProfiles.length} recipients from config:`, JSON.stringify(recipients));
        

        if (resolvedProfiles.length === 0) {
          return { status: "failed", error: "No valid recipients found" };
        }

        // Retry dedup: a webhook retry must not send the same rule notification
        // to the same recipient twice inside the 60-second window.
        if (ruleId) {
          const sinceIso = new Date(Date.now() - 60_000).toISOString();
          const { data: recentRows, error: recentError } = await supabase
            .from("notifications")
            .select("user_id")
            .eq("related_automation_rule_id", ruleId)
            .eq("entity_type", notificationEntityType)
            .eq("entity_id", notificationEntityId)
            .gte("created_at", sinceIso);
          if (recentError) return { status: "failed", error: recentError.message };
          const recentRecipientIds = new Set(
            ((recentRows ?? []) as Array<Record<string, unknown>>).map((row) => String(row.user_id ?? "")),
          );
          resolvedProfiles = resolvedProfiles.filter((profile) => !recentRecipientIds.has(profile.id));
          if (resolvedProfiles.length === 0) {
            return {
              status: "success",
              skipped: true,
              reason: "notification_already_sent",
              details: "Recipients were already notified in the last 60 seconds — skipped duplicate",
            };
          }
        }

        const notifications = resolvedProfiles.map((p) => ({
          user_id: p.id,
          title,
          message,
          type: "automation",
          priority: String(config.priority || "normal"),
          entity_type: notificationEntityType,
          entity_id: notificationEntityId,
          related_automation_rule_id: ruleId,
        }));

        const { data: insertedData, error } = await supabase.from("notifications").insert(notifications).select();
        if (error) return { status: "failed", error: error.message };
        return { status: "success", details: `Notified ${resolvedProfiles.length} user(s)` };
      }

      case "create_task": {
        const priority = String(config.priority || "Medium");
        const taskType = String(config.type || "Follow-up Call");

        // Resolve the linked lead once (token interpolation, lead linkage and
        // the duplicate-delivery guard all use the same id and name).
        const linkedLeadId = resolveLinkedLeadIdFromRow(entityType, entityId, newRow);
        if (config.link_to_lead === true && !linkedLeadId) {
          return {
            status: "success",
            skipped: true,
            reason: "no_linked_lead",
            details: "Skipped: no linked lead found",
          };
        }
        let linkedLeadName: string | null = null;
        if (linkedLeadId) {
          try {
            const leadContext = await resolveAutomationLeadContext(supabase, entityType, newRow);
            linkedLeadName = leadContext.lead?.name ?? null;
          } catch (leadError) {
            console.error("[Automation] Could not load the lead for the task:", leadError);
          }
        }
        // Terminal, soft-deleted and converted leads never receive another
        // Delivery task. The lead lookup fails closed.
        if (entityType === "tasks" && linkedLeadId && config.link_to_lead === true) {
          const { data: guardLeadRow, error: guardLeadError } = await supabase
            .from("leads")
            .select("status, deleted_at, is_converted")
            .eq("id", linkedLeadId)
            .maybeSingle();
          if (guardLeadError) return { status: "failed", error: guardLeadError.message };
          const leadGuard = (guardLeadRow ?? {}) as Record<string, unknown>;
          if (shouldSkipFieldUpdate(leadGuard.status, TERMINAL_LEAD_SKIP_STATUSES, {
            isLeadStatus: true,
            deletedAt: leadGuard.deleted_at,
            isConverted: leadGuard.is_converted,
          })) {
            return { status: "success", skipped: true, reason: "lead_terminal_or_converted" };
          }
        }
        const taskTokenContext = {
          leadName: linkedLeadName ?? (entityType === "leads" ? String(newRow.name ?? "") : null),
          entityName: String(newRow.entity_name ?? newRow.name ?? newRow.title ?? "") || null,
        };
        const taskTitle = interpolateLeadTokens(String(config.title || "Automated Task"), taskTokenContext);
        const taskDescription = config.description
          ? interpolateLeadTokens(String(config.description), taskTokenContext)
          : null;

        // Resolve assigned_to
        let assignedTo = "";
        const assignType = config.assigned_to_type as string;
        if (assignType === "trigger.assigned_to") {
          assignedTo = String(newRow.assigned_to || newRow.user_email || "");
        } else if (assignType === "trigger.created_by") {
          assignedTo = String(newRow.created_by || newRow.user_email || "");
        } else if (assignType === "specific_user" && config.assigned_to_user) {
          assignedTo = String(config.assigned_to_user);
        } else if (assignType === "lead_owner") {
          // Commit 3: assign the task to the lead's owner. Works for BOTH
          // trigger shapes (activity rows carry lead_id; a leads row IS the
          // lead) and INVARIANT-04 holds because the owner profile's
          // canonical full_name is used — never a raw email or UUID.
          const leadContext = await resolveAutomationLeadContext(supabase, entityType, newRow);
          assignedTo = String(leadContext.ownerProfile?.full_name || "Unassigned");
        }

        if (!assignedTo) {
          assignedTo = String(newRow.assigned_to || newRow.created_by || newRow.user_email || "system");
        }

        // W3 (NEW-12): canonicalize the assignee per INVARIANT-04 before any
        // write — emails/UUIDs become the profile full_name, never raw.
        assignedTo = await resolveAutomationStaffFullName(supabase, assignedTo);

        // Calculate due date — W2 (NEW-12): pure IST calendar-day arithmetic
        // instead of UTC toISOString slicing, so a task created around the
        // IST midnight boundary lands on the correct calendar day.
        let dueDate = getIstDateString(new Date());
        const dueDateType = config.due_date_type as string;
        if (dueDateType === "tomorrow") {
          dueDate = addDaysToIstDateString(dueDate, 1);
        } else if (dueDateType === "relative" && config.due_date_offset) {
          const unit = config.due_date_offset_unit || "days";
          const offset = Number(config.due_date_offset);
          if (unit === "hours") {
            dueDate = getIstDateString(new Date(Date.now() + offset * 60 * 60 * 1000));
          } else if (unit === "weeks") {
            dueDate = addDaysToIstDateString(dueDate, offset * 7);
          } else {
            dueDate = addDaysToIstDateString(dueDate, offset);
          }
        }

        const taskData: Record<string, unknown> = {
          title: taskTitle,
          description: taskDescription,
          type: taskType,
          priority,
          assigned_to: assignedTo,
          created_by: "system",
          updated_by: "automation",
          due_date: dueDate,
          status: "Pending",
          is_starred: config.is_starred || false,
        };

        // Preserve the default reminder behavior unless config.reminder is set.
        if (config.reminder === true) {
          taskData.reminder = true;
        }

        // Link the task to the lead (Deal Ready delivery task).
        if (config.link_to_lead === true && linkedLeadId) {
          taskData.lead_id = linkedLeadId;
          taskData.related_entity_type = "lead";
          taskData.related_entity_id = linkedLeadId;
          if (entityType === "tasks" && entityId) {
            taskData.parent_task_id = entityId;
          }
          // Idempotency guard: task webhooks can deliver the same event more
          // than once. One open linked task per parent task + type is enough.
          if (entityType === "tasks" && entityId) {
            const { data: alreadyCreatedForParent, error: parentCheckError } = await supabase
              .from("tasks")
              .select("id")
              .eq("parent_task_id", entityId)
              .eq("type", taskType)
              .eq("is_deleted", false)
              .is("deleted_at", null)
              .not("status", "in", '("Completed","Cancelled")')
              .limit(1)
              .maybeSingle();
            if (parentCheckError) return { status: "failed", error: parentCheckError.message };
            if (alreadyCreatedForParent) {
              return {
                status: "success",
                skipped: true,
                reason: "already_created_for_parent_task",
                details: "Task already created for this parent task — skipped duplicate creation",
              };
            }
          }
        }

        // Link to trigger entity if configured
        if (config.link_to_trigger && entityId) {
          // Normalize entity type to singular form expected by frontend queries
          const singularEntityType =
            entityType === "customers" ? "customer" :
            entityType === "leads" ? "lead" :
            entityType === "professionals" ? "professional" :
            entityType;
          taskData.related_entity_type = singularEntityType;
          taskData.related_entity_id = entityId;
          if (entityType === "leads") taskData.lead_id = entityId;

          // Check for existing open task matching the same title and entity
          const { data: existingTask, error: existingTaskError } = await supabase
            .from("tasks")
            .select("id")
            .eq("related_entity_id", entityId)
            .eq("related_entity_type", singularEntityType)
            .eq("title", taskTitle)
            .eq("is_deleted", false)
            .is("deleted_at", null)
            .not("status", "in", '("Completed","Cancelled")')
            .limit(1)
            .maybeSingle();
          if (existingTaskError) return { status: "failed", error: existingTaskError.message };

          if (existingTask) {
            return { status: "success", details: "Task already exists — skipped duplicate creation" };
          }
        }

        const { data: task, error } = await supabase.from("tasks").insert(taskData).select("id").maybeSingle();
        if (error) return { status: "failed", error: error.message };
        return { status: "success", details: `Task created: ${taskTitle}`, created_record_id: task?.id };
      }

      case "create_reminder": {
        const reminderTitle = String(config.title || "Automated Reminder");

        let assignedTo = "";
        const assignType = config.assigned_to_type as string;
        if (assignType === "trigger.assigned_to") {
          assignedTo = String(newRow.assigned_to || newRow.user_email || "");
        } else if (assignType === "trigger.created_by") {
          assignedTo = String(newRow.created_by || newRow.user_email || "");
        } else if (assignType === "specific_user" && config.assigned_to_user) {
          assignedTo = String(config.assigned_to_user);
        } else if (assignType === "lead_owner") {
          // Commit 3: remind the lead's owner (works from activity AND leads
          // triggers; the owner profile's canonical full_name is used).
          const leadContext = await resolveAutomationLeadContext(supabase, entityType, newRow);
          assignedTo = String(leadContext.ownerProfile?.full_name || "Unassigned");
        }
        if (!assignedTo) {
          assignedTo = String(newRow.assigned_to || newRow.created_by || newRow.user_email || "system");
        }

        // W3 (NEW-12): canonicalize the assignee per INVARIANT-04 before any
        // write — emails/UUIDs become the profile full_name, never raw.
        assignedTo = await resolveAutomationStaffFullName(supabase, assignedTo);

        // Calculate reminder datetime
        let reminderDatetime = new Date();
        if (config.reminder_datetime_type === "relative" && config.reminder_offset) {
          const offset = Number(config.reminder_offset);
          const unit = config.reminder_offset_unit || "hours";
          if (unit === "days") reminderDatetime.setDate(reminderDatetime.getDate() + offset);
          else reminderDatetime.setHours(reminderDatetime.getHours() + offset);
        }

        const reminderData = {
          title: reminderTitle,
          description: config.description || null,
          reminder_datetime: reminderDatetime.toISOString(),
          entity_type: entityType,
          entity_id: entityId,
          assigned_to: assignedTo,
          created_by: assignedTo,
          is_recurring: config.is_recurring || false,
          recurrence_pattern: config.recurrence_pattern || null,
        };

        const { data: reminder, error } = await supabase.from("reminders").insert(reminderData).select("id").maybeSingle();
        if (error) return { status: "failed", error: error.message };
        return { status: "success", details: `Reminder created: ${reminderTitle}`, created_record_id: reminder?.id };
      }

      case "update_field": {
        const field = String(config.field || "");
        const value = config.value;
        const target = config.target || "trigger_record";

        if (!field) return { status: "failed", error: "No field specified" };

        if (target === "trigger_record") {
          const tableName = ENTITY_TABLE_MAP[entityType] || entityType;

          // Skip guard: never overwrite a protected value on the trigger row.
          const triggerRecord = newRow as Record<string, unknown>;
          const triggerIsLead = tableName === "leads" || entityType === "leads";
          if (shouldSkipFieldUpdate(triggerRecord[field], config.skip_if_current_values, {
            isLeadStatus: triggerIsLead && field === "status",
            deletedAt: triggerRecord.deleted_at,
            isConverted: triggerRecord.is_converted,
          })) {
            return {
              status: "success",
              skipped: true,
              reason: triggerIsLead && triggerRecord.is_converted === true
                ? "lead_already_converted"
                : triggerIsLead && triggerRecord.deleted_at != null
                  ? "lead_soft_deleted"
                  : `skip_if_current_values:${String(triggerRecord[field] ?? "")}`,
              details: `Skipped: ${tableName}.${field} is "${String(triggerRecord[field] ?? "")}"`,
            };
          }

          // Capture old value before update (for status changes)
          let oldValue: string | null = null;
          if (field === "status" && entityType === "lead") {
            oldValue = String((newRow as any)?.status || (oldRow as any)?.status || "");
          }

          const { error } = await supabase.from(tableName).update({ [field]: value, updated_by: 'automation' }).eq("id", entityId);
          if (error) return { status: "failed", error: error.message };

          // Log status changes to activity_log for leads
          if (field === "status" && entityType === "lead") {
            try {
              await supabase.from("activity_log").insert({
                activity_type: "status_change",
                activity_category: "status_change",
                title: `Status changed to ${value}`,
                description: oldValue
                  ? `Changed from ${oldValue} to ${value} by automation rule`
                  : `Changed to ${value} by automation rule`,
                user_name: "Automation",
                lead_id: entityId,
                metadata: {
                  old_status: oldValue,
                  new_status: value,
                  triggered_by: "automation",
                },
              });
            } catch (err) {
              console.error(
                "[Automation] Failed to log status change to activity_log:",
                err
              );
            }
          }

          return { status: "success", details: `Updated ${field} to ${value}` };
        }

        // Update a related record by following a foreign-key field on the trigger row
        // e.g. on tasks: related_entity_type='leads', related_entity_field='lead_id'
        if (target === "related_record" || target === "related_entity") {
          const relatedType = String(config.related_entity_type || "");
          const relatedField = String(config.related_entity_field || "");
          if (!relatedType || !relatedField) {
            return { status: "failed", error: "related_entity_type and related_entity_field required" };
          }
          const relatedId = newRow[relatedField];
          if (!relatedId) {
            return { status: "success", details: `No ${relatedField} on trigger row — skipped` };
          }
          const relatedTable = ENTITY_TABLE_MAP[relatedType] || relatedType;
          const relatedIsLead = relatedTable === "leads" ||
            relatedType.trim().toLowerCase() === "lead" ||
            relatedType.trim().toLowerCase() === "leads";
          const isLeadStatusField = relatedIsLead && field === "status";
          const skipValues = config.skip_if_current_values;
          const hasSkipValues = Array.isArray(skipValues) && skipValues.length > 0;

          // Optional guard: only update when current value matches expected_current_value
          const expectedCurrent = config.expected_current_value;
          const needsCurrentValue = (expectedCurrent !== undefined && expectedCurrent !== null && expectedCurrent !== "") ||
            hasSkipValues || isLeadStatusField;

          if (needsCurrentValue) {
            const selectColumns = relatedIsLead ? `${field}, deleted_at, is_converted` : field;
            const { data: currentRow, error: selectError } = await supabase
              .from(relatedTable)
              .select(selectColumns)
              .eq("id", relatedId)
              .maybeSingle();
            if (selectError) return { status: "failed", error: selectError.message };
            const row = (currentRow ?? {}) as Record<string, unknown>;
            const currentVal = currentRow ? row[field] : undefined;
            if (
              expectedCurrent !== undefined && expectedCurrent !== null && expectedCurrent !== "" &&
              String(currentVal ?? "") !== String(expectedCurrent)
            ) {
              return { status: "success", details: `Skipped: ${field} is "${currentVal}", expected "${expectedCurrent}"` };
            }
            if (shouldSkipFieldUpdate(currentVal, skipValues, {
              isLeadStatus: isLeadStatusField,
              deletedAt: row.deleted_at,
              isConverted: row.is_converted,
            })) {
              const skipReason = isLeadStatusField && row.is_converted === true
                ? "lead_already_converted"
                : isLeadStatusField && row.deleted_at != null
                  ? "lead_soft_deleted"
                  : `skip_if_current_values:${String(currentVal ?? "")}`;
              return {
                status: "success",
                skipped: true,
                reason: skipReason,
                details: `Skipped: ${relatedTable}.${field} is "${String(currentVal ?? "")}"`,
              };
            }
          }

          const { error } = await supabase
            .from(relatedTable)
            .update({ [field]: value, updated_by: 'automation' })
            .eq("id", relatedId);
          if (error) return { status: "failed", error: error.message };
          return { status: "success", details: `Updated ${relatedTable}.${field} → ${value} (id=${relatedId})` };
        }

        return { status: "failed", error: `Unsupported target: ${target}` };
      }

      case "handle_lead_tasks": {
        // Find the lead_id from the trigger record
        const leadId = String(newRow.id || newRow.lead_id || entityId);
        const operation = String(config.operation || "cancel_all");
        const taskNote = String(config.task_note || "");

        // Resolve note variables
        const resolvedNote = taskNote
          .replace("{lead_name}", String(newRow.name || ""))
          .replace("{trigger_reason}", String(newRow.lost_reason || ""))
          .replace("{original_assignee}", String(newRow.assigned_to || ""))
          .replace("{new_status}", String(newRow.status || ""));

        // Sweep 1: tasks linked via lead_id
        const { data: sweep1, error: tasksErr } = await supabase
          .from("tasks")
          .select("id, assigned_to, status")
          .eq("lead_id", leadId)
          .not("status", "in", '("Completed","Cancelled")');

        if (tasksErr) return { status: "failed", error: tasksErr.message };

        // Sweep 2: tasks linked via related_entity_id = lead (automation-created)
        const { data: sweep2, error: sweep2Err } = await supabase
          .from("tasks")
          .select("id, assigned_to, status")
          .eq("related_entity_type", "lead")
          .eq("related_entity_id", leadId)
          .not("status", "in", '("Completed","Cancelled")');

        if (sweep2Err) {
          console.warn("[handle_lead_tasks] sweep2 failed, proceeding with sweep1 only:", sweep2Err.message);
        }

        // Deduplicate by id
        const seenIds = new Set<string>();
        const openTasks = [...(sweep1 || []), ...(sweep2 || [])].filter((t) => {
          if (seenIds.has(t.id)) return false;
          seenIds.add(t.id);
          return true;
        });

        if (openTasks.length === 0) {
          return { status: "success", details: "No open tasks found on this lead" };
        }

        let updatedCount = 0;
        for (const task of openTasks) {
          let updateData: Record<string, unknown> = {};

          if (operation === "cancel_all") {
            updateData = { status: "Cancelled", updated_by: 'automation' };
          } else if (operation === "complete_all") {
            updateData = { status: "Completed", completed_at: new Date().toISOString(), updated_by: 'automation' };
          } else if (operation === "reassign_all") {
            const reassignTo = String(config.reassign_to_user || newRow.assigned_to || "");
            updateData = { assigned_to: reassignTo, updated_by: 'automation' };
          }

          if (Object.keys(updateData).length > 0) {
            const { error: upErr } = await supabase.from("tasks").update(updateData).eq("id", task.id);
            if (!upErr) updatedCount++;
          }

          // Add note if provided
          if (resolvedNote && (operation === "add_note_all" || operation === "reassign_all" || operation === "cancel_all")) {
            // Log as activity on the task
            await supabase.from("activity_log").insert({
              activity_type: "automation_note",
              activity_category: "automation",
              title: resolvedNote,
              user_name: "Automation",
              related_entity_type: "task",
              related_entity_id: task.id,
              lead_id: leadId,
            });
          }
        }

        return { status: "success", details: `${operation}: ${updatedCount}/${openTasks.length} tasks updated` };
      }

      case "auto_add_collaborator": {
        // Commit 3: grant the ACTIVITY AUTHOR collaborator access on the lead
        // so their next visit is no longer a blind drop. Runs from a manual
        // activity trigger; the lead comes from `lead_id` (activity/task rows)
        // or from the row itself (leads trigger).
        const allowedRoleTags = ["collaborator", "field_support", "showroom_assist"];
        const roleTagRaw = String(config.role_tag || "collaborator").trim().toLowerCase();
        const roleTag = allowedRoleTags.includes(roleTagRaw) ? roleTagRaw : "collaborator";

        const leadId = resolveAutomationLeadId(newRow, entityType);
        if (!leadId) return { status: "failed", error: "No lead id on the trigger row" };

        let lead: AutomationLead | null;
        if (entityType === "leads") {
          lead = {
            id: leadId,
            name: typeof newRow.name === "string" ? newRow.name : null,
            assigned_to: typeof newRow.assigned_to === "string" ? newRow.assigned_to : null,
            status: typeof newRow.status === "string" ? newRow.status : null,
            deleted_at: typeof newRow.deleted_at === "string" ? newRow.deleted_at : null,
            is_converted: newRow.is_converted === true,
          };
        } else {
          const { data: leadRow, error: leadError } = await supabase
            .from("leads")
            .select("id, name, assigned_to, status, deleted_at, is_converted")
            .eq("id", leadId)
            .maybeSingle();
          if (leadError) return { status: "failed", error: leadError.message };
          lead = leadRow
            ? { id: leadRow.id, name: leadRow.name ?? null, assigned_to: leadRow.assigned_to ?? null, status: leadRow.status ?? null, deleted_at: leadRow.deleted_at ?? null, is_converted: leadRow.is_converted ?? null }
            : null;
        }
        if (!lead) return { status: "failed", error: "The trigger lead could not be loaded" };
        if (lead.deleted_at != null || lead.is_converted === true || String(lead.status ?? "").toLowerCase() === "deleted") {
          return { status: "failed", error: "Lead is not eligible for collaborator access" };
        }

        // The actor: activity_log carries user_id; legacy rows only carry the
        // canonical full_name, so fall back to a case-insensitive lookup.
        let actorProfileId = String(newRow.user_id ?? "").trim() || null;
        if (!actorProfileId) {
          const actorName = String(newRow.user_name ?? "").trim();
          if (actorName) {
            const escapedActor = actorName.replace(/[\\%_]/g, "\\$&");
            const { data: actorByName } = await supabase
              .from("profiles")
              .select("id, full_name, email, is_active")
              .eq("is_active", true)
              .ilike("full_name", escapedActor)
              .order("is_active", { ascending: false })
              .limit(1)
              .maybeSingle();
            actorProfileId = actorByName?.id ?? null;
          }
        }
        if (!actorProfileId) {
          return { status: "failed", error: "Could not resolve the activity author to a staff profile" };
        }

        const { data: actorProfile } = await supabase
          .from("profiles")
          .select("id, full_name, email, is_active")
          .eq("is_active", true)
          .eq("id", actorProfileId)
          .maybeSingle();

        // REVIEW FIX #3: never self-authorize. Skip when the actor IS the
        // owner (by profile id) OR when the actor's canonical name or email
        // matches the lead's assigned_to case-insensitively (covers legacy
        // leads whose owner profile could not be resolved by id).
        const ownerProfile = await resolveAutomationLeadOwnerProfile(supabase, lead);
        const ownerId = ownerProfile?.id ?? null;
        if (
          (ownerId && ownerId === actorProfileId) ||
          sameTrimmedCaseInsensitive(actorProfile?.full_name, lead.assigned_to) ||
          sameTrimmedCaseInsensitive(actorProfile?.email, lead.assigned_to)
        ) {
          return { status: "success", details: "Actor is the lead owner — no collaborator grant needed" };
        }

        // A sales_viewer is a read-only observer: an automation must never
        // silently upgrade their access.
        if (actorProfile?.is_active !== true) return { status: "failed", error: "Activity author profile is inactive" };

        const { data: actorRoleRows, error: actorRoleError } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", actorProfileId);
        const actorHighestRole = !actorRoleError ? pickHighestPrivilegeRole((actorRoleRows ?? []).map((row: { role?: unknown }) => row?.role)) : null;
        if (actorRoleError || !["super_admin", "admin", "manager", "sales_user", "field_agent"].includes(String(actorHighestRole))) {
          return { status: "failed", error: "Activity author has no eligible active staff role" };
        }
        if (actorHighestRole === "sales_viewer") {
          return { status: "success", details: "Actor is a read-only sales_viewer — collaborator grant skipped" };
        }

        // Already an approved collaborator? Skip without a redundant write.
        const existingCollaborators = await resolveAutomationCollaboratorIds(supabase, leadId);
        if (existingCollaborators.includes(actorProfileId)) {
          return { status: "success", details: "Actor is already an approved collaborator" };
        }

        // Upsert with ON CONFLICT DO NOTHING: a concurrent grant (or the
        // unique (lead_id, user_id) constraint) wins, never a duplicate row.
        const { error: upsertError } = await supabase
          .from("lead_collaborators")
          .upsert(
            {
              lead_id: leadId,
              user_id: actorProfileId,
              role_tag: roleTag,
              added_by_user_id: ownerId,
              added_by_name: ownerProfile?.full_name || actorProfile.full_name,
            },
            { onConflict: "lead_id,user_id", ignoreDuplicates: true },
          );
        if (upsertError) return { status: "failed", error: upsertError.message };

        // Tell the lead owner who just gained access. The notification keeps
        // the INVARIANT-04 canonical names on both sides.
        if (ownerProfile?.id && ownerProfile.id !== actorProfileId) {
          const actorDisplayName = String(actorProfile?.full_name ?? "").trim() || "A teammate";
          await supabase.from("notifications").insert({
            user_id: ownerProfile.id,
            title: "Collaborator added automatically",
            message: `${actorDisplayName} was added as a ${roleTag.replace(/_/g, " ")} on lead ${lead.name ?? leadId} after logging activity.`,
            type: "info",
            priority: "normal",
            entity_type: "lead",
            entity_id: leadId,
          });
        }

        return { status: "success", details: `Collaborator added with role_tag "${roleTag}"` };
      }

      default:
        return { status: "failed", error: `Unsupported action type: ${action.type}` };
    }
  } catch (err) {
    return { status: "failed", error: String(err) };
  }
}


Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const authCheck = await verifyInternalSecret({
    requireEnvFlag: Deno.env.get("AUTOMATION_REQUIRE_SECRET"),
    expectedSecret: Deno.env.get("AUTOMATION_INTERNAL_SECRET"),
    providedSecret: req.headers.get("x-internal-secret"),
  });

  console.log(
    `[Automation] secret_provided=${authCheck.secretProvided} secret_valid=${authCheck.secretValid} require=${authCheck.requireSecret}`
  );

  if (!authCheck.allowed) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const payload: AutomationPayload = await req.json();
    const { entity_type: dbTable, entity_id, operation, new_row, old_row } = payload;

    console.log(`[Automation] Received: ${operation} on ${dbTable}, id=${entity_id}`);

    // Infinite loop guard: skip if this change was automation-sourced
    // We detect this by checking if new_row has updated_by === 'automation'
    // This is a forward-compatible guard — if field doesn't exist,
    // new_row.updated_by will be undefined, and the check safely passes
    if (new_row && (new_row as any).updated_by === 'automation') {
      console.log('[Automation] Skipping — event sourced from automation');
      return new Response(JSON.stringify({ skipped: true, reason: 'automation_source' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Map DB table name to automation entity_type
    const entityType = TABLE_ENTITY_MAP[dbTable] || dbTable;

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient<any>(supabaseUrl, serviceRoleKey);

    // Site Visit Activity rules evaluate a flattened, safe view of location audit
    // metadata while preserving all original activity_log columns for templates.
    // Commit 3 additionally merges the cross-owner facts (lead owner, approved
    // collaborators, actor role) so conditions and templates can reference them.
    const evaluationRecord = entityType === "activity"
      ? await enrichActivityCrossOwnerFields(supabase, enrichSiteVisitActivityRecord(new_row))
      : new_row;

    // Fetch active automation rules for this entity type
    const { data: rules, error: rulesError } = await supabase
      .from("automation_rules")
      .select("*")
      .eq("entity_type", entityType)
      .eq("is_active", true)
      .order("execution_order", { ascending: true });

    if (rulesError) {
      console.error("[Automation] Error fetching rules:", rulesError);
      return new Response(JSON.stringify({ error: rulesError.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!rules || rules.length === 0) {
      console.log(`[Automation] No active rules for entity_type: ${entityType}`);
      return new Response(JSON.stringify({ message: "No matching rules", rules_checked: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`[Automation] Found ${rules.length} active rule(s) for ${entityType}`);

    const results: Array<{ rule_id: string; rule_name: string; matched: boolean; actions_run: number }> = [];

    for (const rule of rules) {
      const triggerConfig = rule.trigger_config as {
        conditions?: TriggerCondition[];
        condition_logic?: string;
      };

      const conditions = triggerConfig.conditions || [];
      const conditionLogic = triggerConfig.condition_logic || "and";

      // Check active days
      if (rule.active_days && rule.active_days.length > 0) {
        const dayAbbrevs = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        const dayFull = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        const dayIdx = new Date().getDay();
        const today = dayAbbrevs[dayIdx];
        const todayFull = dayFull[dayIdx];
        // Support both abbreviated (mon, tue) and full (monday, tuesday) formats
        if (!rule.active_days.includes(today) && !rule.active_days.includes(todayFull)) {
          console.log(`[Automation] Rule "${rule.rule_name}" skipped: not active on ${today}`);
          results.push({ rule_id: rule.id, rule_name: rule.rule_name, matched: false, actions_run: 0 });
          continue;
        }
      }

      // Evaluate conditions
      const matched = evaluateAllConditions(conditions, conditionLogic, evaluationRecord, old_row, operation, entityType);

      if (!matched) {
        console.log(`[Automation] Rule "${rule.rule_name}" conditions not met`);
        results.push({ rule_id: rule.id, rule_name: rule.rule_name, matched: false, actions_run: 0 });
        continue;
      }

      console.log(`[Automation] Rule "${rule.rule_name}" MATCHED! Executing actions...`);

      // Check execution limits — atomic lock via INSERT (avoids race condition for "8 times" bug)
      if (rule.execution_limit === "once_per_record") {
        const { error: lockError } = await supabase
          .from("automation_rule_executions_tracking")
          .insert({
            rule_id: rule.id,
            entity_id: entity_id,
            last_executed: new Date().toISOString(),
            execution_count: 1,
          });

        // Unique constraint violation = already executed for this record — skip
        if (lockError && (lockError as { code?: string }).code === "23505") {
          console.log(`[Automation] Rule "${rule.rule_name}" already executed for this record (lock held)`);
          results.push({ rule_id: rule.id, rule_name: rule.rule_name, matched: true, actions_run: 0 });
          continue;
        }
      }

      // Execute actions
      const actions = (rule.actions as AutomationAction[]) || [];
      const sortedActions = [...actions].sort((a, b) => (a.order || 0) - (b.order || 0));

      const startTime = Date.now();
      const executionLog: Array<Record<string, unknown>> = [];
      let succeeded = 0;
      let failed = 0;

      for (const action of sortedActions) {
        console.log(`[Automation] Executing action: ${action.type}`);
        const result = await executeAction(supabase, action, evaluationRecord, old_row || null, entityType, entity_id, rule.id);

        executionLog.push({
          timestamp: new Date().toISOString(),
          action_index: action.order,
          action_type: action.type,
          status: result.status,
          details: result.details,
          error: result.error,
          created_record_id: result.created_record_id,
          skipped: result.skipped === true,
          reason: result.reason,
        });

        if (result.status === "success") succeeded++;
        else failed++;
      }

      const duration = Date.now() - startTime;
      const overallStatus = failed === 0 ? "success" : succeeded === 0 ? "failed" : "partial_success";

      // Log execution
      await supabase.from("automation_executions").insert({
        rule_id: rule.id,
        entity_type: entityType,
        entity_id: entity_id,
        status: overallStatus,
        actions_attempted: sortedActions.length,
        actions_succeeded: succeeded,
        actions_failed: failed,
        execution_duration_ms: duration,
        execution_log: executionLog,
        created_by: "System",
      });

      // For non-once_per_record limits, increment execution_count via UPDATE/UPSERT
      if (rule.execution_limit !== "once_per_record") {
        const { data: existingTracking } = await supabase
          .from("automation_rule_executions_tracking")
          .select("execution_count")
          .eq("rule_id", rule.id)
          .eq("entity_id", entity_id)
          .maybeSingle();

        await supabase.from("automation_rule_executions_tracking").upsert(
          {
            rule_id: rule.id,
            entity_id: entity_id,
            last_executed: new Date().toISOString(),
            execution_count: (existingTracking?.execution_count || 0) + 1,
          },
          { onConflict: "rule_id,entity_id" }
        );
      }

      // Update last_triggered on rule
      await supabase.from("automation_rules").update({ last_triggered: new Date().toISOString() }).eq("id", rule.id);

      results.push({
        rule_id: rule.id,
        rule_name: rule.rule_name,
        matched: true,
        actions_run: sortedActions.length,
      });
    }

    console.log(`[Automation] Completed. Results:`, JSON.stringify(results));

    return new Response(JSON.stringify({ results, rules_checked: rules.length }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("[Automation] Error:", err);
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
