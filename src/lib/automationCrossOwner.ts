/**
 * Pure, dependency-free helpers for cross-owner workflow automations
 * (Commit 3 of PR #179).
 *
 * `supabase/functions/run-automations/index.ts` keeps a mirrored copy of this
 * logic (a Deno Edge Function cannot import from `src/`), so ANY change here
 * must be applied there too — the unit tests below pin the shared contract.
 *
 * Everything in this module is synchronous and free of I/O so it can be unit
 * tested in isolation and evaluated inside the automation rule engine.
 */

/** CRM staff roles, ordered from the most to the least privilege. */
export const AUTOMATION_ROLE_PRIVILEGE_ORDER = [
  "super_admin",
  "admin",
  "manager",
  "sales_user",
  "field_agent",
  "sales_viewer",
] as const;

export type AutomationPrivilegeRole = (typeof AUTOMATION_ROLE_PRIVILEGE_ORDER)[number];

/** The one role that must never act (or be granted access) through automations. */
export const AUTOMATION_BLOCKED_ROLES: readonly AutomationPrivilegeRole[] = ["sales_viewer"];

/** The role tags an automation may attach when adding a collaborator. */
export const AUTOMATION_ALLOWED_ROLE_TAGS = [
  "collaborator",
  "field_support",
  "showroom_assist",
] as const;

export type AutomationRoleTag = (typeof AUTOMATION_ALLOWED_ROLE_TAGS)[number];

/** Normalizes a raw role string; unknown roles return `null`. */
export function normalizeAutomationRole(role: string | null | undefined): AutomationPrivilegeRole | null {
  const trimmed = String(role ?? "").trim().toLowerCase();
  return (AUTOMATION_ROLE_PRIVILEGE_ORDER as readonly string[]).includes(trimmed)
    ? (trimmed as AutomationPrivilegeRole)
    : null;
}

/**
 * Picks the highest-privilege role out of a list of role assignments.
 *
 * Unknown role strings are ignored; an empty or unrecognized list returns
 * `null` so callers can distinguish "no role" from a real privilege.
 */
export function pickHighestPrivilegeRole(
  roles: readonly (string | null | undefined)[] | null | undefined,
): AutomationPrivilegeRole | null {
  if (!Array.isArray(roles)) return null;
  let best: AutomationPrivilegeRole | null = null;
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const role of roles) {
    const normalized = normalizeAutomationRole(role);
    if (!normalized) continue;
    const index = (AUTOMATION_ROLE_PRIVILEGE_ORDER as readonly string[]).indexOf(normalized);
    if (index < bestIndex) {
      bestIndex = index;
      best = normalized;
    }
  }
  return best;
}

/** Case-insensitive, whitespace-trimmed string comparison. */
export function sameTrimmedCaseInsensitive(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = String(a ?? "").trim().toLowerCase();
  const right = String(b ?? "").trim().toLowerCase();
  return Boolean(left) && Boolean(right) && left === right;
}

/** Minimal shape of a `lead_collaborators` row the automations rely on. */
export interface AutomationCollaboratorRow {
  user_id: string;
  role_tag?: string | null;
  is_active?: boolean | null;
}

/** Minimal lead snapshot the automations rely on. */
export interface AutomationLeadSnapshot {
  id: string;
  name?: string | null;
  assigned_to?: string | null;
  status?: string | null;
}

/** Minimal actor identity resolved from the activity row. */
export interface AutomationActorIdentity {
  profileId: string | null;
  fullName: string | null;
  email: string | null;
  roles: readonly string[];
}

export interface ComputeActivityCrossOwnerFieldsInput {
  /** The `activity_log` row being evaluated (already audit-enriched). */
  record: Record<string, unknown>;
  /** The lead the activity points at (`null` when the row has no lead). */
  lead: AutomationLeadSnapshot | null;
  /** Approved `lead_collaborators` rows of that lead. */
  collaborators: readonly AutomationCollaboratorRow[];
  /** The activity actor, resolved to a profile when possible. */
  actor: AutomationActorIdentity | null;
  /** The lead owner's profile id, resolved by the caller (`null` = unassigned). */
  ownerProfileId: string | null;
  leadOwnerRole?: string | null;
}

/**
 * Flattened cross-owner facts merged into an activity evaluation record so
 * trigger conditions and templates can reference them:
 *
 * - `lead_name`, `lead_owner_name` — display names (INVARIANT-04 safe).
 * - `actor_is_lead_owner`, `actor_is_approved_collaborator` — access facts.
 * - `actor_role` — the actor's highest-privilege role.
 * - `cross_owner_activity` — true when the actor neither owns the lead nor is
 *   an approved collaborator (the "blind drop" author).
 * - `entity_name` — never blank: falls back to the lead name.
 */
