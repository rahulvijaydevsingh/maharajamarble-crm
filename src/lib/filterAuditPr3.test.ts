/**
 * PR #161 regression suite.
 *
 * The behavioral assertions exercise the production filter/date/identity
 * modules. Static source checks cover integration contracts that cannot be
 * isolated without mounting data-backed tables or Supabase hooks.
 *
 * Deliberately Node 18-safe: repository files are read with node:fs and
 * node:path, and this suite does not reference browser-only globals.
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { FilterConfig } from "@/hooks/useSavedFilters";
import { DateRuleValue } from "@/components/filters/DateRuleValue";
import { formatDateOnlyLocal, parseCalendarDateLocal } from "@/lib/dateRange";
import {
  evaluateRule,
  evaluateRules,
  type AdvancedRule,
} from "@/lib/filterRuleEngine";
import {
  buildDynamicFilterOptions,
  UNSPECIFIED_FILTER_VALUE,
} from "@/lib/filterOptions";
import {
  normalizeSavedFilterConfig,
  evaluateSavedFilter,
} from "@/lib/savedFilterEvaluation";
import {
  matchesStaffAssignment,
  UNASSIGNED_FILTER_VALUE,
} from "@/lib/staffIdentity";
import { resolveTaskEntityReference } from "@/mobile/lib/taskQuickActions";

/* -------------------------------------------------------------------------- */
/* Repository helpers                                                          */
/* -------------------------------------------------------------------------- */

const testFileDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testFileDir, "..", "..");

const readRepoFile = (relativePath: string): string =>
  fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

function blockBetween(source: string, startToken: string, endToken: string): string {
  const start = source.indexOf(startToken);
  const end = source.indexOf(endToken, start + startToken.length);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error("Could not locate source block: " + startToken + " -> " + endToken);
  }
  return source.slice(start, end);
}

function makeRule(
  field: string,
  operator: string,
  value: string,
  logic?: AdvancedRule["logic"],
): AdvancedRule {
  const rule: AdvancedRule = { field, operator, value };
  if (logic) rule.logic = logic;
  return rule;
}

function makeConfig(overrides: Partial<FilterConfig> = {}): Partial<FilterConfig> {
  return {
    statusFilter: [],
    assignedToFilter: [],
    sourceFilter: [],
    priorityFilter: [],
    materialsFilter: [],
    createdDateRange: { from: null, to: null },
    lastFollowUpRange: { from: null, to: null },
    nextFollowUpRange: { from: null, to: null },
    ...overrides,
  };
}

const FILTER_ENTITIES = ["leads", "tasks", "customers", "professionals"] as const;

/* -------------------------------------------------------------------------- */
/* 1 — evaluateRules: OR grouping and AND precedence                           */
/* -------------------------------------------------------------------------- */

