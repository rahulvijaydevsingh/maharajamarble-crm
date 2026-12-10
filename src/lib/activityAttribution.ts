import { supabase } from "@/integrations/supabase/client";

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_PREFIX = /^(?:super admin|admin|field agent|manager|sales user)\s*-\s*/i;
const INVALID_ACTORS = new Set(["system", "staff", "unknown", "unassigned"]);

export function normalizeCanonicalActivityActorName(
  value: string | null | undefined,
  userEmail?: string | null,
  options: { rejectEmailPrefix?: boolean } = {},
): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim().replace(ROLE_PREFIX, "").trim();
  const emailPrefix = userEmail?.split("@")[0]?.trim().toLowerCase();
  if (
    !candidate ||
    candidate.includes("@") ||
    (options.rejectEmailPrefix === true && candidate.toLowerCase() === emailPrefix) ||
    UUID_LIKE.test(candidate) ||
    INVALID_ACTORS.has(candidate.toLowerCase())
  ) {
    return null;
  }
  return candidate;
}

const actorNameCache = new Map<string, string>();

export async function resolveCanonicalActivityActorName(input: {
  userId?: string | null;
  userEmail?: string | null;
  profileFullName?: string | null;
  explicitName?: string | null;
}): Promise<string> {
  const explicitName = normalizeCanonicalActivityActorName(input.explicitName, input.userEmail, { rejectEmailPrefix: true });
  if (explicitName) return explicitName;

  const profileName = normalizeCanonicalActivityActorName(input.profileFullName, input.userEmail);
  if (profileName) {
    if (input.userId) actorNameCache.set(input.userId, profileName);
    return profileName;
  }

  const userId = input.userId?.trim();
  if (!userId) {
    // "System" is not a person. An unattributable activity is rejected
    // instead of being written with a placeholder name.
    throw new Error("A signed-in staff profile with a valid full name is required.");
  }

  const cached = actorNameCache.get(userId);
  const safeCached = normalizeCanonicalActivityActorName(cached, input.userEmail);
  if (safeCached) return safeCached;
  if (cached) actorNameCache.delete(userId);

  const { data, error } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", userId)
    .maybeSingle();

  const resolved = !error ? normalizeCanonicalActivityActorName(data?.full_name, input.userEmail) : null;
  if (!resolved) {
    throw new Error("Your staff profile needs a valid full name before this activity can be saved.");
  }
  actorNameCache.set(userId, resolved);
  return resolved;
}

export function sortLeadActivityNotes<T extends {
  activity_timestamp?: string | null;
  createdAt?: string | null;
  metadata?: unknown;
}>(notes: T[]): T[] {
  return [...notes].sort((a, b) => {
    const aMeta = a.metadata && typeof a.metadata === "object" ? a.metadata as Record<string, unknown> : {};
    const bMeta = b.metadata && typeof b.metadata === "object" ? b.metadata as Record<string, unknown> : {};
    const aPinned = aMeta.pinned === true;
    const bPinned = bMeta.pinned === true;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    const aTimestamp = a.activity_timestamp || a.createdAt || 0;
    const bTimestamp = b.activity_timestamp || b.createdAt || 0;
    return new Date(bTimestamp).getTime() - new Date(aTimestamp).getTime();
  });
}
