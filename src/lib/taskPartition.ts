/**
 * Shared Desktop task-board partitioning rules.
 *
 * Recycle Bin takes precedence over Lost Lead Tasks, which takes precedence
 * over Active Tasks. Historical lead links on Professional and Customer tasks
 * do not change who owns those tasks.
 */
import { isEntityTypeMatch } from "@/lib/entityType";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";

export interface TaskOwnershipLike {
  lead_id?: string | null;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
}

/**
 * True only when the task is owned by a Lead (explicitly related_entity_type
 * = "lead", or a legacy task with no related_entity_type and a non-null lead_id).
 * Professional and Customer tasks may retain lead_id for historical lineage.
 */
export function isLeadOwnedTask(task: TaskOwnershipLike & { lead?: unknown | null }): boolean {
  if (task.related_entity_type && task.related_entity_type.trim() !== "") {
    return isEntityTypeMatch(task.related_entity_type, "lead");
  }
  return task.lead_id != null || task.lead != null;
}

/** Matches revisit task types regardless of hyphenation, spacing, or casing. */
export function isRevisitTaskType(type?: string | null): boolean {
  if (!type) return false;
  const normalized = type.trim().toLowerCase().replace(/[\s_-]+/g, "");
  return normalized === "revisitrequired" || normalized === "revisit";
}

export interface PartitionableTask extends TaskOwnershipLike {
  id?: string;
  deleted_at?: string | null;
  lead?: { status?: string | null; deleted_at?: string | null } | null;
  is_deleted?: boolean | null;
  status?: string | null;
  type?: string | null;
  completed_at?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  suspended_at?: string | null;
}

/** True for tasks removed through either the legacy boolean or timestamp marker. */
export function isTaskSoftDeleted(
  task: { is_deleted?: boolean | null; deleted_at?: string | null } | null | undefined,
): boolean {
  return Boolean(task && (task.is_deleted === true || Boolean(task.deleted_at)));
}

export interface DesktopTaskPartition<T extends PartitionableTask> {
  active: T[];
  lostLead: T[];
  recycleBin: T[];
}

/** A missing joined row is an orphan only when the task is Lead-owned. */
export function isOrphanLeadTask(task: PartitionableTask, now: Date = new Date()): boolean {
  if (isTerminalTaskStatus(calculateTaskStatus(task, now))) return false;
  return isLeadOwnedTask(task) && task.lead_id != null && task.lead == null;
}

/** Open Lead-owned revisit tasks on lost leads stay in Active Tasks. */
export function isLostLeadRevisitTask(
  task: PartitionableTask,
  now: Date = new Date(),
): boolean {
  return !task.is_deleted &&
    isLeadOwnedTask(task) &&
    isRevisitTaskType(task.type) &&
    !isSuspendedTask(task) &&
    !isTerminalTaskStatus(calculateTaskStatus(task, now)) &&
    ["lost", "pending_lost"].includes(String(task.lead?.status ?? "").trim().toLowerCase());
}

/** A suspended task is frozen: it is never an open revisit. */
function isSuspendedTask(task: { suspended_at?: string | null; status?: string | null }): boolean {
  return Boolean(task.suspended_at) ||
    (task.status ?? "").trim().toLowerCase() === "suspended";
}

/** Open revisit tasks are exempt from the Lost Lead bucket. */
function isOpenRevisitTask(task: PartitionableTask, now: Date): boolean {
  return isRevisitTaskType(task.type) &&
    !isSuspendedTask(task) &&
    !isTerminalTaskStatus(calculateTaskStatus(task, now));
}

/** Deleted/orphaned Lead tasks and cancelled tasks belong in Recycle Bin. */
export function isRecycleBinTask(task: PartitionableTask): boolean {
  return Boolean(task.is_deleted) ||
    isOrphanLeadTask(task) ||
    (isLeadOwnedTask(task) &&
      (Boolean(task.lead?.deleted_at) || task.lead?.status === "deleted")) ||
    task.status === "Cancelled";
}

/** Lost Lead Tasks contains only Lead-owned lost tasks that are not open revisits. */
export function isLostLeadTask(
  task: PartitionableTask,
  now: Date = new Date(),
): boolean {
  return !isRecycleBinTask(task) &&
    isLeadOwnedTask(task) &&
    (task.lead?.status === "lost" || task.lead?.status === "pending_lost") &&
    !isOpenRevisitTask(task, now);
}

/** Active is the remainder after Recycle Bin and Lost Lead Tasks. */
export function isActiveBoardTask(
  task: PartitionableTask,
  now: Date = new Date(),
): boolean {
  return !isRecycleBinTask(task) && !isLostLeadTask(task, now);
}

/** Partition all rows into exactly one of the three Desktop board buckets. */
export function partitionDesktopTasks<T extends PartitionableTask>(
  tasks: readonly T[],
  now: Date = new Date(),
): DesktopTaskPartition<T> {
  const partition: DesktopTaskPartition<T> = { active: [], lostLead: [], recycleBin: [] };
  for (const task of tasks) {
    if (isRecycleBinTask(task)) partition.recycleBin.push(task);
    else if (isLostLeadTask(task, now)) partition.lostLead.push(task);
    else partition.active.push(task);
  }
  return partition;
}

/**
 * Minimal task shape the shared active-task counter needs. It is deliberately
 * structural so a raw Supabase row can be passed straight in.
 */
export interface CountableTaskLike extends TaskOwnershipLike {
  status?: string | null;
  type?: string | null;
  completed_at?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  is_deleted?: boolean | null;
  suspended_at?: string | null;
  lead?: { status?: string | null; deleted_at?: string | null } | null;
}

/**
 * Shared active-task predicate for the Sidebar badge and Dashboard KPIs.
 *
 * Lead loss removes Lead-owned tasks from active counts, except open revisit
 * tasks. Professional and Customer tasks retain their own active counts even
 * when lead_id points to a lost/deleted historical lead.
 */
export function isCountableActiveTask(
  task: CountableTaskLike,
  now: Date = new Date(),
): boolean {
  if (!task || task.is_deleted === true) return false;

  // Raw terminal statuses are always excluded, before the computed status can mask them.
  if (isTerminalTaskStatus(task.status)) return false;

  // A Lead-owned task with a missing joined lead row is an orphan, never active work.
  if (isLeadOwnedTask(task) && task.lead_id != null && task.lead === null) return false;

  const computedStatus = calculateTaskStatus(task, now);
  if (isTerminalTaskStatus(computedStatus)) return false;

  if (!isLeadOwnedTask(task)) return true;

  const leadStatus = (task.lead?.status ?? "").trim().toLowerCase();
  if (task.lead?.deleted_at || leadStatus === "deleted") return false;

  const isOpenRevisit = isRevisitTaskType(task.type) &&
    !isSuspendedTask(task) &&
    !isTerminalTaskStatus(computedStatus);
  if ((leadStatus === "lost" || leadStatus === "pending_lost") && !isOpenRevisit) {
    return false;
  }

  return true;
}
