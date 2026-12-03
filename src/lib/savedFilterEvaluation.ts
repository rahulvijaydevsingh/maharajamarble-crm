import { isWithinDateRange, parseCalendarDateLocal } from "@/lib/dateRange";
import { evaluateRules, type AdvancedRule, type EvaluationContext } from "@/lib/filterRuleEngine";
import type { FilterConfig } from "@/hooks/useSavedFilters";
import { matchesDynamicOptionFilter } from "@/lib/filterOptions";
import { matchesStaffAssignment } from "@/lib/staffIdentity";

export type SavedFilterEntity = "leads" | "tasks" | "customers" | "professionals";
type FilterConfigInput = Partial<FilterConfig>;

/**
 * Legacy selector arrays cleared whenever normalized advanced rules exist so
 * `advancedRules` stays the single source of truth and never collapses into an
 * unintended cross-field AND with a duplicate legacy selector.
 */
const LEGACY_SELECTOR_KEYS = [
  "statusFilter",
  "sourceFilter",
  "priorityFilter",
  "assignedToFilter",
  "materialsFilter",
  "constructionStageFilter",
  "designationFilter",
  "typeFilter",
  "cityFilter",
  "serviceCategoryFilter",
  "createdByFilter",
  "tasksFilter",
  "pendingTasksFilter",
  "pendingFollowupFilter",
  "leadStatusFilter",
] as const;

const CUSTOMER_DEPRECATED_LEGACY_RULE_FIELDS = ["city", "industry", "customer_source", "customer_type"];

function selectedValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return typeof value === "string" && value.trim() ? [value] : [];
}

function matchesSelected(value: unknown, selected: unknown): boolean {
  return matchesDynamicOptionFilter(value == null ? null : String(value), selectedValues(selected));
}

function matchesRange(value: unknown, rangeValue: unknown): boolean {
  if (!rangeValue || typeof rangeValue !== "object") return true;
  const range = rangeValue as { from?: string | Date | null; to?: string | Date | null };
  const from = parseCalendarDateLocal(range.from ?? null);
  const to = parseCalendarDateLocal(range.to ?? null);
  if (!from && !to) return true;
  return isWithinDateRange(value == null ? null : value instanceof Date ? value : String(value), { from, to });
}

function getTaskSummary(record: Record<string, any>, context?: EvaluationContext) {
  const fromContext = context?.getLeadTasks
    ? context.getLeadTasks(String(record.id ?? ""))
    : context?.getCustomerTasks
      ? context.getCustomerTasks(String(record.id ?? ""))
      : context?.getProfessionalTasks
        ? context.getProfessionalTasks(String(record.id ?? ""))
        : null;
  return fromContext ?? {
    total: Number(record.pending_tasks_count ?? record.task_count ?? 0),
    overdue: Number(record.overdue_tasks ?? 0),
    dueToday: Number(record.due_today_tasks ?? 0),
    upcoming: Number(record.upcoming_tasks ?? 0),
  };
}

function matchesTaskCategories(record: Record<string, any>, selected: unknown, context?: EvaluationContext): boolean {
  const filters = selectedValues(selected).filter((value) => value !== "all");
  if (filters.length === 0) return true;
  const tasks = getTaskSummary(record, context);
  return filters.some((filter) => {
    if (filter === "has_tasks" || filter === "has_pending") return tasks.total > 0;
    if (filter === "has_overdue") return tasks.overdue > 0;
    if (filter === "due_today") return tasks.dueToday > 0;
    if (filter === "has_upcoming") return tasks.upcoming > 0;
    if (filter === "no_tasks" || filter === "no_pending") return tasks.total === 0;
    return true;
  });
}

function normalizedAdvancedRules(config: FilterConfigInput): AdvancedRule[] {
  const aliases: Record<string, string> = {
    "has overdue tasks": "has_overdue",
    "has pending tasks": "has_pending",
    "no pending tasks": "no_pending",
    "tasks due today": "due_today",
  };
  const rules = config.advancedRules ?? [];
  return rules.map((rule) => {
    if (rule.field !== "pending_tasks") return rule;
    if (typeof rule.value !== "string") return rule;
    const key = rule.value.trim().toLowerCase();
    return aliases[key] ? { ...rule, value: aliases[key] } : rule;
  }) as unknown as AdvancedRule[];
}

/**
 * Normalizes a saved filter config before it is applied or counted:
 * - Strips customer deprecated legacy rules (city/industry/customer_source/customer_type).
 * - Normalizes legacy pending-tasks label aliases.
 * - When advanced rules exist, clears every legacy selector array so the
 *   advanced rules are the single source of truth.
 * - When no advanced rules exist, keeps all legacy arrays so old saved
 *   filters continue to work unchanged.
 */
