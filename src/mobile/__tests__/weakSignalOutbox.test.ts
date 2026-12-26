// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: rpcMock },
}));

import {
  OUTBOX_BACKOFF_MS,
  OUTBOX_MAX_ITEMS,
  OUTBOX_MAX_RETRIES,
  OUTBOX_RETRY_EXHAUSTED_MESSAGE,
  appendToOutboxCapped,
  buildOutboxMutation,
  dedupeByClientMutationId,
  detectDuplicatePhoneConflict,
  hasClientMutationId,
  isForceSavedMutation,
  markNeedsReview,
  mergeOutboxQueues,
  OUTBOX_DUPLICATE_CONFLICT_MESSAGE,
  OUTBOX_STAFF_PROFILE_CONFLICT_MESSAGE,
  OUTBOX_TERMINAL_DB_CONFLICT_MESSAGE,
  parkTerminalOutboxFailure,
  nextBackoffMs,
  partitionOutbox,
  readMutationPhone,
  removeFromOutbox,
  withIncrementedAttempt,
} from '@/mobile/outbox/weakSignalOutbox';
import type { OutboxMutation } from '@/mobile/types/crmTypes';
import {
  buildProfessionalLinkRetryMutation,
  enqueueProfessionalLinkRetry,
  registerProfessionalLinksForLead,
  type ProfessionalLinkRetryMutationInput,
} from '@/mobile/lib/outboxProfessionalRegistration';
import { runWithRecoveryLock } from '@/mobile/outbox/recoveryLock';
import { decodeOfflineLeadAttachment, uploadOfflineLeadAttachments } from '@/mobile/lib/offlineLeadAttachments';

function mutation(index: number, overrides: Partial<OutboxMutation> = {}): OutboxMutation {
  return {
    id: `m-${index}`,
    client_mutation_id: `m-${index}`,
    kind: 'add_note',
    label: `Note ${index}`,
    payload: {},
    createdAt: new Date(1_700_000_000_000 + index).toISOString(),
    status: 'queued',
    attempts: 0,
    ...overrides,
  };
}

describe('outbox capacity and FIFO order', () => {
  it('caps the queue at 50 items', () => {
    expect(OUTBOX_MAX_ITEMS).toBe(50);
    let queue: OutboxMutation[] = [];
    for (let index = 0; index < 55; index += 1) {
      queue = appendToOutboxCapped(queue, mutation(index));
    }
    expect(queue).toHaveLength(50);
  });

  it('drops the oldest entries first so the newest field work survives', () => {
    let queue: OutboxMutation[] = [];
    for (let index = 0; index < 55; index += 1) {
      queue = appendToOutboxCapped(queue, mutation(index));
    }
    expect(queue[0].id).toBe('m-5');
    expect(queue[49].id).toBe('m-54');
  });

  it('keeps the queue in FIFO order', () => {
    let queue: OutboxMutation[] = [];
    for (let index = 0; index < 3; index += 1) {
      queue = appendToOutboxCapped(queue, mutation(index));
    }
    expect(queue.map((item) => item.id)).toEqual(['m-0', 'm-1', 'm-2']);
  });
});

