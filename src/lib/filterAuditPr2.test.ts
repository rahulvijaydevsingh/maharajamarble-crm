/**
 * PR #157 regression suite.
 *
 * Every assertion in this file exercises real production code — the fixes
 * introduced by the PR #157 review pass — rather than a mock. The static
 * file reads are deliberate: two of the reviewed defects (a non-existent
 * `leads.is_deleted` column and the mobile ad-hoc professional lookup) can
 * only be detected by looking at the source that ships.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { calculateTaskStatus, parseIstDueDateTimeMs } from "@/lib/taskStatusService";
import { isCountableActiveTask } from "@/lib/taskPartition";
import { normalizeReminderAssignees, matchesReminderScope, escapeSqlLikePattern, escapePostgrestIlikeOrValue } from "@/hooks/useReminders";
import {
  buildKanbanGroups,
  countKanbanGroupRecords,
  getLeadKanbanDropUpdates,
  getTaskKanbanDropUpdates,
  isTaskKanbanCancelConfirmation,
} from "@/lib/kanbanGrouping";
import { resolveProfessionalForProfessionalLead } from "@/lib/professionalResolver";
import { toMobileTask } from "@/mobile/lib/mappers";
import { filterTasksByScope } from "@/mobile/lib/tasks";
import { buildLeadTaskEntityFilter } from "@/hooks/usePendingTasksByLead";
import { buildProfessionalTaskRealtimeFilter } from "@/hooks/usePendingTasksByProfessional";
import { isWithinDateRange, toIstDayBoundaryIso } from "@/lib/dateRange";
import { matchesStaffAssignment } from "@/lib/staffIdentity";
import type { Task as LiveTask } from "@/hooks/useTasks";

/* -------------------------------------------------------------------------- */
/* Repository helpers                                                          */
/* -------------------------------------------------------------------------- */

const testFileDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testFileDir, "..", "..");

const readRepoFile = (relativePath: string): string =>
  fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

/**
 * Extracts the column names of a table's `Row` shape from the generated
 * Supabase types.
 */
function extractTableRowColumns(typesSource: string, table: string): Set<string> {
  const tableStart = typesSource.indexOf(`${table}: {`);
  expect(tableStart, `table "${table}" must exist in types.ts`).toBeGreaterThan(-1);

  const rowStart = typesSource.indexOf("Row: {", tableStart);
  expect(rowStart, `table "${table}" must have a Row shape`).toBeGreaterThan(-1);

  const afterRow = typesSource.slice(rowStart + "Row: {".length);
  const endMatch = /\n {8}\}/.exec(afterRow);
  const block = endMatch ? afterRow.slice(0, endMatch.index) : afterRow;

  const columns = new Set<string>();
  for (const line of block.split("\n")) {
    const match = /^ {10}([A-Za-z0-9_]+)\??:/.exec(line);
    if (match) columns.add(match[1]);
  }
  return columns;
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const IST_OFFSET = "+05:30";

// The calendar assertions below are IST-specific, so the suite pins the
// process timezone instead of inheriting whatever the CI host uses.
process.env.TZ = "Asia/Kolkata";

/** A fixed IST instant, so deadline assertions never depend on the host clock. */
const nowAt = (iso: string) => new Date(iso);

const staffMembers = [
  {
    id: "u-1",
    name: "Mandeep Singh",
    email: "mandeep@maharajamarble.com",
  },
];

const makeLiveTask = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "task-1",
    created_at: "2026-12-01T00:00:00Z",
    created_by: "Mandeep Singh",
    updated_at: "2026-12-01T00:00:00Z",
    title: "Follow up with the site team",
    description: null,
    type: "Follow-up Call",
    priority: "Medium",
    status: "Pending",
    assigned_to: "Mandeep Singh",
    due_date: "2026-12-02",
    due_time: null,
    lead_id: null,
    reminder: false,
    reminder_time: null,
    completed_at: null,
    is_starred: false,
    related_entity_type: null,
    related_entity_id: null,
    is_recurring: false,
    recurrence_frequency: null,
    recurrence_interval: 0,
    recurrence_days_of_week: null,
    recurrence_day_of_month: null,
    recurrence_month: null,
    recurrence_reset_from_completion: false,
    recurrence_end_type: "never",
    recurrence_end_date: null,
    recurrence_occurrences_limit: null,
    recurrence_occurrences_count: 0,
    parent_task_id: null,
    ...overrides,
  }) as LiveTask;

