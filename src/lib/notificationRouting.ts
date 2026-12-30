export type DesktopNotificationAction =
  | { kind: "route"; url: string }
  | { kind: "profile_window"; entityType: "lead" | "task"; entityId: string }
  | { kind: "none" };

export interface DesktopNotificationTarget {
  entity_type?: string | null;
  entity_id?: string | null;
  title?: string | null;
  message?: string | null;
  type?: string | null;
}

/**
 * Decides where a tapped desktop notification goes.
 * Single lead/task alerts open a Floating Profile Window; coalesced bulk-share
 * alerts (`entity_type = 'conversation'`) deep-link to that Messages thread.
 */
export function resolveDesktopNotificationAction(
  notification: DesktopNotificationTarget | null | undefined,
): DesktopNotificationAction {
  if (!notification) return { kind: "none" };
  const entityType = String(notification.entity_type ?? "").trim().toLowerCase();
  const entityId = String(notification.entity_id ?? "").trim();

  if (entityType === "conversation") {
    if (!entityId) return { kind: "none" };
    return { kind: "route", url: `/messages?conversation=${encodeURIComponent(entityId)}` };
  }

  if (entityType === "lead" || entityType === "leads") {
    const text = `${notification.title ?? ""} ${notification.message ?? ""}`.toLowerCase();
    if (/pending|approval|lost/.test(text)) {
      return { kind: "route", url: "/leads?status=pending_lost" };
    }
    if (entityId) return { kind: "profile_window", entityType: "lead", entityId };
    return { kind: "route", url: "/leads" };
  }

  if (entityType === "activity") {
    return entityId
      ? { kind: "profile_window", entityType: "lead", entityId }
      : { kind: "route", url: "/leads" };
  }

  if (entityType === "customer" || entityType === "customers") {
    return entityId
      ? { kind: "route", url: `/customers?view=${encodeURIComponent(entityId)}` }
      : { kind: "route", url: "/customers" };
  }

  if (entityType === "professional" || entityType === "professionals") {
    return entityId
      ? { kind: "route", url: `/professionals?view=${encodeURIComponent(entityId)}` }
      : { kind: "route", url: "/professionals" };
  }

  if (entityType === "task" || entityType === "tasks") {
    if (entityId) return { kind: "profile_window", entityType: "task", entityId };
    return { kind: "route", url: "/tasks" };
  }

  return { kind: "none" };
}

export function isUrgentNotification(
  notification: { priority?: string | null } | null | undefined,
): boolean {
  return String(notification?.priority ?? "").trim().toLowerCase() === "urgent";
}
