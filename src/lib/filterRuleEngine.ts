import {
  addDaysToDateString,
  getIstDateString,
  parseCalendarDateLocal,
} from "@/lib/dateRange";
import {
  isUnassignedValue,
  matchesStaffAssignment,
  type StaffIdentityRecord,
} from "@/lib/staffIdentity";
import { normalizeFilterToken, UNSPECIFIED_FILTER_VALUE } from "@/lib/filterOptions";

export type FilterOperator =
  | "equals"
  | "is"
  | "between"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "is_empty"
  | "is_not_empty"
  | "greater_than"
  | "greater_than_or_equal"
  | "greater_or_equal"
  | "less_than"
  | "less_than_or_equal"
  | "less_or_equal"
  | "before"
  | "after"
  | "overdue"
  | "today"
  | "this_week"
  | "this_month"
  | "last_7_days"
  | "last_30_days"
  | "next_7_days"
  | "next_30_days"
  | "is_true"
  | "is_false";

/**
 * Shared rule shape. `operator` accepts any saved string (legacy configs may
 * contain operator aliases) and is narrowed to `FilterOperator` inside the
 * evaluation helpers.
 */
export interface AdvancedRule {
  field: string;
  operator: FilterOperator | string;
  value: string;
  logic?: "AND" | "OR" | "and" | "or";
}

const PENDING_TASKS_CATEGORY_TOKENS = [
  "has_overdue", "has_pending", "no_pending", "due_today",
  "has_tasks", "no_tasks", "has_upcoming",
] as const;

const PENDING_TASKS_CATEGORY_ALIASES: Record<string, string> = {
  "has overdue tasks": "has_overdue",
  "has pending tasks": "has_pending",
  "no pending tasks": "no_pending",
  "tasks due today": "due_today",
};

/** Returns the canonical pending-tasks category token when the rule value is one. */
function getPendingTasksCategoryToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (!key) return null;
  const alias = PENDING_TASKS_CATEGORY_ALIASES[key];
  if (alias) return alias;
  return (PENDING_TASKS_CATEGORY_TOKENS as readonly string[]).includes(key) ? key : null;
}

/** Classifies a task summary into the customer pending-tasks category token. */
function taskInfoCategoryToken(taskInfo: { total: number; overdue: number; dueToday: number; upcoming: number }): string {
  if (taskInfo.overdue > 0) return "has_overdue";
  if (taskInfo.dueToday > 0) return "due_today";
  if (taskInfo.total > 0) return "has_pending";
  return "no_pending";
}

/**
 * Matches a pending-tasks category token against a record. Prefers live task
 * counters from the evaluation context; falls back to the record's own
 * computed `pending_tasks` category when no task summary is available.
 */
function matchesPendingTasksCategory(
  taskInfo: { total: number; overdue: number; dueToday: number; upcoming: number } | null,
  observedToken: string,
  categoryToken: string,
): boolean {
  if (taskInfo) {
    switch (categoryToken) {
      case "has_overdue": return taskInfo.overdue > 0;
      case "has_pending": case "has_tasks": return taskInfo.total > 0;
      case "no_pending": case "no_tasks": return taskInfo.total === 0;
      case "due_today": return taskInfo.dueToday > 0;
      case "has_upcoming": return taskInfo.upcoming > 0;
      default: return true;
    }
  }
  switch (categoryToken) {
    case "has_overdue": return observedToken === "has_overdue";
    case "has_pending": case "has_tasks": return observedToken !== "no_pending" && observedToken !== "";
    case "no_pending": case "no_tasks": return observedToken === "no_pending";
    case "due_today": return observedToken === "due_today";
    case "has_upcoming": return observedToken === "has_upcoming";
    default: return true;
  }
}

export interface EvaluationContext {
  getLeadTasks?: (leadId: string) => { total: number; overdue: number; dueToday: number; upcoming: number };
  getLeadTaskTypes?: (leadId: string) => string[];
  getCustomerTasks?: (customerId: string) => { total: number; overdue: number; dueToday: number; upcoming: number };
  getProfessionalTasks?: (professionalId: string) => { total: number; overdue: number; dueToday: number; upcoming: number };
  staffMembers?: StaffIdentityRecord[];
  now?: Date;
}

export type Context = EvaluationContext;

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

