export interface StaffIdentityRecord {
  id?: string | null;
  user_id?: string | null;
  name?: string | null;
  full_name?: string | null;
  email?: string | null;
}

export interface AssigneeFilterOption {
  value: string;
  label: string;
}

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const UNASSIGNED_FILTER_VALUE = "__unassigned__";

export function isUuidLike(value: string | null | undefined): boolean {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isEmailLike(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().includes("@");
}

export function isUnassignedValue(value: string | null | undefined): boolean {
  if (value == null) return true;
  const trimmed = value.trim().toLowerCase();
  return (
    trimmed.length === 0 ||
    trimmed === "unassigned" ||
    trimmed === UNASSIGNED_FILTER_VALUE
  );
}

export function getStaffDisplayName(staff: StaffIdentityRecord): string {
  return (staff.full_name || staff.name || "").trim();
}

export function findStaffMember(
  raw: string | null | undefined,
  staffMembers: StaffIdentityRecord[],
): StaffIdentityRecord | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;

  for (const member of staffMembers) {
    const candidates = [
      member.id,
      member.user_id,
      member.email,
      member.full_name,
      member.name,
    ];
    for (const candidate of candidates) {
      if (candidate && candidate.trim().toLowerCase() === key) {
        return member;
      }
    }
  }
  return null;
}

/**
 * Canonicalizes any staff identifier (UUID, email, or name) to staff `full_name`
 * per INVARIANT-04. Never returns a raw email or UUID when a safe fallback is needed.
 */
export function resolveToFullName(
  raw: string | null | undefined,
  staffMembers: StaffIdentityRecord[],
  fallback = "",
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return fallback;

  const matched = findStaffMember(trimmed, staffMembers);
  if (matched) {
    const displayName = getStaffDisplayName(matched);
    if (displayName && !isEmailLike(displayName) && !isUuidLike(displayName)) {
      return displayName;
    }
  }

  if (isEmailLike(trimmed) || isUuidLike(trimmed)) {
    return fallback;
  }

  return trimmed;
}

/**
 * Returns all known read-side aliases (full_name, name, email, id, user_id)
 * for a staff member or raw identifier so legacy email/UUID rows still match.
 */
export function getStaffAliases(
  staffOrRaw: StaffIdentityRecord | string | null | undefined,
  staffMembers: StaffIdentityRecord[] = [],
): string[] {
  const aliases = new Set<string>();
  const add = (val: string | null | undefined) => {
    const trimmed = (val ?? "").trim();
    if (trimmed) aliases.add(trimmed);
  };

  let resolved: StaffIdentityRecord | null = null;
  if (typeof staffOrRaw === "string") {
    add(staffOrRaw);
    resolved = findStaffMember(staffOrRaw, staffMembers);
  } else if (staffOrRaw) {
    resolved = staffOrRaw;
    const byIdOrEmail =
      findStaffMember(staffOrRaw.id, staffMembers) ||
      findStaffMember(staffOrRaw.user_id, staffMembers) ||
      findStaffMember(staffOrRaw.email, staffMembers) ||
      findStaffMember(getStaffDisplayName(staffOrRaw), staffMembers);
    if (byIdOrEmail) {
      add(byIdOrEmail.full_name);
      add(byIdOrEmail.name);
      add(byIdOrEmail.email);
      add(byIdOrEmail.id);
      add(byIdOrEmail.user_id);
    }
  }

  if (resolved) {
    add(resolved.full_name);
    add(resolved.name);
    add(resolved.email);
    add(resolved.id);
    add(resolved.user_id);
  }

  return Array.from(aliases);
}

/**
 * Matches a stored `assigned_to` value against one or more selected filter values,
 * handling full_name/email/UUID equivalence and UNASSIGNED_FILTER_VALUE.
 */
export function matchesStaffAssignment(
  storedValue: string | null | undefined,
  selectedTargets: string[],
  staffMembers: StaffIdentityRecord[],
): boolean {
  if (selectedTargets.length === 0) return true;

  const storedIsUnassigned = isUnassignedValue(storedValue);
  const storedLower = (storedValue ?? "").trim().toLowerCase();

  for (const target of selectedTargets) {
    if (target === UNASSIGNED_FILTER_VALUE) {
      if (storedIsUnassigned) return true;
      continue;
    }

    if (storedIsUnassigned) continue;

    const targetAliases = getStaffAliases(target, staffMembers).map((a) =>
      a.toLowerCase(),
    );
    if (targetAliases.includes(storedLower)) return true;

    const storedAliases = getStaffAliases(storedValue, staffMembers).map((a) =>
      a.toLowerCase(),
    );
    if (storedAliases.includes(target.trim().toLowerCase())) return true;
  }

  return false;
}

/**
 * Builds canonical assignee filter options from active staff plus observed DB values
 * and an explicit "Unassigned" option whenever blank/null assignees exist.
 */
export function buildAssigneeFilterOptions(
  rows: Array<{ assigned_to?: string | null }>,
  staffMembers: StaffIdentityRecord[],
): AssigneeFilterOption[] {
  const optionMap = new Map<string, string>();
  let hasUnassigned = false;

  for (const member of staffMembers) {
    const displayName = getStaffDisplayName(member);
    if (displayName) {
      optionMap.set(displayName.toLowerCase(), displayName);
    }
  }

  for (const row of rows) {
    const raw = (row.assigned_to ?? "").trim();
    if (isUnassignedValue(raw)) {
      hasUnassigned = true;
      continue;
    }

    const matched = findStaffMember(raw, staffMembers);
    if (matched) {
      const displayName = getStaffDisplayName(matched);
      if (displayName) {
        optionMap.set(displayName.toLowerCase(), displayName);
        continue;
      }
    }

    optionMap.set(raw.toLowerCase(), raw);
  }

  const options: AssigneeFilterOption[] = Array.from(optionMap.values())
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ value: name, label: name }));

  if (hasUnassigned) {
    options.push({ value: UNASSIGNED_FILTER_VALUE, label: "Unassigned" });
  }

  return options;
}
