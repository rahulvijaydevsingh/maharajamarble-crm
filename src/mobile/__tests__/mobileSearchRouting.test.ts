import { describe, expect, it } from "vitest";

import { resolveMobileSearchDestination } from "@/mobile/routing/mobileSearchRouting";
import { FULL_CRM_TARGETS, resolveFullCrmTarget } from "@/mobile/routing/handoffHelper";

describe("mobile Global Search destinations", () => {
  it("maps Desktop lead, customer, professional, task and message URLs to native routes", () => {
    expect(resolveMobileSearchDestination("/leads?view=lead-1")).toBe("/m/people/lead/lead-1");
    expect(resolveMobileSearchDestination("/customers?view=customer-1")).toBe("/m/people/customer/customer-1");
    expect(resolveMobileSearchDestination("/professionals?view=pro-1")).toBe("/m/people/professional/pro-1");
    expect(resolveMobileSearchDestination("/tasks?view=task-1")).toBe("/m/work/task-1");
    expect(resolveMobileSearchDestination("/messages")).toBe("/m/messages");
    expect(resolveMobileSearchDestination("/")).toBe("/m/today");
  });

  it("preserves the selected record for Desktop archived/lost lead results", () => {
    expect(resolveMobileSearchDestination("/leads?archive=true&leadId=lost-1")).toBe("/m/people/lead/lost-1");
  });

  it("maps Desktop-only pages through canonical FULL_CRM_TARGETS handoff codes", () => {
    const cases = [
      ["/quotations?view=q-1", "quotations", FULL_CRM_TARGETS.quotations],
      ["/calendar", "calendar", FULL_CRM_TARGETS.calendar],
      ["/todo-lists", "todo-lists", FULL_CRM_TARGETS.todoLists],
      ["/settings", "settings", FULL_CRM_TARGETS.settings],
      ["/automation", "automation", FULL_CRM_TARGETS.automation],
      ["/hr/attendance", "attendance", FULL_CRM_TARGETS.attendance],
      ["/performance", "performance", FULL_CRM_TARGETS.performance],
      ["/api-docs", "api-docs", FULL_CRM_TARGETS.apiDocs]
    ] as const;

    for (const [path, code, target] of cases) {
      expect(resolveMobileSearchDestination(path)).toBe("/m/handoff/" + code);
      expect(resolveFullCrmTarget(code)).toEqual(target);
    }
  });

  it("fails closed for unknown and unsafe paths without bypassing the handoff allowlist", () => {
    for (const path of [
      "/not-a-route",
      "/../settings",
      "/%2e%2e/settings",
      "/%2F%2Fevil.example",
      "//evil.example/path",
      "https://evil.example/leads",
      "javascript:alert(1)",
      "/\\\\evil.example",
      "/leads?view=..",
      "/leads?view=evil%2Fsegment",
      "/leads?archive=true&leadId=.."
    ]) {
      expect(resolveMobileSearchDestination(path)).toBe("/m/today");
    }
  });
});
