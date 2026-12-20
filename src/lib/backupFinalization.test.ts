import { describe, expect, it } from "vitest";
import {
  decideFinalizationAction,
  normalizeFinalizationClaimResult,
  shouldMarkJobFailed,
  type FinalizationClaimOutcome,
} from "../../supabase/functions/_shared/backupFinalization.ts";

describe("normalizeFinalizationClaimResult", () => {
  const validRow: FinalizationClaimOutcome = {
    claimed: true,
    current_status: "processing",
    already_completed: false,
  };

  it("normalizes a single-row RPC array", () => {
    expect(normalizeFinalizationClaimResult([validRow])).toEqual(validRow);
  });

  it("normalizes an object RPC row", () => {
    expect(normalizeFinalizationClaimResult(validRow)).toEqual(validRow);
  });

  it.each([
    null,
    undefined,
    [],
    [null],
    {},
    { claimed: "true", current_status: "processing", already_completed: false },
  ])("fails closed for malformed RPC data", (raw) => {
    expect(normalizeFinalizationClaimResult(raw)).toEqual({
      claimed: false,
      current_status: "unknown",
      already_completed: false,
    });
  });
});

describe("decideFinalizationAction", () => {
  it("finalizes only when the exclusive lease was claimed", () => {
    expect(decideFinalizationAction({
      claimed: true,
      current_status: "processing",
      already_completed: false,
    })).toEqual({ action: "finalize" });
  });

  it("skips an already-completed job with HTTP 200", () => {
    expect(decideFinalizationAction({
      claimed: false,
      current_status: "completed",
      already_completed: true,
    })).toEqual({ action: "skip_already_completed", statusCode: 200 });
  });

  it("skips when another worker holds the processing lease with HTTP 200", () => {
    expect(decideFinalizationAction({
      claimed: false,
      current_status: "processing",
      already_completed: false,
    })).toEqual({ action: "skip_lease_held", statusCode: 200 });
  });

  it.each(["failed", "missing"])("skips terminal status %s with HTTP 200", (currentStatus) => {
    expect(decideFinalizationAction({
      claimed: false,
      current_status: currentStatus,
      already_completed: false,
    })).toEqual({ action: "skip_terminal", statusCode: 200, currentStatus });
  });
});

describe("shouldMarkJobFailed", () => {
  it("does not mark completed or failed jobs as failed again", () => {
    expect(shouldMarkJobFailed("completed")).toBe(false);
    expect(shouldMarkJobFailed("failed")).toBe(false);
  });

  it("allows processing and pending jobs to be marked failed", () => {
    expect(shouldMarkJobFailed("processing")).toBe(true);
    expect(shouldMarkJobFailed("pending")).toBe(true);
  });
});
