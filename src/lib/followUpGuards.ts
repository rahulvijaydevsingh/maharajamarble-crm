import { isEntityTypeMatch } from "@/lib/entityType";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { isTaskSoftDeleted } from "@/lib/taskPartition";

export type FutureFollowUpValidation =
  | { valid: true }
  | { valid: false; reason: "missing_date" | "invalid_date" | "missing_time" | "invalid_time" | "in_past"; message: string };

export type InvalidFutureFollowUpValidation = Exclude<FutureFollowUpValidation, { valid: true }>;

/** Explicit type guard so `.message` narrows even with strictNullChecks disabled. */
export function isInvalidFollowUpValidation(
  result: FutureFollowUpValidation,
): result is InvalidFutureFollowUpValidation {
  return result.valid === false;
}

const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TIME_PATTERN = /^([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?$/;
const IST_OFFSET = "+05:30";
const IST_TIME_ZONE = "Asia/Kolkata";
const DUE_DATE_PREFIX_PATTERN = /^([0-9]{4}-[0-9]{2}-[0-9]{2})/;
const IST_DATE_INPUT_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const IST_TIME_INPUT_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const SHORT_DUE_DATE_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function pickFormattedPart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((part) => part.type === type)?.value ?? "";
}

/** `YYYY-MM-DD` for the Asia/Kolkata calendar day of the given instant. */
export function toIstDateInputValue(date: Date | string): string {
  const value = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(value.getTime())) return "";
  const parts = IST_DATE_INPUT_FORMATTER.formatToParts(value);
  const year = pickFormattedPart(parts, "year");
  const month = pickFormattedPart(parts, "month");
  const day = pickFormattedPart(parts, "day");
  if (!year || !month || !day) return "";
  return `${year}-${month}-${day}`;
}

/** 24-hour `HH:MM` for the Asia/Kolkata wall clock of the given instant. */
export function toIstTimeInputValue(date: Date | string): string {
  const value = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(value.getTime())) return "";
  const parts = IST_TIME_INPUT_FORMATTER.formatToParts(value);
  const hour = pickFormattedPart(parts, "hour");
  const minute = pickFormattedPart(parts, "minute");
  if (!hour || !minute) return "";
  return `${hour}:${minute}`;
}

/** Short day label for a due date, or null when the input is missing or not a real calendar date. */
export function formatFollowUpDueDateShort(dueDate: string | null | undefined): string | null {
  const match = DUE_DATE_PREFIX_PATTERN.exec((dueDate ?? "").trim());
  if (!match) return null;
  const ymd = match[1];
  const calendarDate = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== ymd) return null;
  return SHORT_DUE_DATE_FORMATTER.format(calendarDate);
}

function invalid(
  reason: Exclude<FutureFollowUpValidation, { valid: true }>["reason"],
  message: string,
): FutureFollowUpValidation {
  return { valid: false, reason, message };
}

/** Validate a strictly future wall-clock time interpreted in Asia/Kolkata. */
export function validateFutureFollowUpDateTime(
  dueDate: string | null | undefined,
  dueTime: string | null | undefined,
  now: Date = new Date(),
): FutureFollowUpValidation {
  const date = (dueDate ?? "").trim();
  if (!date) return invalid("missing_date", "Choose a follow-up date.");
  if (!DATE_PATTERN.test(date)) return invalid("invalid_date", "Enter a valid follow-up date.");

  const calendarDate = new Date(date + "T00:00:00.000Z");
  if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date) {
    return invalid("invalid_date", "Enter a valid follow-up date.");
  }

  const time = (dueTime ?? "").trim();
  if (!time) return invalid("missing_time", "Choose a follow-up time.");
  const match = TIME_PATTERN.exec(time);
  if (!match) return invalid("invalid_time", "Enter a valid follow-up time.");

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] ?? "00");
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return invalid("invalid_time", "Enter a valid follow-up time.");
  }

  const scheduledMs = Date.parse(
    date + "T" + match[1] + ":" + match[2] + ":" + String(seconds).padStart(2, "0") + IST_OFFSET,
  );
  if (!Number.isFinite(scheduledMs)) return invalid("invalid_date", "Enter a valid follow-up date.");
  if (scheduledMs <= now.getTime()) {
    return invalid("in_past", "Follow-up date and time must be in the future (IST).");
  }
  return { valid: true };
}