export function toIstDateOnly(value: unknown): string | null {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  if (value === null || value === undefined || value === "") return null;
  const parsed = value instanceof Date
    ? value
    : (typeof value === "string" ? parseCalendarDateLocal(value) ?? new Date(value) : new Date(String(value)));
  if (Number.isNaN(parsed.getTime())) return null;
  return getIstDateString(parsed);
}

function getTodayIst(context?: EvaluationContext): string {
  return getIstDateString(context?.now ?? new Date());
}

function isDateField(field: string): boolean {
  const normalized = field.trim().toLowerCase();
  return normalized === "date" ||
    normalized.endsWith("_date") ||
    normalized.endsWith("_at") ||
    normalized.endsWith("_datetime") ||
    normalized.endsWith("_follow_up") ||
    normalized === "last_purchase" ||
    normalized.endsWith("_until");
}

function isDateOperator(field: string, operator: FilterOperator): boolean {
  const calendarOperators: FilterOperator[] = [
    "between", "before", "after", "overdue", "today", "this_week",
    "this_month", "last_7_days", "last_30_days", "next_7_days", "next_30_days",
  ];
  if (calendarOperators.includes(operator)) return true;
  if (!isDateField(field)) return false;
  return [
    "is", "equals", "greater_than", "greater_than_or_equal", "greater_or_equal",
    "less_than", "less_than_or_equal", "less_or_equal",
  ].includes(operator);
}

function parseBetweenBounds(value: string): [string | null, string | null] {
  const parts = value.split(/\.\.|[,|]/, 2);
  if (parts.length === 1) return [toIstDateOnly(parts[0]), null];
  let start = toIstDateOnly(parts[0]);
  let end = toIstDateOnly(parts[1]);
  if (start && end && start > end) [start, end] = [end, start];
  return [start, end];
}

function isWithinInclusiveRange(value: string, start: string | null, end: string | null): boolean {
  // No bounds at all means the between filter is inactive and matches everything.
  if (!start && !end) return true;
  if (start && value < start) return false;
  if (end && value > end) return false;
  return true;
}

function evaluateDateOperator(
  fieldValue: unknown,
  operator: FilterOperator,
  ruleValue: string,
  context?: EvaluationContext,
): boolean {
  const fieldIst = toIstDateOnly(fieldValue);
  if (operator === "between") {
    const [start, end] = parseBetweenBounds(ruleValue);
    if (!start && !end) return true;
  }
  if (!fieldIst) return false;
  const todayIst = getTodayIst(context);
  const targetIst = toIstDateOnly(ruleValue);

  switch (operator) {
    case "today":
      return fieldIst === todayIst;
    case "this_week": {
      const utcDay = new Date(todayIst + "T00:00:00Z").getUTCDay();
      const mondayOffset = (utcDay + 6) % 7;
      const start = addDaysToDateString(todayIst, -mondayOffset);
      const end = addDaysToDateString(start, 6);
      return fieldIst >= start && fieldIst <= end;
    }
    case "this_month":
      return fieldIst.slice(0, 7) === todayIst.slice(0, 7);
    case "last_7_days":
      return isWithinInclusiveRange(fieldIst, addDaysToDateString(todayIst, -6), todayIst);
    case "last_30_days":
      return isWithinInclusiveRange(fieldIst, addDaysToDateString(todayIst, -29), todayIst);
    case "next_7_days":
      return isWithinInclusiveRange(fieldIst, todayIst, addDaysToDateString(todayIst, 7));
    case "next_30_days":
      return isWithinInclusiveRange(fieldIst, todayIst, addDaysToDateString(todayIst, 30));
    case "before":
      return Boolean(targetIst && fieldIst < targetIst);
    case "after":
      return Boolean(targetIst && fieldIst > targetIst);
    case "greater_than":
      return Boolean(targetIst && fieldIst > targetIst);
    case "greater_than_or_equal":
    case "greater_or_equal":
      return Boolean(targetIst && fieldIst >= targetIst);
    case "less_than":
      return Boolean(targetIst && fieldIst < targetIst);
    case "less_than_or_equal":
    case "less_or_equal":
      return Boolean(targetIst && fieldIst <= targetIst);
    case "overdue":
      return fieldIst < todayIst;
    case "is":
    case "equals":
      return Boolean(targetIst && fieldIst === targetIst);
    case "between": {
      const [start, end] = parseBetweenBounds(ruleValue);
      return isWithinInclusiveRange(fieldIst, start, end);
    }
    default:
      return false;
  }
}

