import { describe, expect, it, vi } from 'vitest';
import { normalizePhone10 } from '@/lib/phone';
import {
  checkActiveLeadPhoneDuplicate,
  evaluateLeadSaveDuplicateGate,
  formatDuplicateLeadBlockMessage,
  formatDuplicateLeadInfoMessage,
  isDuplicateLeadDbError,
  parseLeadPhoneDuplicateResponse,
  type LeadPhoneDuplicateCheckOutcome,
} from '@/lib/leadDuplicateCheck';

const blockedOwner = {
  blocked: true,
  reason: 'active_owner_exists',
  match_count: 1,
  existing_designation: 'owner',
  assigned_to: 'Nipun Tantia',
  status: 'in-progress',
};

const allowedProfessional = {
  blocked: false,
  reason: 'professional_multi_site_allowed',
  match_count: 2,
  existing_designation: 'architect',
  assigned_to: 'Mandeep singh',
  status: 'in-progress',
};

function rpcClient(data: unknown, error: { code?: string; message?: string; details?: string } | null = null) {
  return {
    rpc: vi.fn(async () => ({ data, error })),
  };
}

describe('checkActiveLeadPhoneDuplicate', () => {
  it('safely handles an empty normalized phone value without calling the RPC', async () => {
    const normalizedPhone = normalizePhone10('');
    expect(normalizedPhone).toBeNull();

    const client = rpcClient(null);
    await expect(
      checkActiveLeadPhoneDuplicate(normalizedPhone || '', 'owner', null, client),
    ).resolves.toEqual({
      ok: true,
      result: {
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
      },
    });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('skips the RPC for short or empty phone values', async () => {
    const client = rpcClient(null);
    expect(await checkActiveLeadPhoneDuplicate('', 'owner', null, client)).toEqual({
      ok: true,
      result: {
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
      },
    });
    expect(await checkActiveLeadPhoneDuplicate('12345', 'owner', null, client)).toEqual({
      ok: true,
      result: {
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
      },
    });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('maps an active owner match to a blocked result and actionable message', async () => {
    const client = rpcClient(blockedOwner);
    const outcome = await checkActiveLeadPhoneDuplicate('+91 99990-00123', 'architect', null, client);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.blocked).toBe(true);
    expect(outcome.result.reason).toBe('active_owner_exists');
    expect(outcome.result.assignedTo).toBe('Nipun Tantia');
    expect(formatDuplicateLeadBlockMessage(outcome.result)).toContain('Assigned to: Nipun Tantia');
  });

  it('parses only curated safe match fields and ignores notes/history', () => {
    const result = parseLeadPhoneDuplicateResponse({
      ...blockedOwner,
      matched_lead_id: 'lead-safe-id',
      match_scope: 'lost',
      matched_on: 'alternate_phone',
      is_mine: false,
      collaboration_status: 'none',
      notes: 'private note must not be exposed',
      activity_history: ['private history'],
    });
    expect(result).toMatchObject({
      matchedLeadId: 'lead-safe-id',
      matchScope: 'lost',
      matchedOn: 'alternate_phone',
      isMine: false,
      collaborationStatus: 'none',
    });
    expect(result).not.toHaveProperty('notes');
    expect(result).not.toHaveProperty('activity_history');
  });

  it('maps cannot-set-owner collisions to a blocked result', async () => {
    const client = rpcClient({
      ...allowedProfessional,
      blocked: true,
      reason: 'cannot_set_owner_with_existing_active_lead',
    });
    const outcome = await checkActiveLeadPhoneDuplicate('9999000123', 'owner', null, client);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.blocked).toBe(true);
    expect(outcome.result.reason).toBe('cannot_set_owner_with_existing_active_lead');
    expect(formatDuplicateLeadBlockMessage(outcome.result)).toContain('Only professional designations');
  });

  it('allows professional multi-site matches and formats a non-blocking message', async () => {
    const client = rpcClient(allowedProfessional);
    const outcome = await checkActiveLeadPhoneDuplicate('9999000123', 'Interior Designer', null, client);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.blocked).toBe(false);
    expect(outcome.result.reason).toBe('professional_multi_site_allowed');
    expect(formatDuplicateLeadInfoMessage(outcome.result)).toContain('Multiple active sites are allowed');
  });

  it('forwards excludeLeadId verbatim and sends normalized phone arguments', async () => {
    const client = rpcClient({ blocked: false, reason: null, match_count: 0 });
    await checkActiveLeadPhoneDuplicate('+91 (99990) 00123', 'owner', 'lead-exclude-1', client);
    expect(client.rpc).toHaveBeenCalledWith('check_active_lead_phone_duplicate', {
      p_phone: '9999000123',
      p_designation: 'owner',
      p_exclude_lead_id: 'lead-exclude-1',
    });
  });

  it('fails closed when the RPC returns an error', async () => {
    const client = rpcClient(null, { code: '28000', message: 'Authentication required' });
    expect(await checkActiveLeadPhoneDuplicate('9999000123', 'owner', null, client)).toEqual({
      ok: false,
      error: 'Authentication required',
    });
  });

  it('turns malformed payloads into a failed outcome', async () => {
    const client = rpcClient(null);
    const outcome = await checkActiveLeadPhoneDuplicate('9999000123', 'owner', null, client);
    expect(outcome.ok).toBe(false);
    if (outcome.ok === false) expect(outcome.error).toContain('Unexpected duplicate check response shape');
    expect(() => parseLeadPhoneDuplicateResponse([])).toThrow('Unexpected duplicate check response shape');
  });
});

describe('evaluateLeadSaveDuplicateGate', () => {
  it('defers the gate when the check could not run (offline)', () => {
    // Offline the authoritative RPC has no answer, so the gate is deferred to
    // the outbox replay instead of failing the save.
    expect(evaluateLeadSaveDuplicateGate(null)).toEqual({ action: 'allow' });
  });

  it('fails closed when the duplicate check is unavailable', () => {
    expect(evaluateLeadSaveDuplicateGate({ ok: false, error: 'Authentication required' })).toEqual({
      action: 'unavailable',
      message: 'Authentication required',
    });
  });

  it('blocks an active owner collision and keeps the assignee hint', () => {
    const outcome: LeadPhoneDuplicateCheckOutcome = {
      ok: true,
      result: {
        blocked: true,
        reason: 'active_owner_exists',
        matchCount: 1,
        existingDesignation: 'owner',
        assignedTo: 'Nipun Tantia',
        status: 'in-progress',
        matchedLeadId: null,
        matchScope: null,
        matchedOn: null,
        isMine: null,
        collaborationStatus: null,
      },
    };
    expect(evaluateLeadSaveDuplicateGate(outcome)).toEqual({
      action: 'blocked',
      message: expect.stringContaining('Assigned to: Nipun Tantia'),
    });
  });

  it('allows a clean result', () => {
    const outcome: LeadPhoneDuplicateCheckOutcome = {
      ok: true,
      result: {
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
      },
    };
    expect(evaluateLeadSaveDuplicateGate(outcome)).toEqual({ action: 'allow' });
  });
});

describe('isDuplicateLeadDbError', () => {
  it('recognizes SQLSTATE 23505, the index name, and the RPC detail reasons', () => {
    expect(isDuplicateLeadDbError({ code: '23505', message: 'unique violation' })).toBe(true);
    expect(isDuplicateLeadDbError({ message: 'constraint uq_leads_active_non_professional_phone10 failed' })).toBe(true);
    expect(isDuplicateLeadDbError({ details: 'active_owner_exists' })).toBe(true);
    expect(isDuplicateLeadDbError({ details: 'cannot_set_owner_with_existing_active_lead' })).toBe(true);
    expect(isDuplicateLeadDbError({ code: 'PGRST116', message: 'other' })).toBe(false);
  });
});
