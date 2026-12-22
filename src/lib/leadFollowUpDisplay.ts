export type LeadFollowUpType =
  | "activity"
  | "outcome"
  | "completed"
  | "rescheduled"
  | "snoozed";

const LEAD_FOLLOW_UP_TYPES: readonly LeadFollowUpType[] = [
  "activity",
  "outcome",
  "completed",
  "rescheduled",
  "snoozed",
];

/** Parse the constrained database value without trusting unknown input. */
export function parseLeadFollowUpType(value: unknown): LeadFollowUpType | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return LEAD_FOLLOW_UP_TYPES.find((item) => item === normalized) ?? null;
}

/** Format a follow-up instant as an India calendar date, independent of host TZ. */
function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Return a stable YYYY-MM-DD key for a date or instant in the India timezone. */
export function getIstDateKey(value: Date | string): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (isValidDateOnly(trimmed)) return trimmed;
  }

  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

/** Format a follow-up instant or date-only value as an India calendar date. */
export function formatLeadFollowUpDateIst(value: string | null | undefined): string {
  if (typeof value !== "string" || value.trim() === "") return "-";
  const trimmed = value.trim();
  const valueToFormat = isValidDateOnly(trimmed)
    ? `${trimmed}T12:00:00.000Z`
    : trimmed;
  const timestamp = Date.parse(valueToFormat);
  if (!Number.isFinite(timestamp)) return "-";

  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(timestamp));
}

/** A lead is overdue only when its India calendar date is before today's IST date. */
export function isLeadFollowUpOverdueIst(
  nextFollowUp: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (typeof nextFollowUp !== "string" || nextFollowUp.trim() === "") return false;
  const nextKey = getIstDateKey(nextFollowUp);
  const todayKey = getIstDateKey(now);
  return nextKey !== null && todayKey !== null && nextKey < todayKey;
}

export function isSnoozedFollowUp(type: unknown): boolean {
  return parseLeadFollowUpType(type) === "snoozed";
}
