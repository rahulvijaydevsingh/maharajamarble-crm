import { normalizeEntityType } from "@/lib/entityType";

/**
 * Resolve a reminder's singular or plural entity type to its destination.
 * Task reminders are opened by the task detail modal; the route is returned
 * for callers that need a URL or for direct navigation fallbacks.
 */
export function resolveReminderRoute(
  entityType: string | null | undefined,
  entityId: string | null | undefined,
  reminderId?: string | null,
): string | null {
  const canonicalType = normalizeEntityType(entityType);
  if (!canonicalType || !entityId?.trim()) return null;

  const id = encodeURIComponent(entityId);
  const reminderQuery = reminderId
    ? `&tab=reminders&highlightReminder=${encodeURIComponent(reminderId)}`
    : "";

  switch (canonicalType) {
    case "lead":
      return `/leads?view=${id}${reminderQuery}`;
    case "customer":
      return `/customers?view=${id}${reminderQuery}`;
    case "professional":
      return `/professionals?view=${id}`;
    case "task":
      return `/tasks?view=${id}`;
    default:
      return null;
  }
}
