export const UNSPECIFIED_FILTER_VALUE = "__unspecified__";

export interface FilterOption {
  value: string;
  label: string;
}

export interface DynamicFilterOptionsConfig {
  extraOptions?: FilterOption[];
  includeUnspecified?: boolean;
  unspecifiedLabel?: string;
}

export function normalizeFilterToken(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_-\s]+/g, " ");
}

function humanizeFilterValue(value: string): string {
  return value
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function buildDynamicFilterOptions(
  cpOptions: Array<{ value: string; label: string }>,
  observedValues: Array<string | null | undefined>,
  config: DynamicFilterOptionsConfig = {},
): FilterOption[] {
  const result: FilterOption[] = [];
  const seen = new Set<string>();

  const append = (option: FilterOption) => {
    const value = String(option.value ?? "").trim();
    const token = normalizeFilterToken(value);
    if (!value || !token || seen.has(token)) return;
    seen.add(token);
    result.push({ value, label: option.label?.trim() || humanizeFilterValue(value) });
  };

  cpOptions.forEach((option) => append(option));
  (config.extraOptions ?? []).forEach((option) => append(option));

  let hasBlankObservedValue = false;
  observedValues.forEach((observed) => {
    if (observed == null || String(observed).trim() === "") {
      hasBlankObservedValue = true;
      return;
    }
    const value = String(observed).trim();
    append({ value, label: humanizeFilterValue(value) });
  });

  if (config.includeUnspecified && hasBlankObservedValue) {
    append({
      value: UNSPECIFIED_FILTER_VALUE,
      label: config.unspecifiedLabel ?? "Unspecified",
    });
  }

  return result;
}

export function matchesDynamicOptionFilter(
  rawValue: string | null | undefined,
  selectedValues: string[],
): boolean {
  if (selectedValues.length === 0) return true;
  const isBlank = rawValue == null || String(rawValue).trim() === "";
  return selectedValues.some((selected) => {
    if (selected === UNSPECIFIED_FILTER_VALUE) return isBlank;
    return !isBlank && normalizeFilterToken(rawValue) === normalizeFilterToken(selected);
  });
}

export function formatDynamicOptionLabel(
  rawValue: string | null | undefined,
  cpOptions: Array<{ value: string; label: string }>,
  fallbackLabels: Record<string, string> = {},
  unspecifiedLabel = "Unspecified",
): string {
  if (rawValue == null || String(rawValue).trim() === "") return unspecifiedLabel;
  const raw = String(rawValue).trim();
  const token = normalizeFilterToken(raw);
  const canonical = cpOptions.find((option) => normalizeFilterToken(option.value) === token);
  if (canonical) return canonical.label;
  const fallback = fallbackLabels[raw] ?? fallbackLabels[token];
  return fallback || humanizeFilterValue(raw);
}
