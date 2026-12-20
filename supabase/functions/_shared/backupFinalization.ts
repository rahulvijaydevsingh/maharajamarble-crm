export const FINALIZATION_LEASE_SECONDS = 180;

export interface FinalizationClaimOutcome {
  claimed: boolean;
  current_status: string;
  already_completed: boolean;
}

const FAIL_CLOSED_CLAIM: FinalizationClaimOutcome = {
  claimed: false,
  current_status: "unknown",
  already_completed: false,
};

export function normalizeFinalizationClaimResult(raw: unknown): FinalizationClaimOutcome {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (row === null || typeof row !== "object") {
    return {
      claimed: false,
      current_status: "unknown",
      already_completed: false,
    };
  }

  const record = row as Record<string, unknown>;
  if (
    typeof record.claimed !== "boolean" ||
    typeof record.current_status !== "string" ||
    typeof record.already_completed !== "boolean"
  ) {
    return {
      claimed: false,
      current_status: "unknown",
      already_completed: false,
    };
  }

  return {
    claimed: record.claimed === true,
    current_status: record.current_status,
    already_completed: record.already_completed === true,
  };
}

export type FinalizationAction =
  | { action: "finalize" }
  | { action: "skip_already_completed"; statusCode: 200 }
  | { action: "skip_lease_held"; statusCode: 200 }
  | { action: "skip_terminal"; statusCode: 200; currentStatus: string };

export function decideFinalizationAction(claim: FinalizationClaimOutcome): FinalizationAction {
  if (claim.claimed === true) return { action: "finalize" };
  if (claim.already_completed === true) {
    return { action: "skip_already_completed", statusCode: 200 };
  }
  if (claim.current_status === "processing") {
    return { action: "skip_lease_held", statusCode: 200 };
  }
  return {
    action: "skip_terminal",
    statusCode: 200,
    currentStatus: claim.current_status,
  };
}

export function shouldMarkJobFailed(currentStatus: string | null | undefined): boolean {
  return currentStatus !== "completed" && currentStatus !== "failed";
}
