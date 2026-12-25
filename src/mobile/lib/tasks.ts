/**
 * Task helpers for the mobile workspace.
 *
 * The orphan-safe filter below is a deliberate copy of the desktop rule in
 * `src/pages/Tasks.tsx` (lines 116-118). It keeps Customer and Professional
 * tasks visible (those always have `lead_id === null`) while excluding tasks
 * whose parent lead no longer resolves and soft-deleted tasks.
 *
 * Note: `src/components/tasks/EnhancedTaskTable.tsx` uses a *different* rule
 * that omits the `lead_id != null` guard, which wrongly files Customer and
 * Professional tasks under Recycle Bin. The desktop variant is out of scope
 * for Release 1; the mobile workspace follows the correct `Tasks.tsx` form.
 */

import type { CrmTask } from '@/mobile/types/crmTypes';
import { isSameLocalDay } from '@/mobile/lib/format';
import { isDesktopHandoffRole } from '@/mobile/lib/roleGating';
import { isEntityTypeMatch, normalizeEntityType } from '@/lib/entityType';
import { isCountableActiveTask, isLeadOwnedTask } from '@/lib/taskPartition';
export { isLostLeadRevisitTask } from '@/lib/taskPartition';
import { getStaffAliases, matchesStaffAssignment, type StaffIdentityRecord } from '@/lib/staffIdentity';

export type TaskUrgency = 'overdue' | 'due_today' | 'upcoming' | 'completed' | 'cancelled';

/**
 * Whose queue a task list shows.
 *
 * `mine` is the default everywhere: a field agent must only ever see the
 * tasks assigned to them, while a manager can widen the view to the whole
 * team.
 */
export type TaskScope = 'mine' | 'team';

/** Live task statuses that count as terminal. */
export const COMPLETED_TASK_STATUS = 'Completed';
export const CANCELLED_TASK_STATUS = 'Cancelled';

/**
 * The canonical orphan-safe task filter.
 *
 * Keeps a task when ALL of the following hold:
 *  - it is not soft deleted,
 *  - it is not an orphan (a non-null `lead_id` whose lead no longer resolves) —
 *    checked ONLY for Lead-owned tasks, so a Professional or Customer task
 *    that merely carries a historical `lead_id` never vanishes when that lead
 *    is deleted or masked by RLS,
 *  - its parent lead (Lead-owned tasks only) is not itself deleted,
 *  - its status is not `Cancelled`.
 *
 * Customer and Professional tasks always survive the lead gates; a task with
 * no related entity at all keeps the legacy orphan rule.
 */
export function isTaskActiveAndNotOrphan(task: CrmTask): boolean {
  if (!task) return false;
  const dueDate = task.due_at?.slice(0, 10) ?? null;
  const dueTime = task.due_at?.slice(11, 19) ?? null;

  return isCountableActiveTask({
    ...task,
    type: task.task_type,
    due_date: dueDate,
    due_time: dueTime,
  });
}

/**
 * Completed and suspended rows are excluded from active work but remain
 * visible in explicit history and entity-profile task lists.
 */
export function isTaskVisibleInHistory(task: CrmTask): boolean {
  if (!task || task.is_deleted || task.status === CANCELLED_TASK_STATUS) return false;
  if (task.status !== COMPLETED_TASK_STATUS && task.status !== 'Suspended') return false;

  if (isLeadOwnedTask(task)) {
    const mobileLead = task.lead as (typeof task.lead & { deleted_at?: string | null }) | null | undefined;
    if (
      task.lead_id != null
      && task.lead === null
      && task.status !== COMPLETED_TASK_STATUS
    ) return false;
    if (mobileLead && (mobileLead.status === 'deleted' || Boolean(mobileLead.deleted_at))) return false;
  }

  return true;
}

/** Applies {@link isTaskActiveAndNotOrphan} across a task list. */
export function filterActiveTasks(tasks: CrmTask[] | null | undefined): CrmTask[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.filter(isTaskActiveAndNotOrphan);
}

/**
 * The rule for the "Cancelled" view.
 *
 * {@link isTaskActiveAndNotOrphan} deliberately excludes cancelled tasks, so
 * the cancelled list has to be derived from the raw universe instead. A
 * cancelled task is shown unless it was explicitly soft deleted — the desktop
 * keeps these in its Recycle Bin tab (`src/pages/Tasks.tsx:118`).
 */
export function isTaskCancelledForBin(task: CrmTask): boolean {
  if (!task) return false;
  if (task.is_deleted) return false;
  return task.status === CANCELLED_TASK_STATUS;
}

/** Applies {@link isTaskCancelledForBin} across a task list. */
export function filterCancelledTasks(tasks: CrmTask[] | null | undefined): CrmTask[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.filter(isTaskCancelledForBin);
}

/** True when the task has been completed. */
export function isTaskCompleted(task: CrmTask): boolean {
  return task.status === COMPLETED_TASK_STATUS;
}

