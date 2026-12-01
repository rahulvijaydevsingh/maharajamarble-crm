import { isCancelledTaskStatus } from "@/lib/taskTerminal";

export type TaskStatus = "Pending" | "In Progress" | "Overdue" | "Completed" | "Cancelled";

export interface TaskStatusConfig {
  label: string;
  color: string;
  bgColor: string;
  icon: string;
}

export const TASK_STATUS_CONFIG: Record<TaskStatus, TaskStatusConfig> = {
  Pending: {
    label: "Pending",
    color: "#3B82F6",
    bgColor: "bg-blue-50 text-blue-600",
    icon: "⏳",
  },
  "In Progress": {
    label: "In Progress",
    color: "#F59E0B",
    bgColor: "bg-orange-50 text-orange-600",
    icon: "🔄",
  },
  Overdue: {
    label: "Overdue",
    color: "#EF4444",
    bgColor: "bg-red-50 text-red-600",
    icon: "⚠️",
  },
  Completed: {
    label: "Completed",
    color: "#10B981",
    bgColor: "bg-green-50 text-green-600",
    icon: "✅",
  },
  Cancelled: {
    label: "Cancelled",
    color: "#6B7280",
    bgColor: "bg-gray-100 text-gray-500",
    icon: "🚫",
  },
};

export interface TaskForStatusCalculation {
  due_date?: string | null;
  due_time?: string | null;
  completed_at?: string | null;
  status?: string | null;
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Asia/Kolkata is a fixed +05:30 offset with no daylight saving. */
const IST_OFFSET = "+05:30";

/**
 * Normalises a stored task status into a comparable token.
 *
 * `"In Progress"`, `"in_progress"` and `"in-progress"` all collapse to
 * `"in progress"` so legacy rows are treated like the canonical value.
 */
export function normalizeTaskStatusToken(status: string | null | undefined): string {
  return (status ?? "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

/** True for any spelling of the in-progress status (canonical or legacy). */
export function isInProgressTaskStatus(status: string | null | undefined): boolean {
  return normalizeTaskStatusToken(status) === "in progress";
}

/** True for any spelling of the completed status (canonical or legacy). */
export function isCompletedTaskStatusToken(status: string | null | undefined): boolean {
  return normalizeTaskStatusToken(status) === "completed";
}

/**
 * Parses a task deadline into an absolute epoch-millisecond value using an
 * explicit IST (+05:30) offset.
 *
 * The previous implementation combined `parseISO` with `setHours`, which
 * resolved the deadline in the *host* timezone. Any server or CI machine that
 * did not run in IST therefore produced a different deadline than the browser
 * that displayed the task, and a task could flip between Pending and Overdue
 * depending on where it was evaluated.
 *
 * - A task with an explicit `due_time` uses that wall-clock time in IST.
 * - A date-only task is due when the IST calendar day ends (23:59:59.999).
 * - Malformed values return `null` instead of producing `NaN`.
 */
export function parseIstDueDateTimeMs(
  dueDateRaw: string | null | undefined,
  dueTimeRaw?: string | null,
): number | null {
  const datePart = (dueDateRaw ?? "").trim().slice(0, 10);
  if (!DATE_ONLY_PATTERN.test(datePart)) return null;

  const rawTime = (dueTimeRaw ?? "").trim();
  if (rawTime) {
    const match = rawTime.match(TIME_PATTERN);
    if (match) {
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      const seconds = match[3] ? Number(match[3]) : 0;
      if (
        Number.isFinite(hours) && hours >= 0 && hours <= 23 &&
        Number.isFinite(minutes) && minutes >= 0 && minutes <= 59 &&
        Number.isFinite(seconds) && seconds >= 0 && seconds <= 59
      ) {
        const hh = String(hours).padStart(2, "0");
        const mm = String(minutes).padStart(2, "0");
        const ss = String(seconds).padStart(2, "0");
        const ms = Date.parse(`${datePart}T${hh}:${mm}:${ss}${IST_OFFSET}`);
        if (Number.isFinite(ms)) return ms;
      }
    }
  }

  // Date-only task: overdue only after the IST calendar day ends.
  const endMs = Date.parse(`${datePart}T23:59:59.999${IST_OFFSET}`);
  return Number.isFinite(endMs) ? endMs : null;
}

/**
 * Calculates the task status based on due date and completion status.
 *
 * This is the SINGLE SOURCE OF TRUTH for task status calculation.
 *
 * Rules:
 * 1. If the status is cancelled → Cancelled (takes precedence over everything).
 * 2. If completed_at is set → Completed.
 * 3. If the stored status is completed (any casing) → Completed.
 * 4. If the IST deadline has passed → Overdue.
 * 5. Otherwise the stored in-progress status is preserved → In Progress.
 * 6. Otherwise → Pending.
 *
 * @param now injected clock, so deadline comparisons are deterministic in tests.
 */
export function calculateTaskStatus(
  task: TaskForStatusCalculation,
  now: Date = new Date(),
): TaskStatus {
  // Cancellation takes precedence over completion metadata: cancelled tasks
  // stay terminal even if a stale completed_at value is present.
  if (isCancelledTaskStatus(task.status)) {
    return "Cancelled";
  }

  // If task is explicitly completed
  if (task.completed_at) {
    return "Completed";
  }

  // If the stored status is Completed (case-insensitive), return it
  if (isCompletedTaskStatusToken(task.status)) {
    return "Completed";
  }

  // Parse due date — a task without a due date can never be overdue.
  const dueMs = task.due_date
    ? parseIstDueDateTimeMs(task.due_date, task.due_time)
    : null;

  if (dueMs !== null && now.getTime() > dueMs) {
    return "Overdue";
  }

  // Not overdue yet: keep the stored in-progress status, otherwise pending.
  if (isInProgressTaskStatus(task.status)) {
    return "In Progress";
  }

  return "Pending";
}

/**
 * Get the status configuration for a given status
 */
export function getTaskStatusConfig(status: TaskStatus): TaskStatusConfig {
  return TASK_STATUS_CONFIG[status] || TASK_STATUS_CONFIG.Pending;
}

/**
 * Check if task was completed late (after the IST due date)
 */
export function wasCompletedLate(task: TaskForStatusCalculation): boolean {
  if (!task.completed_at || !task.due_date) {
    return false;
  }

  const completedAt = new Date(task.completed_at);
  if (Number.isNaN(completedAt.getTime())) {
    return false;
  }

  const dueMs = parseIstDueDateTimeMs(task.due_date, task.due_time);
  if (dueMs === null) {
    return false;
  }

  return completedAt.getTime() > dueMs;
}
