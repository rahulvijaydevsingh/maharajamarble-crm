/**
 * Pure Kanban grouping and drop-guard helpers.
 *
 * This module has no React dependency on purpose: the grouping rules are the
 * part of the Kanban board that silently dropped records, and they must be
 * unit-testable without a renderer.
 *
 * Two invariants drive the design:
 *
 * 1. **Zero drops.** `buildKanbanGroups` guarantees that every input record
 *    ends up in exactly one group, so `sum(groups.values()) === items.length`
 *    always holds. The previous implementation used a plain object and a
 *    `hasOwnProperty` guard, which silently discarded every record whose
 *    value did not match a pre-computed column.
 *
 * 2. **No prototype-key hazards.** Groups are stored in a `Map`, so a record
 *    whose value is `"__proto__"`, `"constructor"` or `"toString"` is placed
 *    like any other record instead of corrupting the group index.
 */
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isManualLeadStatusSelectable } from "@/lib/leadStatusOptions";
import {
  isEmailLike,
  isUuidLike,
  resolveToFullName,
  type StaffIdentityRecord,
} from "@/lib/staffIdentity";

export interface KanbanColumnOption {
  value: string;
  label: string;
}

export interface BuildKanbanGroupsOptions<T> {
  /** The records to group. */
  items: readonly T[];
  /** Columns that must always exist (typically the Control Panel options). */
  baseColumns: readonly KanbanColumnOption[];
  /** Reads the grouping field from a record. */
  getRawValue: (item: T) => string | null | undefined;
  /** Display label for an observed value that has no Control Panel option. */
  getFallbackLabel?: (value: string) => string;
  /** Overrides the default "trim + lowercase" normalisation. */
  normalizeValue?: (value: string) => string;
  /** Label of the bucket that collects records without a value. */
  unspecifiedLabel?: string;
}

export interface KanbanGroups<T> {
  /** Final column list: base columns, then observed values, then unspecified. */
  columns: KanbanColumnOption[];
  /** Records per column value. Always a `Map`, never a plain object. */
  groups: Map<string, T[]>;
}

export const DEFAULT_UNSPECIFIED_LABEL = "Unspecified";

/** Default normalisation: trim, then compare case-insensitively. */
export function normalizeKanbanValue(value: string): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Groups records into Kanban columns without ever dropping a record.
 *
 * - Base columns are de-duplicated by their **normalised value only**. A base
 *   column is never rejected because its *label* collides with another
 *   option's label — that silently removed legitimate columns before.
 * - Labels are kept in a separate map and are only used to place a record
 *   whose raw field contains a Control Panel *display label* (for example a
 *   lead stored as `"Field Visit"` while the Control Panel stores
 *   `"field_visit"`).
 * - Every distinct observed value that is not already covered becomes its own
 *   column, so out-of-set values such as `"Urgent"`, `"0"`, `"7"`,
 *   `"in-progress"` or `"Not Started"` remain visible.
 * - A `{ value: "", label: unspecifiedLabel }` column is appended whenever any
 *   record has a null, undefined or blank value.
 */
