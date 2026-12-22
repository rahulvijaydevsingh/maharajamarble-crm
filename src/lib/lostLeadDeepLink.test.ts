import { describe, expect, it } from "vitest";
import {
  cleanLostLeadDeepLinkSearch,
  resolveLostLeadDeepLinkState,
} from "./lostLeadDeepLink";

describe("lost lead deep links", () => {
  it("routes Admin and Manager archive links to the archive tab", () => {
    expect(
      resolveLostLeadDeepLinkState("?archive=true&leadId=lead-1", true),
    ).toEqual({
      archiveRequested: true,
      leadId: "lead-1",
      effectiveTab: "archive",
      shouldLookupReadOnlyLostLead: false,
    });
  });

  it("requests a read-only lost-lead lookup for non-admin archive links", () => {
    expect(
      resolveLostLeadDeepLinkState("?archive=true&leadId=lead-2", false),
    ).toEqual({
      archiveRequested: true,
      leadId: "lead-2",
      effectiveTab: "active",
      shouldLookupReadOnlyLostLead: true,
    });
  });

  it("removes only leadId when the details dialog closes", () => {
    expect(
      cleanLostLeadDeepLinkSearch(
        "?archive=true&leadId=lead-3&from=global-search",
        "dialog-close",
      ),
    ).toBe("archive=true&from=global-search");
  });

  it("removes both archive parameters after a manual tab switch", () => {
    expect(
      cleanLostLeadDeepLinkSearch(
        "?archive=true&leadId=lead-4&from=global-search",
        "manual-tab-switch",
      ),
    ).toBe("from=global-search");
  });

  it("treats missing, blank, or invalid parameters as an active-tab route", () => {
    expect(resolveLostLeadDeepLinkState("", true).effectiveTab).toBe("active");
    expect(
      resolveLostLeadDeepLinkState("?archive=TRUE&leadId=lead-5", false)
        .shouldLookupReadOnlyLostLead,
    ).toBe(false);
    expect(
      resolveLostLeadDeepLinkState("?archive=true&leadId=%20%20", false),
    ).toEqual({
      archiveRequested: true,
      leadId: null,
      effectiveTab: "active",
      shouldLookupReadOnlyLostLead: false,
    });
  });
});
