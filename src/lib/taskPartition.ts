/**
 * Shared Desktop task-board partitioning rules.
 *
 * Recycle Bin takes precedence over Lost Lead Tasks, which takes precedence
 * over Active Tasks. A missing joined lead is an orphan only when lead_id is
 * non-null, so Customer and Professional tasks remain in Active Tasks.
 */
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";

export interface PartitionableTask {
  id?: string;
  lead_id?: string | null;
  lead?: { status?: string | null } | null;
  is_deleted?: boolean | null;
  status?: string | null;
}

export interface DesktopTaskPartition<T extends PartitionableTask> {
  active: T[];
  lostLead: T[];
  recycleBin: T[];
}

/** True only when an intended lead relationship cannot be resolved. */
export function isOrphanLeadTask(task: PartitionableTask): boolean {
  return task.lead_id != null && task.lead == null;
}

/** Tasks explicitly deleted, orphaned, attached to deleted leads, or cancelled. */
export function isRecycleBinTask(task: PartitionableTask): boolean {
  return Boolean(task.is_deleted) ||
    isOrphanLeadTask(task) ||
    task.lead?.status === "deleted" ||
    task.status === "Cancelled";
}

/** Lost tasks cannot also be in Recycle Bin. */
export function isLostLeadTask(task: PartitionableTask): boolean {
  return !isRecycleBinTask(task) &&
    (task.lead?.status === "lost" || task.lead?.status === "pending_lost");
}

/** Active is the remainder after Recycle Bin and Lost Lead Tasks. */
export function isActiveBoardTask(task: PartitionableTask): boolean {
  return !isRecycleBinTask(task) && !isLostLeadTask(task);
}

/** Partition all rows into exactly one of the three Desktop board buckets. */
export function partitionDesktopTasks<T extends PartitionableTask>(
  tasks: readonly T[],
): DesktopTaskPartition<T> {
  const partition: DesktopTaskPartition<T> = { active: [], lostLead: [], recycleBin: [] };
  for (const task of tasks) {
    if (isRecycleBinTask(task)) partition.recycleBin.push(task);
    else if (isLostLeadTask(task)) partition.lostLead.push(task);
    else partition.active.push(task);
  }
  return partition;
}

/**
 * Minimal task shape the shared "active task" counter needs.
 *
 * It is deliberately structural so a raw Supabase row (with a joined
 * `lead:leads(...)` object) can be passed straight in.
 */
export interface CountableTaskLike {
  status?: string | null;
  completed_at?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  is_deleted?: boolean | null;
  lead?: { status?: string | null; deleted_at?: string | null } | null;
}

/** Lead states that must never keep a task in an "active work" count. */
const EXCLUDED_LEAD_STATUSES = new Set(["lost", "pending_lost", "deleted"]);

/**
 * Shared active-task predicate for the Sidebar badge and the Dashboard KPIs.
 *
 * - Excludes soft-deleted tasks and terminal calculated statuses
 *   (Completed/Cancelled, including a stale `completed_at`).
 * - Excludes tasks whose visible joined lead is lost, pending_lost or
 *   soft-deleted.
 * - Intentionally RETAINS rows where `task.lead == null`: Customer and
 *   Professional tasks have no lead at all, and for non-admins the RLS policy
 *   masks the joined lead row even though the task is real and actionable.
 */
export function isCountableActiveTask(
  task: CountableTaskLike,
  now: Date = new Date(),
): boolean {
  if (!task) return false;
  if (task.is_deleted === true) return false;

  const computed = calculateTaskStatus(task, now);
  if (isTerminalTaskStatus(computed)) return false;

  const leadStatus = (task.lead?.status ?? "").trim().toLowerCase();
  if (leadStatus && EXCLUDED_LEAD_STATUSES.has(leadStatus)) return false;
  if (task.lead?.deleted_at) return false;

  return true;
}