export function buildKanbanGroups<T>(
  options: BuildKanbanGroupsOptions<T>,
): KanbanGroups<T> {
  const {
    items,
    baseColumns,
    getRawValue,
    getFallbackLabel,
    normalizeValue,
    unspecifiedLabel,
  } = options;

  const normalize = normalizeValue ?? normalizeKanbanValue;
  const fallbackLabel = getFallbackLabel ?? ((value: string) => value);
  const blankLabel = unspecifiedLabel ?? DEFAULT_UNSPECIFIED_LABEL;

  const columns: KanbanColumnOption[] = [];
  /** normalised column value -> canonical column value */
  const columnByValue = new Map<string, string>();
  /** normalised display label -> canonical column value */
  const labelToValue = new Map<string, string>();

  const registerColumn = (rawValue: string, rawLabel: string): string => {
    const canonicalValue = (rawValue ?? "").trim();
    const canonicalLabel = (rawLabel ?? "").trim() || canonicalValue;
    const normalizedValue = normalize(canonicalValue);
    const normalizedLabel = normalize(canonicalLabel);

    const existing = columnByValue.get(normalizedValue);
    if (existing !== undefined) {
      // The column already exists — keep the extra label as an alias so a
      // record stored under that label still reconciles to the same column.
      if (normalizedLabel && !labelToValue.has(normalizedLabel)) {
        labelToValue.set(normalizedLabel, existing);
      }
      return existing;
    }

    columns.push({ value: canonicalValue, label: canonicalLabel });
    columnByValue.set(normalizedValue, canonicalValue);
    if (normalizedLabel && !labelToValue.has(normalizedLabel)) {
      labelToValue.set(normalizedLabel, canonicalValue);
    }
    return canonicalValue;
  };

  // 1. Base columns — de-duplicated by normalised value only.
  let hasUnspecifiedBase = false;
  for (const column of baseColumns ?? []) {
    const value = (column?.value ?? "").trim();
    if (!value) {
      hasUnspecifiedBase = true;
      continue;
    }
    registerColumn(value, (column?.label ?? "").trim() || value);
  }

  // 2. Observed values — every distinct value that is not already covered.
  const observedValues: string[] = [];
  let hasBlankValue = false;
  for (const item of items) {
    const trimmed = (getRawValue(item) ?? "").trim();
    if (!trimmed) {
      hasBlankValue = true;
      continue;
    }
    observedValues.push(trimmed);
  }

  for (const trimmed of observedValues) {
    const normalized = normalize(trimmed);
    if (columnByValue.has(normalized)) continue;
    if (labelToValue.has(normalized)) continue;
    registerColumn(trimmed, fallbackLabel(trimmed));
  }

  // 3. The unspecified bucket — a display-only column that is never written.
  if (hasBlankValue || hasUnspecifiedBase) {
    columns.push({ value: "", label: blankLabel });
  }

  // 4. Placement — every record lands in exactly one group.
  const groups = new Map<string, T[]>();
  for (const column of columns) {
    groups.set(column.value, []);
  }

  const resolveColumnValue = (item: T): string => {
    const trimmed = (getRawValue(item) ?? "").trim();
    if (!trimmed) return "";

    const normalized = normalize(trimmed);
    const byValue = columnByValue.get(normalized);
    if (byValue !== undefined) return byValue;

    const byLabel = labelToValue.get(normalized);
    if (byLabel !== undefined) return byLabel;

    // Safety net: discovery above registered every observed value, so this
    // branch is unreachable in practice. Registering here guarantees that no
    // record can ever be dropped.
    return registerColumn(trimmed, fallbackLabel(trimmed));
  };

  for (const item of items) {
    const columnValue = resolveColumnValue(item);
    let bucket = groups.get(columnValue);
    if (!bucket) {
      bucket = [];
      groups.set(columnValue, bucket);
    }
    bucket.push(item);
  }

  return { columns, groups };
}

/** Total number of records placed across every group. */
export function countKanbanGroupRecords<T>(groups: Map<string, T[]>): number {
  let total = 0;
  for (const bucket of groups.values()) {
    total += bucket.length;
  }
  return total;
}

/* -------------------------------------------------------------------------- */
/* Drop guards                                                                 */
/* -------------------------------------------------------------------------- */

export interface KanbanLeadLike {
  status?: string | null;
  priority?: number | string | null;
  assigned_to?: string | null;
  source?: string | null;
  construction_stage?: string | null;
}

export interface LeadKanbanDropUpdates {
  status?: string;
  priority?: number;
  assigned_to?: string;
  source?: string;
  construction_stage?: string;
}

export interface KanbanTaskLike {
  status?: string | null;
  completed_at?: string | null;
  priority?: string | null;
  assigned_to?: string | null;
  type?: string | null;
  due_date?: string | null;
  due_time?: string | null;
}

export interface TaskKanbanDropUpdates {
  status?: string;
  completed_at?: string | null;
  priority?: string;
  assigned_to?: string;
  type?: string;
}

/**
 * Returned instead of an update when the drop needs an explicit confirmation
 * from the user (cancelling a task is destructive and must never happen on a
 * single stray drag).
 */
export interface TaskKanbanCancelConfirmation {
  kind: "confirm_cancel";
}

export type TaskKanbanDropResult =
  | TaskKanbanDropUpdates
  | TaskKanbanCancelConfirmation
  | null;

/**
 * Resolves the drop updates for a lead card, or `null` when the drop must be
 * ignored.
 *
 * Guarded against:
 * - the "Unspecified" bucket (never write an empty status/source),
 * - a non-numeric priority,
 * - an assignee that cannot be resolved to a staff full name (INVARIANT-04:
 *   never write an email or a UUID into `assigned_to`),
 * - a drop that would not change anything.
 */
