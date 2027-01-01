/**
 * Manual lead-status selection rules.
 *
 * A manual status picker must never be able to mark a lead `won` without a
 * customer. `won` is owned by the Convert to Customer flow, so the manual
 * pickers hide `won` unless the lead already is `won` (the existing value is
 * always shown, never deleted).
 */

export const MANUAL_WON_BLOCKED_HINT = "Use Convert to Customer to mark a lead Won";

/** True when a manual status picker may offer `status` for a lead. */
export function isManualLeadStatusSelectable(
  status: string | null | undefined,
  currentStatus: string | null | undefined,
): boolean {
  const candidate = (status ?? "").trim().toLowerCase();
  if (candidate !== "won") return true;
  return (currentStatus ?? "").trim().toLowerCase() === "won";
}

/** Filters status options for a manual picker, keeping the current status. */
export function filterManualLeadStatusOptions<T extends { value: string }>(
  options: readonly T[],
  currentStatus: string | null | undefined,
): T[] {
  return options.filter((option) => isManualLeadStatusSelectable(option.value, currentStatus));
}

/**
 * True only for an active, live lead that can be moved to Deal Ready.
 * Deleted, converted and terminal leads (won, lost, pending_lost, deleted)
 * must never offer Convert to Deal.
 */
export function isLeadEligibleForDealReady(
  lead: { status?: string | null; is_converted?: boolean | null; deleted_at?: string | null } | null | undefined,
): boolean {
  if (!lead) return false;
  if (lead.deleted_at != null) return false;
  if (lead.is_converted === true) return false;
  const status = String(lead.status ?? "").trim().toLowerCase();
  return !["won", "lost", "pending_lost", "deleted"].includes(status);
}

/** True when a realtime lead row belongs in the Active Leads list. */
export function isActiveLeadRow(
  row: { status?: string | null; is_converted?: boolean | null; deleted_at?: string | null } | null | undefined,
): boolean {
  if (!row) return false;
  if (row.deleted_at != null) return false;
  if (row.is_converted === true) return false;
  const status = String(row.status ?? "").trim().toLowerCase();
  return !["lost", "deleted", "won"].includes(status);
}
