export interface DateRangeBounds {
  from?: Date | null;
  to?: Date | null;
}

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const IST_OFFSET_MS = 330 * 60 * 1000;

/**
 * Parses a YYYY-MM-DD date-only string as local midnight (avoiding UTC+05:30 shift)
 * and parses full ISO timestamps normally. Returns null for empty or invalid values.
 */
export function parseCalendarDateLocal(
  value: string | Date | null | undefined,
): Date | null {
  if (value == null) return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }

  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const localDate = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
      localDate.getFullYear() !== year ||
      localDate.getMonth() !== month - 1 ||
      localDate.getDate() !== day
    ) {
      return null;
    }
    return localDate;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function endOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

/**
 * Inclusive local-calendar date-range predicate.
 * - Supports one-sided ranges (from-only or to-only).
 * - Auto-swaps inverted from/to bounds.
 * - Extends `to` to local 23:59:59.999 so end-date records are never dropped.
 */
export function isWithinDateRange(
  value: string | Date | null | undefined,
  range: DateRangeBounds | null | undefined,
): boolean {
  const rawFrom = range?.from ?? null;
  const rawTo = range?.to ?? null;

  if (!rawFrom && !rawTo) return true;

  const target = parseCalendarDateLocal(value);
  if (!target) return false;

  let fromDate = rawFrom ? startOfLocalDay(rawFrom) : null;
  let toDate = rawTo ? endOfLocalDay(rawTo) : null;

  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    const swappedFrom = startOfLocalDay(rawTo as Date);
    const swappedTo = endOfLocalDay(rawFrom as Date);
    fromDate = swappedFrom;
    toDate = swappedTo;
  }

  if (fromDate && target.getTime() < fromDate.getTime()) return false;
  if (toDate && target.getTime() > toDate.getTime()) return false;

  return true;
}

export function formatDateOnlyLocal(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Returns the YYYY-MM-DD calendar date in Asia/Kolkata (IST, UTC+05:30),
 * regardless of the host/server timezone.
 */
/**
 * Formats an absolute instant as an Asia/Kolkata wall-clock date and time.
 * This is independent of the host process/browser timezone.
 */
const IST_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface IstDateAndTime {
  dueDate: string;
  dueTime: string;
}

export function formatIstDateAndTime(date: Date): IstDateAndTime {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error("A valid date is required to format an IST schedule.");
  }

  const parts = IST_DATE_TIME_FORMATTER.formatToParts(date);
  const part = (type: string): string =>
    parts.find((item) => item.type === type)?.value ?? "";
  const year = part("year");
  const month = part("month");
  const day = part("day");
  const hour = part("hour");
  const minute = part("minute");

  if (![year, month, day, hour, minute].every(Boolean)) {
    throw new Error("Could not format the date in Asia/Kolkata.");
  }

  return {
    dueDate: `${year}-${month}-${day}`,
    dueTime: `${hour}:${minute}`,
  };
}

/** Returns today's calendar date in Asia/Kolkata, regardless of host TZ. */
export function getIstTodayDateString(now: Date = new Date()): string {
  return formatIstDateAndTime(now).dueDate;
}

export function getIstDateString(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Timezone-independent calendar day arithmetic on a YYYY-MM-DD string.
 */
export function addDaysToDateString(dateOnly: string, deltaDays: number): string {
  const match = DATE_ONLY_REGEX.exec(dateOnly.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date string: ${dateOnly}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day + deltaDays);
  return new Date(utcMs).toISOString().slice(0, 10);
}

/**
 * Produces an explicit IST-offset ISO boundary string for PostgREST timestamptz filters.
 */
export function toIstDayBoundaryIso(
  dateOnly: string,
  boundary: "start" | "end",
): string {
  const clean = dateOnly.trim();
  return boundary === "start"
    ? `${clean}T00:00:00+05:30`
    : `${clean}T23:59:59.999+05:30`;
}