export interface ExistingOpenTaskLike {
  id: string;
  status?: string | null;
  calculatedStatus?: string | null;
  is_deleted?: boolean | null;
  deleted_at?: string | null;
  completed_at?: string | null;
  lead_id?: string | null;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  title?: string | null;
}

/** Find non-terminal, non-deleted work already attached to an entity. */
export function findExistingOpenTasksForEntity<T extends ExistingOpenTaskLike>(
  tasks: readonly T[],
  entityType: "lead" | "customer" | "professional",
  entityId: string,
): T[] {
  const matching = tasks.filter((task) => {
    if (
      isTaskSoftDeleted(task) ||
      task.completed_at != null ||
      isTerminalTaskStatus(task.status) ||
      isTerminalTaskStatus(calculateTaskStatus(task))
    ) return false;

    const directlyRelated =
      isEntityTypeMatch(task.related_entity_type, entityType) &&
      task.related_entity_id === entityId;
    // A task linked through tasks.lead_id belongs to that lead even when its
    // related_entity_type points at a supplemental professional link. The
    // lead-only branch never widens customer or professional matching.
    const leadLineageMatch =
      entityType === "lead" &&
      task.lead_id === entityId;
    return directlyRelated || leadLineageMatch;
  });

  const compareNullable = (left: string | null | undefined, right: string | null | undefined) => {
    const a = left?.trim() || null;
    const b = right?.trim() || null;
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return a.localeCompare(b);
  };
  return matching.sort((left, right) =>
    compareNullable(left.due_date, right.due_date) ||
    compareNullable(left.due_time, right.due_time)
  );
}

export interface CallerTaskIdentity {
  userId?: string | null;
  profileId?: string | null;
  fullName?: string | null;
  email?: string | null;
}

export interface AssignedOpenTaskLike extends ExistingOpenTaskLike {
  assigned_to?: string | null;
  assigned_to_user_id?: string | null;
  assignee_id?: string | null;
}

/**
 * Open tasks attached to an entity that are assigned to the signed-in caller.
 * A colleague's task never enters the caller's call-outcome selector.
 */
export function findCallerOpenTasksForEntity<T extends AssignedOpenTaskLike>(
  tasks: readonly T[],
  entityType: "lead" | "customer" | "professional",
  entityId: string,
  caller: CallerTaskIdentity | null | undefined,
): T[] {
  const aliases = new Set(
    [caller?.userId, caller?.profileId, caller?.fullName, caller?.email]
      .map((value) => String(value ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  if (aliases.size === 0) return [];
  return findExistingOpenTasksForEntity(tasks, entityType, entityId).filter((task) => {
    const idCandidates = [task.assigned_to_user_id, task.assignee_id]
      .map((value) => String(value ?? "").trim().toLowerCase())
      .filter(Boolean);
    if (idCandidates.some((value) => aliases.has(value))) return true;
    const assigned = String(task.assigned_to ?? "").trim().toLowerCase();
    return assigned.length > 0 && aliases.has(assigned);
  });
}

/**
 * Initial selected task for the mobile call-outcome sheet.
 * A `sourceTaskId` from the originating task card auto-selects only when it
 * belongs to the caller's open tasks; otherwise the sheet defaults to
 * "Log call only" (`null`).
 */
export function resolveInitialCallOutcomeTaskId(params: {
  targetTaskId?: string | null;
  sourceTaskId?: string | null;
  callerOpenTasks: readonly { id: string }[];
}): string | null {
  if (params.targetTaskId) return params.targetTaskId;
  const sourceTaskId = String(params.sourceTaskId ?? "").trim();
  if (!sourceTaskId) return null;
  return params.callerOpenTasks.some((task) => task.id === sourceTaskId) ? sourceTaskId : null;
}
