export type LostLeadDeepLinkCleanup = "dialog-close" | "manual-tab-switch";

export interface LostLeadDeepLinkState {
  archiveRequested: boolean;
  leadId: string | null;
  effectiveTab: "active" | "archive";
  shouldLookupReadOnlyLostLead: boolean;
}

function normalizeSearch(search: string): string {
  return search.startsWith("?") ? search.slice(1) : search;
}

/** Parse the archive deep link without granting archive UI access. */
export function resolveLostLeadDeepLinkState(
  search: string,
  canViewArchive: boolean,
): LostLeadDeepLinkState {
  const params = new URLSearchParams(normalizeSearch(search));
  const archiveRequested = params.get("archive") === "true";
  const rawLeadId = params.get("leadId");
  const trimmedLeadId = rawLeadId ? rawLeadId.trim() : "";
  const leadId = trimmedLeadId.length > 0 ? trimmedLeadId : null;

  return {
    archiveRequested,
    leadId,
    effectiveTab: canViewArchive && archiveRequested ? "archive" : "active",
    shouldLookupReadOnlyLostLead:
      !canViewArchive && archiveRequested && leadId !== null,
  };
}

/**
 * Remove the deep-link parameters after the dialog closes or a user changes
 * tabs. Other query parameters are preserved and the result has no leading ?.
 */
export function cleanLostLeadDeepLinkSearch(
  search: string,
  action: LostLeadDeepLinkCleanup,
): string {
  const params = new URLSearchParams(normalizeSearch(search));
  params.delete("leadId");
  if (action === "manual-tab-switch") {
    params.delete("archive");
  }
  return params.toString();
}
