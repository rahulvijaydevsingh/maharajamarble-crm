import { describe, expect, it } from "vitest";
import { FIELD_CHANGE_WHEN_OPTIONS, getFieldChangeWhenOptions } from "@/constants/automationConstants";

describe("activity automation trigger options", () => {
  it("offers field_matches and record_created for activity", () => {
    const options = getFieldChangeWhenOptions("activity");
    expect(options.map((option) => option.value)).toEqual(["field_matches", "record_created"]);
    for (const excluded of [
      "any_field_updated",
      "field_changes_to",
      "field_changes_from",
      "field_changes_from_to",
      "record_deleted",
    ]) {
      expect(options.map((option) => option.value)).not.toContain(excluded);
    }
  });

  it("preserves the full options list for non-activity entities", () => {
    expect(getFieldChangeWhenOptions("leads")).toEqual(FIELD_CHANGE_WHEN_OPTIONS);
  });
});
