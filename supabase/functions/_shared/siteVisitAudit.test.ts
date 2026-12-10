import { describe, expect, it } from "vitest";
import { toAuditFlaggedBoolean } from "./siteVisitAudit";

describe("toAuditFlaggedBoolean", () => {
  it("keeps a real boolean", () => {
    expect(toAuditFlaggedBoolean(true)).toBe(true);
    expect(toAuditFlaggedBoolean(false)).toBe(false);
  });

  it("reads the string form without treating \"false\" as true", () => {
    expect(toAuditFlaggedBoolean("true")).toBe(true);
    expect(toAuditFlaggedBoolean("false")).toBe(false);
  });

  it("treats a missing or unknown value as not flagged", () => {
    expect(toAuditFlaggedBoolean(undefined)).toBe(false);
    expect(toAuditFlaggedBoolean(null)).toBe(false);
    expect(toAuditFlaggedBoolean(1)).toBe(false);
  });
});
