import { describe, expect, it } from "vitest";
import {
  isInternalSecretRequired,
  timingSafeSecretEquals,
  verifyInternalSecret,
} from "../../supabase/functions/_shared/internalSecretAuth.ts";

describe("isInternalSecretRequired", () => {
  it.each([
    ["undefined", undefined, true],
    ["null", null, true],
    ["empty string", "", true],
    ["true", "true", true],
    ["uppercase TRUE", "TRUE", true],
    ["one", "1", true],
    ["yes", "yes", true],
    ["false", "false", false],
    ["trimmed uppercase false", " FALSE ", false],
  ] as const)("%s => %s", (_label, value, expected) => {
    expect(isInternalSecretRequired(value)).toBe(expected);
  });
});

describe("timingSafeSecretEquals", () => {
  it("accepts matching secrets after trimming surrounding whitespace", async () => {
    await expect(timingSafeSecretEquals("  internal-secret  ", "\tinternal-secret\n")).resolves.toBe(true);
  });

  it("rejects a wrong secret of the same length", async () => {
    await expect(timingSafeSecretEquals("same-length-secret", "wrong-value-secret")).resolves.toBe(false);
  });

  it("rejects a wrong secret of a different length", async () => {
    await expect(timingSafeSecretEquals("expected-secret", "different")).resolves.toBe(false);
  });

  it.each([
    ["empty expected secret", "", "provided"],
    ["whitespace-only expected secret", " \t ", "provided"],
    ["empty provided secret", "expected", ""],
    ["whitespace-only provided secret", "expected", " \n "],
    ["both empty", "", ""],
  ])("rejects %s", async (_label, expected, provided) => {
    await expect(timingSafeSecretEquals(expected, provided)).resolves.toBe(false);
  });
});

describe("verifyInternalSecret", () => {
  it.each([
    ["missing provided secret", "configured-secret", undefined],
    ["wrong provided secret", "configured-secret", "wrong-secret"],
    ["missing expected secret", undefined, "provided-secret"],
    ["empty expected secret", "", "provided-secret"],
    ["whitespace expected secret", " \t ", "provided-secret"],
  ] as const)("fails closed by default for %s", async (_label, expectedSecret, providedSecret) => {
    await expect(
      verifyInternalSecret({
        requireEnvFlag: undefined,
        expectedSecret,
        providedSecret,
      }),
    ).resolves.toMatchObject({
      allowed: false,
      requireSecret: true,
    });
  });

  it("accepts a matching secret with the fail-closed default", async () => {
    await expect(
      verifyInternalSecret({
        requireEnvFlag: undefined,
        expectedSecret: " configured-secret ",
        providedSecret: "configured-secret",
      }),
    ).resolves.toEqual({
      allowed: true,
      requireSecret: true,
      secretProvided: true,
      secretValid: true,
    });
  });

  it("allows a missing secret only when explicitly disabled and reports it accurately", async () => {
    await expect(
      verifyInternalSecret({
        requireEnvFlag: "false",
        expectedSecret: "configured-secret",
        providedSecret: undefined,
      }),
    ).resolves.toEqual({
      allowed: true,
      requireSecret: false,
      secretProvided: false,
      secretValid: false,
    });
  });

  it("allows a wrong secret only when explicitly disabled and reports it accurately", async () => {
    await expect(
      verifyInternalSecret({
        requireEnvFlag: " FALSE ",
        expectedSecret: "configured-secret",
        providedSecret: "wrong-secret",
      }),
    ).resolves.toEqual({
      allowed: true,
      requireSecret: false,
      secretProvided: true,
      secretValid: false,
    });
  });
});
