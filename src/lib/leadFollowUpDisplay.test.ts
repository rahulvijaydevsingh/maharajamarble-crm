// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  formatLeadFollowUpDateIst,
  getIstDateKey,
  isLeadFollowUpOverdueIst,
  isSnoozedFollowUp,
  parseLeadFollowUpType,
} from "@/lib/leadFollowUpDisplay";

describe("lead follow-up display helpers", () => {
  it("formats UTC midnight as the same calendar date in IST and UTC host timezones", () => {
    const originalTimezone = process.env.TZ;
    try {
      process.env.TZ = "Asia/Kolkata";
      expect(formatLeadFollowUpDateIst("2027-01-05T00:00:00+00:00")).toBe("05 Jan 2027");
      process.env.TZ = "UTC";
      expect(formatLeadFollowUpDateIst("2027-01-05T00:00:00+00:00")).toBe("05 Jan 2027");
    } finally {
      if (originalTimezone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTimezone;
      }
    }
  });

  it("keeps date-only values on their calendar date and extracts IST date keys", () => {
    expect(formatLeadFollowUpDateIst("2027-01-05")).toBe("05 Jan 2027");
    expect(getIstDateKey("2027-01-05")).toBe("2027-01-05");
    expect(getIstDateKey("2027-01-04T19:00:00.000Z")).toBe("2027-01-05");
  });

  it("marks next follow-up overdue only when its IST calendar date is earlier than today", () => {
    const now = new Date("2026-12-23T00:30:00+05:30");
    expect(isLeadFollowUpOverdueIst("2026-12-23T00:00:00+00:00", now)).toBe(false);
    expect(isLeadFollowUpOverdueIst("2026-12-22T00:00:00+00:00", now)).toBe(true);
  });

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