/* -------------------------------------------------------------------------- */
/* F1 — Schema contract guard                                                  */
/* -------------------------------------------------------------------------- */

describe("F1 — Schema contract guard", () => {
  it("never selects a non-existent leads.is_deleted column", () => {
    const sidebar = readRepoFile("src/components/shared/Sidebar.tsx");
    expect(sidebar).not.toMatch(/lead:leads\([^)]*is_deleted[^)]*\)/);
    expect(sidebar).not.toContain("leads(status, is_deleted)");
  });

  it("only selects columns that exist on the leads Row", () => {
    const sidebar = readRepoFile("src/components/shared/Sidebar.tsx");
    const types = readRepoFile("src/integrations/supabase/types.ts");
    const leadColumns = extractTableRowColumns(types, "leads");

    const match = /lead:leads\(([^)]*)\)/.exec(sidebar);
    expect(match, "Sidebar must join the lead relation").not.toBeNull();

    const selected = (match as RegExpExecArray)[1]
      .split(",")
      .map((column) => column.trim())
      .filter(Boolean);

    expect(selected.length).toBeGreaterThan(0);
    for (const column of selected) {
      expect(
        leadColumns.has(column),
        `leads.${column} must exist on the leads Row`,
      ).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* F1 — Task status and IST deadlines                                          */
/* -------------------------------------------------------------------------- */

describe("Task status calculation (IST deadlines)", () => {
  it("keeps a cancelled task cancelled even with a completion stamp", () => {
    expect(
      calculateTaskStatus({
        status: "Cancelled",
        completed_at: "2026-01-01T00:00:00Z",
        due_date: "2020-01-01",
      }),
    ).toBe("Cancelled");
  });

  it("treats a completed_at stamp as completed regardless of the stored status", () => {
    expect(
      calculateTaskStatus({
        status: "Pending",
        completed_at: "2026-01-01T00:00:00Z",
        due_date: "2099-01-01",
      }),
    ).toBe("Completed");
  });

  it("treats a lower-case stored status as completed", () => {
    expect(calculateTaskStatus({ status: "completed", due_date: "2099-01-01" })).toBe(
      "Completed",
    );
    expect(calculateTaskStatus({ status: "  COMPLETED ", due_date: "2099-01-01" })).toBe(
      "Completed",
    );
  });

  it("keeps a task without a due date pending", () => {
    expect(calculateTaskStatus({ status: "Pending", due_date: null })).toBe("Pending");
  });

  it("preserves a stored in-progress status even without a due date", () => {
    expect(calculateTaskStatus({ status: "In Progress", due_date: null })).toBe("In Progress");
    expect(calculateTaskStatus({ status: "in_progress", due_date: null })).toBe("In Progress");
    expect(calculateTaskStatus({ status: "in-progress", due_date: null })).toBe("In Progress");
  });

  it("marks a task overdue only after its IST deadline", () => {
    const task = { status: "Pending", due_date: "2026-12-01", due_time: "09:00" };
    expect(calculateTaskStatus(task, nowAt("2026-12-01T10:00:00+05:30"))).toBe("Overdue");
    expect(calculateTaskStatus(task, nowAt("2026-12-01T08:30:00+05:30"))).toBe("Pending");
  });

  it("uses the end of the IST calendar day for a date-only task", () => {
    const task = { status: "Pending", due_date: "2026-12-01" };
    expect(calculateTaskStatus(task, nowAt("2026-12-01T23:30:00+05:30"))).toBe("Pending");
    expect(calculateTaskStatus(task, nowAt("2026-12-02T00:30:00+05:30"))).toBe("Overdue");
  });

  it("does not crash or produce NaN on a malformed due time", () => {
    const task = { status: "Pending", due_date: "2026-12-01", due_time: "bad" };
    expect(() =>
      calculateTaskStatus(task, nowAt("2026-12-01T10:00:00+05:30")),
    ).not.toThrow();
    expect(calculateTaskStatus(task, nowAt("2026-12-01T10:00:00+05:30"))).toBe("Pending");

    const parsed = parseIstDueDateTimeMs("2026-12-01", "bad");
    expect(parsed).not.toBeNaN();
    expect(Number.isFinite(parsed as number)).toBe(true);
  });

  it("rejects an unparsable due date instead of returning NaN", () => {
    expect(parseIstDueDateTimeMs("not-a-date", "09:00")).toBeNull();
    expect(parseIstDueDateTimeMs("", "09:00")).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* F2 — Shared active-task count parity                                        */
/* -------------------------------------------------------------------------- */

describe("Shared active-task count predicate", () => {
  const base = {
    status: "Pending",
    due_date: "2099-01-01",
    is_deleted: false,
    lead: null as { status?: string | null; deleted_at?: string | null } | null,
  };

  it("excludes soft-deleted tasks", () => {
    expect(isCountableActiveTask({ ...base, is_deleted: true })).toBe(false);
  });

  it("excludes terminal calculated statuses", () => {
    expect(isCountableActiveTask({ ...base, status: "Cancelled" })).toBe(false);
    expect(isCountableActiveTask({ ...base, status: "Completed" })).toBe(false);
  });

  it("excludes a pending task that still carries a completion stamp", () => {
    expect(
      isCountableActiveTask({
        ...base,
        status: "Pending",
        completed_at: "2026-01-01T00:00:00Z",
      }),
    ).toBe(false);
  });

  it("excludes tasks whose joined lead is lost, pending_lost or deleted", () => {
    expect(isCountableActiveTask({ ...base, lead: { status: "lost" } })).toBe(false);
    expect(isCountableActiveTask({ ...base, lead: { status: "pending_lost" } })).toBe(false);
    expect(isCountableActiveTask({ ...base, lead: { status: "deleted" } })).toBe(false);
  });

  it("excludes tasks whose joined lead is soft-deleted", () => {
    expect(
      isCountableActiveTask({ ...base, lead: { status: "new", deleted_at: "2026-01-01T00:00:00Z" } }),
    ).toBe(false);
  });

  it("retains tasks whose lead is masked by RLS", () => {
    expect(isCountableActiveTask({ ...base, lead: null })).toBe(true);
  });

  it("retains a non-deleted task without a status", () => {
    expect(isCountableActiveTask({ ...base, status: null })).toBe(true);
  });

  it("retains a normal in-progress task", () => {
    expect(isCountableActiveTask({ ...base, status: "In Progress" })).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* F3 — Reminder scope and realtime array handling                             */
/* -------------------------------------------------------------------------- */

describe("Reminder assignee scope", () => {
  const aliases = ["Mandeep Singh", "mandeep@maharajamarble.com", "u-1"];

  it("normalises an alias list into a case-insensitive filter scope", () => {
    const scope = normalizeReminderAssignees(aliases);
    expect(scope.mode).toBe("filter");
    expect(scope.rawList).toHaveLength(3);
    expect(scope.lowerSet.has("mandeep singh")).toBe(true);
    expect(scope.lowerSet.has("mandeep@maharajamarble.com")).toBe(true);
    expect(scope.lowerSet.has("u-1")).toBe(true);
  });

  it("matches an alias regardless of the stored casing", () => {
    const scope = normalizeReminderAssignees(aliases);
    const check = (assignedTo: string) =>
      matchesReminderScope(
        { entity_type: "lead", entity_id: "lead-1", assigned_to: assignedTo },
        {
          entityType: undefined,
          entityId: undefined,
          assigneeMode: scope.mode,
          assigneeLowerSet: scope.lowerSet,
        },
      );

    expect(check("MANDEEP@MAHARAJAMARBLE.COM")).toBe(true);
    expect(check("Mandeep Singh")).toBe(true);
    expect(check("  mandeep singh  ")).toBe(true);
    expect(check("Other Staff")).toBe(false);
  });

  it("treats an empty alias list as matching nothing", () => {
    const scope = normalizeReminderAssignees([]);
    expect(scope.mode).toBe("none");
    expect(
      matchesReminderScope(
        { entity_type: "lead", entity_id: "lead-1", assigned_to: "Mandeep Singh" },
        {
          entityType: undefined,
          entityId: undefined,
          assigneeMode: scope.mode,
          assigneeLowerSet: scope.lowerSet,
        },
      ),
    ).toBe(false);
  });

  it("treats an undefined assignee list as matching everything", () => {
    const scope = normalizeReminderAssignees(undefined);
    expect(scope.mode).toBe("all");
    expect(
      matchesReminderScope(
        { entity_type: "lead", entity_id: "lead-1", assigned_to: "Anyone At All" },
        {
          entityType: undefined,
          entityId: undefined,
          assigneeMode: scope.mode,
          assigneeLowerSet: scope.lowerSet,
        },
      ),
    ).toBe(true);
  });

  it("still scopes by entity when an entity filter is present", () => {
    const scope = normalizeReminderAssignees(aliases);
    const inScope = matchesReminderScope(
      { entity_type: "lead", entity_id: "lead-1", assigned_to: "Mandeep Singh" },
      {
        entityType: "lead",
        entityId: "lead-1",
        assigneeMode: scope.mode,
        assigneeLowerSet: scope.lowerSet,
      },
    );
    const outOfScope = matchesReminderScope(
      { entity_type: "customer", entity_id: "lead-1", assigned_to: "Mandeep Singh" },
      {
        entityType: "lead",
        entityId: "lead-1",
        assigneeMode: scope.mode,
        assigneeLowerSet: scope.lowerSet,
      },
    );
    expect(inScope).toBe(true);
    expect(outOfScope).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* F4 — Kanban grouping and drop guards                                        */
/* -------------------------------------------------------------------------- */

interface KanbanRow {
  id: string;
  value: string | null | undefined;
}

const groupRows = (
  rows: KanbanRow[],
  baseColumns: { value: string; label: string }[],
) =>
  buildKanbanGroups<KanbanRow>({
    items: rows,
    baseColumns,
    getRawValue: (row) => row.value,
  });

describe("Kanban grouping never drops a record", () => {
  it("keeps a legacy status that the Control Panel does not know", () => {
    const rows = [{ id: "lead-1", value: "in-progress" }];
    const { groups } = groupRows(rows, [{ value: "in_progress", label: "In Progress" }]);
    expect(countKanbanGroupRecords(groups)).toBe(rows.length);
  });

  it("is independent of the order of the observed values", () => {
    const first = groupRows(
      [
        { id: "lead-1", value: "In Progress" },
        { id: "lead-2", value: "in-progress" },
      ],
      [],
    );
    const second = groupRows(
      [
        { id: "lead-2", value: "in-progress" },
        { id: "lead-1", value: "In Progress" },
      ],
      [],
    );
    expect(countKanbanGroupRecords(first.groups)).toBe(2);
    expect(countKanbanGroupRecords(second.groups)).toBe(2);
  });

  it("places every hostile value, including prototype keys", () => {
    const rows: KanbanRow[] = [
      { id: "a", value: null },
      { id: "b", value: undefined },
      { id: "c", value: " walk_in " },
      { id: "d", value: "__proto__" },
      { id: "e", value: "constructor" },
      { id: "f", value: "0" },
      { id: "g", value: "7" },
      { id: "h", value: "Urgent" },
      { id: "i", value: "" },
    ];
    const { groups, columns } = groupRows(rows, []);
    expect(countKanbanGroupRecords(groups)).toBe(rows.length);
    expect(columns.some((column) => column.value === "")).toBe(true);
    expect(groups.get("__proto__")).toHaveLength(1);
    expect(groups.get("constructor")).toHaveLength(1);
  });

  it("never rejects a distinct base column because a label collides", () => {
    const { columns } = groupRows(
      [{ id: "a", value: "alpha" }],
      [
        { value: "alpha", label: "Shared label" },
        { value: "beta", label: "Shared label" },
      ],
    );
    expect(columns.map((column) => column.value)).toContain("alpha");
    expect(columns.map((column) => column.value)).toContain("beta");
  });

  it("reconciles a record stored under a Control Panel display label", () => {
    const rows = [
      { id: "a", value: "field_visit" },
      { id: "b", value: "Field Visit" },
    ];
    const { groups } = groupRows(rows, [{ value: "field_visit", label: "Field Visit" }]);
    expect(countKanbanGroupRecords(groups)).toBe(2);
    expect(groups.get("field_visit")).toHaveLength(2);
  });

  it("adds an unspecified bucket for blank values in every group mode", () => {
    const { columns } = groupRows([{ id: "a", value: "   " }], []);
    const unspecified = columns.find((column) => column.value === "");
    expect(unspecified).toBeDefined();
    expect(unspecified?.label).toBe("Unspecified");
  });
});

describe("Kanban drop guards", () => {
  it("refuses to write the unspecified bucket", () => {
    expect(getTaskKanbanDropUpdates({ status: "Pending" }, "status", "")).toBeNull();
    expect(getLeadKanbanDropUpdates({ status: "new" }, "status", "")).toBeNull();
  });

  it("never persists the computed-only Overdue status", () => {
    expect(
      getTaskKanbanDropUpdates(
        { status: "Pending", due_date: "2020-01-01" },
        "status",
        "Overdue",
      ),
    ).toBeNull();
  });

  it("clears completed_at when a task leaves the completed column", () => {
    const updates = getTaskKanbanDropUpdates(
      {
        status: "Completed",
        completed_at: "2026-01-01T00:00:00Z",
        due_date: "2099-01-01",
      },
      "status",
      "Pending",
    );
    expect(updates).toEqual({ status: "Pending", completed_at: null });
  });

  it("asks for a confirmation before a task is cancelled", () => {
    const result = getTaskKanbanDropUpdates({ status: "Pending" }, "status", "Cancelled");
    expect(isTaskKanbanCancelConfirmation(result)).toBe(true);
  });

  it("resolves an assigned_to drop to a staff full name", () => {
    expect(
      getTaskKanbanDropUpdates(
        { assigned_to: "Someone Else" },
        "assigned_to",
        "mandeep@maharajamarble.com",
        staffMembers,
      ),
    ).toEqual({ assigned_to: "Mandeep Singh" });
  });

  it("refuses an assignee that cannot be resolved to a full name", () => {
    expect(
      getTaskKanbanDropUpdates(
        { assigned_to: "Someone Else" },
        "assigned_to",
        "unknown@example.com",
        staffMembers,
      ),
    ).toBeNull();
    expect(
      getLeadKanbanDropUpdates(
        { assigned_to: "Someone Else" },
        "assigned_to",
        "unknown@example.com",
        staffMembers,
      ),
    ).toBeNull();
  });

  it("refuses a non-numeric lead priority", () => {
    expect(getLeadKanbanDropUpdates({ priority: 3 }, "priority", "high")).toBeNull();
    expect(getLeadKanbanDropUpdates({ priority: 3 }, "priority", "7")).toEqual({ priority: 7 });
  });
});

/* -------------------------------------------------------------------------- */
/* F5 — PR #136 mobile identity guard parity                                   */
/* -------------------------------------------------------------------------- */

describe("PR #136 professional identity guard", () => {
  const activeProfessional = {
    id: "prof-1",
    phone: "9876543210",
    alternate_phone: null,
    status: "active",
  };

  it("does not resolve a homeowner designation", () => {
    expect(
      resolveProfessionalForProfessionalLead("homeowner", "9876543210", [activeProfessional]),
    ).toBeNull();
  });

  it("does not resolve an ambiguous phone match", () => {
    expect(
      resolveProfessionalForProfessionalLead("contractor", "9876543210", [
        activeProfessional,
        { id: "prof-2", phone: "9876543210", alternate_phone: null, status: "active" },
      ]),
    ).toBeNull();
  });

  it("does not resolve an inactive professional", () => {
    expect(
      resolveProfessionalForProfessionalLead("contractor", "9876543210", [
        { ...activeProfessional, status: "inactive" },
      ]),
    ).toBeNull();
  });

  it("resolves a single active matching phone", () => {
    expect(
      resolveProfessionalForProfessionalLead("contractor", "9876543210", [activeProfessional]),
    ).toBe("prof-1");
  });

  it("keeps the mobile lead screen free of the ad-hoc professional lookup", () => {
    const peopleScreens = readRepoFile("src/mobile/screens/PeopleScreens.tsx");
    expect(peopleScreens).not.toContain("(sourceProfessionals || [])[0]");

    const callSite = peopleScreens.indexOf("fetchAndResolveProfessionalForLead({");
    expect(callSite, "the mobile screen must use the shared resolver").toBeGreaterThan(-1);

    const afterCall = peopleScreens.slice(callSite);
    const depsMatch = /\n {2}\}, \[([^\]]*)\]\);/.exec(afterCall);
    expect(depsMatch, "the effect must declare its dependencies").not.toBeNull();
    expect((depsMatch as RegExpExecArray)[1]).not.toContain("professionals");
  });
});

/* -------------------------------------------------------------------------- */
/* F6 — Entity-type plural normalisation and the mobile "mine" scope           */
/* -------------------------------------------------------------------------- */

describe("Entity-type plural normalisation", () => {
  it("normalises a plural customer relation on the mobile task mapper", () => {
    const mobile = toMobileTask(
      makeLiveTask({
        related_entity_type: "customers",
        related_entity_id: "cust-1",
      }),
    );
    expect(mobile.customer_id).toBe("cust-1");
    expect(mobile.professional_id).toBeNull();
    expect(mobile.related_entity_type).toBe("customer");
  });

  it("normalises a plural professional relation on the mobile task mapper", () => {
    const mobile = toMobileTask(
      makeLiveTask({
        related_entity_type: "professionals",
        related_entity_id: "prof-1",
      }),
    );
    expect(mobile.professional_id).toBe("prof-1");
    expect(mobile.customer_id).toBeNull();
    expect(mobile.related_entity_type).toBe("professional");
  });

  it("keeps the lead task filter free of an impossible AND", () => {
    // `and(related_entity_type.eq.lead,related_entity_type.eq.leads,...)` can
    // never be true, so the plural variant would never match.
    expect(buildLeadTaskEntityFilter().split(",")).toEqual([
      "lead_id.not.is.null",
      "related_entity_type.eq.lead",
      "related_entity_type.eq.leads",
    ]);
  });

  it("keeps the professional realtime filter matching both spellings", () => {
    expect(buildProfessionalTaskRealtimeFilter()).toBe(
      "related_entity_type=in.(professional,professionals)",
    );
  });
});

describe("Mobile mine scope", () => {
  const tasks = [
    toMobileTask(makeLiveTask({ id: "task-name", assigned_to: "Mandeep Singh" })),
    toMobileTask(makeLiveTask({ id: "task-email", assigned_to: "mandeep@maharajamarble.com" })),
    toMobileTask(makeLiveTask({ id: "task-uuid", assigned_to: "u-1" })),
    toMobileTask(makeLiveTask({ id: "task-other", assigned_to: "Other Staff" })),
  ];

  it("matches tasks assigned by name, email or UUID", () => {
    const mine = filterTasksByScope(tasks, "mine", {
      id: "u-1",
      full_name: "Mandeep Singh",
      email: "mandeep@maharajamarble.com",
    });
    expect(mine.map((task) => task.id)).toEqual(["task-name", "task-email", "task-uuid"]);
  });

  it("returns every task for the team scope", () => {
    const team = filterTasksByScope(tasks, "team", {
      id: "u-1",
      full_name: "Mandeep Singh",
      email: "mandeep@maharajamarble.com",
    });
    expect(team).toHaveLength(tasks.length);
  });
});

/* -------------------------------------------------------------------------- */
/* F7 — Calendar and date-range guards                                         */
/* -------------------------------------------------------------------------- */

describe("Calendar and date-range guards", () => {
  it("runs the calendar assertions in IST", () => {
    expect(new Date(2026, 11, 1).getHours()).toBe(0);
    expect(new Date(2026, 11, 1).getTimezoneOffset()).toBe(-330);
  });

  it("emits explicit IST day boundaries", () => {
    expect(toIstDayBoundaryIso("2026-12-01", "start")).toBe("2026-12-01T00:00:00+05:30");
    expect(toIstDayBoundaryIso("2026-12-01", "end")).toBe("2026-12-01T23:59:59.999+05:30");
    expect(toIstDayBoundaryIso("2026-12-01", "start").endsWith("+05:30")).toBe(true);
  });

  it("supports a from-only range", () => {
    const range = { from: new Date(2026, 11, 1) };
    expect(isWithinDateRange("2026-12-01", range)).toBe(true);
    expect(isWithinDateRange("2026-12-15", range)).toBe(true);
    expect(isWithinDateRange("2026-11-30", range)).toBe(false);
  });

  it("supports a to-only range", () => {
    const range = { to: new Date(2026, 11, 31) };
    expect(isWithinDateRange("2026-12-31", range)).toBe(true);
    expect(isWithinDateRange("2026-01-01", range)).toBe(true);
    expect(isWithinDateRange("2027-01-01", range)).toBe(false);
  });

  it("keeps the end day inclusive", () => {
    const range = { from: new Date(2026, 11, 1), to: new Date(2026, 11, 31) };
    expect(isWithinDateRange("2026-12-01", range)).toBe(true);
    expect(isWithinDateRange("2026-12-31", range)).toBe(true);
    expect(isWithinDateRange("2026-11-30", range)).toBe(false);
    expect(isWithinDateRange("2027-01-01", range)).toBe(false);
  });

  it("returns everything when no range is given", () => {
    expect(isWithinDateRange("2026-12-01", null)).toBe(true);
    expect(isWithinDateRange("2026-12-01", {})).toBe(true);
  });
});

describe("Staff assignment matching", () => {
  it("matches a staff member by name, email and UUID", () => {
    expect(
      matchesStaffAssignment("Mandeep Singh", ["Mandeep Singh"], staffMembers),
    ).toBe(true);
    expect(
      matchesStaffAssignment("mandeep@maharajamarble.com", ["Mandeep Singh"], staffMembers),
    ).toBe(true);
    expect(matchesStaffAssignment("u-1", ["Mandeep Singh"], staffMembers)).toBe(true);
  });

  it("excludes null and blank assignees when staff filters are active", () => {
    expect(matchesStaffAssignment(null, ["Mandeep Singh"], staffMembers)).toBe(false);
    expect(matchesStaffAssignment("", ["Mandeep Singh"], staffMembers)).toBe(false);
    expect(matchesStaffAssignment("   ", ["Mandeep Singh"], staffMembers)).toBe(false);
  });

  it("excludes another staff member's task", () => {
    expect(matchesStaffAssignment("Other Staff", ["Mandeep Singh"], staffMembers)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* F8 — Literal SQL ILIKE and PostgREST filter escaping                         */
/* -------------------------------------------------------------------------- */

describe("Reminder ILIKE wildcard escaping", () => {
  it("escapes underscores in staff email aliases as literal characters", () => {
    expect(escapeSqlLikePattern("first_last@example.com")).toBe("first\\_last@example.com");
  });

  it("escapes percent, underscore and an existing backslash", () => {
    expect(escapeSqlLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
  });

  it("doubles SQL LIKE escape backslashes for a quoted PostgREST value", () => {
    expect(escapePostgrestIlikeOrValue("first_last@example.com")).toBe("first\\\\_last@example.com");
  });

  it("escapes quotes and both ILIKE wildcard characters together", () => {
    expect(escapePostgrestIlikeOrValue('a"b%c_d')).toBe('a\\"b\\\\%c\\\\_d');
  });

  it("keeps the fallback realtime channel independent of raw assignee aliases", () => {
    const remindersSource = readRepoFile("src/hooks/useReminders.ts");
    const channelStart = remindersSource.indexOf("const rawChannelName =");
    const channelEnd = remindersSource.indexOf("const unsubscribe =", channelStart);
    expect(channelStart).toBeGreaterThan(-1);
    expect(channelEnd).toBeGreaterThan(channelStart);
    const channelBlock = remindersSource.slice(channelStart, channelEnd);
    expect(channelBlock).toMatch(/const rawChannelName = `reminders-\$\{entityType \|\| 'all'\}-\$\{assigneeScope\.mode\}`;/);
    expect(channelBlock).not.toMatch(/\$\{\s*(?:assignedTo|assigneeScope\.rawList|assigneeScope\.key)\s*\}/);
  });
});
