// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  formatLeadFollowUpDateIst,
  isSnoozedFollowUp,
  parseLeadFollowUpType,
} from "@/lib/leadFollowUpDisplay";

describe("lead follow-up display helpers", () => {
  it("formats an instant after midnight IST without a host-timezone shift", () => {
    expect(formatLeadFollowUpDateIst("2026-12-20T19:00:00.000Z")).toBe("21 Dec 2026");
  });

  it("formats the 05:29 IST boundary on the same India calendar date", () => {
    expect(formatLeadFollowUpDateIst("2026-12-20T23:59:00.000Z")).toBe("21 Dec 2026");
  });

  it("parses only the constrained follow-up type vocabulary", () => {
    expect(parseLeadFollowUpType("snoozed")).toBe("snoozed");
    expect(parseLeadFollowUpType(" ACTIVITY ")).toBe("activity");
    expect(parseLeadFollowUpType("task_updated")).toBeNull();
    expect(parseLeadFollowUpType(null)).toBeNull();
  });

  it("identifies a snoozed follow-up for the semantic badge", () => {
    expect(isSnoozedFollowUp("snoozed")).toBe(true);
    expect(isSnoozedFollowUp("completed")).toBe(false);
    expect(isSnoozedFollowUp(undefined)).toBe(false);
  });

  it.each([null, undefined, "", "not-a-date"])(
    "returns a dash for invalid or absent date %s",
    (value) => expect(formatLeadFollowUpDateIst(value)).toBe("-"),
  );
});
