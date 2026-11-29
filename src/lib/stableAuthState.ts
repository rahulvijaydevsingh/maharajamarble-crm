import type { Session, User } from "@supabase/supabase-js";

// When the browser tab is opened again, the login library announces the same signed-in person once more.
// If every screen is then handed a brand-new user object, everything that depends on it reloads, which closes
// and resets whatever the person was doing (an open customer window, a file they just picked, and so on).
// These helpers keep the existing object whenever nothing about the person has changed.

/** The only `user_metadata` key that mirrors per-device bell state, not the person's identity. */
const NON_IDENTITY_METADATA_KEY = "notifications_cleared_at";

/**
 * A stable fingerprint of everything that identifies the person.
 * `notifications_cleared_at` is excluded on purpose: clearing the notification
 * bell writes that key through `updateUser`, which fires `USER_UPDATED`, and a
 * bell clear must never re-fetch every screen that depends on `user`.
 */
function userIdentitySignature(user: User): string {
  const metadata = { ...((user.user_metadata ?? {}) as Record<string, unknown>) };
  delete metadata[NON_IDENTITY_METADATA_KEY];
  return JSON.stringify([user.email ?? null, user.phone ?? null, user.app_metadata ?? null, metadata]);
}

export function keepSameUser(previous: User | null, next: User | null, event?: string): User | null {
  if (previous && next && previous.id === next.id) {
    if (event !== "USER_UPDATED") return previous;
    if (userIdentitySignature(previous) === userIdentitySignature(next)) return previous;
  }
  return next;
}

export function keepSameSession(previous: Session | null, next: Session | null): Session | null {
  if (previous && next && previous.access_token === next.access_token && previous.user?.id === next.user?.id) {
    return previous;
  }
  return next;
}

interface ProfileLike {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  phone: string | null;
  is_active: boolean;
}

export function keepSameProfile<T extends ProfileLike>(previous: T | null, next: T): T {
  if (
    previous &&
    previous.id === next.id &&
    previous.email === next.email &&
    previous.full_name === next.full_name &&
    previous.avatar_url === next.avatar_url &&
    previous.phone === next.phone &&
    previous.is_active === next.is_active
  ) {
    return previous;
  }
  return next;
}

/** Per-device notification keys, namespaced per signed-in user id. */
const USER_LOCAL_NOTIFICATION_KEY_PREFIXES = [
  "mm_notif_cleared_at_v1:",
  "mm_notification_muted_v1:",
] as const;

/**
 * Removes the signing-out user's per-device notification keys so a shared
 * phone stays spotless on logout. Safe to call repeatedly and for unknown ids.
 */
export function clearUserLocalNotificationKeys(userId: string | null | undefined): void {
  if (!userId || typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    if (!storage) return;
    USER_LOCAL_NOTIFICATION_KEY_PREFIXES.forEach((prefix) => {
      storage.removeItem(`${prefix}${userId}`);
    });
  } catch {
    // Storage may be unavailable in private browsing; logout still proceeds.
  }
}
