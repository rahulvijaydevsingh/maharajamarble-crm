import { supabase } from '@/integrations/supabase/client';
import { normalizePhone10 } from '@/lib/phone';

export type LeadDuplicateReason =
  | 'active_owner_exists'
  | 'cannot_set_owner_with_existing_active_lead'
  | 'professional_multi_site_allowed'
  | null;

export interface LeadPhoneDuplicateResult {
  blocked: boolean;
  reason: LeadDuplicateReason;
  matchCount: number;
  existingDesignation: string | null;
  assignedTo: string | null;
  status: string | null;
  matchedLeadId: string | null;
  matchScope: string | null;
  matchedOn: string | null;
  isMine: boolean | null;
  collaborationStatus: "owner" | "collaborator" | "task_access" | "pending" | "denied_cooldown" | "none" | null;
}

/**
 * The outcome of the authoritative duplicate check.
 *
 * NOTE: `tsconfig.app.json` runs with `strict: false`, so TypeScript cannot
 * narrow this union through a truthiness check (`!outcome.ok`). Every caller
 * therefore compares the discriminant explicitly (`outcome.ok === false`).
 */
export type LeadPhoneDuplicateCheckOutcome =
  | { ok: true; result: LeadPhoneDuplicateResult }
  | { ok: false; error: string };

interface RpcErrorLike {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

interface RpcClientLike {
  rpc: (
    fn: string,
    params?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: RpcErrorLike | null }>;
}

const EMPTY_RESULT: LeadPhoneDuplicateResult = {
  blocked: false,
  reason: null,
  matchCount: 0,
  existingDesignation: null,
  assignedTo: null,
  status: null,
  matchedLeadId: null,
  matchScope: null,
  matchedOn: null,
  isMine: null,
  collaborationStatus: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseReason(raw: unknown): LeadDuplicateReason {
  if (
    raw === 'active_owner_exists' ||
    raw === 'cannot_set_owner_with_existing_active_lead' ||
    raw === 'professional_multi_site_allowed'
  ) {
    return raw;
  }
  return null;
}

export function parseLeadPhoneDuplicateResponse(raw: unknown): LeadPhoneDuplicateResult {
  if (!isRecord(raw)) {
    throw new Error('Unexpected duplicate check response shape');
  }
  return {
    blocked: raw.blocked === true,
    reason: parseReason(raw.reason),
    matchCount: typeof raw.match_count === 'number' ? raw.match_count : 0,
    existingDesignation: typeof raw.existing_designation === 'string' ? raw.existing_designation : null,
    assignedTo: typeof raw.assigned_to === 'string' ? raw.assigned_to : null,
    status: typeof raw.status === 'string' ? raw.status : null,
    matchedLeadId: typeof raw.matched_lead_id === 'string' ? raw.matched_lead_id : null,
    matchScope: typeof raw.match_scope === 'string' ? raw.match_scope : null,
    matchedOn: typeof raw.matched_on === 'string' ? raw.matched_on : null,
    isMine: typeof raw.is_mine === 'boolean' ? raw.is_mine : null,
    collaborationStatus:
      raw.collaboration_status === 'owner' || raw.collaboration_status === 'collaborator' ||
      raw.collaboration_status === 'task_access' || raw.collaboration_status === 'pending' ||
      raw.collaboration_status === 'denied_cooldown' || raw.collaboration_status === 'none'
        ? raw.collaboration_status
        : null,
  };
}

export async function checkActiveLeadPhoneDuplicate(
  phone: string | null | undefined,
  designation: string | null | undefined = 'owner',
  excludeLeadId: string | null = null,
  client: RpcClientLike = supabase as unknown as RpcClientLike,
): Promise<LeadPhoneDuplicateCheckOutcome> {
  const phone10 = normalizePhone10(phone || '');
  if (!phone10 || phone10.length !== 10) {
    return { ok: true, result: EMPTY_RESULT };
  }

  try {
    const { data, error } = await client.rpc('check_active_lead_phone_duplicate', {
      p_phone: phone10,
      p_designation: (designation || 'owner').trim() || 'owner',
      p_exclude_lead_id: excludeLeadId || null,
    });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to verify duplicate phone number. Please retry.',
      };
    }

    return { ok: true, result: parseLeadPhoneDuplicateResponse(data) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to verify duplicate phone number. Please retry.';
    return { ok: false, error: message };
  }
}

export type LeadSaveDuplicateGateDecision =
  | { action: "allow" }
  | { action: "blocked"; message: string }
  | { action: "unavailable"; message: string };

/**
 * The submit-time duplicate gate of a lead save.
 *
 * `outcome` is `null` when the authoritative RPC could not be consulted
 * because the device is offline. The gate is then DEFERRED, not failed: the
 * write is parked in the outbox and the same gate runs again when the queued
 * mutation is replayed. Failing the save here would make offline capture
 * impossible.
 */
export function evaluateLeadSaveDuplicateGate(
  outcome: LeadPhoneDuplicateCheckOutcome | null,
): LeadSaveDuplicateGateDecision {
  if (outcome === null) return { action: "allow" };
  if (outcome.ok === false) return { action: "unavailable", message: outcome.error };
  if (outcome.result.blocked) {
    return { action: "blocked", message: formatDuplicateLeadBlockMessage(outcome.result) };
  }
  return { action: "allow" };
}

export function isDuplicateLeadDbError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = typeof error.code === 'string' ? error.code : '';
  const message = typeof error.message === 'string' ? error.message : '';
  const details = typeof error.details === 'string' ? error.details : '';
  return (
    code === '23505' ||
    message.includes('uq_leads_active_non_professional_phone10') ||
    details.includes('active_owner_exists') ||
    details.includes('cannot_set_owner_with_existing_active_lead')
  );
}

export function formatDuplicateLeadBlockMessage(result: LeadPhoneDuplicateResult): string {
  const ownerHint = result.assignedTo ? ` (Assigned to: ${result.assignedTo})` : '';
  if (result.reason === 'cannot_set_owner_with_existing_active_lead') {
    return `This phone number already has ${result.matchCount || 1} active lead(s)${ownerHint}. Only professional designations (Architect, Builder, Contractor, etc.) can have multiple active leads.`;
  }
  return `An active owner lead already exists with this phone number${ownerHint}. Duplicate active leads are blocked.`;
}

export function formatDuplicateLeadInfoMessage(result: LeadPhoneDuplicateResult): string {
  const ownerHint = result.assignedTo ? ` (Assigned to: ${result.assignedTo})` : '';
  return `${result.matchCount || 1} active professional lead(s) already exist for this phone${ownerHint}. Multiple active sites are allowed for professionals.`;
}