describe("PR #161 S7-OR rule grouping and precedence", () => {
  const truthyRule = (field: string, logic?: AdvancedRule["logic"]) =>
    makeRule(field, "is_true", "", logic);

  it("evaluates a two-rule A OR B expression", () => {
    expect(evaluateRules(
      { a: false, b: true },
      [truthyRule("a", "or"), truthyRule("b")],
    )).toBe(true);
    expect(evaluateRules(
      { a: false, b: false },
      [truthyRule("a", "OR"), truthyRule("b")],
    )).toBe(false);
  });

  it("evaluates A OR B AND C as A || (B && C) for lowercase and uppercase logic", () => {
    for (const orLogic of ["or", "OR"] as const) {
      for (const andLogic of ["and", "AND"] as const) {
        const rules = [
          truthyRule("a", orLogic),
          truthyRule("b", andLogic),
          truthyRule("c"),
        ];
        expect(evaluateRules({ a: true, b: false, c: false }, rules)).toBe(true);
        expect(evaluateRules({ a: false, b: true, c: true }, rules)).toBe(true);
        expect(evaluateRules({ a: false, b: true, c: false }, rules)).toBe(false);
      }
    }
  });

  it("evaluates A AND B OR C as (A && B) || C for lowercase and uppercase logic", () => {
    for (const andLogic of ["and", "AND"] as const) {
      for (const orLogic of ["or", "OR"] as const) {
        const rules = [
          truthyRule("a", andLogic),
          truthyRule("b", orLogic),
          truthyRule("c"),
        ];
        expect(evaluateRules({ a: true, b: true, c: false }, rules)).toBe(true);
        expect(evaluateRules({ a: true, b: false, c: true }, rules)).toBe(true);
        expect(evaluateRules({ a: false, b: true, c: false }, rules)).toBe(false);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2 — Customer pending_tasks categories versus Lead numeric pending_tasks     */
/* -------------------------------------------------------------------------- */

describe("Customer pending_tasks categories and Lead numeric pending_tasks", () => {
  const categories = [
    { value: "has_overdue", observed: "has_overdue", mismatch: "no_pending" },
    { value: "has_pending", observed: "has_pending", mismatch: "no_pending" },
    { value: "no_pending", observed: "no_pending", mismatch: "has_pending" },
    { value: "due_today", observed: "due_today", mismatch: "no_pending" },
    { value: "has overdue tasks", observed: "has_overdue", mismatch: "no_pending" },
  ];

  it("matches Customer category values with equals and not_equals, including the legacy alias", () => {
    for (const category of categories) {
      const equalsConfig = makeConfig({
        advancedRules: [makeRule("pending_tasks", "equals", category.value)],
      });
      const notEqualsConfig = makeConfig({
        advancedRules: [makeRule("pending_tasks", "not_equals", category.value)],
      });

      expect(evaluateSavedFilter(
        { pending_tasks: category.observed },
        equalsConfig,
        "customers",
      )).toBe(true);
      expect(evaluateSavedFilter(
        { pending_tasks: category.observed },
        notEqualsConfig,
        "customers",
      )).toBe(false);
      expect(evaluateSavedFilter(
        { pending_tasks: category.mismatch },
        equalsConfig,
        "customers",
      )).toBe(false);
      expect(evaluateSavedFilter(
        { pending_tasks: category.mismatch },
        notEqualsConfig,
        "customers",
      )).toBe(true);
    }
  });

  it("keeps Lead pending_tasks numeric when the Lead task summary is supplied", () => {
    const context = {
      getLeadTasks: () => ({ total: 2, overdue: 0, dueToday: 0, upcoming: 1 }),
    };
    const greaterThanOne = makeConfig({
      advancedRules: [makeRule("pending_tasks", "greater_than", "1")],
    });
    const greaterThanTwo = makeConfig({
      advancedRules: [makeRule("pending_tasks", "greater_than", "2")],
    });
    expect(evaluateSavedFilter(
      { id: "lead-1", pending_tasks: 2 },
      greaterThanOne,
      "leads",
      context,
    )).toBe(true);
    expect(evaluateSavedFilter(
      { id: "lead-1", pending_tasks: 2 },
      greaterThanTwo,
      "leads",
      context,
    )).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 3 — UNSPECIFIED_FILTER_VALUE on all entities and array-backed fields        */
/* -------------------------------------------------------------------------- */

describe("UNSPECIFIED_FILTER_VALUE across scalar and array-backed fields", () => {
  it("matches and excludes blank scalar values on all four entities", () => {
    const equalsUnspecified = makeConfig({
      advancedRules: [makeRule("custom_scalar", "equals", UNSPECIFIED_FILTER_VALUE)],
    });
    const notEqualsUnspecified = makeConfig({
      advancedRules: [makeRule("custom_scalar", "not_equals", UNSPECIFIED_FILTER_VALUE)],
    });

    for (const entity of FILTER_ENTITIES) {
      for (const blank of [null, undefined, ""]) {
        expect(evaluateSavedFilter(
          { id: "row-1", custom_scalar: blank },
          equalsUnspecified,
          entity,
        )).toBe(true);
        expect(evaluateSavedFilter(
          { id: "row-1", custom_scalar: blank },
          notEqualsUnspecified,
          entity,
        )).toBe(false);
      }

      expect(evaluateSavedFilter(
        { id: "row-2", custom_scalar: "Present" },
        equalsUnspecified,
        entity,
      )).toBe(false);
      expect(evaluateSavedFilter(
        { id: "row-2", custom_scalar: "Present" },
        notEqualsUnspecified,
        entity,
      )).toBe(true);
    }
  });

  it("matches an empty materials array and rejects a populated one on all entities", () => {
    const equalsUnspecified = makeConfig({
      advancedRules: [makeRule("materials", "equals", UNSPECIFIED_FILTER_VALUE)],
    });
    const notEqualsUnspecified = makeConfig({
      advancedRules: [makeRule("materials", "not_equals", UNSPECIFIED_FILTER_VALUE)],
    });

    for (const entity of FILTER_ENTITIES) {
      expect(evaluateSavedFilter(
        { id: "row-1", material_interests: [] },
        equalsUnspecified,
        entity,
      )).toBe(true);
      expect(evaluateSavedFilter(
        { id: "row-1", material_interests: [] },
        notEqualsUnspecified,
        entity,
      )).toBe(false);
      expect(evaluateSavedFilter(
        { id: "row-2", material_interests: ["Quartz"] },
        equalsUnspecified,
        entity,
      )).toBe(false);
      expect(evaluateSavedFilter(
        { id: "row-2", material_interests: ["Quartz"] },
        notEqualsUnspecified,
        entity,
      )).toBe(true);
    }
  });

  it("matches an empty task_type context and rejects populated task types on all entities", () => {
    const equalsUnspecified = makeConfig({
      advancedRules: [makeRule("task_type", "equals", UNSPECIFIED_FILTER_VALUE)],
    });
    const notEqualsUnspecified = makeConfig({
      advancedRules: [makeRule("task_type", "not_equals", UNSPECIFIED_FILTER_VALUE)],
    });

    for (const entity of FILTER_ENTITIES) {
      const emptyContext = { getLeadTaskTypes: () => [] as string[] };
      const populatedContext = { getLeadTaskTypes: () => ["Site Visit"] };

      expect(evaluateSavedFilter(
        { id: "row-1" },
        equalsUnspecified,
        entity,
        emptyContext,
      )).toBe(true);
      expect(evaluateSavedFilter(
        { id: "row-1" },
        notEqualsUnspecified,
        entity,
        emptyContext,
      )).toBe(false);
      expect(evaluateSavedFilter(
        { id: "row-2" },
        equalsUnspecified,
        entity,
        populatedContext,
      )).toBe(false);
      expect(evaluateSavedFilter(
        { id: "row-2" },
        notEqualsUnspecified,
        entity,
        populatedContext,
      )).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4 — Empty/null numeric guards                                               */
/* -------------------------------------------------------------------------- */

describe("Numeric rule operators reject blank operands", () => {
  const numericOperators = [
    "less_than",
    "less_than_or_equal",
    "greater_than",
    "greater_than_or_equal",
  ];

  it("returns false for null, undefined, and empty field values", () => {
    for (const operator of numericOperators) {
      for (const fieldValue of [null, undefined, ""]) {
        expect(evaluateRule(
          { amount: fieldValue },
          makeRule("amount", operator, "1"),
        )).toBe(false);
      }
    }
  });

  it("returns false for an empty numeric rule value", () => {
    for (const operator of numericOperators) {
      expect(evaluateRule(
        { amount: 5 },
        makeRule("amount", operator, ""),
      )).toBe(false);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 5 — IST date boundaries and between ranges                                  */
/* -------------------------------------------------------------------------- */

describe("IST date operators and inclusive between ranges", () => {
  const now = new Date("2026-11-30T20:00:00.000Z");
  const istDateRecord = { created_at: "2026-11-30T20:00:00.000Z" };

  it("treats the UTC instant 2026-11-30T20:00Z as 2026-12-01 in IST", () => {
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "today", ""),
      { now },
    )).toBe(true);
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "is", "2026-12-01"),
      { now },
    )).toBe(true);
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "between", "2026-12-01..2026-12-01"),
      { now },
    )).toBe(true);
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "this_week", ""),
      { now },
    )).toBe(true);
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "last_7_days", ""),
      { now },
    )).toBe(true);
    expect(evaluateRule(
      istDateRecord,
      makeRule("created_at", "next_7_days", ""),
      { now },
    )).toBe(true);
  });

  it("supports two-sided, start-only, and end-only inclusive between bounds", () => {
    expect(evaluateRule(
      { created_at: "2026-12-03" },
      makeRule("created_at", "between", "2026-12-01..2026-12-05"),
    )).toBe(true);
    expect(evaluateRule(
      { created_at: "2026-12-01" },
      makeRule("created_at", "between", "2026-12-01.."),
    )).toBe(true);
    expect(evaluateRule(
      { created_at: "2026-12-03" },
      makeRule("created_at", "between", "2026-12-01.."),
    )).toBe(true);
    expect(evaluateRule(
      { created_at: "2026-11-30" },
      makeRule("created_at", "between", "2026-12-01.."),
    )).toBe(false);
    expect(evaluateRule(
      { created_at: "2026-12-05" },
      makeRule("created_at", "between", "..2026-12-05"),
    )).toBe(true);
    expect(evaluateRule(
      { created_at: "2026-12-06" },
      makeRule("created_at", "between", "..2026-12-05"),
    )).toBe(false);
  });

  it("automatically swaps inverted between bounds", () => {
    expect(evaluateRule(
      { created_at: "2026-12-03" },
      makeRule("created_at", "between", "2026-12-05..2026-12-01"),
    )).toBe(true);
    expect(evaluateRule(
      { created_at: "2026-12-06" },
      makeRule("created_at", "between", "2026-12-05..2026-12-01"),
    )).toBe(false);
  });

  it("treats empty between as inactive even when the record date is null", () => {
    expect(evaluateRule(
      { created_at: null },
      makeRule("created_at", "between", ""),
    )).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 6 — Saved filter normalization and evaluation                              */
/* -------------------------------------------------------------------------- */

describe("Saved filter normalization and evaluation", () => {
  it("preserves cross-field OR unions for dual-written Lead and Task filters", () => {
    const leadConfig = makeConfig({
      statusFilter: ["new"],
      advancedRules: [
        makeRule("status", "equals", "new", "or"),
        makeRule("priority", "equals", "High"),
      ],
    });
    const normalizedLead = normalizeSavedFilterConfig(leadConfig, "leads");
    expect(normalizedLead.statusFilter).toBeUndefined();
    expect(evaluateSavedFilter(
      { status: "new", priority: "Low" },
      normalizedLead,
      "leads",
    )).toBe(true);
    expect(evaluateSavedFilter(
      { status: "lost", priority: "High" },
      normalizedLead,
      "leads",
    )).toBe(true);
    expect(evaluateSavedFilter(
      { status: "lost", priority: "Low" },
      normalizedLead,
      "leads",
    )).toBe(false);

    const taskConfig = makeConfig({
      sourceFilter: ["Follow-up Call"],
      advancedRules: [
        makeRule("type", "equals", "Follow-up Call", "OR"),
        makeRule("priority", "equals", "High"),
      ],
    });
    const normalizedTask = normalizeSavedFilterConfig(taskConfig, "tasks");
    expect(normalizedTask.sourceFilter).toBeUndefined();
    expect(evaluateSavedFilter(
      { type: "Follow-up Call", priority: "Low" },
      normalizedTask,
      "tasks",
    )).toBe(true);
    expect(evaluateSavedFilter(
      { type: "Other", priority: "High" },
      normalizedTask,
      "tasks",
    )).toBe(true);
    expect(evaluateSavedFilter(
      { type: "Other", priority: "Low" },
      normalizedTask,
      "tasks",
    )).toBe(false);
  });

  it("keeps a live manual Lead priority filter in combination with a saved priority rule", () => {
    const leadTable = readRepoFile("src/components/leads/EnhancedLeadTable.tsx");
    const liveConfigBlock = blockBetween(
      leadTable,
      "const liveConfig: Partial<FilterConfig> = {",
      "let result = leads.filter",
    );
    expect(liveConfigBlock).toContain("priorityFilter");
    expect(liveConfigBlock).toContain("advancedRules: activeAdvancedRules");

    const savedRules = [makeRule("priority", "equals", "High")];
    const savedOnly = makeConfig({ advancedRules: savedRules });
    const withManualToolbarFilter = makeConfig({
      priorityFilter: ["Low"],
      advancedRules: savedRules,
    });

    expect(evaluateSavedFilter({ priority: "High" }, savedOnly, "leads")).toBe(true);
    expect(evaluateSavedFilter(
      { priority: "High" },
      withManualToolbarFilter,
      "leads",
    )).toBe(false);
    expect(evaluateSavedFilter(
      { priority: "Low" },
      withManualToolbarFilter,
      "leads",
    )).toBe(false);
  });

  it("continues to evaluate legacy-only Professional type, city, and service filters", () => {
    const legacyConfig = normalizeSavedFilterConfig(makeConfig({
      typeFilter: ["contractor"],
      cityFilter: ["Mohali"],
      serviceCategoryFilter: ["interior"],
      advancedRules: [],
    }), "professionals");

    expect(legacyConfig.typeFilter).toEqual(["contractor"]);
    expect(evaluateSavedFilter(
      {
        professional_type: "contractor",
        city: "Mohali",
        service_category: "interior",
      },
      legacyConfig,
      "professionals",
    )).toBe(true);
    expect(evaluateSavedFilter(
      {
        professional_type: "contractor",
        city: "Panchkula",
        service_category: "interior",
      },
      legacyConfig,
      "professionals",
    )).toBe(false);
  });

  it("round-trips formatDateOnlyLocal through saved-filter evaluation without a one-day shift", () => {
    const localMidnight = new Date(2026, 11, 1, 0, 0, 0, 0);
    const dateOnly = formatDateOnlyLocal(localMidnight);
    expect(dateOnly).toBe("2026-12-01");

    const parsed = parseCalendarDateLocal(dateOnly);
    expect(parsed).not.toBeNull();
    expect(formatDateOnlyLocal(parsed as Date)).toBe(dateOnly);

    const config = makeConfig({
      createdDateRange: { from: dateOnly, to: dateOnly },
    });
    expect(evaluateSavedFilter(
      { created_at: localMidnight.toISOString() },
      config,
      "leads",
    )).toBe(true);
  });

  it("strips deprecated Customer city, industry, customer_source, and customer_type rules", () => {
    const config = makeConfig({
      advancedRules: [
        makeRule("city", "equals", "Mohali"),
        makeRule("industry", "equals", "Retail"),
        makeRule("customer_source", "equals", "Referral"),
        makeRule("customer_type", "equals", "Homeowner"),
      ],
    });
    const normalized = normalizeSavedFilterConfig(config, "customers");
    expect(normalized.advancedRules).toEqual([]);
    expect(evaluateSavedFilter(
      {
        city: "Panchkula",
        industry: "Other",
        customer_source: "Web",
        customer_type: "Business",
      },
      normalized,
      "customers",
    )).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 7 — Dynamic options and staff aliases                                       */
/* -------------------------------------------------------------------------- */

describe("Dynamic filter options and staff identity aliases", () => {
  it("merges Control Panel, pending_lost, and observed values without label duplicates", () => {
    const options = buildDynamicFilterOptions(
      [
        { value: "field_visit", label: "Field Visit" },
        { value: "pending_lost", label: "Loss Approval Pending" },
      ],
      ["Field Visit", "field_visit", "legacy_status", "", null],
      { includeUnspecified: true },
    );

    expect(options.filter(
      (option) => option.value === "field_visit" || option.value === "Field Visit",
    )).toHaveLength(1);
    expect(options.find((option) => option.value === "pending_lost")?.label).toBe(
      "Loss Approval Pending",
    );
    expect(options.find((option) => option.value === "legacy_status")).toBeDefined();
    expect(options.find((option) => option.value === UNSPECIFIED_FILTER_VALUE)?.label).toBe(
      "Unspecified",
    );
  });

  it("resolves assigned_to by full name, email, UUID, and explicit Unassigned", () => {
    const staff = [{
      id: "7f54351c-fa8b-43d1-8671-93994ea4ef05",
      user_id: "11111111-1111-4111-8111-111111111111",
      full_name: "Mandeep Singh",
      name: "Mandeep",
      email: "mandeep@maharajamarble.com",
    }];

    expect(matchesStaffAssignment("Mandeep Singh", ["Mandeep Singh"], staff)).toBe(true);
    expect(matchesStaffAssignment(
      "mandeep@maharajamarble.com",
      ["Mandeep Singh"],
      staff,
    )).toBe(true);
    expect(matchesStaffAssignment(
      "7f54351c-fa8b-43d1-8671-93994ea4ef05",
      ["Mandeep Singh"],
      staff,
    )).toBe(true);
    expect(matchesStaffAssignment("", [UNASSIGNED_FILTER_VALUE], staff)).toBe(true);
    expect(matchesStaffAssignment(
      "Mandeep Singh",
      [UNASSIGNED_FILTER_VALUE],
      staff,
    )).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 8 — DateRuleValue SSR and EnhancedCustomerTable source restoration          */
/* -------------------------------------------------------------------------- */

describe("DateRuleValue and EnhancedCustomerTable integration guards", () => {
  it("renders a legacy ISO timestamp as its IST calendar date", () => {
    const markup = renderToStaticMarkup(
      React.createElement(DateRuleValue, {
        value: "2026-11-30T18:30:00.000Z",
        onChange: () => undefined,
      }),
    );
    expect(markup).toContain('value="2026-12-01"');
  });

  it("retains the restored EnhancedCustomerTable sorting, refresh, and selection handlers", () => {
    const customerTable = readRepoFile("src/components/customers/EnhancedCustomerTable.tsx");
    for (const declaration of [
      "const handleSort =",
      "const handleRefresh =",
      "const safeColumns =",
      "const safeVisibleColumns =",
      "const handleSelectAll =",
      "const handleSelectItem =",
      "const toggleColumnVisibility =",
      "const resetColumnVisibility =",
    ]) {
      expect(customerTable, declaration).toContain(declaration);
    }
    expect(customerTable).toContain("const removedLegacyColumnKeys =");
  });

  it("passes canonical object assignee options to all four saved-filter dialogs", () => {
    const customerTable = readRepoFile("src/components/customers/EnhancedCustomerTable.tsx");
    const leadTable = readRepoFile("src/components/leads/EnhancedLeadTable.tsx");
    const taskTable = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");
    const professionalTable = readRepoFile("src/components/professionals/EnhancedProfessionalTable.tsx");

    expect(customerTable).toContain("uniqueAssignedTo={uniqueAssignedToOptions}");
    expect(leadTable).toContain("uniqueAssignedTo={uniqueAssignedToOptions}");
    expect(taskTable).toContain("uniqueAssignedTo={uniqueAssignees}");
    expect(professionalTable).toContain("uniqueAssignedTo={uniqueAssignedToOptions}");

    for (const tableSource of [customerTable, leadTable, taskTable, professionalTable]) {
      expect(tableSource).toContain("buildAssigneeFilterOptions");
    }

    const dialogSources = [
      readRepoFile("src/components/customers/filters/CustomerSavedFilterDialog.tsx"),
      readRepoFile("src/components/leads/filters/SavedFilterDialog.tsx"),
      readRepoFile("src/components/tasks/filters/TaskSavedFilterDialog.tsx"),
      readRepoFile("src/components/professionals/filters/ProfessionalSavedFilterDialog.tsx"),
    ];
    for (const dialogSource of dialogSources) {
      expect(dialogSource).toMatch(
        /uniqueAssignedTo:\s*Array<\{\s*value:\s*string;\s*label:\s*string\s*\}>/,
      );
    }
  });

  it("has no duplicate FilterConfig type imports in the Lead or Task enhanced table", () => {
    const leadTable = readRepoFile("src/components/leads/EnhancedLeadTable.tsx");
    const taskTable = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");
    const importPattern = /^import .*from ["']@\/hooks\/useSavedFilters["'];?$/gm;

    const leadImports = leadTable.match(importPattern) ?? [];
    const taskImports = taskTable.match(importPattern) ?? [];
    expect(leadImports).toHaveLength(1);
    expect(taskImports).toHaveLength(1);
    expect(leadImports[0]).toContain("FilterConfig");
    expect(taskImports[0]).toContain("FilterConfig");
  });
});

/* -------------------------------------------------------------------------- */
/* 9 — Carryover and pagination source guards                                  */
/* -------------------------------------------------------------------------- */

describe("Carryover and pagination integration guards", () => {
  it("keeps plural task entity types normalized without breaking dual-link precedence", () => {
    expect(resolveTaskEntityReference({
      related_entity_type: "customers",
      related_entity_id: "customer-1",
      lead_id: "lead-1",
      professional_id: "professional-1",
    })).toEqual({ entityType: "customer", entityId: "customer-1" });

    expect(resolveTaskEntityReference({
      related_entity_type: "leads",
      related_entity_id: "lead-related-1",
    })).toEqual({ entityType: "lead", entityId: "lead-related-1" });

    expect(resolveTaskEntityReference({
      related_entity_type: "professionals",
      related_entity_id: "professional-1",
    })).toEqual({ entityType: "professional", entityId: "professional-1" });

    expect(resolveTaskEntityReference({
      related_entity_type: "professionals",
      related_entity_id: "professional-2",
      lead_id: "lead-primary-2",
      professional_id: "professional-2",
    })).toEqual({ entityType: "lead", entityId: "lead-primary-2" });
  });

  it("keeps archive and recycle-bin lead queries paginated and deterministically ordered", () => {
    const archive = readRepoFile("src/components/leads/LeadArchive.tsx");
    const deletedLeads = readRepoFile("src/hooks/useDeletedLeads.ts");

    expect(archive).toContain("fetchAllPages");
    expect(archive).toContain('.order("id", { ascending: false })');
    expect(archive).not.toContain("is_deleted");

    expect(deletedLeads).toContain("fetchAllPages");
    expect(deletedLeads).toContain("deleted_at");
    expect(deletedLeads).toContain('.order("id", { ascending: false })');
    expect(deletedLeads).not.toContain("is_deleted");
  });

  it("keeps every PerformanceMetrics page ordered and propagates pagination errors", () => {
    const source = readRepoFile("src/hooks/usePerformanceMetrics.ts");
    expect(source).toContain("fetchAllPages");
    expect(source).toContain("fetchActivityPage");
    expect(source.match(/\.order\("id", \{ ascending: true \}\)\.range\(from, to\)/g) ?? [])
      .toHaveLength(8);
    for (const resultName of [
      "activitiesResult",
      "tasksResult",
      "leadsResult",
      "quotationsResult",
    ]) {
      expect(source).toContain("if (" + resultName + ".error) throw " + resultName + ".error;");
    }
  });

  it("keeps every PerformanceStats page ordered and propagates pagination errors", () => {
    const source = readRepoFile("src/hooks/usePerformanceStats.ts");
    expect(source).toContain("fetchAllPages");
    expect(source.match(/\.order\("id", \{ ascending: true \}\)\.range\(from, to\)/g) ?? [])
      .toHaveLength(4);
    for (const resultName of [
      "leadsResult",
      "tasksResult",
      "customersResult",
      "quotationsResult",
    ]) {
      expect(source).toContain("if (" + resultName + ".error) throw " + resultName + ".error;");
    }
    expect(source).toMatch(
      /completedWithTime[\s\S]*?calculateTaskStatus\(t, now\) === "Completed"/,
    );
  });

  it("keeps task assignee writes canonical and plural entity types normalized", () => {
    const editTaskDialog = readRepoFile("src/components/tasks/EditTaskDialog.tsx");
    expect(editTaskDialog).toContain("normalizeEntityType");
    expect(editTaskDialog).toContain('resolveToFullName(formData.assignedTo, staffMembers, "")');
    expect(editTaskDialog).toMatch(/assigned_to:\s*resolvedAssignee/);
    expect(editTaskDialog).not.toMatch(/assigned_to:\s*(?:formData\.assignedTo|storedAssignee)/);
  });

  it("matches plural Customer reminder links through isEntityTypeMatch", () => {
    const reminders = readRepoFile("src/components/customers/detail-tabs/CustomerRemindersTab.tsx");
    expect(reminders).toContain("isEntityTypeMatch");
    expect(reminders).toMatch(/isEntityTypeMatch\(task\.related_entity_type,\s*'customer'\)/);
  });

  it("keeps Lead saved filters on advancedRules without dual-writing legacy selectors", () => {
    const dialog = readRepoFile("src/components/leads/filters/SavedFilterDialog.tsx");
    expect(dialog).toContain('"Loss Approval Pending"');

    const configBlock = blockBetween(
      dialog,
      "const buildFilterConfig",
      "const handleSubmit",
    );
    for (const emptySelector of [
      "statusFilter: []",
      "assignedToFilter: []",
      "sourceFilter: []",
      "priorityFilter: []",
      "materialsFilter: []",
    ]) {
      expect(configBlock).toContain(emptySelector);
    }
    expect(configBlock).toContain("advancedRules");
    expect(configBlock).not.toMatch(/config\.(?:statusFilter|assignedToFilter|sourceFilter|priorityFilter|materialsFilter)\s*=/);
  });

  it("clears the related-to task scope from both saved-filter apply and clear actions", () => {
    const taskTable = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");
    const applyBlock = blockBetween(taskTable, "const applyFilter", "const clearFilters");
    const clearBlock = blockBetween(taskTable, "const clearFilters", "const exportToExcel");
    expect(applyBlock).toContain("setRelatedToFilter(null);");
    expect(clearBlock).toContain("setRelatedToFilter(null);");
  });
});

/* -------------------------------------------------------------------------- */
/* Final-pass regression guards: tsc, bulk-edit sentinel, OR-collapse          */
/* -------------------------------------------------------------------------- */

describe("PR #161 final-pass regression guards", () => {
  it("destructures uniqueStatuses and uniquePriorities in the Lead saved-filter dialog", () => {
    const dialog = readRepoFile("src/components/leads/filters/SavedFilterDialog.tsx");
    const propsBlock = blockBetween(
      dialog,
      "export function SavedFilterDialog({",
      "const { getFieldOptions",
    );
    expect(propsBlock).toContain("uniqueStatuses,");
    expect(propsBlock).toContain("uniquePriorities,");

    // The legacy fallback block must close exactly once before the rules are
    // applied: a stray closing brace used to break the whole leads filter UI.
    expect(dialog).toMatch(
      /pushLegacyGroup\("designation", config\.designationFilter\);\s*\}\s*\n\s*setRules\(/,
    );
  });

  it("excludes the unspecified sentinel from every bulk-update dropdown", () => {
    const professionalTable = readRepoFile("src/components/professionals/EnhancedProfessionalTable.tsx");
    const taskTable = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");

    const professionalBulk = blockBetween(
      professionalTable,
      "{/* Bulk Confirmation Dialog */}",
      "{/* Progress bar */}",
    );
    expect(professionalBulk).toMatch(
      /inlineUniqueStatuses\s*\.filter\(\(key\) => key !== UNSPECIFIED_FILTER_VALUE\)/,
    );
    expect(professionalBulk).toMatch(
      /inlineUniquePriorities\s*\.filter\(\(key\) => key !== UNSPECIFIED_FILTER_VALUE\)/,
    );

    const taskBulk = blockBetween(
      taskTable,
      "{/* Bulk Action Dialog */}",
      "{/* Save Filter Dialog",
    );
    expect(taskBulk).toMatch(
      /inlineUniquePriorities\s*\.filter\(\(priority\) => priority !== UNSPECIFIED_FILTER_VALUE\)/,
    );
    expect(taskBulk).toMatch(
      /inlineUniqueTypes\s*\.filter\(\(type\) => type !== UNSPECIFIED_FILTER_VALUE\)/,
    );

    for (const bulkBlock of [professionalBulk, taskBulk]) {
      expect(bulkBlock).toContain("UNSPECIFIED_FILTER_VALUE");
      expect(bulkBlock).not.toContain("value={UNSPECIFIED_FILTER_VALUE}");
    }
  });

  it("keeps Lead advanced rules from collapsing into manual toolbar filters", () => {
    const leadTable = readRepoFile("src/components/leads/EnhancedLeadTable.tsx");
    const applyBlock = blockBetween(leadTable, "const applyFilter", "const clearFilters");

    expect(applyBlock).not.toContain("constructionStageFromRules");
    expect(applyBlock).not.toContain("designationFromRules");
    expect(applyBlock).toContain("hasAdvancedRules");
    expect(applyBlock).toMatch(
      /setConstructionStageFilter\(hasAdvancedRules \? \[\] : config\.constructionStageFilter \|\| \[\]\)/,
    );
    expect(applyBlock).toMatch(
      /setDesignationFilter\(hasAdvancedRules \? \[\] : config\.designationFilter \|\| \[\]\)/,
    );
  });

  it("labels the unspecified sentinel instead of leaking the raw token in table filters", () => {
    const helper = readRepoFile("src/lib/filterOptionLabels.ts");
    expect(helper).toContain("UNSPECIFIED_FILTER_VALUE");
    expect(helper).toContain('"Unspecified"');

    for (const relativePath of [
      "src/components/leads/EnhancedLeadTable.tsx",
      "src/components/customers/EnhancedCustomerTable.tsx",
      "src/components/professionals/EnhancedProfessionalTable.tsx",
      "src/components/tasks/EnhancedTaskTable.tsx",
    ]) {
      const source = readRepoFile(relativePath);
      expect(source).toContain(
        "filterOptionLabel(option, renderLabel ? renderLabel(option) : option)",
      );
    }
  });

  it("keeps filter sentinels out of the bulk task reassignment write path", () => {
    const taskTable = readRepoFile("src/components/tasks/EnhancedTaskTable.tsx");

    // The bulk "Assign To" dropdown is a write path. It must be fed by active
    // staff, never by the read-side assignee filter options, which include the
    // __unassigned__ sentinel and any unrecognized legacy assignee values.
    const bulkDialog = blockBetween(
      taskTable,
      "{/* Bulk Action Dialog */}",
      "{/* Save Filter Dialog",
    );
    const assignBlock = blockBetween(
      bulkDialog,
      'bulkActionType === "assigned_to"',
      'bulkActionType === "reschedule"',
    );

    expect(assignBlock).not.toContain("uniqueAssignees");
    expect(assignBlock).toContain("staffMembers");
    expect(assignBlock).toContain("value={s.name}");
    expect(assignBlock).not.toContain("value={UNASSIGNED_FILTER_VALUE}");

    // Defence in depth: handleBulkAction must reject filter sentinels before
    // any updateTask write, even when one is set programmatically.
    const handler = blockBetween(
      taskTable,
      "const handleBulkAction = async",
      "const openBulkActionDialog",
    );
    expect(handler).toContain("UNASSIGNED_FILTER_VALUE");
    expect(handler).toContain("UNSPECIFIED_FILTER_VALUE");
    expect(handler).toMatch(
      /bulkActionValue === UNASSIGNED_FILTER_VALUE\s*\|\|\s*bulkActionValue === UNSPECIFIED_FILTER_VALUE/,
    );
    expect(handler.indexOf("UNASSIGNED_FILTER_VALUE")).toBeLessThan(
      handler.indexOf("updateTask("),
    );
  });
});