export function computeActivityCrossOwnerFields(
  input: ComputeActivityCrossOwnerFieldsInput,
): Record<string, unknown> {
  const { record, lead, collaborators } = input;
  const actor = input.actor ?? { profileId: null, fullName: null, email: null, roles: [] };

  const ownerId = input.ownerProfileId ? String(input.ownerProfileId).trim() : null;
  const isOwner = Boolean(actor.profileId && ownerId && actor.profileId === ownerId);
  const isCollaborator = Boolean(
    actor.profileId &&
    collaborators.some((row) => row && String(row.user_id ?? "").trim() === actor.profileId),
  );
  const actorRole = pickHighestPrivilegeRole(actor.roles);

  const entityName = String(record.entity_name ?? "").trim() || String(lead?.name ?? "").trim();

  return {
    lead_id: String(record.lead_id ?? lead?.id ?? "") || null,
    lead_name: String(lead?.name ?? "").trim() || null,
    lead_owner_name: String(lead?.assigned_to ?? "").trim() || null,
    actor_user_id: actor.profileId,
    actor_is_lead_owner: isOwner,
    actor_is_approved_collaborator: isCollaborator,
    actor_role: actorRole,
    lead_owner_role: input.leadOwnerRole ?? null,
    lead_status: lead?.status ?? null,
    cross_owner_activity: Boolean(actor.profileId) && !isOwner && !isCollaborator,
    is_cross_owner_activity: Boolean(actor.profileId) && !isOwner && !isCollaborator,
    entity_name: entityName,
  };
}

export interface ResolveLeadAutomationRecipientsInput {
  /** Recipient tokens configured on the action (`lead_owner`, `lead_collaborators`, …). */
  recipients: readonly string[];
  /** The lead being acted on; `null` for non-lead entities. */
  lead: AutomationLeadSnapshot | null;
  /** The resolved owner profile (`null` when the lead is unassigned or unresolvable). */
  ownerProfileId: string | null;
  ownerProfileIsActive?: boolean;
  /** Approved collaborators of the lead. */
  collaboratorIds: readonly string[];
  inactiveCollaboratorIds?: readonly string[];
  /** Active admin/super_admin profile ids — the fallback for unassigned leads. */
  adminProfileIds?: readonly string[];
}

export interface ResolveLeadAutomationRecipientsResult {
  /** Ordered, de-duplicated recipient profile ids. */
  profileIds: string[];
  /** True when `lead_owner` was requested but no owner could be resolved. */
  needsAdminFallback: boolean;
}

/**
 * Resolves the `lead_owner` and `lead_collaborators` recipient tokens to
 * concrete profile ids.
 *
 * - `lead_owner` resolves to the owner profile; when the lead is Unassigned
 *   (no owner resolvable) the request degrades gracefully to the active
 *   admins instead of silently notifying nobody.
 * - `lead_collaborators` resolves to every approved collaborator.
 * - The result is de-duplicated and order-stable (owner first, then
 *   collaborators, then the admin fallback).
 */
export function resolveLeadAutomationRecipients(
  input: ResolveLeadAutomationRecipientsInput,
): ResolveLeadAutomationRecipientsResult {
  const recipients = Array.isArray(input.recipients) ? input.recipients : [];
  const profileIds: string[] = [];
  let needsAdminFallback = false;

  const pushUnique = (id: string | null | undefined): void => {
    const trimmed = String(id ?? "").trim();
    if (!trimmed) return;
    if (!profileIds.includes(trimmed)) profileIds.push(trimmed);
  };

  const wantsOwner = recipients.includes("lead_owner");
  const wantsCollaborators = recipients.includes("lead_collaborators");

  if (wantsOwner && input.ownerProfileId && input.ownerProfileIsActive !== false) {
    pushUnique(input.ownerProfileId);
  }
  if (wantsOwner && (!input.ownerProfileId || input.ownerProfileIsActive === false)) {
    // Unassigned lead: the owner token degrades to the admin fallback.
    needsAdminFallback = true;
  }
  if (wantsCollaborators) {
    for (const id of input.collaboratorIds) {
      if (!(input.inactiveCollaboratorIds ?? []).includes(id)) pushUnique(id);
    }
  }
  if (needsAdminFallback) {
    for (const id of input.adminProfileIds ?? []) pushUnique(id);
  }

  return { profileIds, needsAdminFallback };
}

/**
 * True when the actor must be SKIPPED by `auto_add_collaborator`: the actor
 * already owns the lead (by profile id or by name/email match against the
 * assigned owner) — adding them again would be a self-authorization.
 */
export function isAutomationSelfAdd(
  input: {
    ownerId: string | null;
    actorProfileId: string | null;
    actorFullName: string | null;
    actorEmail: string | null;
    leadAssignedTo: string | null;
  },
): boolean {
  const { ownerId, actorProfileId, actorFullName, actorEmail, leadAssignedTo } = input;
  if (ownerId && actorProfileId && ownerId === actorProfileId) return true;
  return (
    sameTrimmedCaseInsensitive(actorFullName, leadAssignedTo) ||
    sameTrimmedCaseInsensitive(actorEmail, leadAssignedTo)
  );
}
