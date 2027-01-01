/**
 * Single frontend entry point for assignee notifications.
 *
 * Direct `notifications` inserts bypass the recipient resolution and CHECK
 * constraints owned by `public.notify_assigned_staff`. Every frontend caller
 * goes through this helper so the RPC arguments stay valid and errors are
 * reported instead of ignored.
 */
import { supabase } from "@/integrations/supabase/client";

export type AssigneeNotificationType = "info" | "success" | "warning" | "error" | "automation";
export type AssigneeNotificationPriority = "normal" | "important" | "urgent";

const NOTIFICATION_TYPES: readonly AssigneeNotificationType[] = [
  "info",
  "success",
  "warning",
  "error",
  "automation",
];
const NOTIFICATION_PRIORITIES: readonly AssigneeNotificationPriority[] = [
  "normal",
  "important",
  "urgent",
];

export interface NotifyAssignedStaffInput {
  entityType: string;
  entityId: string;
  recipientIdentifier: string;
  title: string;
  message: string;
  type?: string | null;
  priority?: string | null;
}

export interface NotifyAssignedStaffResult {
  error: string | null;
}

function normalizeNotificationType(value: string | null | undefined): AssigneeNotificationType {
  const candidate = String(value ?? "").trim().toLowerCase();
  return (NOTIFICATION_TYPES as readonly string[]).includes(candidate)
    ? (candidate as AssigneeNotificationType)
    : "info";
}

function normalizeNotificationPriority(value: string | null | undefined): AssigneeNotificationPriority {
  const candidate = String(value ?? "").trim().toLowerCase();
  return (NOTIFICATION_PRIORITIES as readonly string[]).includes(candidate)
    ? (candidate as AssigneeNotificationPriority)
    : "normal";
}

/**
 * Calls the `notify_assigned_staff` RPC.
 *
 * The `any` cast is localized here because `src/integrations/supabase/types.ts`
 * is a Tier-2 locked asset and does not yet declare this RPC.
 */
export async function notifyAssignedStaff(
  input: NotifyAssignedStaffInput,
): Promise<NotifyAssignedStaffResult> {
  const p_type = normalizeNotificationType(input.type);
  const p_priority = normalizeNotificationPriority(input.priority);
  try {
    const { error } = await (supabase.rpc as any)("notify_assigned_staff", {
      p_entity_type: input.entityType,
      p_entity_id: input.entityId,
      p_recipient_identifier: input.recipientIdentifier,
      p_title: input.title,
      p_message: input.message,
      p_type,
      p_priority,
    });
    if (error) {
      return { error: typeof error.message === "string" ? error.message : "Notification failed" };
    }
    return { error: null };
  } catch (caught) {
    return {
      error: caught instanceof Error ? caught.message : "Notification failed",
    };
  }
}
