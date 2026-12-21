import { describe, expect, it } from "vitest";
import {
  getMissingProfessionalIds,
  shouldRefreshLeadProfessionalLinks,
} from "@/lib/leadProfessionalProfileState";

describe("lead professional profile refresh", () => {
  it("refreshes for matching lead rows and ignores unrelated inserts", () => {
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "INSERT", { lead_id: "lead-1" }, null)).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "UPDATE", { lead_id: "lead-2" }, { lead_id: "lead-1" })).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "INSERT", { lead_id: "lead-2" }, null)).toBe(false);
  });

  it("refreshes only for a matching DELETE when the full old row is published", () => {
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, { lead_id: "lead-1" })).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, { lead_id: "lead-2" })).toBe(false);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, {})).toBe(false);
  });

  it("returns only unique linked professional ids missing from the shared context", () => {
    expect(getMissingProfessionalIds(
      [{ professional_id: "pro-1" }, { professional_id: "pro-2" }, { professional_id: "pro-1" }],
      ["pro-2"],
    )).toEqual(["pro-1"]);
  });
});
