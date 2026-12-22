const STAFF_ROLES = new Set([
  "super_admin",
  "admin",
  "manager",
  "sales_user",
  "sales_viewer",
  "field_agent",
]);

const UUID_LIKE_PATTERN =
  /^[0-9a-f]{8,}-[0-9a-f]{4,}-[0-9a-f]{4,}-[0-9a-f]{4,}-[0-9a-f]{8,}$/i;

const RESERVED_STAFF_NAMES = new Set([
  "automation",
  "system",
  "staff",
  "__unassigned__",
]);

/** True only for authenticated application staff roles. */
export function isStaffRole(role: unknown): role is string {
  return typeof role === "string" && STAFF_ROLES.has(role);
}

/**
 * Resolve only a canonical human profile name. Never substitutes an email,
 * UUID, reserved sentinel, or generic fallback when profiles.full_name is absent.
 */
export function resolveCanonicalStaffName(
  profileFullName?: string | null,
): string | null {
  if (typeof profileFullName !== "string") return null;
  const fullName = profileFullName.trim();
  if (!fullName || fullName.includes("@")) return null;
  if (UUID_LIKE_PATTERN.test(fullName)) return null;
  if (RESERVED_STAFF_NAMES.has(fullName.toLowerCase())) return null;
  return fullName;
}
