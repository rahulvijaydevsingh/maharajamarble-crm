import { beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock } = vi.hoisted(() => ({ fromMock: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: fromMock },
}));

import {
  performGlobalSearch,
  resolveGlobalSearchViewState,
  shouldRunGlobalSearch,
} from "@/hooks/useGlobalSearch";

type MockResponse = {
  data: Record<string, unknown>[] | null;
  error: unknown;
};

type MockQueryBuilder = {
  select: () => MockQueryBuilder;
  eq: (field: string, value: unknown) => MockQueryBuilder;
  neq: (field: string, value: unknown) => MockQueryBuilder;
  is: (field: string, value: unknown) => MockQueryBuilder;
  or: (filter: string) => MockQueryBuilder;
  limit: () => Promise<MockResponse>;
};

function fixture() {
  const rows: Record<string, Record<string, unknown>[]> = {
    leads: [
      {
        id: "l1",
        name: "Nipun",
        phone: "9876543210",
        status: "new",
      },
    ],
    customers: [
      {
        id: "c1",
        name: "Ruchi",
        phone: "9876500000",
      },
    ],
    professionals: [
      {
        id: "p1",
        name: "Architect",
        firm_name: "Studio",
      },
    ],
    tasks: [
      {
        id: "t1",
        title: "Call Nipun",
        status: "Pending",
      },
    ],
    quotations: [
      {
        id: "q1",
        quotation_number: "Q-1",
        client_name: "Nipun",
      },
    ],
  };

  const filters: Record<string, string[]> = {};
  const predicates: Record<string, Array<[string, string, unknown]>> = {};

  const mock = vi.fn((table: string): MockQueryBuilder => {
    const builder: MockQueryBuilder = {
      select: () => builder,
      eq: (field: string, value: unknown) => { (predicates[table] ??= []).push(["eq", field, value]); return builder; },
      neq: (field: string, value: unknown) => { (predicates[table] ??= []).push(["neq", field, value]); return builder; },
      is: (field: string, value: unknown) => { (predicates[table] ??= []).push(["is", field, value]); return builder; },
      or: (filter: string) => {
        (filters[table] ??= []).push(filter);
        return builder;
      },
      limit: async () => ({
        data: rows[table] ?? [],
        error: null,
      }),
    };

    return builder;
  });

  return { rows, filters, predicates, mock };
}

beforeEach(() => fromMock.mockReset());

