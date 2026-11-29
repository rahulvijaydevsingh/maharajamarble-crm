import { beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock } = vi.hoisted(() => ({ fromMock: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: fromMock } }));

import { performGlobalSearch, shouldRunGlobalSearch } from "@/hooks/useGlobalSearch";

const rows: Record<string, Array<Record<string, any>>> = {
  leads: [{ id: "lead-1", name: "Nipun", phone: "9876543210", alternate_phone: "9123456789", email: "lead@example.com", status: "new" }],
  customers: [{ id: "customer-1", name: "Ruchi", phone: "9876500000", email: null }],
  professionals: [{ id: "pro-1", name: "Architect", phone: "9876511111", firm_name: "Studio" }],
  tasks: [{ id: "task-1", title: "Call Nipun", status: "Pending" }],
  quotations: [{ id: "quote-1", quotation_number: "Q-001", client_name: "Nipun" }]
};

let filters: Record<string, string>;

function queryBuilder(table: string) {
  const builder: Record<string, any> = {};
  builder.select = vi.fn(() => builder);
  builder.or = vi.fn((filter: string) => {
    filters[table] = filter;
    return builder;
  });
  builder.limit = vi.fn().mockResolvedValue({ data: rows[table] });
  return builder;
}

beforeEach(() => {
  filters = {};
  fromMock.mockReset();
  fromMock.mockImplementation((table: string) => queryBuilder(table));
});

describe("shared Desktop/Mobile Global Search", () => {
  it("matches leads, customers, professionals, tasks and phones using Desktop fields and ordering", async () => {
    const results = await performGlobalSearch("987");

    expect(fromMock.mock.calls.map(([table]) => table)).toEqual([
      "leads", "customers", "professionals", "tasks", "quotations"
    ]);
    expect(results.map((result) => result.type)).toEqual([
      "lead", "customer", "professional", "task", "quotation"
    ]);
    expect(results[0]).toMatchObject({
      id: "lead-1",
      secondary: "9876543210",
      url: "/leads?view=lead-1"
    });
    expect(results[3]).toMatchObject({ id: "task-1", url: "/tasks?view=task-1" });

    expect(filters.leads).toContain("name.ilike.%987%");
    expect(filters.leads).toContain("phone.ilike.%987%");
    expect(filters.leads).toContain("alternate_phone.ilike.%987%");
    expect(filters.customers).toContain("phone.ilike.%987%");
    expect(filters.professionals).toContain("alternate_phone.ilike.%987%");
    expect(filters.tasks).toContain("title.ilike.%987%");
    expect(filters.tasks).toContain("description.ilike.%987%");
  });

  it("preserves Desktop's lost-lead archive destination", async () => {
    rows.leads[0].status = "lost";
    const results = await performGlobalSearch("Nipun");
    expect(results[0].url).toBe("/leads?archive=true&leadId=lead-1");
    rows.leads[0].status = "new";
  });

  it("returns empty and performs no Supabase work while disabled", async () => {
    expect(shouldRunGlobalSearch(false, "Nipun")).toBe(false);
    await expect(performGlobalSearch("Nipun", false)).resolves.toEqual([]);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("returns empty without queries for blank or one-character queries", async () => {
    expect(shouldRunGlobalSearch(true, "")).toBe(false);
    expect(shouldRunGlobalSearch(true, "N")).toBe(false);
    await expect(performGlobalSearch("")).resolves.toEqual([]);
    await expect(performGlobalSearch("N")).resolves.toEqual([]);
    expect(fromMock).not.toHaveBeenCalled();
  });
});