export function normalizeSavedFilterConfig(
  config: FilterConfigInput,
  entity?: SavedFilterEntity,
): FilterConfigInput {
  if (!config || typeof config !== "object") return config;
  const advancedRules = normalizedAdvancedRules(config).filter((rule) => {
    if (entity === "customers") return !CUSTOMER_DEPRECATED_LEGACY_RULE_FIELDS.includes(rule.field);
    return true;
  });

  const normalized: FilterConfigInput = { ...config, advancedRules };
  if (advancedRules.length > 0) {
    for (const key of LEGACY_SELECTOR_KEYS) {
      delete normalized[key];
    }
  }
  return normalized;
}

/** One pure predicate shared by live table rows and saved-filter badge counts. */
export function evaluateSavedFilter(
  record: Record<string, any>,
  config: FilterConfigInput,
  entity: SavedFilterEntity,
  context?: EvaluationContext,
): boolean {
  const staff = context?.staffMembers ?? [];
  if (!matchesStaffAssignment(record.assigned_to ?? null, selectedValues(config.assignedToFilter), staff)) return false;

  if (entity === "leads") {
    if (!matchesSelected(record.status, config.statusFilter)) return false;
    if (!matchesSelected(record.source, config.sourceFilter)) return false;
    if (!matchesSelected(record.priority, config.priorityFilter)) return false;
    if (!matchesSelected(record.construction_stage, config.constructionStageFilter)) return false;
    if (!matchesSelected(record.designation, config.designationFilter)) return false;
    if (!matchesStaffAssignment(record.created_by ?? null, selectedValues(config.createdByFilter), staff)) return false;

    const materials = Array.isArray(record.material_interests)
      ? record.material_interests.map((item: unknown) => String(item))
      : record.material_interests == null ? [] : [String(record.material_interests)];
    const selectedMaterials = selectedValues(config.materialsFilter);
    if (selectedMaterials.length && !materials.some((value: string) => matchesSelected(value, selectedMaterials))) return false;

    if (!matchesRange(record.created_at, config.createdDateRange)) return false;
    if (!matchesRange(record.last_follow_up, config.lastFollowUpDateRange ?? config.lastFollowUpRange)) return false;
    if (!matchesRange(record.next_follow_up, config.nextFollowUpDateRange ?? config.nextFollowUpRange)) return false;
    if (!matchesTaskCategories(record, config.tasksFilter ?? config.pendingTasksFilter, context)) return false;
  }

  if (entity === "tasks") {
    if (!matchesSelected(record.computedStatus ?? record.calculatedStatus ?? record.status, config.statusFilter)) return false;
    if (!matchesSelected(record.type, config.sourceFilter ?? config.typeFilter)) return false;
    if (!matchesSelected(record.priority, config.priorityFilter)) return false;
    if (!matchesSelected(record.lead?.status ?? record.lead_status, config.leadStatusFilter)) return false;
    if (!matchesRange(record.due_date, config.dueDateRange)) return false;
    if (!matchesRange(record.created_at, config.createdDateRange)) return false;
  }

  if (entity === "customers") {
    if (!matchesSelected(record.status, config.statusFilter)) return false;
    if (!matchesSelected(record.priority, config.priorityFilter)) return false;
    const selectedFollowups = selectedValues(config.pendingFollowupFilter);
    const observedFollowups = Array.isArray(record.pending_followups)
      ? record.pending_followups.map((value: unknown) => String(value))
      : record.pending_followup == null ? [] : [String(record.pending_followup)];
    if (selectedFollowups.length && !observedFollowups.some((value: string) => matchesSelected(value, selectedFollowups))) return false;
    if (!matchesTaskCategories(record, config.pendingTasksFilter ?? config.tasksFilter, context)) return false;
    if (!matchesRange(record.created_at, config.createdDateRange)) return false;
  }

  if (entity === "professionals") {
    if (!matchesSelected(record.status, config.statusFilter)) return false;
    if (!matchesSelected(record.professional_type, config.typeFilter)) return false;
    if (!matchesSelected(record.city, config.cityFilter)) return false;
    if (!matchesSelected(record.service_category, config.serviceCategoryFilter)) return false;
    if (!matchesSelected(record.priority, config.priorityFilter)) return false;
    if (!matchesRange(record.created_at, config.createdDateRange)) return false;
    if (!matchesTaskCategories(record, config.tasksFilter, context)) return false;
  }

  const rules = normalizedAdvancedRules(config);
  if (rules.length > 0) {
    const advancedRecord = entity === "tasks"
      ? { ...record, status: record.computedStatus ?? record.calculatedStatus ?? record.status, lead_status: record.lead?.status ?? record.lead_status ?? null }
      : record;
    if (!evaluateRules(advancedRecord, rules, context)) return false;
  }
  return true;
}