function isStaffIdentityField(field: string): boolean {
  return field === "assigned_to" || field === "created_by" || field === "updated_by";
}

export function evaluateRule(
  record: Record<string, any>,
  rule: AdvancedRule,
  context?: EvaluationContext,
): boolean {
  let fieldValue: unknown;

  if (rule.field === "tasks_status") {
    const taskInfo = context?.getLeadTasks
      ? context.getLeadTasks(record.id)
      : context?.getCustomerTasks
        ? context.getCustomerTasks(record.id)
        : context?.getProfessionalTasks
          ? context.getProfessionalTasks(record.id)
          : null;
    if (!taskInfo) return true;
    if (rule.value === "no_tasks") return taskInfo.total === 0;
    if (rule.value === "has_tasks") return taskInfo.total > 0;
    if (rule.value === "has_overdue") return taskInfo.overdue > 0;
    if (rule.value === "due_today") return taskInfo.dueToday > 0;
    if (rule.value === "has_upcoming") return taskInfo.upcoming > 0;
    return true;
  }

  if (rule.field === "task_type") {
    const taskTypes = context?.getLeadTaskTypes?.(record.id);
    if (!taskTypes) return true;
    if (rule.value === UNSPECIFIED_FILTER_VALUE) {
      const hasNoType = taskTypes.length === 0;
      if (rule.operator === "not_equals") return !hasNoType;
      return hasNoType;
    }
    const hasType = taskTypes.some((type) => normalizeFilterToken(type) === normalizeFilterToken(rule.value));
    if (rule.operator === "equals" || rule.operator === "is") return hasType;
    if (rule.operator === "not_equals") return !hasType;
    if (rule.operator === "is_empty") return taskTypes.length === 0;
    if (rule.operator === "is_not_empty") return taskTypes.length > 0;
    return true;
  }

  if (rule.field === "overdue_tasks" || rule.field === "pending_tasks" ||
      rule.field === "due_today_tasks" || rule.field === "upcoming_tasks") {
    const taskInfo = context?.getLeadTasks
      ? context.getLeadTasks(record.id)
      : context?.getCustomerTasks
        ? context.getCustomerTasks(record.id)
        : context?.getProfessionalTasks
          ? context.getProfessionalTasks(record.id)
          : null;
    if (rule.field === "pending_tasks") {
      const categoryToken = getPendingTasksCategoryToken(rule.value);
      if (categoryToken) {
        const observedToken = taskInfo
          ? taskInfoCategoryToken(taskInfo)
          : String(record.pending_tasks ?? "").trim().toLowerCase();
        const isMatch = matchesPendingTasksCategory(taskInfo, observedToken, categoryToken);
        if (rule.operator === "not_equals") return !isMatch;
        return isMatch;
      }
      fieldValue = taskInfo?.total ?? 0;
    }
    else if (rule.field === "overdue_tasks") fieldValue = taskInfo?.overdue ?? 0;
    else if (rule.field === "due_today_tasks") fieldValue = taskInfo?.dueToday ?? 0;
    else fieldValue = taskInfo?.upcoming ?? 0;
  } else if (rule.field === "has_parent_task") {
    fieldValue = record.parent_task_id != null;
  } else if (rule.field === "materials") {
    fieldValue = record.material_interests ?? record.materials;
    if (Array.isArray(fieldValue)) {
      if (rule.value === UNSPECIFIED_FILTER_VALUE) {
        const hasNoMaterial = fieldValue.length === 0;
        if (rule.operator === "not_equals") return !hasNoMaterial;
        return hasNoMaterial;
      }
      const hasExactMaterial = fieldValue.some((item: unknown) => normalizeFilterToken(item) === normalizeFilterToken(rule.value));
      if (rule.operator === "equals" || rule.operator === "is") return hasExactMaterial;
      if (rule.operator === "not_equals") return !hasExactMaterial;
      if (rule.operator === "is_empty") return fieldValue.length === 0;
      if (rule.operator === "is_not_empty") return fieldValue.length > 0;
      if (rule.operator === "contains") return fieldValue.some((item: unknown) => String(item).toLowerCase().includes(rule.value.toLowerCase()));
    }
  } else {
    fieldValue = record[rule.field];
  }

  const operator = rule.operator as string;

  if (isStaffIdentityField(rule.field)) {
    const staffValue = fieldValue == null ? null : String(fieldValue);
    if (operator === "equals" || operator === "is") {
      return matchesStaffAssignment(staffValue, [rule.value], context?.staffMembers ?? []);
    }
    if (operator === "not_equals") {
      return !matchesStaffAssignment(staffValue, [rule.value], context?.staffMembers ?? []);
    }
    if (operator === "is_empty") return isUnassignedValue(staffValue);
    if (operator === "is_not_empty") return !isUnassignedValue(staffValue);
  }

  if (operator === "is_empty") return isEmpty(fieldValue);
  if (operator === "is_not_empty") return !isEmpty(fieldValue);

  // "__unspecified__" matches blank/null values on non-staff scalar fields.
  if (rule.value === UNSPECIFIED_FILTER_VALUE && operator !== "overdue") {
    const isBlank = isEmpty(fieldValue);
    if (operator === "not_equals") return !isBlank;
    return isBlank;
  }

  if (isDateOperator(rule.field, rule.operator as FilterOperator)) {
    return evaluateDateOperator(fieldValue, rule.operator as FilterOperator, rule.value, context);
  }

  const rawValue = String(fieldValue ?? "");
  const rawRule = String(rule.value ?? "");
  const lowerValue = rawValue.toLowerCase();
  const lowerRule = rawRule.toLowerCase();
  const normalizedValue = normalizeFilterToken(rawValue);
  const normalizedRule = normalizeFilterToken(rawRule);
  const numericValue = Number(rawValue);
  const numericRule = Number(rawRule);

  switch (operator) {
    case "equals":
    case "is":
      if (typeof fieldValue === "boolean") return String(fieldValue) === lowerRule;
      return normalizedValue === normalizedRule;
    case "not_equals":
      return normalizedValue !== normalizedRule;
    case "contains":
      return lowerValue.includes(lowerRule) || normalizedValue.includes(normalizedRule);
    case "not_contains":
      return !(lowerValue.includes(lowerRule) || normalizedValue.includes(normalizedRule));
    case "starts_with":
      return lowerValue.startsWith(lowerRule) || normalizedValue.startsWith(normalizedRule);
    case "ends_with":
      return lowerValue.endsWith(lowerRule) || normalizedValue.endsWith(normalizedRule);
    case "greater_than":
    case "greater_than_or_equal":
    case "greater_or_equal":
    case "less_than":
    case "less_than_or_equal":
    case "less_or_equal": {
      // Blank/null field values or blank/non-numeric rule values never match.
      if (isEmpty(fieldValue) || isEmpty(rule.value) ||
          !Number.isFinite(numericValue) || !Number.isFinite(numericRule)) return false;
      if (operator === "greater_than") return numericValue > numericRule;
      if (operator === "greater_than_or_equal" || operator === "greater_or_equal") return numericValue >= numericRule;
      if (operator === "less_than") return numericValue < numericRule;
      return numericValue <= numericRule;
    }
    case "is_true":
      return fieldValue === true || fieldValue === "true" || fieldValue === 1;
    case "is_false":
      return !(fieldValue === true || fieldValue === "true" || fieldValue === 1);
    default:
      return true;
  }
}

function normalizeLogic(value: unknown): "AND" | "OR" {
  return String(value ?? "AND").trim().toUpperCase() === "OR" ? "OR" : "AND";
}

export function evaluateRules(
  record: Record<string, any>,
  rules: AdvancedRule[],
  context?: EvaluationContext,
): boolean {
  if (!rules || rules.length === 0) return true;

  // Each rule's logic joins it to the next rule; AND is evaluated before OR.
  let andGroup = evaluateRule(record, rules[0], context);
  const orGroups: boolean[] = [];

  for (let index = 1; index < rules.length; index += 1) {
    const previousLogic = normalizeLogic(rules[index - 1].logic);
    const currentResult = evaluateRule(record, rules[index], context);
    if (previousLogic === "OR") {
      orGroups.push(andGroup);
      andGroup = currentResult;
    } else {
      andGroup = andGroup && currentResult;
    }
  }

  orGroups.push(andGroup);
  return orGroups.some(Boolean);
}
