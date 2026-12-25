/**
 * Task write actions for the mobile workspace.
 *
 * The desktop completion contract (`src/components/tasks/TaskCompletionDialog.tsx`)
 * is a three step sequence:
 *
 *  1. `updateTask(task.id, { status: 'Completed' })` — this is the write that
 *     sets `completed_at`,
 *  2. the CALLER then creates the next occurrence of a recurring task with
 *     `createNextRecurringInstance(task.id)` — `updateTask` never does this by
 *     itself,
 *  3. the Postgres task trigger dismisses every open linked reminder in the same
 *     task-row transaction, so the bell does not fire for a closed task.
 *
 * These helpers implement that contract exactly once, so every mobile surface
 * (Today, Work, task sheet, call sheet, entity profile) behaves the same way.
 * The legacy helpers below remain available to existing callers and tests.
 * Lifecycle state changes on active task surfaces now use the shared RPC;
 * buildMobileTaskLifecycleInput keeps their source attribution consistent.
 * Every dependency remains injected, keeping this module free of React,
 * runtime Supabase imports and the DOM.
 */

import type { TaskInsert } from '@/hooks/useTasks';
import type { TaskLifecycleInput } from '@/lib/taskLifecycleService';
import { isTerminalTaskStatus } from '@/lib/taskTerminal';
import { isLeadConverted, type LeadConversionState } from '@/lib/leadConversionEligibility';

export type MobileTaskLifecycleInput = Omit<TaskLifecycleInput, 'clientMutationId' | 'source'>;

/** Adds the Mobile provenance required by the shared server lifecycle RPC. */
export function buildMobileTaskLifecycleInput(
  input: MobileTaskLifecycleInput,
): Omit<TaskLifecycleInput, 'clientMutationId'> & { source: 'mobile' } {
  return {
    ...input,
    source: 'mobile',
  };
}

const completionInFlightTaskIds = new Set<string>();

function isUniqueConstraintConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return 'code' in error && (error as { code?: unknown }).code === '23505';
}

/** Status written by {@link completeTaskWithRecurrence}. */
export const TASK_STATUS_COMPLETED = 'Completed';

/** Status written by {@link cancelTaskWithCleanup}. */
export const TASK_STATUS_CANCELLED = 'Cancelled';

/** The task fields the actions depend on. */
export interface TaskActionTarget {
  id: string;
  is_recurring?: boolean | null;
  status?: string | null;
}

/** The update payload accepted by `useTasks().updateTask`. */
export type TaskActionUpdate = Partial<TaskInsert> & {
  completed_at?: string | null;
  snoozed_until?: string | null;
};

/**
 * Everything the actions need from the outside world.
 *
 * All of it is injectable so the unit tests can drive the helpers with fakes.
 */
export interface TaskActionDeps {
  /** `useTasks().updateTask` — performs the status write. */
  updateTask: (taskId: string, updates: TaskActionUpdate) => Promise<unknown>;
  /**
   * `useTasks().createNextRecurringInstance` — creates the next occurrence of
   * a recurring task. Optional: it is only called for a recurring task, and a
   * missing implementation simply means no next occurrence is created.
   */
  createNextRecurringInstance?: (taskId: string) => Promise<unknown>;
  /** Surfaces a human readable failure (a toast, an inline error…). */
  onError?: (message: string) => void;
}

/** The outcome of a task action. */
export interface TaskActionResult {
  /** True when the whole action succeeded. */
  ok: boolean;
  /** The failure message when `ok` is false. */
  error?: string;
  /** True when a next recurring occurrence was created. */
  createdNextInstance?: boolean;
}

/** A readable message for an unknown thrown value. */
function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

/**
 * Completes a task the way the desktop does.
 *
 * The status is written first, then a recurring task rolls forward into its
 * next occurrence. The Postgres task trigger owns linked reminder dismissal
 * in the same transaction as the status write. Any failure is caught and
 * reported through `deps.onError` as `ok: false`.
 */
export async function completeTaskWithRecurrence(
  task: TaskActionTarget,
  deps: TaskActionDeps,
): Promise<TaskActionResult> {
  if (!task || !task.id) {
    const message = 'The task could not be completed because it has no id.';
    deps.onError?.(message);
    return { ok: false, error: message, createdNextInstance: false };
  }

  // A repeated tap or a task that has already reached a terminal status must
  // never create another occurrence.
  if (isTerminalTaskStatus(task.status) || completionInFlightTaskIds.has(task.id)) {
    return { ok: true, createdNextInstance: false };
  }

  completionInFlightTaskIds.add(task.id);
  try {
    try {
      await deps.updateTask(task.id, { status: TASK_STATUS_COMPLETED });
    } catch (error) {
      const message = describeError(
        error,
        'The task could not be completed. Please try again in a moment.',
      );
      deps.onError?.(message);
      return { ok: false, error: message, createdNextInstance: false };
    }

    let createdNextInstance = false;
    if (task.is_recurring && deps.createNextRecurringInstance) {
      try {
        const created = await deps.createNextRecurringInstance(task.id);
        // Null is the explicit duplicate/index-conflict no-op; undefined is
        // tolerated for older integrations whose callbacks return void.
        createdNextInstance = created !== null && created !== false;
      } catch (error) {
        // The partial unique index is the cross-tab/database idempotency gate.
        // A duplicate child is an already-satisfied no-op, not a user error.
        if (isUniqueConstraintConflict(error)) {
          return { ok: true, createdNextInstance: false };
        }
        const message = describeError(
          error,
          'The task was completed, but the next recurring occurrence could not be created.',
        );
        deps.onError?.(message);
        return {
          ok: false,
          error: message,
          createdNextInstance: false,
        };
      }
    }

    return { ok: true, createdNextInstance };
  } finally {
    completionInFlightTaskIds.delete(task.id);
  }
}

