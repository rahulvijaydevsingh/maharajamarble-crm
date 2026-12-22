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

  it("refreshes id-only DELETE events only for a link loaded by this profile", () => {
    expect(shouldRefreshLeadProfessionalLinks(
      "lead-1", "DELETE", null, { id: "link-1" }, new Set(["link-1"]),
    )).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks(
      "lead-1", "DELETE", null, { id: "link-1" }, new Set(["link-2"]),
    )).toBe(false);
  });

  it("refreshes an empty DELETE payload only when this profile has loaded links", () => {
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, {}, new Set(["link-1"]))).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, {}, new Set())).toBe(false);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, {})).toBe(false);
  });

  it("continues refreshing DELETE events that include the matching lead id", () => {
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, { lead_id: "lead-1" })).toBe(true);
    expect(shouldRefreshLeadProfessionalLinks("lead-1", "DELETE", null, { lead_id: "lead-2" })).toBe(false);
  });

  it("returns only unique linked professional ids missing from the shared context", () => {
    expect(getMissingProfessionalIds(
      [{ professional_id: "pro-1" }, { professional_id: "pro-2" }, { professional_id: "pro-1" }],
      ["pro-2"],
    )).toEqual(["pro-1"]);
  });
});
