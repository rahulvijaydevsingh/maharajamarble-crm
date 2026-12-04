import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";

export type BulkRescheduleTimeMode = "keep" | "set";

export interface BulkRescheduleTaskLike {
  id: string;
  title?: string | null;
  status?: string | null;
  completed_at?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  snoozed_until?: string | null;
  custom_reminder_at?: string | null;
  reschedule_count?: number | null;
  lead_id?: string | null;
  is_deleted?: boolean | null;
  deleted_at?: string | null;
  suspended_at?: string | null;
}

export interface BulkRescheduleInput {
  dueDate: string;
  timeMode: BulkRescheduleTimeMode;
  dueTime?: string | null;
  reason: string;
}

export interface BulkReschedulePartition<T extends BulkRescheduleTaskLike> {
  eligible: T[];
  skippedTerminal: T[];
}

export interface BulkRescheduleValidationResult {
  valid: boolean;
  error?: string;
  normalizedDueDate?: string;
  normalizedDueTime?: string | null;
  normalizedReason?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalizeTimeHHmm(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/);
  if (!match) return trimmed;
  const hours = Number(match[1]);
  if (hours < 0 || hours > 23) return trimmed;
  return String(hours).padStart(2, "0") + ":" + match[2];
}

function isValidCalendarDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateBulkRescheduleInput(
  input: BulkRescheduleInput,
): BulkRescheduleValidationResult {
  const normalizedDueDate = (input.dueDate || "").trim();
  if (!isValidCalendarDate(normalizedDueDate)) {
    return { valid: false, error: "Please select a valid new due date." };
  }

  const normalizedReason = (input.reason || "").trim();
  if (!normalizedReason) {
    return { valid: false, error: "Please provide a reason for rescheduling." };
  }

  if (input.timeMode !== "keep" && input.timeMode !== "set") {
    return { valid: false, error: "Please select a due time option." };
  }

  if (input.timeMode === "set") {
    const normalizedDueTime = (input.dueTime || "").trim();
    if (!TIME_RE.test(normalizedDueTime)) {
      return { valid: false, error: "Please select a valid new time (HH:mm)." };
    }
    return {
      valid: true,
      normalizedDueDate,
      normalizedDueTime,
      normalizedReason,
    };
  }

  return {
    valid: true,
    normalizedDueDate,
    normalizedDueTime: null,
    normalizedReason,
  };
}

export function partitionBulkRescheduleTasks<T extends BulkRescheduleTaskLike>(
  tasks: T[],
  now: Date = new Date(),
): BulkReschedulePartition<T> {
  const eligible: T[] = [];
  const skippedTerminal: T[] = [];

  for (const task of tasks) {
    const rawStatus = (task.status ?? "").trim().toLowerCase();
    const computedStatus = calculateTaskStatus(task, now);
    if (
      task.is_deleted === true ||
      Boolean(task.deleted_at) ||
      Boolean(task.suspended_at) ||
      rawStatus === "suspended" ||
      isTerminalTaskStatus(task.status) ||
      isTerminalTaskStatus(computedStatus)
    ) {
      skippedTerminal.push(task);
    } else {
      eligible.push(task);
    }
  }

  return { eligible, skippedTerminal };
}

export interface BulkReschedulePlanItem {
  taskId: string;
  unchanged: boolean;
  oldDueDate: string | null;
  oldDueTime: string | null;
  newDueDate: string;
  newDueTime: string | null;
  nextRescheduleCount: number;
  updatePayload: Record<string, unknown>;
}

export function buildBulkReschedulePlanItem(
  task: BulkRescheduleTaskLike,
  input: {
    dueDate: string;
    timeMode: BulkRescheduleTimeMode;
    dueTime?: string | null;
    reason: string;
  },
  actorFullName: string,
  includeCustomReminderReset: boolean,
): BulkReschedulePlanItem {
  const oldDueDate = task.due_date ?? null;
  const oldDueTime = normalizeTimeHHmm(task.due_time);
  const newDueDate = input.dueDate.trim();
  const newDueTime = input.timeMode === "set"
    ? normalizeTimeHHmm(input.dueTime)
    : oldDueTime;

  const dateChanged = oldDueDate !== newDueDate;
  const timeChanged = input.timeMode === "set" && oldDueTime !== newDueTime;
  const unchanged = !dateChanged && !timeChanged;
  const nextRescheduleCount = (task.reschedule_count ?? 0) + 1;

  const updatePayload: Record<string, unknown> = {
    due_date: newDueDate,
    snoozed_until: null,
    reschedule_count: nextRescheduleCount,
    reschedule_reason: input.reason.trim(),
    updated_by: actorFullName.trim() || "System",
  };

  if (input.timeMode === "set") {
    updatePayload.due_time = newDueTime;
  }

  if (includeCustomReminderReset && task.custom_reminder_at) {
    updatePayload.custom_reminder_at = null;
  }

  if ((task.status ?? "").trim().toLowerCase() === "overdue") {
    updatePayload.status = "Pending";
  }

  return {
    taskId: task.id,
    unchanged,
    oldDueDate,
    oldDueTime,
    newDueDate,
    newDueTime,
    nextRescheduleCount,
    updatePayload,
  };
}
