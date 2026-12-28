import { isEntityTypeMatch } from "@/lib/entityType";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { isTaskSoftDeleted } from "@/lib/taskPartition";

export type FutureFollowUpValidation =
  | { valid: true }
  | { valid: false; reason: "missing_date" | "invalid_date" | "missing_time" | "invalid_time" | "in_past"; message: string };

const DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TIME_PATTERN = /^([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?$/;
const IST_OFFSET = "+05:30";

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
    const leadLineageMatch =
      entityType === "lead" &&
      (!task.related_entity_type || isEntityTypeMatch(task.related_entity_type, "lead")) &&
      task.lead_id === entityId;
    return directlyRelated || leadLineageMatch;
  });

  const compareNullable = (left: string | null | undefined, right: string | null | undefined) => {
    if (left == null && right == null) return 0;
    if (left == null) return 1;
    if (right == null) return -1;
    return left.localeCompare(right);
  };
  return matching.sort((left, right) =>
    compareNullable(left.due_date, right.due_date) ||
    compareNullable(left.due_time, right.due_time)
  );
}
