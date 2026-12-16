/**
 * Runtime-agnostic internal-secret authentication helper for Edge Functions.
 * Uses fixed-length SHA-256 hashing + constant-time byte XOR so comparison
 * never leaks secret length and fails closed when secrets are unset or blank.
 */

export interface InternalSecretCheckResult {
  allowed: boolean;
  requireSecret: boolean;
  secretProvided: boolean;
  secretValid: boolean;
}

/**
 * Fail-closed default: returns `true` unless the environment flag is
 * explicitly set to `"false"` (case-insensitive, trimmed).
 */
export function isInternalSecretRequired(envFlag: string | undefined | null): boolean {
  if (typeof envFlag !== "string") return true;
  return envFlag.trim().toLowerCase() !== "false";
}

/**
 * Hashes both trimmed inputs with SHA-256 (fixed 32 bytes) and compares all
 * 32 bytes in constant time. Rejects empty/whitespace-only inputs fail-closed.
 */
export async function timingSafeSecretEquals(
  expected: string | undefined | null,
  provided: string | undefined | null,
): Promise<boolean> {
  const expectedTrimmed = typeof expected === "string" ? expected.trim() : "";
  const providedTrimmed = typeof provided === "string" ? provided.trim() : "";
  if (expectedTrimmed.length === 0 || providedTrimmed.length === 0) {
    return false;
  }

  const encoder = new TextEncoder();
  const [expectedHashBuf, providedHashBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expectedTrimmed)),
    crypto.subtle.digest("SHA-256", encoder.encode(providedTrimmed)),
  ]);

  const expectedBytes = new Uint8Array(expectedHashBuf);
  const providedBytes = new Uint8Array(providedHashBuf);
  if (expectedBytes.length !== providedBytes.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < expectedBytes.length; i += 1) {
    diff |= expectedBytes[i] ^ providedBytes[i];
  }
  return diff === 0;
}

export async function verifyInternalSecret(params: {
  requireEnvFlag: string | undefined | null;
  expectedSecret: string | undefined | null;
  providedSecret: string | undefined | null;
}): Promise<InternalSecretCheckResult> {
  const requireSecret = isInternalSecretRequired(params.requireEnvFlag);
  const providedTrimmed =
    typeof params.providedSecret === "string" ? params.providedSecret.trim() : "";
  const secretProvided = providedTrimmed.length > 0;
  const secretValid = await timingSafeSecretEquals(
    params.expectedSecret,
    params.providedSecret,
  );
  const allowed = !requireSecret || secretValid;

  return {
    allowed,
    requireSecret,
    secretProvided,
    secretValid,
  };
}
