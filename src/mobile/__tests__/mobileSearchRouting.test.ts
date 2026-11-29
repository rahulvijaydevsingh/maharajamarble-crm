import { describe, expect, it } from "vitest";

import { resolveMobileSearchDestination } from "@/mobile/routing/mobileSearchRouting";

describe("mobile search destinations", () => {
  it("returns native mobile destinations for supported desktop routes", () => {
    expect(resolveMobileSearchDestination("/leads?view=l1")).toEqual({
      kind: "mobile",
      path: "/m/people/lead/l1",
    });
    expect(resolveMobileSearchDestination("/customers?view=c1")).toEqual({
      kind: "mobile",
      path: "/m/people/customer/c1",
    });
    expect(resolveMobileSearchDestination("/professionals?view=p1")).toEqual({
      kind: "mobile",
      path: "/m/people/professional/p1",
    });
    expect(resolveMobileSearchDestination("/tasks?view=t1")).toEqual({
      kind: "mobile",
      path: "/m/work/t1",
    });
    expect(resolveMobileSearchDestination("/messages")).toEqual({
      kind: "mobile",
      path: "/m/messages",
    });
    expect(resolveMobileSearchDestination("/")).toEqual({
      kind: "mobile",
      path: "/m/today",
    });
    expect(
      resolveMobileSearchDestination("/leads?archive=true&leadId=lost1"),
    ).toEqual({
      kind: "mobile",
      path: "/m/people/lead/lost1",
    });
  });

  it("uses canonical desktop handoff codes including quotations without a mobile handoff dead-end", () => {
    const routes = [
      ["/quotations", "quotations"],
      ["/calendar", "calendar"],
      ["/todo-lists", "todo-lists"],
      ["/settings", "settings"],
      ["/automation", "automation"],
      ["/hr/attendance", "attendance"],
      ["/performance", "performance"],
      ["/api-docs", "api-docs"],
    ] as const;

    routes.forEach(([path, targetCode]) => {
      expect(resolveMobileSearchDestination(path)).toEqual({
        kind: "desktop_handoff",
        targetCode,
      });
    });
  });

  it("fails closed for eleven hostile paths and identifiers", () => {
    const hostilePaths = [
      "/not-a-route",
      "/../settings",
      "/%2e%2e/settings",
      "/%2F%2Fevil.example",
      "//evil.example/path",
      "https://evil.example/leads",
      "javascript:alert(1)",
      "/\\evil.example",
      "/leads?view=..",
      "/leads?view=evil%2Fsegment",
      "/leads?archive=true&leadId=..",
    ];

    hostilePaths.forEach((path) => {
      expect(resolveMobileSearchDestination(path)).toEqual({
        kind: "mobile",
        path: "/m/today",
      });
    });
  });
});