describe("shared Global Search", () => {
  it("matches desktop result categories and ordering", async () => {
    const fixtureData = fixture();
    fromMock.mockImplementation(fixtureData.mock);

    const response = await performGlobalSearch("987");

    expect(response.hadError).toBe(false);
    expect(response.results.map((result) => result.type)).toEqual([
      "lead",
      "customer",
      "professional",
      "task",
      "quotation",
    ]);
    expect(response.results[0]).toMatchObject({
      id: "l1",
      secondary: "9876543210",
      url: "/leads?view=l1",
    });
  });

  it("trims whitespace and makes zero calls for whitespace-only input", async () => {
    expect(shouldRunGlobalSearch(true, "  ")).toBe(false);

    await expect(performGlobalSearch("  ")).resolves.toEqual({
      results: [],
      hadError: false,
    });

    expect(fromMock).not.toHaveBeenCalled();
  });

  it.each(["Sharma, Rajesh", "(987) 654"])(
    "quotes query so leads .or contains exactly nine conditions for %s",
    async (query) => {
      const fixtureData = fixture();
      fromMock.mockImplementation(fixtureData.mock);

      await performGlobalSearch(query);

      // The search filter is the last .or() on leads, after the
      // is_converted exclusion added by the active-lead hardening.
      const searchFilter = fixtureData.filters.leads.at(-1)!;
      expect(
        searchFilter.split(
          /,(?=(?:[^"]*"[^"]*")*[^"]*$)/,
        ),
      ).toHaveLength(9);
      expect(searchFilter).toContain(
        'ilike."%' + query + '%"',
      );
    },
  );

  it("escapes quote and backslash in filter values", async () => {
    const fixtureData = fixture();
    fromMock.mockImplementation(fixtureData.mock);

    await performGlobalSearch('A "quoted" \\ name');

    expect(fixtureData.filters.leads.at(-1)).toContain(
      'ilike."%A \\"quoted\\" \\\\ name%"',
    );
  });

  it("surfaces PostgREST response errors", async () => {
    const fixtureData = fixture();

    fromMock.mockImplementation((table: string): MockQueryBuilder => {
      const builder: MockQueryBuilder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        is: () => builder,
        or: () => builder,
        limit: async () =>
          table === "leads"
            ? { data: null, error: { message: "boom" } }
            : { data: fixtureData.rows[table] ?? [], error: null },
      };

      return builder;
    });

    expect((await performGlobalSearch("Nipun")).hadError).toBe(true);
  });

  it("surfaces thrown network errors", async () => {
    const fixtureData = fixture();

    fromMock.mockImplementation((table: string): MockQueryBuilder => {
      const builder: MockQueryBuilder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        is: () => builder,
        or: () => builder,
        limit: () =>
          table === "leads"
            ? Promise.reject(new Error("offline"))
            : Promise.resolve({
                data: fixtureData.rows[table] ?? [],
                error: null,
              }),
      };

      return builder;
    });

    await expect(performGlobalSearch("Nipun")).resolves.toMatchObject({
      hadError: true,
    });
  });

  it("does not query quotations when includeQuotations is false", async () => {
    const fixtureData = fixture();
    fromMock.mockImplementation(fixtureData.mock);

    const response = await performGlobalSearch("Nipun", true, false);

    expect(fromMock.mock.calls.map(([table]) => table)).toEqual([
      "leads",
      "customers",
      "professionals",
      "tasks",
    ]);
    expect(
      response.results.some((result) => result.type === "quotation"),
    ).toBe(false);
  });

  it("skips disabled and short queries", async () => {
    expect(shouldRunGlobalSearch(false, "Nipun")).toBe(false);
    expect(shouldRunGlobalSearch(true, "N")).toBe(false);

    await expect(performGlobalSearch("Nipun", false)).resolves.toEqual({
      results: [],
      hadError: false,
    });
    await expect(performGlobalSearch("N")).resolves.toEqual({
      results: [],
      hadError: false,
    });

    expect(fromMock).not.toHaveBeenCalled();
  });

  it("does not show no-results before the query has settled", () => {
    expect(
      resolveGlobalSearchViewState(true, "Nipun", false, 0, false),
    ).toEqual({
      shouldSearch: true,
      isSearching: true,
      showNoResults: false,
    });
  });

  it("shows no-results after a settled query returns zero rows", () => {
    expect(
      resolveGlobalSearchViewState(true, "Nipun", false, 0, true),
    ).toEqual({
      shouldSearch: true,
      isSearching: false,
      showNoResults: true,
    });
  });

  it('excludes soft-deleted leads and tasks from global search (including the "Gaurav jeet ji" regression)', async () => {
    const fixtureData = fixture();
    fromMock.mockImplementation(fixtureData.mock);

    await performGlobalSearch("Gaurav jeet ji");

    expect(fixtureData.predicates.leads).toEqual(expect.arrayContaining([
      ["neq", "status", "deleted"],
      ["is", "deleted_at", null],
    ]));
    expect(fixtureData.predicates.tasks).toEqual(expect.arrayContaining([
      ["eq", "is_deleted", false],
      ["is", "deleted_at", null],
      ["neq", "status", "deleted"],
    ]));
    // Converted leads are customers now and must never resurface as leads;
    // lost leads stay searchable so the result can route to Archive.
    expect(fixtureData.filters.leads).toContain(
      "is_converted.is.null,is_converted.eq.false",
    );
  });

  it("keeps the desktop lost-lead destination", async () => {
    const fixtureData = fixture();
    fixtureData.rows.leads[0].status = "lost";
    fromMock.mockImplementation(fixtureData.mock);

    const response = await performGlobalSearch("Nipun");

    expect(response.results[0].url).toBe(
      "/leads?archive=true&leadId=l1",
    );
  });
});
