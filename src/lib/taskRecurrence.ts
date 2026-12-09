import type { TaskInsert } from "@/hooks/useTasks";
import { resolveSafeStaffName } from "@/lib/staffAttribution";

export interface RecurringTaskSource {
  id: string;
  title: string;
  description?: string | null;
  type: string;
  priority: string;
  assigned_to: string;
  due_date: string;
  due_time?: string | null;
  lead_id?: string | null;
  reminder?: boolean | null;
  reminder_time?: string | null;
  reminder_offset_hours?: number | null;
  created_by?: string | null;
  is_starred?: boolean | null;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
  is_recurring?: boolean | null;
  recurrence_frequency?: string | null;
  recurrence_interval?: number | null;
  recurrence_days_of_week?: string[] | null;
  recurrence_day_of_month?: number | null;
  recurrence_month?: number | null;
  recurrence_reset_from_completion?: boolean | null;
  recurrence_end_type?: string | null;
  recurrence_end_date?: string | null;
  recurrence_occurrences_limit?: number | null;
  recurrence_occurrences_count?: number | null;
  parent_task_id?: string | null;
  original_due_date?: string | null;
}

function requireActorFullName(value: string): string {
  const actor = resolveSafeStaffName(null, value);
  if (!actor || ["system", "staff"].includes(actor.toLowerCase())) {
    throw new Error("A valid staff profile full name is required to create a recurring task.");
  }
  return actor;
}

/**
 * Builds the next occurrence with relative reminder settings only. An
 * absolute custom_reminder_at must never be copied to a future occurrence.
 */
export function buildNextRecurringTaskPayload(
  task: RecurringTaskSource,
  nextDueDate: string,
  actorFullName: string,
): TaskInsert {
  const actor = requireActorFullName(actorFullName);
  const assigned = (task.assigned_to ?? "").trim();
  const safeAssignee =
    assigned.toLowerCase() === "unassigned"
      ? "Unassigned"
      : resolveSafeStaffName(assigned, assigned);

  if (!safeAssignee || ["system", "staff"].includes(safeAssignee.toLowerCase())) {
    throw new Error("A valid staff assignee full name is required to create a recurring task.");
  }

  return {
    title: task.title,
    description: task.description ?? null,
    type: task.type,
    priority: task.priority,
    status: "Pending",
    assigned_to: safeAssignee,
    due_date: nextDueDate,
    due_time: task.due_time ?? null,
    lead_id: task.lead_id ?? null,
    reminder: task.reminder ?? false,
    reminder_time: task.reminder_time ?? null,
    reminder_offset_hours: task.reminder_offset_hours ?? null,
    custom_reminder_at: null,
    created_by: actor,
    updated_by: actor,
    is_starred: task.is_starred ?? false,
    related_entity_type: task.related_entity_type ?? null,
    related_entity_id: task.related_entity_id ?? null,
    is_recurring: true,
    recurrence_frequency: task.recurrence_frequency ?? null,
    recurrence_interval: task.recurrence_interval ?? 1,
    recurrence_days_of_week: task.recurrence_days_of_week ?? null,
    recurrence_day_of_month: task.recurrence_day_of_month ?? null,
    recurrence_month: task.recurrence_month ?? null,
    recurrence_reset_from_completion: task.recurrence_reset_from_completion ?? false,
    recurrence_end_type: task.recurrence_end_type ?? "never",
    recurrence_end_date: task.recurrence_end_date ?? null,
    recurrence_occurrences_limit: task.recurrence_occurrences_limit ?? null,
    recurrence_occurrences_count: (task.recurrence_occurrences_count ?? 0) + 1,
    parent_task_id: task.parent_task_id || task.id,
    original_due_date: task.original_due_date || task.due_date,
  } as TaskInsert;
}
