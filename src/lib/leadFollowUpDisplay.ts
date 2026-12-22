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
export function formatLeadFollowUpDateIst(value: string | null | undefined): string {
  if (typeof value !== "string" || value.trim() === "") return "-";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "-";

  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(timestamp));
}

export function isSnoozedFollowUp(type: unknown): boolean {
  return parseLeadFollowUpType(type) === "snoozed";
}
