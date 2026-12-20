import { describe, expect, it } from "vitest";
import {
  assertValidLeadAssigneeUpdate,
  formatLeadAssigneeDisplay,
  isBlankOrUnassignedAssignee,
} from "@/lib/leadAssigneeGuard";

const ERROR_MESSAGE = "Choose an active staff member before saving.";

describe("lead assignee update guard", () => {
  it("passes partial updates through when assigned_to is omitted or undefined", () => {
    const omitted: { status: string; assigned_to?: string | null } = { status: "won" };
    expect(assertValidLeadAssigneeUpdate(omitted)).toBe(omitted);
    const undefinedValue = { assigned_to: undefined, notes: "updated" };
    expect(assertValidLeadAssigneeUpdate(undefinedValue)).toBe(undefinedValue);
  });

  it.each(["", "   ", null, "Unassigned", "__unassigned__", "user@example.com", "123e4567-e89b-12d3-a456-426614174000"])(
    "rejects invalid assignment %s",
    (assigned_to) => {
      expect(() => assertValidLeadAssigneeUpdate({ assigned_to })).toThrow(ERROR_MESSAGE);
    },
  );

  it("trims a canonical staff name", () => {
    expect(assertValidLeadAssigneeUpdate({ assigned_to: "  Nipun Tantia  " })).toEqual({
      assigned_to: "Nipun Tantia",
    });
  });

  it.each([null, undefined, "", "Unassigned", "__unassigned__", "   "])(
    "recognizes %s as blank or unassigned",
    (value) => expect(isBlankOrUnassignedAssignee(value)).toBe(true),
  );
});

describe("lead assignee display", () => {
  it.each([null, "", "Unassigned", "__unassigned__"])(
    "formats %s as unassigned",
    (value) => {
      expect(formatLeadAssigneeDisplay(value)).toEqual({
        isAssigned: false,
        label: "Unassigned",
        initials: "—",
      });
    },
  );

  it("formats a canonical staff name", () => {
    expect(formatLeadAssigneeDisplay("Nipun Tantia")).toEqual({
      isAssigned: true,
      label: "Nipun Tantia",
      initials: "NT",
    });
  });
});
