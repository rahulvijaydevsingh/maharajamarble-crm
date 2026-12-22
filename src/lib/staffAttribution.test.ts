import { describe, expect, it } from "vitest";
import {
  isSafeStaffName,
  resolveSafeStaffName,
} from "./staffAttribution";

describe("safe staff attribution names", () => {
  it("accepts a human-readable full name", () => {
    expect(isSafeStaffName("Aarav Sharma")).toBe(true);
    expect(resolveSafeStaffName(null, "Aarav Sharma")).toBe("Aarav Sharma");
  });

  it("rejects email, UUID, and reserved non-human sentinels", () => {
    expect(isSafeStaffName("staff@example.com")).toBe(false);
    expect(isSafeStaffName("11111111-1111-4111-8111-111111111111")).toBe(false);
    expect(isSafeStaffName("System")).toBe(false);
    expect(isSafeStaffName("Staff")).toBe(false);
    expect(isSafeStaffName("__unassigned__")).toBe(false);
    expect(isSafeStaffName("automation")).toBe(false);
    expect(resolveSafeStaffName(null, "System")).toBeNull();
  });
});