export function getLeadKanbanDropUpdates(
  lead: KanbanLeadLike,
  groupBy: string,
  targetColumn: string,
  staffMembers: StaffIdentityRecord[] = [],
): LeadKanbanDropUpdates | null {
  const target = (targetColumn ?? "").trim();
  if (!target) return null;

  switch (groupBy) {
    case "status": {
      // Won is owned by Convert to Customer; a manual Kanban drag must never
      // create an orphan won lead with no linked customer.
      if (!isManualLeadStatusSelectable(target, lead?.status)) return null;
      if (normalizeKanbanValue(lead?.status ?? "") === normalizeKanbanValue(target)) {
        return null;
      }
      return { status: target };
    }

    case "priority": {
      const parsed = Number.parseInt(target, 10);
      if (!Number.isFinite(parsed)) return null;
      const current = lead?.priority;
      const currentParsed =
        typeof current === "number"
          ? current
          : Number.parseInt(String(current ?? "").trim(), 10);
      if (Number.isFinite(currentParsed) && currentParsed === parsed) return null;
      return { priority: parsed };
    }

    case "assigned_to": {
      const resolved = resolveToFullName(target, staffMembers, "");
      if (!resolved || isEmailLike(resolved) || isUuidLike(resolved)) return null;
      if (normalizeKanbanValue(lead?.assigned_to ?? "") === normalizeKanbanValue(resolved)) {
        return null;
      }
      return { assigned_to: resolved };
    }

    case "source": {
      if (normalizeKanbanValue(lead?.source ?? "") === normalizeKanbanValue(target)) {
        return null;
      }
      return { source: target };
    }

    case "construction_stage": {
      if (
        normalizeKanbanValue(lead?.construction_stage ?? "") ===
        normalizeKanbanValue(target)
      ) {
        return null;
      }
      return { construction_stage: target };
    }

    default:
      return null;
  }
}

/**
 * Resolves the drop updates for a task card, or `null` when the drop must be
 * ignored.
 *
 * Guarded against:
 * - the "Unspecified" bucket (never write an empty status),
 * - the computed-only `"Overdue"` status, which must never be persisted,
 * - an assignee that cannot be resolved to a staff full name (INVARIANT-04),
 * - a drop that would not change anything.
 *
 * Moving a task *out* of Completed clears `completed_at`, otherwise the
 * calculated status snaps the card straight back to Completed.
 */
export function getTaskKanbanDropUpdates(
  task: KanbanTaskLike,
  groupBy: string,
  targetColumn: string,
  staffMembers: StaffIdentityRecord[] = [],
): TaskKanbanDropResult {
  const target = (targetColumn ?? "").trim();
  if (!target) return null;

  switch (groupBy) {
    case "status": {
      // "Overdue" is derived from the deadline, never stored.
      if (target === "Overdue") return null;

      const computed = calculateTaskStatus(task);

      if (target === "Cancelled") {
        if (computed === "Cancelled") return null;
        return { kind: "confirm_cancel" };
      }

      if (target === "Completed") {
        if (computed === "Completed") return null;
        return { status: "Completed" };
      }

      const wasCompleted = computed === "Completed" || Boolean(task?.completed_at);
      if (wasCompleted) {
        return { status: target, completed_at: null };
      }
      if (computed === target) return null;
      return { status: target };
    }

    case "priority": {
      if (normalizeKanbanValue(task?.priority ?? "") === normalizeKanbanValue(target)) {
        return null;
      }
      return { priority: target };
    }

    case "assigned_to": {
      const resolved = resolveToFullName(target, staffMembers, "");
      if (!resolved || isEmailLike(resolved) || isUuidLike(resolved)) return null;
      if (normalizeKanbanValue(task?.assigned_to ?? "") === normalizeKanbanValue(resolved)) {
        return null;
      }
      return { assigned_to: resolved };
    }

    case "type": {
      if (normalizeKanbanValue(task?.type ?? "") === normalizeKanbanValue(target)) {
        return null;
      }
      return { type: target };
    }

    default:
      return null;
  }
}

/** True when a drop result asks the caller to confirm a cancellation. */
export function isTaskKanbanCancelConfirmation(
  result: TaskKanbanDropResult,
): result is TaskKanbanCancelConfirmation {
  return Boolean(result && "kind" in result && result.kind === "confirm_cancel");
}