describe('terminal outbox failures', () => {
  it('parks a duplicate blocked by the database instead of retrying forever', () => {
    const parked = parkTerminalOutboxFailure(mutation(1), {
      code: '23505',
      message: 'duplicate key value violates unique constraint',
    });
    expect(parked).not.toBeNull();
    expect(parked?.status).toBe('needs_review');
    expect(parked?.conflictReason).toBe('duplicate_db');
    expect(parked?.conflictMessage).toBe(OUTBOX_DUPLICATE_CONFLICT_MESSAGE);
    expect(parked?.nextAttemptAt).toBeNull();
  });

  it('parks a mutation that can never be attributed to a staff member', () => {
    const parked = parkTerminalOutboxFailure(
      mutation(2),
      new Error('Your staff profile needs a valid full name before this activity can be saved.'),
    );
    expect(parked?.status).toBe('needs_review');
    expect(parked?.conflictReason).toBe('staff_profile');
    expect(parked?.conflictMessage).toBe(OUTBOX_STAFF_PROFILE_CONFLICT_MESSAGE);
  });

  it('routes a trigger 42501 for a missing full_name to retryable staff_profile review', () => {
    const parked = parkTerminalOutboxFailure(mutation(8), {
      code: "42501",
      message: "Authenticated user profile full_name is required for activity_log attribution",
    });
    expect(parked?.status).toBe("needs_review");
    expect(parked?.conflictReason).toBe("staff_profile");
    expect(parked?.conflictReason).not.toBe("terminal_db");
  });

  it('does not mistake unrelated numbers for SQLSTATE codes', () => {
    expect(parkTerminalOutboxFailure(mutation(9), new Error("request timed out after 23503 ms"))).toBeNull();
    expect(parkTerminalOutboxFailure(mutation(10), new Error("GET /api/items/42501 failed"))).toBeNull();
  });

  it('keeps a transient failure retryable', () => {
    expect(parkTerminalOutboxFailure(mutation(3), new Error('network request failed'))).toBeNull();
  });

  it.each([
    ['23503', 'foreign key violation'],
    ['42501', 'new row violates row-level security policy'],
    ['22P02', 'invalid input syntax for type uuid'],
    ['23514', 'new row for relation violates check constraint'],
  ])('parks the terminal SQLSTATE %s on its FIRST failure as terminal_db', (code, message) => {
    const parked = parkTerminalOutboxFailure(mutation(5), { code, message });
    expect(parked).not.toBeNull();
    expect(parked?.status).toBe('needs_review');
    expect(parked?.conflictReason).toBe('terminal_db');
    expect(parked?.conflictMessage).toBe(OUTBOX_TERMINAL_DB_CONFLICT_MESSAGE);
    // Parked means the retry scheduler never sees it again.
    expect(parked?.nextAttemptAt).toBeNull();
  });

  it.each([
    ['embedded in the message', new Error('insert failed: (23503) foreign key violation')],
    ['in the details', { details: '23514 check constraint "valid_stage" is violated' }],
  ])('recognises a terminal SQLSTATE %s even without a code field', (_label, error) => {
    const parked = parkTerminalOutboxFailure(mutation(6), error);
    expect(parked).not.toBeNull();
    expect(parked?.conflictReason).toBe('terminal_db');
  });

  it('keeps a nearby but non-terminal SQLSTATE retryable', () => {
    // A connection/serialization problem is transient: retry budget applies.
    expect(parkTerminalOutboxFailure(mutation(7), { code: '40001', message: 'could not serialize access' })).toBeNull();
    expect(parkTerminalOutboxFailure(mutation(7), { code: '08006', message: 'connection failure' })).toBeNull();
    // An unknown code on an unrelated error is not parked either.
    expect(parkTerminalOutboxFailure(mutation(7), { code: '42P01', message: 'relation does not exist' })).toBeNull();
  });

  it('keeps the conflict reason on a mutation marked for review', () => {
    const marked = markNeedsReview(mutation(4), 'blocked by the database', 'duplicate_db');
    expect(marked.status).toBe('needs_review');
    expect(marked.conflictReason).toBe('duplicate_db');
    expect(marked.nextAttemptAt).toBeNull();
  });
});

