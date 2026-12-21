import { describe, expect, it } from "vitest";
import { FIELD_CHANGE_WHEN_OPTIONS, getFieldChangeWhenOptions } from "@/constants/automationConstants";

describe("activity automation trigger options", () => {
  it("offers record_created only for activity", () => {
    expect(getFieldChangeWhenOptions("activity")).toEqual([
      { value: "record_created", label: "Record is created" },
    ]);
  });

  it("preserves the full options list for non-activity entities", () => {
    expect(getFieldChangeWhenOptions("leads")).toEqual(FIELD_CHANGE_WHEN_OPTIONS);
  });
});
