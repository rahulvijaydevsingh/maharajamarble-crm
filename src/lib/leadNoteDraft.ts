const getDraftStorageKey = (leadId: string): string =>
  "mm_crm_lead_note_draft_" + leadId;

/** Read a note draft safely when sessionStorage is unavailable or blocked. */
export function restoreLeadNoteDraft(leadId: string): string {
  if (!leadId) return "";
  try {
    if (typeof sessionStorage === "undefined") return "";
    return sessionStorage.getItem(getDraftStorageKey(leadId)) ?? "";
  } catch {
    return "";
  }
}

/** Save non-empty drafts and remove empty or whitespace-only drafts. */
export function saveLeadNoteDraft(leadId: string, value: string): boolean {
  if (!leadId) return false;
  try {
    if (typeof sessionStorage === "undefined") return false;
    const key = getDraftStorageKey(leadId);
    if (!value.trim()) {
      sessionStorage.removeItem(key);
      return true;
    }
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Explicitly discard a draft without allowing storage failures to escape. */
export function clearLeadNoteDraft(leadId: string): boolean {
  if (!leadId) return false;
  try {
    if (typeof sessionStorage === "undefined") return false;
    sessionStorage.removeItem(getDraftStorageKey(leadId));
    return true;
  } catch {
    return false;
  }
}