describe('client_mutation_id idempotency', () => {
  it('ignores a mutation whose client_mutation_id is already queued', () => {
    const queue = [mutation(1)];
    const duplicate = mutation(2, { client_mutation_id: 'm-1' });
    const result = dedupeByClientMutationId(queue, duplicate);
    expect(result).toBe(queue);
    expect(result).toHaveLength(1);
  });

  it('appends a mutation with a fresh client_mutation_id', () => {
    // The helper used to return the queue unchanged in both branches, so a
    // queued mutation was silently dropped instead of being stored.
    const queue = [mutation(1)];
    const fresh = mutation(2);
    const result = dedupeByClientMutationId(queue, fresh);
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(queue[0]);
    expect(result[1].id).toBe('m-2');
    expect(result).not.toBe(queue);
  });

  it('reports whether a client_mutation_id is already queued', () => {
    const queue = [mutation(1)];
    expect(hasClientMutationId(queue, 'm-1')).toBe(true);
    expect(hasClientMutationId(queue, 'm-2')).toBe(false);
    expect(hasClientMutationId(queue, '')).toBe(false);
    expect(hasClientMutationId(queue, undefined)).toBe(false);
  });

  it('appends a fresh mutation to a real queue', () => {
    let queue: OutboxMutation[] = [];
    queue = appendToOutboxCapped(queue, mutation(1));
    queue = appendToOutboxCapped(queue, mutation(2));
    expect(queue.map((item) => item.id)).toEqual(['m-1', 'm-2']);
  });

  it('builds a mutation with a stable client_mutation_id', () => {
    const built = buildOutboxMutation({
      clientMutationId: 'stable-id',
      kind: 'create_lead',
      label: 'New lead',
      payload: { phone: '9829112233' },
    });
    expect(built.id).toBe('stable-id');
    expect(built.client_mutation_id).toBe('stable-id');
    expect(built.status).toBe('queued');
    expect(built.attempts).toBe(0);
  });

  it('generates a client_mutation_id when the caller does not supply one', () => {
    const built = buildOutboxMutation({
      kind: 'add_note',
      label: 'Note',
      payload: {},
    });
    expect(built.client_mutation_id.length).toBeGreaterThan(0);
  });
});

describe('professional-link failure retry', () => {
  it('queues one deterministic link mutation after the original lead link step fails', async () => {
    const lead = { id: 'lead-1' };
    const payload = {
      designation: 'Architect',
      is_professional: true,
      name: 'Primary Architect',
      phone: '9876543212',
      additional_contacts: [{
        name: 'Architect One',
        designation: 'Architect',
        is_professional: true,
        phone: '+91 98765-43210',
        alternate_phone: '9876543211',
        email: 'architect@example.test',
        firm_name: 'Studio One',
      }],
      referred_by: { id: 'referrer-1', name: 'Referral Professional' },
      assigned_to: 'Amanpreet Singh',
      address: 'Sector 70, Mohali',
      site_plus_code: '8J2V+XX Mohali',
    };
    const linkFailure = new Error('junction insert failed');
    const queuedMutations: OutboxMutation[] = [];
    const enqueue = vi.fn((input: ProfessionalLinkRetryMutationInput) => {
      queuedMutations.push(buildOutboxMutation(input));
      return { status: 'queued' as const };
    });
    const onLinkFailure = vi.fn((
      error: unknown,
      failedLead: typeof lead,
      failedPayload: typeof payload,
    ) => enqueueProfessionalLinkRetry(enqueue, failedLead, failedPayload, 'Amanpreet Singh'));

    await registerProfessionalLinksForLead(lead, payload, {
      registerProfessionalLink: async () => { throw linkFailure; },
      onLinkFailure,
    });

    expect(onLinkFailure).toHaveBeenCalledWith(linkFailure, lead, payload);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const retry = buildProfessionalLinkRetryMutation(lead, payload, 'Amanpreet Singh');
    expect(queuedMutations).toHaveLength(1);
    expect(queuedMutations[0].kind).toBe('link_lead_professionals');
    expect(queuedMutations[0].client_mutation_id).toBe(retry.clientMutationId);
    expect(retry.kind).toBe('link_lead_professionals');
    expect(retry.payload).toMatchObject({
      leadId: 'lead-1',
      createdBy: 'Amanpreet Singh',
      referral: payload.referred_by,
      contacts: [
        {
          name: 'Primary Architect',
          phone: '9876543212',
          isPrimaryContact: true,
        },
        {
          name: 'Architect One',
          phone: '+91 98765-43210',
          designation: 'Architect',
          isPrimaryContact: false,
        },
      ],
    });

    const queued = buildOutboxMutation(retry);
    expect(queued.client_mutation_id).toBe(retry.clientMutationId);
    expect(hasClientMutationId([queued], retry.clientMutationId)).toBe(true);
  });

  it('keeps the same retry key when a replay is enqueued again', () => {
    const payload = {
      designation: 'Homeowner',
      additional_contacts: [{
        name: 'Architect One',
        designation: 'Architect',
        is_professional: true,
        phone: '9876543210',
      }],
    };
    const first = buildProfessionalLinkRetryMutation({ id: 'lead-2' }, payload, 'Staff Name');
    const replay = buildProfessionalLinkRetryMutation({ id: 'lead-2' }, payload, 'Staff Name');

    expect(replay.clientMutationId).toBe(first.clientMutationId);
    expect(hasClientMutationId([buildOutboxMutation(first)], replay.clientMutationId)).toBe(true);
  });
});

