import { UNSPECIFIED_FILTER_VALUE } from "@/lib/filterOptions";

export const UNSPECIFIED_OPTION_LABEL = "Unspecified";

/**
 * Resolves the label shown for a filter option value.
 *
 * The "__unspecified__" sentinel is an internal filter token and must never be
 * rendered raw in the UI; it is always displayed as "Unspecified".
 */
export function filterOptionLabel(option: string, label?: string): string {
  if (option === UNSPECIFIED_FILTER_VALUE) return UNSPECIFIED_OPTION_LABEL;
  return label ?? option;
}