/**
 * Cancels a task. A cancelled task never rolls forward — no next occurrence
 * is created — and the Postgres task trigger dismisses linked reminders in
 * the same transaction as the status update.
 */
export async function cancelTaskWithCleanup(
  task: TaskActionTarget,
  deps: TaskActionDeps,
): Promise<TaskActionResult> {
  if (!task || !task.id) {
    const message = 'The task could not be cancelled because it has no id.';
    deps.onError?.(message);
    return { ok: false, error: message, createdNextInstance: false };
  }

  try {
    await deps.updateTask(task.id, { status: TASK_STATUS_CANCELLED });
  } catch (error) {
    const message = describeError(
      error,
      'The task could not be cancelled. Please try again in a moment.',
    );
    deps.onError?.(message);
    return { ok: false, error: message, createdNextInstance: false };
  }

  return { ok: true, createdNextInstance: false };
}


/** Lifecycle actions available as the next step of completing a lead task. */
export function getLeadCompletionLifecycleOptions(
  lead: (LeadConversionState & { status?: string | null }) | null | undefined,
  canConvertPermission: boolean,
): { canConvertToCustomer: boolean; canMarkLost: boolean } {
  if (!lead || lead.status === 'deleted') {
    return { canConvertToCustomer: false, canMarkLost: false };
  }
  const converted = isLeadConverted(lead);
  return {
    canConvertToCustomer: canConvertPermission && !converted,
    canMarkLost: !converted && lead.status !== 'lost' && lead.status !== 'pending_lost',
  };
}

/**
 * Mobile completion policy helpers. Kept in this existing pure task-actions
 * module so both screens and unit tests share the same guard/validation rules.
 */
export interface LeadCompletionTaskLike {
  id: string;
  status?: string | null;
  is_recurring?: boolean | null;
  is_deleted?: boolean | null;
  lead_id?: string | null;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
}

/** True only for the lead's sole active, non-recurring task. */
export function isLeadOnlyOpenNonRecurringTask(
  currentTask: LeadCompletionTaskLike,
  allTasks: readonly LeadCompletionTaskLike[],
  linkedLeadId: string | null | undefined,
): boolean {
  if (!linkedLeadId || currentTask.is_recurring) return false;

  const hasAnotherOpenTask = allTasks.some((candidate) => {
    if (candidate.id === currentTask.id || candidate.is_deleted) return false;
    if (candidate.status === TASK_STATUS_COMPLETED || candidate.status === TASK_STATUS_CANCELLED) {
      return false;
    }

    return (
      candidate.lead_id === linkedLeadId ||
      (candidate.related_entity_type === 'lead' && candidate.related_entity_id === linkedLeadId)
    );
  });

  return !hasAnotherOpenTask;
}

/** A reschedule is valid only when both its reason and date are non-blank. */
export function hasValidTaskReschedule(reason: string, dueDate: string): boolean {
  return reason.trim().length > 0 && dueDate.trim().length > 0;
}

/** Default title follows the selected task type and person name. */
export function getDefaultFollowUpTaskTitle(taskType: string, personName: string): string {
  return `${taskType.trim()}: ${personName.trim()}`;
}

/** Reuse an inserted follow-up task id if a later completion step must retry. */
export async function createFollowUpTaskOnce<T extends { id: string }>(
  taskIdRef: { current: string | null },
  createTask: () => Promise<T>,
): Promise<string> {
  if (taskIdRef.current) return taskIdRef.current;
  const created = await createTask();
  taskIdRef.current = created.id;
  return created.id;
}

export interface FollowUpTaskDraft {
  title: string;
  type: string;
  assignedTo: string;
  createdBy: string;
  dueDate: string;
  dueTime: string;
  reminder: boolean;
  entityType: string;
  entityId: string;
}

/** Build a follow-up insert without losing attribution or entity linkage. */
export function buildFollowUpTaskPayload(draft: FollowUpTaskDraft) {
  return {
    title: draft.title.trim(),
    type: draft.type,
    status: 'Pending' as const,
    assigned_to: draft.assignedTo,
    created_by: draft.createdBy,
    due_date: draft.dueDate,
    due_time: draft.dueTime,
    reminder: draft.reminder,
    lead_id: draft.entityType === 'lead' ? draft.entityId : null,
    related_entity_type: draft.entityType,
    related_entity_id: draft.entityId,
    is_recurring: false as const,
  };
}