describe('exponential backoff', () => {
  it('uses 2s, then 5s, then 15s', () => {
    expect(OUTBOX_BACKOFF_MS).toEqual([2000, 5000, 15000]);
    expect(nextBackoffMs(1)).toBe(2000);
    expect(nextBackoffMs(2)).toBe(5000);
    expect(nextBackoffMs(3)).toBe(15000);
  });

  it('stays at 15s for every further attempt', () => {
    expect(nextBackoffMs(4)).toBe(15000);
    expect(nextBackoffMs(99)).toBe(15000);
  });

  it('parks after exactly eight failed attempts and keeps earlier attempts retryable', () => {
    expect(OUTBOX_MAX_RETRIES).toBe(8);
    let queued = mutation(7);
    for (let attempt = 1; attempt < OUTBOX_MAX_RETRIES; attempt += 1) {
      queued = withIncrementedAttempt(queued, 10_000);
      expect(queued.status).toBe('queued');
      expect(queued.attempts).toBe(attempt);
    }
    const parked = withIncrementedAttempt(queued, 10_000);
    expect(parked.status).toBe('needs_review');
    expect(parked.attempts).toBe(8);
    expect(parked.conflictReason).toBe('retry_exhausted');
    expect(parked.conflictMessage).toBe(OUTBOX_RETRY_EXHAUSTED_MESSAGE);
    expect(parked.nextAttemptAt).toBeNull();
  });

  it('increments the attempt counter', () => {
    expect(withIncrementedAttempt(mutation(1)).attempts).toBe(1);
    expect(withIncrementedAttempt(withIncrementedAttempt(mutation(1))).attempts).toBe(2);
  });
});