/** True when the task was cancelled. */
export function isTaskCancelled(task: CrmTask): boolean {
  return task.status === CANCELLED_TASK_STATUS;
}

/**
 * Classifies a task against a reference time. Overdue tasks sort first in
 * the mobile work list.
 */
export function getTaskUrgency(
  task: CrmTask,
  nowMs: number = Date.now(),
): TaskUrgency {
  if (isTaskCompleted(task)) return 'completed';
  if (isTaskCancelled(task)) return 'cancelled';
  const dueMs = task.due_at ? new Date(task.due_at).getTime() : NaN;
  if (!Number.isFinite(dueMs)) return 'upcoming';
  if (dueMs < nowMs) return 'overdue';
  return isSameLocalDay(new Date(dueMs), new Date(nowMs)) ? 'due_today' : 'upcoming';
}

/** Sort weight — overdue first, then due today, then upcoming. */
const URGENCY_WEIGHT: Record<TaskUrgency, number> = {
  overdue: 0,
  due_today: 1,
  upcoming: 2,
  cancelled: 3,
  completed: 4,
};

/**
 * Sorts tasks overdue-first, then by due time ascending. Ties fall back to the
 * creation time so the order is stable.
 *
 * An unparseable `due_at` must never throw and must never reorder the list —
 * such a task is treated as "no due date" and keeps its relative position
 * behind every dated task.
 */
export function sortTasksByUrgency(tasks: CrmTask[], nowMs: number = Date.now()): CrmTask[] {
  const dueTime = (task: CrmTask): number => {
    if (!task.due_at) return Number.MAX_SAFE_INTEGER;
    const parsed = new Date(task.due_at).getTime();
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  };

  return [...tasks].sort((a, b) => {
    const urgencyDelta = URGENCY_WEIGHT[getTaskUrgency(a, nowMs)] - URGENCY_WEIGHT[getTaskUrgency(b, nowMs)];
    if (urgencyDelta !== 0) return urgencyDelta;
    const dueA = dueTime(a);
    const dueB = dueTime(b);
    if (dueA !== dueB) return dueA - dueB;
    return (a.created_at ?? '').localeCompare(b.created_at ?? '');
  });
}

/**
 * Human label for a task type.
 *
 * Task types live in the Control Panel Title Case value space, so the raw
 * value is already human readable. The optional label map lets the caller pass
 * the live `getOptionLabel('tasks', 'type', value)` result.
 */
export function taskTypeLabel(value?: string | null, labelMap?: Record<string, string>): string {
  if (!value) return 'Task';
  if (labelMap && labelMap[value]) return labelMap[value];
  return value;
}

/**
 * Filters a task list down to the selected scope.
 *
 * - `mine` keeps only the tasks whose `assigned_to` is the signed-in staff
 *   member. The comparison trims both sides and ignores case, because the
 *   name is typed by hand in several places. When the signed-in name is
 *   missing the result is EMPTY — never "everything", a missing name must
 *   never widen the view.
 * - `team` returns every task.
 */
export function filterTasksByScope(
  tasks: CrmTask[],
  scope: TaskScope,
  currentUser?: StaffIdentityRecord | string | null,
  staffMembers: StaffIdentityRecord[] = [],
): CrmTask[] {
  if (!Array.isArray(tasks)) return [];
  if (scope === 'team') return tasks;

  const userAliases = getStaffAliases(currentUser, staffMembers);
  if (userAliases.length === 0) return [];

  return tasks.filter((task) =>
    !!task && matchesStaffAssignment(task.assigned_to, userAliases, staffMembers)
  );
}

/**
 * True when the role may switch between the "Mine" and "Team" queues.
 *
 * Only the roles that already reach the desktop workspace (`super_admin`,
 * `admin`, `manager`) may look at the whole team's queue. Every other role
 * stays on "Mine" and never sees the toggle.
 */
export function canUseTaskScopeToggle(role?: string | null): boolean {
  return isDesktopHandoffRole(role);
}

/**
 * Returns the entity a task belongs to, preferring the explicit lead link and
 * falling back to the `related_entity_*` columns.
 */
export function taskEntityKind(task: CrmTask): 'lead' | 'customer' | 'professional' | null {
  if (task.lead_id) return 'lead';
  if (task.customer_id) return 'customer';
  if (task.professional_id) return 'professional';
  const relatedEntityType = normalizeEntityType(task.related_entity_type);
  if (relatedEntityType === 'customer' || isEntityTypeMatch(task.related_entity_type, 'customer')) return 'customer';
  if (relatedEntityType === 'professional' || isEntityTypeMatch(task.related_entity_type, 'professional')) return 'professional';
  if (relatedEntityType === 'lead' || isEntityTypeMatch(task.related_entity_type, 'lead')) return 'lead';
  return null;
}
