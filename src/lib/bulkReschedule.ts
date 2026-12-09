import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { resolveSafeStaffName } from "@/lib/staffAttribution";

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
  const actor = resolveSafeStaffName(null, actorFullName);
  if (!actor || ["system", "staff"].includes(actor.toLowerCase())) {
    throw new Error("A valid staff profile full name is required to reschedule tasks.");
  }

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
    updated_by: actor,
  };

  if (input.timeMode === "set") {
    updatePayload.due_time = newDueTime;
  }

  // A changed schedule must not retain an absolute custom reminder timestamp.
  // The caller opts into clearing it for reschedules; an existing absolute
  // reminder is also cleared even when a caller does not set that option.
  if (includeCustomReminderReset || task.custom_reminder_at) {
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

/* -------------------------------------------------------------------------- */
/* Bounded-concurrency batch runner with commit-vs-audit accounting            */
/* -------------------------------------------------------------------------- */

/**
 * Upper bound for how many task rows a bulk reschedule may write to at the
 * same time. Production `public.tasks` carries duplicate automation triggers
 * (automation_trigger + automation_trigger_tasks) plus the reminder/follow-up
 * sync triggers, so unbounded Promise.all storms across a large selection can
 * pile duplicate trigger work onto Postgres. Five is the shipped ceiling.
 */
export const BULK_RESCHEDULE_CHUNK_SIZE = 5;

/** One planned row update: the task plus its {@link BulkReschedulePlanItem}. */
export interface BulkRescheduleBatchEntry<TTask> {
  task: TTask;
  plan: BulkReschedulePlanItem;
}

/** Accounting result for a bulk reschedule batch. */
export interface BulkRescheduleBatchResult {
  /** Rows whose `tasks.update` committed successfully. */
  updatedCount: number;
  /** Rows whose commit failed (or returned no row), plus missing-from-cache rows counted by the caller. */
  failedCount: number;
  /** Committed rows whose audit-log writes failed afterwards — a warning, never a failure. */
  auditWarningCount: number;
  /** IDs of the rows that failed to commit. */
  failedTaskIds: string[];
}

export interface BulkRescheduleBatchHooks<TTask> {
  /**
   * Commits the reschedule for one task. Must throw (or resolve to
   * null/undefined) when the `tasks.update` failed or returned no row — the
   * task is then recorded as failed and ALL post-commit work is skipped.
   */
  commitTask: (entry: BulkRescheduleBatchEntry<TTask>) => Promise<unknown>;
  /**
   * Runs every post-commit side effect (kit-touch sync, audit log inserts,
   * staff activity log, lead advance). Must throw only when one of the audit
   * log writes fails — that outcome is counted as a warning because the
   * reschedule itself is already committed and must NEVER be misreported as
   * failed. Any other post-commit failure has to be swallowed inside.
   */
  runPostCommitWrites: (
    entry: BulkRescheduleBatchEntry<TTask>,
    committedRow: unknown,
  ) => Promise<void>;
  /** Optional observer for audit-log write failures (used for console.warn). */
  onAuditWarning?: (taskId: string, error: unknown) => void;
}

/**
 * Runs a bulk reschedule in sequential chunks of at most
 * {@link BULK_RESCHEDULE_CHUNK_SIZE} concurrent commits.
 *
 * Accounting rules (unit-tested in bulkReschedule.test.ts):
 *  - `tasks.update` fails / returns no row  -> failedCount + failedTaskIds, no post-commit work;
 *  - `tasks.update` commits                 -> updatedCount increments immediately, before audit work;
 *  - audit log insert fails afterwards      -> auditWarningCount only (non-fatal).
 */
export async function runBulkRescheduleBatch<TTask extends { id: string }>(
  entries: readonly BulkRescheduleBatchEntry<TTask>[],
  hooks: BulkRescheduleBatchHooks<TTask>,
  chunkSize: number = BULK_RESCHEDULE_CHUNK_SIZE,
): Promise<BulkRescheduleBatchResult> {
  const size = Math.max(1, Math.min(Math.floor(chunkSize), BULK_RESCHEDULE_CHUNK_SIZE));
  const result: BulkRescheduleBatchResult = {
    updatedCount: 0,
    failedCount: 0,
    auditWarningCount: 0,
    failedTaskIds: [],
  };

  for (let start = 0; start < entries.length; start += size) {
    const chunk = entries.slice(start, start + size);
    await Promise.all(chunk.map(async (entry) => {
      let committedRow: unknown;
      try {
        committedRow = await hooks.commitTask(entry);
      } catch (_commitError) {
        result.failedCount += 1;
        result.failedTaskIds.push(entry.task.id);
        return;
      }
      if (committedRow == null) {
        // "Updated zero rows" is a failure, not a success.
        result.failedCount += 1;
        result.failedTaskIds.push(entry.task.id);
        return;
      }

      // The DB reschedule is committed — account for it before any audit work.
      result.updatedCount += 1;

      try {
        await hooks.runPostCommitWrites(entry, committedRow);
      } catch (auditError) {
        // Audit-only failure: the reschedule is committed; never report the
        // task itself as failed.
        result.auditWarningCount += 1;
        hooks.onAuditWarning?.(entry.task.id, auditError);
      }
    }));
  }

  return result;
}