describe('duplicate conflict routing', () => {
  it('detects a duplicate phone on a queued lead mutation', () => {
    const queued = mutation(1, {
      kind: 'create_lead',
      payload: { phone: '+91 98291 12233' },
    });
    const conflict = detectDuplicatePhoneConflict(queued, new Set(['9829112233']));
    expect(conflict).not.toBeNull();
    expect(conflict).toContain('9829112233');
  });

  it('reads the phone from the create_lead payload shape', () => {
    const queued = mutation(1, {
      kind: 'create_lead',
      payload: { lead: { phone: '9829112233' } },
    });
    expect(readMutationPhone(queued.payload)).toBe('9829112233');
    expect(detectDuplicatePhoneConflict(queued, new Set(['9829112233']))).not.toBeNull();
  });

  it('reads the phone from the update_lead payload shape', () => {
    const queued = mutation(1, {
      kind: 'update_lead',
      payload: { leadId: 'l1', updates: { phone: '9829112233' } },
    });
    expect(readMutationPhone(queued.payload)).toBe('9829112233');
    expect(detectDuplicatePhoneConflict(queued, new Set(['9829112233']))).not.toBeNull();
  });

  it('never flags a forced save', () => {
    // `force_create` is the user explicitly asking to keep the record.
    const queued = mutation(1, {
      kind: 'create_lead',
      payload: { lead: { phone: '9829112233' }, forceSave: true },
    });
    expect(isForceSavedMutation(queued)).toBe(true);
    expect(detectDuplicatePhoneConflict(queued, new Set(['9829112233']))).toBeNull();
  });

  it('does not flag a phone that is free', () => {
    const queued = mutation(1, {
      kind: 'create_lead',
      payload: { phone: '9829112233' },
    });
    expect(detectDuplicatePhoneConflict(queued, new Set(['9000000000']))).toBeNull();
    expect(detectDuplicatePhoneConflict(queued, new Set())).toBeNull();
  });

  it('does not flag mutations that are not lead writes', () => {
    const queued = mutation(1, { kind: 'add_note', payload: { phone: '9829112233' } });
    expect(detectDuplicatePhoneConflict(queued, new Set(['9829112233']))).toBeNull();
  });

  it('parks the mutation as needs_review instead of dropping it', () => {
    const queued = mutation(1, { kind: 'create_lead', payload: { phone: '9829112233' } });
    const parked = markNeedsReview(queued, 'Duplicate phone number');
    expect(parked.status).toBe('needs_review');
    expect(parked.conflictMessage).toBe('Duplicate phone number');
    expect(parked.id).toBe(queued.id);
  });

  it('partitions the queue into replayable and review items', () => {
    const queue = [
      mutation(1),
      markNeedsReview(mutation(2), 'conflict'),
      mutation(3, { status: 'syncing' }),
    ];
    const { replayable, needsReview } = partitionOutbox(queue);
    expect(replayable).toHaveLength(2);
    expect(needsReview).toHaveLength(1);
    expect(needsReview[0].id).toBe('m-2');
  });

  it('removes a resolved mutation from the queue', () => {
    const queue = [mutation(1), mutation(2)];
    expect(removeFromOutbox(queue, 'm-1').map((item) => item.id)).toEqual(['m-2']);
  });

  it('converges two stores so a queued mutation is never lost', () => {
    const indexed = [mutation(1)];
    const local = [mutation(2)];
    const merged = mergeOutboxQueues(indexed, local);
    expect(merged.map((item) => item.id)).toEqual(['m-1', 'm-2']);
  });

  it('lets the primary store win a duplicate id', () => {
    const primary = mutation(1, { label: 'from IndexedDB' });
    const secondary = mutation(1, { label: 'from localStorage' });
    const merged = mergeOutboxQueues([primary], [secondary]);
    expect(merged).toHaveLength(1);
    expect(merged[0].label).toBe('from IndexedDB');
  });
});

describe('replay backoff schedule', () => {
  it('waits 2s, then 5s, then 15s for the first three attempts', () => {
    // The retry scheduler used `attempt + 1`, which shifted every delay by
    // one: attempt 1 waited 5s instead of 2s.
    expect(nextBackoffMs(1)).toBe(2000);
    expect(nextBackoffMs(2)).toBe(5000);
    expect(nextBackoffMs(3)).toBe(15000);
  });

  it('stays at 15s for every further attempt', () => {
    expect(nextBackoffMs(4)).toBe(15000);
    expect(nextBackoffMs(10)).toBe(15000);
  });
});

describe('duplicate lead recovery candidates (Commit 3 review fixes)', () => {
  const queuedLead = { name: 'Site Lead', phone: '9829000000', notes: 'Front gate' };

  const parkedDuplicate = (index: number): OutboxMutation => {
    const parked = parkTerminalOutboxFailure(
      mutation(index, { kind: 'create_lead', payload: { lead: queuedLead } }),
      { code: '23505', message: 'duplicate key value violates unique constraint' },
    );
    expect(parked).not.toBeNull();
    return parked as OutboxMutation;
  };

  const isRecoveryCandidate = (item: OutboxMutation): boolean =>
    item.status === 'needs_review' &&
    item.kind === 'create_lead' &&
    item.conflictReason === 'duplicate_db';

  it('produces the exact shape the PendingOutboxDrawer resolves via the duplicate RPC', () => {
    const parked = parkedDuplicate(1);
    expect(isRecoveryCandidate(parked)).toBe(true);
    expect(readMutationPhone(parked.payload)).toBe('9829000000');
  });

  it('never treats a queued (not parked) lead as a recovery candidate', () => {
    const queued = mutation(3, { kind: 'create_lead', payload: { lead: queuedLead } });
    expect(isRecoveryCandidate(queued)).toBe(false);
  });

  it('keeps sibling queue entries intact when one recovery is committed after a reload', () => {
    const parked = parkedDuplicate(1);
    const queue = [
      mutation(0),
      parked,
      mutation(2, { kind: 'create_lead', payload: { lead: { name: 'Other lead', phone: '9829000001' } } }),
    ];
    const next = removeFromOutbox(queue, parked.id);
    expect(next.map((item) => item.id)).toEqual(['m-0', 'm-2']);
    expect(next[1].status).toBe('queued');
    expect(isRecoveryCandidate(next[1])).toBe(false);
  });
});

