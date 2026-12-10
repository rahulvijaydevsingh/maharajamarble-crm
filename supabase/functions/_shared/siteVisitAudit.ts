/**
 * Shared helpers for the site-visit automation.
 *
 * `location_audit.audit_flagged` is written as a real boolean by
 * `src/lib/visitAudit.ts` (`reasons.length > 0`), but a hand-written or
 * migrated payload can carry the string "true"/"false" instead.
 * `Boolean("false")` is `true`, so the coercion has to be explicit —
 * otherwise the audit automation would fire on a clean visit.
 */
export function toAuditFlaggedBoolean(value: unknown): boolean {
  return value === true || value === "true";
}
