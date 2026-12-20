import {
  isEmailLike,
  isUuidLike,
  UNASSIGNED_FILTER_VALUE,
} from "@/lib/staffIdentity";

export function isBlankOrUnassignedAssignee(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "" || normalized === "unassigned" || normalized === UNASSIGNED_FILTER_VALUE;
}

export function assertValidLeadAssigneeUpdate<T extends { assigned_to?: string | null }>(updates: T): T {
  if (!Object.prototype.hasOwnProperty.call(updates, "assigned_to") || updates.assigned_to === undefined) {
    return updates;
  }

  const trimmed = String(updates.assigned_to ?? "").trim();
  if (
    isBlankOrUnassignedAssignee(trimmed) ||
    isEmailLike(trimmed) ||
    isUuidLike(trimmed)
  ) {
    throw new Error("Choose an active staff member before saving.");
  }

  return { ...updates, assigned_to: trimmed };
}

export function formatLeadAssigneeDisplay(value: unknown): {
  isAssigned: boolean;
  label: string;
  initials: string;
} {
  if (isBlankOrUnassignedAssignee(value)) {
    return { isAssigned: false, label: "Unassigned", initials: "—" };
  }

  const trimmed = String(value).trim();
  return {
    isAssigned: true,
    label: trimmed,
    initials:
      trimmed
        .split(/\s+/)
        .map((part) => part[0] ?? "")
        .join("")
        .slice(0, 2)
        .toUpperCase() || "—",
  };
}
