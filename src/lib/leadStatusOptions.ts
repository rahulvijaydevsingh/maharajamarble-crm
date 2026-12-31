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
