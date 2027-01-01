const STAFF_ROLES = new Set([
  "super_admin",
  "admin",
  "manager",
  "sales_user",
  "field_agent",
]);

const UUID_LIKE_PATTERN =
  /^[0-9a-f]{8,}-[0-9a-f]{4,}-[0-9a-f]{4,}-[0-9a-f]{4,}-[0-9a-f]{8,}$/i;

const RESERVED_STAFF_NAMES = new Set([
  "automation",
  "system",
  "staff",
  "unknown",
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

/**
 * Normalize a phone number before using it in parameterized database lookups.
 * Only visual separators are removed; every other non-phone character is rejected.
 */
export function normalizeSafePhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/[\s\-()]/g, "");
  return /^\+?\d{7,15}$/.test(normalized) ? normalized : null;
}
