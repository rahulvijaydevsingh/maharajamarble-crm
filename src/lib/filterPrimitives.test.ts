import { describe, expect, it } from "vitest";
import {
  addDaysToDateString,
  getIstDateString,
  isWithinDateRange,
  parseCalendarDateLocal,
  toIstDayBoundaryIso,
} from "./dateRange";
import {
  getEntityTypeVariants,
  isEntityTypeMatch,
  normalizeEntityType,
} from "./entityType";
import {
  buildAssigneeFilterOptions,
  getStaffAliases,
  matchesStaffAssignment,
  resolveToFullName,
  StaffIdentityRecord,
  UNASSIGNED_FILTER_VALUE,
} from "./staffIdentity";
import { fetchAllPages } from "./supabasePagination";
import {
  isCancelledTaskStatus,
  isCompletedTaskStatus,
  isTerminalTaskStatus,
} from "./taskTerminal";

describe("dateRange (IST-safe calendar boundaries)", () => {
  it("parses YYYY-MM-DD as local midnight and rejects invalid calendar dates", () => {
    const parsed = parseCalendarDateLocal("2026-11-29");
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(10);
    expect(parsed?.getDate()).toBe(29);
    expect(parsed?.getHours()).toBe(0);
    expect(parseCalendarDateLocal("2026-02-30")).toBeNull();
  });

  it("includes end-date records for both YYYY-MM-DD and full timestamps", () => {
    const from = new Date(2026, 10, 28, 0, 0, 0, 0);
    const to = new Date(2026, 10, 29, 0, 0, 0, 0);
    expect(isWithinDateRange("2026-11-29", { from, to })).toBe(true);
    expect(
      isWithinDateRange(new Date(2026, 10, 29, 18, 45, 0, 0), { from, to }),
    ).toBe(true);
    expect(isWithinDateRange("2026-11-30", { from, to })).toBe(false);
  });

  it("supports one-sided From-only, To-only, and auto-swapped ranges", () => {
    const day28 = new Date(2026, 10, 28, 0, 0, 0, 0);
    const day29 = new Date(2026, 10, 29, 0, 0, 0, 0);
    expect(isWithinDateRange("2026-11-29", { from: day29 })).toBe(true);
    expect(isWithinDateRange("2026-11-28", { from: day29 })).toBe(false);
    expect(isWithinDateRange("2026-11-28", { to: day28 })).toBe(true);
    expect(isWithinDateRange("2026-11-29", { to: day28 })).toBe(false);
    expect(isWithinDateRange("2026-11-29", { from: day29, to: day28 })).toBe(
      true,
    );
  });

  it("computes IST date string accurately across UTC midnight boundary", () => {
    // 2026-11-28T19:00:00Z === 2026-11-29 00:30:00 IST
    expect(getIstDateString(new Date("2026-11-28T19:00:00.000Z"))).toBe(
      "2026-11-29",
    );
    expect(addDaysToDateString("2026-11-30", 1)).toBe("2026-12-01");
    expect(toIstDayBoundaryIso("2026-11-29", "start")).toBe(
      "2026-11-29T00:00:00+05:30",
    );
    expect(toIstDayBoundaryIso("2026-11-29", "end")).toBe(
      "2026-11-29T23:59:59.999+05:30",
    );
  });
});

describe("staffIdentity (INVARIANT-04 & alias resolution)", () => {
  const staff: StaffIdentityRecord[] = [
    {
      id: "7f54351c-fa8b-43d1-8671-93994ea4ef05",
      full_name: "Nipun Tantia",
      email: "nipuntantia@maharajamarble.com",
    },
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Mandeep Singh",
      email: "mandeep@maharajamarble.com",
    },
  ];

  it("canonicalizes UUID and email to full_name and blocks unresolved email/UUID", () => {
    expect(
      resolveToFullName("7f54351c-fa8b-43d1-8671-93994ea4ef05", staff, "Staff"),
    ).toBe("Nipun Tantia");
    expect(
      resolveToFullName("nipuntantia@maharajamarble.com", staff, "Staff"),
    ).toBe("Nipun Tantia");
    expect(resolveToFullName("unknown@example.com", staff, "Unassigned")).toBe(
      "Unassigned",
    );
    expect(
      resolveToFullName(
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        staff,
        "Unassigned",
      ),
    ).toBe("Unassigned");
  });

  it("matches full_name, email, UUID aliases, and explicit Unassigned", () => {
    expect(
      getStaffAliases("Nipun Tantia", staff),
    ).toEqual(
      expect.arrayContaining([
        "Nipun Tantia",
        "nipuntantia@maharajamarble.com",
        "7f54351c-fa8b-43d1-8671-93994ea4ef05",
      ]),
    );
    expect(
      matchesStaffAssignment(
        "nipuntantia@maharajamarble.com",
        ["Nipun Tantia"],
        staff,
      ),
    ).toBe(true);
    expect(
      matchesStaffAssignment(
        "7f54351c-fa8b-43d1-8671-93994ea4ef05",
        ["Nipun Tantia"],
        staff,
      ),
    ).toBe(true);
    expect(
      matchesStaffAssignment("", [UNASSIGNED_FILTER_VALUE], staff),
    ).toBe(true);
    expect(
      matchesStaffAssignment("Nipun Tantia", [UNASSIGNED_FILTER_VALUE], staff),
    ).toBe(false);
  });

  it("builds deduplicated options including Unassigned when blank rows exist", () => {
    const opts = buildAssigneeFilterOptions(
      [
        { assigned_to: "7f54351c-fa8b-43d1-8671-93994ea4ef05" },
        { assigned_to: "" },
        { assigned_to: "Legacy Staff" },
      ],
      staff,
    );
    expect(opts.map((o) => o.value)).toEqual([
      "Legacy Staff",
      "Mandeep Singh",
      "Nipun Tantia",
      UNASSIGNED_FILTER_VALUE,
    ]);
  });
});

describe("entityType, taskTerminal & supabasePagination", () => {
  it("normalizes singular and legacy plural entity types", () => {
    expect(normalizeEntityType("customers")).toBe("customer");
    expect(normalizeEntityType("LEAD")).toBe("lead");
    expect(isEntityTypeMatch("customers", "customer")).toBe(true);
    expect(getEntityTypeVariants("customer")).toEqual([
      "customer",
      "customers",
    ]);
  });

  it("identifies terminal task statuses case-insensitively", () => {
    expect(isCancelledTaskStatus("Cancelled")).toBe(true);
    expect(isCompletedTaskStatus("completed")).toBe(true);
    expect(isTerminalTaskStatus("Cancelled")).toBe(true);
    expect(isTerminalTaskStatus("Pending")).toBe(false);
  });

  it("paginates multi-page PostgREST queries until a short page is returned", async () => {
    const pages = [[1, 2], [3, 4], [5]];
    let calls = 0;
    const res = await fetchAllPages(
      async () => ({ data: pages[calls++] ?? [], error: null }),
      { pageSize: 2 },
    );
    expect(res.error).toBeNull();
    expect(res.data).toEqual([1, 2, 3, 4, 5]);
    expect(calls).toBe(3);
  });
});