describe('per-ID duplicate recovery locks', () => {
  it('allows different IDs concurrently and rejects a duplicate in-flight recovery', async () => {
    const locks = new Set<string>();
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstOperation = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondOperation = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const first = runWithRecoveryLock(locks, 'mutation-1', () => firstOperation);
    const second = runWithRecoveryLock(locks, 'mutation-2', () => secondOperation);
    let duplicateRan = false;
    const duplicate = await runWithRecoveryLock(locks, 'mutation-1', async () => { duplicateRan = true; });

    expect(duplicate).toEqual({ acquired: false });
    expect(duplicateRan).toBe(false);
    expect(locks).toEqual(new Set(['mutation-1', 'mutation-2']));

    releaseFirst();
    await expect(first).resolves.toEqual({ acquired: true, value: undefined });
    expect(locks).toEqual(new Set(['mutation-2']));
    releaseSecond();
    await expect(second).resolves.toEqual({ acquired: true, value: undefined });
    expect(locks.size).toBe(0);
  });

  it('clears the lock in finally when recovery fails', async () => {
    const locks = new Set<string>();
    await expect(runWithRecoveryLock(locks, 'mutation-fails', async () => {
      throw new Error('upload failed');
    })).rejects.toThrow('upload failed');
    expect(locks.has('mutation-fails')).toBe(false);
  });
});


describe('offline lead photo replay', () => {
  it('decodes a serialized base64 data URL back into the original file bytes', async () => {
    const decoded = decodeOfflineLeadAttachment({
      name: 'site-photo.jpg', type: 'image/jpeg', data_url: 'data:image/jpeg;base64,SGVsbG8=',
    });
    expect(decoded.name).toBe('site-photo.jpg');
    expect(decoded.type).toBe('image/jpeg');
    await expect(decoded.blob.text()).resolves.toBe('Hello');
  });

  it('isolates upload failures after a lead exists and reports counts without throwing', async () => {
    const attempts: Array<{ entityId: string; fileName: string; uploadedBy: string }> = [];
    const result = await uploadOfflineLeadAttachments({
      leadId: 'lead-created-once', uploadedBy: 'Amanpreet Singh',
      attachments: [
        { name: 'first.jpg', type: 'image/jpeg', data_url: 'data:image/jpeg;base64,QQ==' },
        { name: 'second.jpg', type: 'image/jpeg', data_url: 'data:image/jpeg;base64,Qg==' },
      ],
      createFile: (blob, name, type) => ({ name, type, size: blob.size } as File),
      uploadFile: async ({ entityId, file, uploadedBy }) => {
        attempts.push({ entityId, fileName: file.name, uploadedBy: uploadedBy ?? '' });
        if (file.name === 'second.jpg') throw new Error('storage unavailable');
      },
    });
    expect(attempts).toEqual([
      { entityId: 'lead-created-once', fileName: 'first.jpg', uploadedBy: 'Amanpreet Singh' },
      { entityId: 'lead-created-once', fileName: 'second.jpg', uploadedBy: 'Amanpreet Singh' },
    ]);
    expect(result).toEqual({ attempted: 2, uploaded: 1, failed: 1 });
  });

  it('counts malformed serialized photos as failed instead of failing lead replay', async () => {
    const result = await uploadOfflineLeadAttachments({
      leadId: 'lead-created-once', uploadedBy: 'Amanpreet Singh',
      attachments: [{ name: 'missing-data.jpg', type: 'image/jpeg', data_url: 'not-a-data-url' }],
      uploadFile: async () => { throw new Error('must not be called'); },
      createFile: () => { throw new Error('must not be called'); },
    });
    expect(result).toEqual({ attempted: 1, uploaded: 0, failed: 1 });
  });
});
