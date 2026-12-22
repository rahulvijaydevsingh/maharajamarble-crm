import { describe, expect, it } from "vitest";

import {
  isStaffRole,
  normalizeSafePhone,
  resolveCanonicalStaffName,
} from "../../supabase/functions/_shared/staffSecurity";

describe("Edge-function staff authorization", () => {
  it("accepts only the defined authenticated staff roles", () => {
    for (const role of [
      "super_admin",
      "admin",
      "manager",
      "sales_user",
      "field_agent",
    ]) {
      expect(isStaffRole(role)).toBe(true);
    }
    expect(isStaffRole("customer")).toBe(false);
    expect(isStaffRole("unknown")).toBe(false);
    expect(isStaffRole("sales_viewer")).toBe(false);
    expect(isStaffRole(null)).toBe(false);
    expect(isStaffRole(undefined)).toBe(false);
  });
});

describe("canonical Edge-function staff attribution", () => {
  it("trims and accepts a real profiles.full_name", () => {
    expect(resolveCanonicalStaffName("  Nipun Tantia  ")).toBe("Nipun Tantia");
  });

  it("fails closed for missing, blank, or unsafe profile names", () => {
    expect(resolveCanonicalStaffName(null)).toBeNull();
    expect(resolveCanonicalStaffName(undefined)).toBeNull();
    expect(resolveCanonicalStaffName("  ")).toBeNull();
    expect(resolveCanonicalStaffName("staff@example.com")).toBeNull();
    expect(resolveCanonicalStaffName("3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBeNull();
    expect(resolveCanonicalStaffName("System")).toBeNull();
    expect(resolveCanonicalStaffName("Staff")).toBeNull();
    expect(resolveCanonicalStaffName("__unassigned__")).toBeNull();
    expect(resolveCanonicalStaffName("automation")).toBeNull();
  });
});

describe("safe phone normalization", () => {
  it("normalizes valid phone numbers and rejects PostgREST filter injection", () => {
    expect(normalizeSafePhone("+91 98765-43210")).toBe("+919876543210");
    expect(normalizeSafePhone("(987) 654-3210")).toBe("9876543210");
    expect(normalizeSafePhone("1234567")).toBe("1234567");

    for (const payload of [
      "0,id.gt.0",
      "x,verified.eq.false",
      "0,assigned_to.eq.Nipun",
      "98765.43210",
      "+91,9876543210",
      "123456",
      "1234567890123456",
    ]) {
      expect(normalizeSafePhone(payload)).toBeNull();
    }
    expect(normalizeSafePhone(9876543210)).toBeNull();
    expect(normalizeSafePhone(null)).toBeNull();
  });
});
