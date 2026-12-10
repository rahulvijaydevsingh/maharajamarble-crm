import { describe, expect, it } from "vitest";
import {
  dedupeRoleUserIds,
  resolveActiveProfilesByRoles,
  toNotifiableProfiles,
} from "./staffRecipients";

interface FakeCall {
  table: string;
  filters: string[];
}

/** A minimal stand-in for the Supabase query builder used by the resolver. */
function createFakeSupabase(roleRows: unknown, profileRows: unknown) {
  const calls: FakeCall[] = [];
  const client = {
    from(table: string) {
      const call: FakeCall = { table, filters: [] };
      calls.push(call);
      const builder = {
        select(columns: string) {
          call.filters.push("select:" + columns);
          return builder;
        },
        in(column: string, values: unknown[]) {
          call.filters.push("in:" + column + ":" + JSON.stringify(values));
          return builder;
        },
        eq(column: string, value: unknown) {
          call.filters.push("eq:" + column + ":" + String(value));
          return builder;
        },
        then(onFulfilled: (value: unknown) => unknown) {
          const data = table === "user_roles" ? roleRows : profileRows;
          return Promise.resolve({ data, error: null }).then(onFulfilled);
        },
      };
      return builder;
    },
  };
  return { client, calls };
}

describe("dedupeRoleUserIds", () => {
  it("keeps every user id only once", () => {
    expect(
      dedupeRoleUserIds([
        { user_id: "user-1" },
        { user_id: "user-2" },
        { user_id: "user-1" },
      ]),
    ).toEqual(["user-1", "user-2"]);
  });

  it("ignores blank and malformed rows", () => {
    expect(dedupeRoleUserIds([{ user_id: "" }, { user_id: "  " }, { user_id: 7 }, null, "x"])).toEqual([]);
    expect(dedupeRoleUserIds(null)).toEqual([]);
  });
});

describe("toNotifiableProfiles", () => {
  it("drops rows without an id or an email and de-duplicates the rest", () => {
    expect(
      toNotifiableProfiles([
        { id: "user-1", email: "one@example.com" },
        { id: "user-1", email: "one@example.com" },
        { id: "", email: "blank@example.com" },
        { id: "user-2", email: "" },
      ]),
    ).toEqual([{ id: "user-1", email: "one@example.com" }]);
  });
});

describe("resolveActiveProfilesByRoles", () => {
  it("resolves the active profiles of the role holders in two steps", async () => {
    const { client, calls } = createFakeSupabase(
      [{ user_id: "user-1" }, { user_id: "user-2" }, { user_id: "user-1" }],
      [
        { id: "user-1", email: "one@example.com" },
        { id: "user-2", email: "two@example.com" },
      ],
    );

    const profiles = await resolveActiveProfilesByRoles(client, ["admin", "super_admin"]);

    expect(profiles).toEqual([
      { id: "user-1", email: "one@example.com" },
      { id: "user-2", email: "two@example.com" },
    ]);
    // Two plain queries — never an embedded relationship that would fail with PGRST200.
    expect(calls.map((call) => call.table)).toEqual(["user_roles", "profiles"]);
    expect(calls[0].filters).toContain('in:role:["admin","super_admin"]');
    expect(calls[1].filters).toContain("eq:is_active:true");
    expect(calls[1].filters).toContain('in:id:["user-1","user-2"]');
  });

  it("returns nothing when no role is requested", async () => {
    const { client, calls } = createFakeSupabase([{ user_id: "user-1" }], []);
    expect(await resolveActiveProfilesByRoles(client, [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("returns nothing when nobody holds the role", async () => {
    const { client, calls } = createFakeSupabase([], []);
    expect(await resolveActiveProfilesByRoles(client, ["admin"])).toEqual([]);
    expect(calls.map((call) => call.table)).toEqual(["user_roles"]);
  });
});
