/**
 * Staff recipient resolution for the automation Edge Function.
 *
 * The `profiles` and `user_roles` tables have NO foreign key between them,
 * so a PostgREST embedded resource such as
 * `profiles.select("id, email, user_roles!inner(role)")` fails with
 * PGRST200 ("could not find a relationship between profiles and user_roles").
 * The recipients are therefore resolved in two steps: the role assignments
 * first, then the active profiles of those users.
 */

export interface NotifiableProfile {
  id: string;
  email: string;
}

/**
 * Extracts the unique, non-empty user ids out of a `user_roles` result set.
 *
 * A user can hold the same role only once, but two different roles map to the
 * same user — the ids are therefore de-duplicated before the profiles are
 * queried, so one person is never notified twice.
 */
export function dedupeRoleUserIds(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const ids: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const userId = (row as { user_id?: unknown }).user_id;
    if (typeof userId !== "string") continue;
    const trimmed = userId.trim();
    if (!trimmed) continue;
    if (!ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}

/**
 * Filters a `profiles` result set down to the rows that can be notified.
 *
 * A profile without an id or without an email cannot receive a notification,
 * and a duplicated id would notify the same person twice.
 */
export function toNotifiableProfiles(rows: unknown): NotifiableProfile[] {
  if (!Array.isArray(rows)) return [];
  const profiles: NotifiableProfile[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as { id?: unknown; email?: unknown };
    if (typeof record.id !== "string" || !record.id.trim()) continue;
    if (typeof record.email !== "string" || !record.email.trim()) continue;
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    profiles.push({ id: record.id, email: record.email });
  }
  return profiles;
}

/**
 * Resolves the active staff profiles that hold one of the given roles.
 *
 * Returns an empty list when the role list is empty, when nobody holds the
 * role, or when the lookup fails — a failed lookup must never notify a
 * half-resolved recipient list.
 */
export async function resolveActiveProfilesByRoles(
  supabase: any,
  roles: string[],
): Promise<NotifiableProfile[]> {
  const wantedRoles = Array.isArray(roles)
    ? roles.filter((role) => typeof role === "string" && role.trim().length > 0)
    : [];
  if (wantedRoles.length === 0) return [];

  const { data: roleRows, error: roleErr } = await supabase
    .from("user_roles")
    .select("user_id")
    .in("role", wantedRoles);
  if (roleErr) {
    console.error("[Automation] Error fetching role assignments:", roleErr);
    return [];
  }

  const uniqueUserIds = dedupeRoleUserIds(roleRows);
  if (uniqueUserIds.length === 0) return [];

  const { data: profileRows, error: profErr } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("is_active", true)
    .in("id", uniqueUserIds);
  if (profErr) {
    console.error("[Automation] Error fetching role profiles:", profErr);
    return [];
  }

  return toNotifiableProfiles(profileRows);
}
