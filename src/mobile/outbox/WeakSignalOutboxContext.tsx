import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useAuth } from '@/contexts/AuthContext';
import { useLeads } from '@/hooks/useLeads';
import { useTasks } from '@/hooks/useTasks';
import type { TaskLifecycleInput } from '@/lib/taskLifecycleService';
import { useReminders } from '@/hooks/useReminders';
import { useLogActivity } from '@/hooks/useActivityLog';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import { useToast } from '@/hooks/use-toast';
import { normalizePhone10 } from '@/lib/phone';
import { supabase } from '@/integrations/supabase/client';
import { requireSafeStaffName, resolveSafeStaffName } from '@/mobile/lib/staffAttribution';
import { mapDesignationToProfessionalType } from '@/lib/professionalResolver';
import { buildReferralLinkInsert } from '@/lib/professionalLeadAssociations';
import {
  enqueueProfessionalLinkRetry,
  createLeadAndRegisterProfessionalLink,
  getOutboxProfessionalContacts,
  registerProfessionalLinksForLead,
} from '@/mobile/lib/outboxProfessionalRegistration';
import { buildCrossOwnerAttachmentPath, logCrossOwnerLeadActivity, type CrossOwnerActivityAttachment } from '@/lib/leadCollaboration';
import { runWithRecoveryLock } from '@/mobile/outbox/recoveryLock';
import { uploadOfflineLeadAttachments } from '@/mobile/lib/offlineLeadAttachments';

import type { OutboxMutation } from '@/mobile/types/crmTypes';
import {
  OUTBOX_FULL_MESSAGE,
  OUTBOX_LEAD_REPLAY_WINDOW_MS,
  OUTBOX_MAX_ITEMS,
  appendToOutboxOrRefuse,
  buildActivityMetadata,
  buildOutboxMutation,
  computeNextAttemptAt,
  detectDuplicatePhoneConflict,
  hasClientMutationId,
  hasPendingOutboxWork,
  isDuplicateLeadForReplay,
  isDuplicateReminderForReplay,
  isForceSavedMutation,
  loadOutbox,
  markNeedsReview,
  OUTBOX_STAFF_PROFILE_CONFLICT_MESSAGE,
  parkTerminalOutboxFailure,
  readMutationPhone,
  removeFromOutbox,
  saveOutbox,
  shouldRunOutboxSync,
  withIncrementedAttempt,
  withNextAttempt,
  type OutboxConflictResolution,
} from '@/mobile/outbox/weakSignalOutbox';

export interface WeakSignalOutboxContextValue {
  /** The durable queue, oldest first. */
  outbox: OutboxMutation[];
  /** True when the browser reports a network connection. */
  isOnline: boolean;
  /** True while the queue is being replayed. */
  isSyncingOutbox: boolean;
  /** Number of mutations waiting for a human decision. */
  conflictCount: number;
  /** Last error raised by the outbox (for example a failed forced save). */
  lastError: string | null;
  /** Clears {@link lastError}. */
  clearLastError: () => void;
  /** Parks a mutation on the device. Returns the queued mutation. */
  enqueue: (input: {
    clientMutationId?: string;
    kind: OutboxMutation['kind'];
    label: string;
    payload: Record<string, unknown>;
  }) => OutboxMutation;
  /** Attempts to replay the queue immediately. */
  syncOutboxNow: () => Promise<void>;
  /** Resolves a parked conflict. */
  resolveOutboxConflict: (
    mutationId: string,
    resolution: OutboxConflictResolution,
  ) => Promise<void>;
  /** Drops a mutation without applying it. */
  discardOutboxMutation: (mutationId: string) => Promise<void>;
  recoverDuplicateLeadAsActivity: (mutationId: string, leadId: string, requestCollab?: boolean, requestMessage?: string) => Promise<void>;
  /** Mutations whose duplicate-recovery save is currently in flight. */
  recoveringIds: Record<string, boolean>;
  /**
   * Per-mutation recovery failures, keyed by mutation id.
   *
   * REVIEW FIX (Commit 3 review): a failure on ONE queued lead must never
   * overwrite or hide the error of ANOTHER one — a single shared error string
   * meant the drawer could show the wrong explanation (or none) next to each
   * card. Independent of `recoveringId` so a finished save clears its own
   * flag while the error stays visible until that mutation succeeds.
   */
  recoveryErrors: Record<string, string>;
}

const WeakSignalOutboxContext = createContext<WeakSignalOutboxContextValue | undefined>(undefined);

/** Narrows an unknown value to a plain object without `any`. */
function toRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** Reads a string field out of an unknown payload. */
function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * True when a note or a call with this idempotency key was already written.
 *
 * The `client_mutation_id` lives in the `metadata` JSONB of the activity row,
 * so a replay after a dropped response finds the row and skips the insert.
 */
async function activityMutationExists(clientMutationId: string | undefined): Promise<boolean> {
  if (!clientMutationId) return false;
  const { data, error } = await supabase
    .from('activity_log')
    .select('id')
    .eq('metadata->>client_mutation_id', clientMutationId)
    .limit(1);
  // A failed lookup must never look like "not applied" — that would duplicate
  // the row. The error is thrown so the mutation is retried instead.
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

/**
 * True when a lead with the same phone and the same owner was created inside
 * the replay window — the first attempt landed and only the response was lost.
 */
async function findRecentLeadForReplay(phone: string, createdBy: string): Promise<{ id: string } | null> {
  const windowStart = new Date(Date.now() - OUTBOX_LEAD_REPLAY_WINDOW_MS).toISOString();
  const { data, error } = await supabase
    .from('leads')
    .select('id, phone, created_by, created_at, status, deleted_at')
    .gte('created_at', windowStart)
    .is('deleted_at', null)
    .neq('status', 'deleted')
    .limit(100);
  if (error) throw error;
  const existing = (data ?? []).find((lead) =>
    lead.deleted_at == null &&
    String(lead.status ?? '').toLowerCase() !== 'deleted' &&
    isDuplicateLeadForReplay(lead, phone, createdBy)
  );
  return existing ? { id: existing.id } : null;
}

/** True when an identical reminder already exists. */
async function reminderExists(candidate: {
  entity_type: string | null;
  entity_id: string | null;
  reminder_datetime: string | null;
  title: string | null;
}): Promise<boolean> {
  if (!candidate.entity_type || !candidate.entity_id || !candidate.title) return false;
  const { data, error } = await supabase
    .from('reminders')
    .select('id, entity_type, entity_id, reminder_datetime, title')
    .eq('entity_type', candidate.entity_type)
    .eq('entity_id', candidate.entity_id)
    .eq('title', candidate.title)
    .limit(20);
  if (error) throw error;
  return (data ?? []).some((row) => isDuplicateReminderForReplay(row, candidate));
}

export const WeakSignalOutboxProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { user, profile } = useAuth();
  const userId = user?.id ?? null;

  const { leads, addLead, updateLead } = useLeads();
  const { updateTask, addTask, runTaskLifecycleAction } = useTasks();
  const { addReminder, snoozeReminder, dismissReminder } = useReminders();
  const { logActivity } = useLogActivity();
  const { toast } = useToast();

  const [outbox, setOutbox] = useState<OutboxMutation[]>([]);
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncingOutbox, setIsSyncingOutbox] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [recoveringIds, setRecoveringIds] = useState<Record<string, boolean>>({});
  const [recoveryErrors, setRecoveryErrors] = useState<Record<string, string>>({});
  const recoveryLocksRef = useRef(new Set<string>());

  const syncingRef = useRef(false);
  /** Guards against two triggers replaying the queue at the same time. */
  const syncInFlightRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  /** Mirror of the queue so `enqueue` never has to run inside a state updater. */
  const outboxRef = useRef<OutboxMutation[]>([]);
  /**
   * The live phone set lives in a ref on purpose: a `leads` refetch must not
   * rebuild the context value, which would re-open IndexedDB for every
   * consumer of the provider.
   */
  const livePhoneSetRef = useRef<Set<string>>(new Set());

  /* ------------------------------- scoping ------------------------------- */

  /**
   * The signed-in user owns the durable queue.
   *
   * The ref is refreshed during render so the stable sync function always
   * reads the current user without becoming unstable itself.
   */
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;

  /* ----------------------------- persistence ----------------------------- */

  const persist = useCallback(async (queue: OutboxMutation[]) => {
    await saveOutbox(queue, userIdRef.current);
  }, []);

  /**
   * Single write path for the queue: updates the ref, the state and the
   * durable store together.
   */
  const commitQueue = useCallback(
    (next: OutboxMutation[]) => {
      outboxRef.current = next;
      setOutbox(next);
      void persist(next);
    },
    [persist],
  );

  const commitQueueRef = useRef(commitQueue);
  commitQueueRef.current = commitQueue;

  /* ------------------------------ scheduling ----------------------------- */

  /**
   * Arms exactly one timer for the earliest pending attempt.
   *
   * When there is nothing to retry no timer is armed at all, so an idle app
   * never spins.
   */
  const armRetryTimer = useCallback((queue: OutboxMutation[]) => {
    if (retryTimerRef.current !== null) {
      if (typeof window !== 'undefined') window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    const nextAttemptAt = computeNextAttemptAt(queue, Date.now());
    if (nextAttemptAt === null) return;
    if (typeof window === 'undefined') return;

    const delay = Math.max(0, nextAttemptAt - Date.now());
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      void syncRef.current?.();
    }, delay);
  }, []);

  const armRetryTimerRef = useRef(armRetryTimer);
  armRetryTimerRef.current = armRetryTimer;

  /* ------------------------------- enqueue ------------------------------- */

  const enqueue = useCallback<WeakSignalOutboxContextValue['enqueue']>(
    (input) => {
      const mutation = buildOutboxMutation(input);
      const current = outboxRef.current;

      // A mutation with the same `client_mutation_id` is already queued — the
      // replay is idempotent, so the queue is left untouched.
      if (hasClientMutationId(current, mutation.client_mutation_id)) return mutation;

      // The new mutation is scheduled for its first attempt so the scheduler
      // can arm exactly one timer for it.
      const scheduled = withNextAttempt(mutation);
      const { queue, refused } = appendToOutboxOrRefuse(current, scheduled, OUTBOX_MAX_ITEMS);

      if (refused) {
        // The queue is full: the new work is REFUSED, never stored and never
        // silently traded against the oldest queued mutation.
        toast({ title: OUTBOX_FULL_MESSAGE });
        return { ...mutation, status: 'full' };
      }

      // The persist call deliberately lives OUTSIDE the state updater: a
      // functional updater can run twice under React StrictMode, which would
      // write the durable queue twice.
      commitQueueRef.current(queue);
      armRetryTimerRef.current(queue);
      return scheduled;
    },
    [toast],
  );

  /* -------------------------------- replay ------------------------------- */

  useEffect(() => {
    const phones = new Set<string>();
    leads.forEach((lead) => {
      const digits = (lead.phone ?? '').replace(/\D/g, '');
      if (digits.length >= 10) phones.add(digits.slice(-10));
    });
    livePhoneSetRef.current = phones;
  }, [leads]);

  /**
   * The owner written on a lead created by the replay.
   *
   * It mirrors what `addLead` stores, so the replay guard compares like with
   * like.
   */
  const creatorValue = requireSafeStaffName(
    profile?.full_name ?? null,
    profile?.full_name ?? null,
    '',
  );

  const applyMutation = useCallback(
    async (mutation: OutboxMutation): Promise<{ ok: boolean; conflict?: string }> => {
      const payload = toRecord(mutation.payload);

      switch (mutation.kind) {
        case 'create_lead': {
          // A forced save is the user explicitly asking to keep the record, so
          // the duplicate check is skipped for it.
          if (!isForceSavedMutation(mutation)) {
            const conflict = detectDuplicatePhoneConflict(mutation, livePhoneSetRef.current);
            if (conflict) return { ok: false, conflict };
          }

          // Idempotent replay: the first attempt may have landed without the
          // response ever reaching the device.
          const phone10 = normalizePhone10(readMutationPhone(payload));
          const recoveredLead = phone10
            ? await findRecentLeadForReplay(phone10, creatorValue)
            : null;

          const { forceSave, ...leadPayload } = toRecord(payload.lead);
          // A queued lead can never be attributed without a staff full name.
          // The mutation is parked for review instead of writing "System".
          if (!creatorValue) {
            throw new Error(OUTBOX_STAFF_PROFILE_CONFLICT_MESSAGE);
          }
          const replayLeadPayload: Record<string, unknown> & {
            created_by: string;
            designation?: unknown;
            additional_contacts?: unknown;
            referred_by?: unknown;
          } = {
            ...leadPayload,
            created_by: creatorValue,
          };
          const linkRegistrationDeps = {
            registerProfessionalLink: async (
              createdLead: { id: string },
              newLeadPayload: Record<string, unknown> & {
                created_by: string;
                designation?: unknown;
                additional_contacts?: unknown;
                referred_by?: unknown;
              },
            ) => {
              const candidates = getOutboxProfessionalContacts(
                newLeadPayload as Record<string, unknown>,
              );
              const errors: string[] = [];
              const linkedRows = new Map<string, {
                lead_id: string;
                professional_id: string;
                is_primary_contact: boolean;
                contact_designation: string;
              }>();
              const phoneToProfessionalId = new Map<string, string>();

              const findActiveProfessional = async (phone10: string): Promise<string | null> => {
                if (phoneToProfessionalId.has(phone10)) return phoneToProfessionalId.get(phone10) ?? null;
                const lookup = await supabase
                  .from('professionals')
                  .select('id')
                  .eq('status', 'active')
                  .or(`phone.eq.${phone10},alternate_phone.eq.${phone10}`)
                  .limit(2);
                if (lookup.error) throw lookup.error;
                if ((lookup.data || []).length > 1) {
                  throw new Error('More than one active professional matches this phone. The link needs manual review.');
                }
                const professionalId = lookup.data?.[0]?.id ?? null;
                if (professionalId) phoneToProfessionalId.set(phone10, professionalId);
                return professionalId;
              };

              for (const candidate of candidates) {
                try {
                  const phone10 = normalizePhone10(candidate.phone);
                  let professionalId = candidate.professionalId;
                  if (!professionalId) {
                    if (!phone10) continue;
                    professionalId = await findActiveProfessional(phone10);
                  }

                  if (!professionalId) {
                    if (!phone10) continue;
                    const alternatePhone = normalizePhone10(candidate.alternatePhone);
                    const rawAssignedTo = typeof newLeadPayload.assigned_to === 'string'
                      ? newLeadPayload.assigned_to
                      : null;
                    const assignedTo = resolveSafeStaffName(rawAssignedTo, null) ?? creatorValue;
                    const insert = await supabase
                      .from('professionals')
                      .insert({
                        name: candidate.name || 'Professional',
                        phone: phone10,
                        alternate_phone: alternatePhone || null,
                        email: candidate.email,
                        firm_name: candidate.firmName,
                        address: typeof newLeadPayload.address === 'string'
                          ? newLeadPayload.address
                          : (typeof newLeadPayload.site_location === 'string' ? newLeadPayload.site_location : null),
                        professional_type: mapDesignationToProfessionalType(candidate.designation),
                        status: 'active',
                        priority: 3,
                        assigned_to: assignedTo,
                        created_by: creatorValue,
                        site_plus_code: typeof newLeadPayload.site_plus_code === 'string' ? newLeadPayload.site_plus_code : null,
                        added_via_lead_id: createdLead.id,
                      })
                      .select('id')
                      .single();

                    if (insert.error?.code === '23505') {
                      professionalId = await findActiveProfessional(phone10);
                      if (!professionalId) {
                        throw new Error('A duplicate professional phone was detected, but a unique active professional could not be resolved.');
                      }
                    } else if (insert.error) {
                      throw insert.error;
                    } else {
                      professionalId = insert.data?.id ?? null;
                      if (professionalId) phoneToProfessionalId.set(phone10, professionalId);
                    }
                  }

                  if (!professionalId) {
                    throw new Error('The professional record was not returned after registration.');
                  }

                  const previous = linkedRows.get(professionalId);
                  if (!previous || (candidate.isPrimaryContact && !previous.is_primary_contact)) {
                    linkedRows.set(professionalId, {
                      lead_id: createdLead.id,
                      professional_id: professionalId,
                      is_primary_contact: candidate.isPrimaryContact,
                      contact_designation: candidate.designation,
                    });
                  }
                } catch (error) {
                  errors.push(error instanceof Error ? error.message : String(error));
                }
              }

              if (linkedRows.size > 0) {
                const { error: linkError } = await supabase
                  .from('lead_professionals')
                  .upsert(Array.from(linkedRows.values()), { onConflict: 'lead_id,professional_id' });
                if (linkError) errors.push(`Group 1 link upsert failed: ${linkError.message}`);
              }

              const referralLink = buildReferralLinkInsert(createdLead.id, newLeadPayload.referred_by);
              if (referralLink) {
                const { error: referralError } = await supabase
                  .from('lead_professionals')
                  .upsert([referralLink], {
                    onConflict: 'lead_id,professional_id',
                    ignoreDuplicates: true,
                  });
                if (referralError) errors.push(`Group 3 referral link failed: ${referralError.message}`);
              }

              if (errors.length > 0) {
                throw new Error(errors.join('; '));
              }
            },
            onLinkFailure: (
              error: unknown,
              createdLead: { id: string },
              failedPayload: Record<string, unknown>,
            ) => {
              const message = error instanceof Error ? error.message : String(error);
              const queued = enqueueProfessionalLinkRetry(
                enqueue,
                createdLead,
                failedPayload,
                creatorValue,
              );
              toast({
                title: queued.status === 'full'
                  ? 'Lead saved; professional link retry was not queued'
                  : 'Lead saved; professional link retry queued',
                description: queued.status === 'full'
                  ? `The professional association failed: ${message}. Reconnect and free space in the offline queue before retrying.`
                  : `The professional association failed: ${message}. It will retry automatically when the connection is available.`,
                variant: queued.status === 'full' ? 'destructive' : 'default',
              });
            },
          };

          let replayedLead: { id: string };
          if (recoveredLead) {
            // The lead insert landed on the previous attempt, but the app may
            // have stopped before junction linking. Repair it without reinsert.
            replayedLead = recoveredLead;
            await registerProfessionalLinksForLead(recoveredLead, replayLeadPayload, linkRegistrationDeps);
          } else {
            replayedLead = await createLeadAndRegisterProfessionalLink(replayLeadPayload, {
              addLead: async (newLeadPayload) => addLead(
                newLeadPayload as unknown as Parameters<typeof addLead>[0],
                // The outbox reports the failure once, through the drawer.
                { suppressToast: true },
              ),
              ...linkRegistrationDeps,
            });
          }
          const attachmentUpload = await uploadOfflineLeadAttachments({
            attachments: payload.offline_attachments,
            leadId: replayedLead.id,
            uploadedBy: creatorValue,
          });
          if (attachmentUpload.failed > 0) {
            toast({
              title: 'Lead saved',
              description: `Lead saved; ${attachmentUpload.failed} photo(s) failed to upload — attach from the lead profile`,
              variant: 'destructive',
            });
          }
          return { ok: true };
        }
        case 'update_lead': {
          if (!isForceSavedMutation(mutation)) {
            const conflict = detectDuplicatePhoneConflict(mutation, livePhoneSetRef.current);
            if (conflict) return { ok: false, conflict };
          }
          const { forceSave, ...updates } = toRecord(payload.updates);
          const updatedLeadId = String(payload.leadId ?? '');
          await updateLead(
            updatedLeadId,
            updates as unknown as Parameters<typeof updateLead>[1],
            // The outbox reports the failure once, through the drawer.
            { suppressToast: true },
          );
          // PR #189-F2: replay the photos staged during an offline Edit save.
          // Per-photo failures are non-fatal, exactly like create_lead.
          const editAttachmentUpload = await uploadOfflineLeadAttachments({
            attachments: payload.offline_attachments ?? payload.offlineAttachments,
            leadId: updatedLeadId,
            uploadedBy: creatorValue,
          });
          if (editAttachmentUpload.failed > 0) {
            toast({
              title: 'Lead updated',
              description: `Lead updated; ${editAttachmentUpload.failed} photo(s) failed to upload — attach from the lead profile`,
              variant: 'destructive',
            });
          }
          return { ok: true };
        }
        case 'create_task': {
          await addTask(payload.task as Parameters<typeof addTask>[0]);
          return { ok: true };
        }
        case 'task_action': {
          const lifecycle = toRecord(payload.lifecycleInput);
          if (typeof payload.action === 'string' && lifecycle.action) {
            await runTaskLifecycleAction({
              ...(lifecycle as unknown as TaskLifecycleInput),
              action: lifecycle.action as TaskLifecycleInput['action'],
              taskId: String(payload.taskId ?? lifecycle.taskId ?? ''),
              clientMutationId: mutation.client_mutation_id,
              source: 'outbox',
            });
          } else {
            await updateTask(
              payload.taskId as string,
              (payload.updates ?? {}) as unknown as Parameters<typeof updateTask>[1],
            );
          }
          return { ok: true };
        }
        case 'link_lead_professionals': {
          const leadId = readString(payload.leadId);
          if (!leadId) throw new Error('The professional-link retry is missing its lead id.');
          if (!creatorValue) throw new Error(OUTBOX_STAFF_PROFILE_CONFLICT_MESSAGE);

          const contactRecords = Array.isArray(payload.contacts) ? payload.contacts : [];
          const normalizedContacts = contactRecords.map((entry) => {
            const contact = toRecord(entry);
            return {
              professional_id: readString(contact.professionalId) ?? readString(contact.id),
              name: readString(contact.name) ?? '',
              phone: readString(contact.phone) ?? '',
              alternate_phone: readString(contact.alternatePhone),
              email: readString(contact.email),
              firm_name: readString(contact.firmName),
              designation: readString(contact.designation) ?? readString(contact.role) ?? '',
              is_professional: true,
              is_primary_contact: contact.isPrimaryContact === true,
            };
          });
          const primaryContact = normalizedContacts.find((contact) => contact.is_primary_contact);
          const registrationPayload = {
            ...(primaryContact ?? {}),
            additional_contacts: normalizedContacts.filter((contact) => !contact.is_primary_contact),
          };
          const candidates = getOutboxProfessionalContacts(registrationPayload);
          const replayCreator = resolveSafeStaffName(readString(payload.createdBy), null) ?? creatorValue;
          const assignedTo = resolveSafeStaffName(readString(payload.assignedTo), null) ?? replayCreator;
          const errors: string[] = [];
          const linkedRows = new Map<string, {
            lead_id: string;
            professional_id: string;
            is_primary_contact: boolean;
            contact_designation: string;
          }>();
          const phoneToProfessionalId = new Map<string, string>();

          const findActiveProfessional = async (phone10: string): Promise<string | null> => {
            if (phoneToProfessionalId.has(phone10)) {
              return phoneToProfessionalId.get(phone10) ?? null;
            }
            const lookup = await supabase
              .from('professionals')
              .select('id')
              .eq('status', 'active')
              .or(`phone.eq.${phone10},alternate_phone.eq.${phone10}`)
              .limit(2);
            if (lookup.error) throw lookup.error;
            if ((lookup.data || []).length > 1) {
              throw new Error('More than one active professional matches this phone. The link needs manual review.');
            }
            const professionalId = lookup.data?.[0]?.id ?? null;
            if (professionalId) phoneToProfessionalId.set(phone10, professionalId);
            return professionalId;
          };

          for (const candidate of candidates) {
            try {
              const phone10 = normalizePhone10(candidate.phone);
              let professionalId = candidate.professionalId;
              if (!professionalId && phone10) {
                professionalId = await findActiveProfessional(phone10);
              }

              if (!professionalId && phone10) {
                const alternatePhone = normalizePhone10(candidate.alternatePhone);
                const insert = await supabase
                  .from('professionals')
                  .insert({
                    name: candidate.name || 'Professional',
                    phone: phone10,
                    alternate_phone: alternatePhone || null,
                    email: candidate.email,
                    firm_name: candidate.firmName,
                    address: readString(payload.address) ?? readString(payload.siteLocation),
                    professional_type: mapDesignationToProfessionalType(candidate.designation),
                    status: 'active',
                    priority: 3,
                    assigned_to: assignedTo,
                    created_by: replayCreator,
                    site_plus_code: readString(payload.sitePlusCode),
                    added_via_lead_id: leadId,
                  })
                  .select('id')
                  .single();

                if (insert.error?.code === '23505') {
                  professionalId = await findActiveProfessional(phone10);
                  if (!professionalId) {
                    throw new Error('A duplicate professional phone was detected, but a unique active professional could not be resolved.');
                  }
                } else if (insert.error) {
                  throw insert.error;
                } else {
                  professionalId = insert.data?.id ?? null;
                  if (professionalId) phoneToProfessionalId.set(phone10, professionalId);
                }
              }

              if (!professionalId) {
                throw new Error('The professional record was not returned after registration.');
              }

              const previous = linkedRows.get(professionalId);
              if (!previous || (candidate.isPrimaryContact && !previous.is_primary_contact)) {
                linkedRows.set(professionalId, {
                  lead_id: leadId,
                  professional_id: professionalId,
                  is_primary_contact: candidate.isPrimaryContact,
                  contact_designation: candidate.designation,
                });
              }
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error));
            }
          }

          if (linkedRows.size > 0) {
            const { error: linkError } = await supabase
              .from('lead_professionals')
              .upsert(Array.from(linkedRows.values()), { onConflict: 'lead_id,professional_id' });
            if (linkError) errors.push(`Group 1 link upsert failed: ${linkError.message}`);
          }

          const referralLink = buildReferralLinkInsert(leadId, payload.referral);
          if (referralLink) {
            const { error: referralError } = await supabase
              .from('lead_professionals')
              .upsert([referralLink], {
                onConflict: 'lead_id,professional_id',
                ignoreDuplicates: true,
              });
            if (referralError) errors.push(`Group 3 referral link failed: ${referralError.message}`);
          }

          if (errors.length > 0) throw new Error(errors.join('; '));
          return { ok: true };
        }
        case 'log_call': {
          // The activity row carries the idempotency key: when it is already
          // there the whole call log was applied before.
          if (await activityMutationExists(mutation.client_mutation_id)) return { ok: true };
          if (payload.taskId) {
            await updateTask(
              payload.taskId as string,
              (payload.updates ?? {}) as Parameters<typeof updateTask>[1],
            );
          }
          await logActivity({
            lead_id: (payload.leadId as string) ?? undefined,
            customer_id: (payload.customerId as string) ?? undefined,
            related_entity_type: (payload.relatedEntityType as string) ?? undefined,
            related_entity_id: (payload.relatedEntityId as string) ?? undefined,
            activity_type: 'phone_call',
            activity_category: 'communication',
            title: (payload.title as string) ?? 'Call logged',
            description: (payload.note as string) ?? undefined,
            metadata: buildActivityMetadata(mutation),
            // Without this the insert error is swallowed and the mutation is
            // treated as applied, so the queued call would be lost silently.
            throwOnError: true,
          });
          return { ok: true };
        }
        case 'add_note': {
          const alreadyLogged = await activityMutationExists(mutation.client_mutation_id);
          if (!alreadyLogged) {
            // useLogActivity resolves the authoritative profiles.full_name before
            // writing activity_log; the same queue id guards the staff mirror.
            await logActivity({
              lead_id: (payload.leadId as string) ?? undefined,
              customer_id: (payload.customerId as string) ?? undefined,
              related_entity_type: (payload.relatedEntityType as string) ?? undefined,
              related_entity_id: (payload.relatedEntityId as string) ?? undefined,
              activity_type: 'custom_note',
              activity_category: 'note',
              title: (payload.title as string) ?? 'Note added',
              description: (payload.content as string) ?? undefined,
              metadata: buildActivityMetadata(mutation),
              // Without this the insert error is swallowed and the mutation is
              // treated as applied, so the queued note would be lost silently.
              throwOnError: true,
            });
          }

          if (mutation.client_mutation_id && user?.id) {
            const { data: mirroredRows, error: mirrorLookupError } = await supabase
              .from('staff_activity_log')
              .select('id')
              .eq('metadata->>client_mutation_id', mutation.client_mutation_id)
              .limit(1);
            if (mirrorLookupError) throw mirrorLookupError;
            if (!mirroredRows?.length) {
              try {
                await logToStaffActivity(
                  'log_activity',
                  user.email || '',
                  user.id,
                  'Offline note: ' + String(payload.content || ''),
                  String(payload.relatedEntityType || 'lead'),
                  String(payload.relatedEntityId || ''),
                  { client_mutation_id: mutation.client_mutation_id, source: 'mobile_outbox_replay' },
                );
                const { data: verifiedMirror, error: verifyMirrorError } = await supabase
                  .from('staff_activity_log')
                  .select('id')
                  .eq('metadata->>client_mutation_id', mutation.client_mutation_id)
                  .limit(1);
                if (verifyMirrorError) throw verifyMirrorError;
                if (!verifiedMirror?.length) {
                  throw new Error('Offline note staff-activity mirror was not persisted.');
                }
              } catch (mirrorError) {
                console.warn('[mobile outbox] Staff activity mirror failed for offline note.', mirrorError);
              }
            }
          }
          return { ok: true };
        }
        case 'add_reminder': {
          const reminder = toRecord(payload.reminder);
          const candidate = {
            entity_type: readString(reminder.entity_type),
            entity_id: readString(reminder.entity_id),
            reminder_datetime: readString(reminder.reminder_datetime),
            title: readString(reminder.title),
          };
          // Idempotent replay: an identical reminder already exists.
          if (await reminderExists(candidate)) return { ok: true };
          await addReminder(reminder as unknown as Parameters<typeof addReminder>[0]);
          return { ok: true };
        }
        case 'snooze_reminder': {
          await snoozeReminder(
            payload.reminderId as string,
            new Date(payload.snoozeUntil as string),
          );
          return { ok: true };
        }
        case 'done_reminder': {
          await dismissReminder(payload.reminderId as string);
          return { ok: true };
        }
        default:
          return { ok: false };
      }
    },
    [
      addLead,
      addReminder,
      addTask,
      creatorValue,
      dismissReminder,
      enqueue,
      logActivity,
      runTaskLifecycleAction,
      snoozeReminder,
      updateLead,
      updateTask,
    ],
  );

  /**
   * The replay implementation is reached through a ref.
   *
   * `useReminders` returns new function identities on every render, so the
   * replay callback changes constantly. Keeping it behind a ref is what makes
   * the sync function below stable — and stability is what stops the idle
   * render → sync → render loop.
   */
  const applyMutationRef = useRef(applyMutation);
  applyMutationRef.current = applyMutation;

  /**
   * Replays the queue.
   *
   * The function is strictly stable: every value it needs is read from a ref
   * at call time. It performs at most ONE durable read per trigger and only
   * replays when there is something to replay.
   */
  const syncOutboxNow = useCallback(async (preloaded?: OutboxMutation[]): Promise<void> => {
    if (!mountedRef.current) return;
    if (syncInFlightRef.current) return;

    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    if (!online) return;

    syncInFlightRef.current = true;
    try {
      // ONE durable read per trigger.
      const queue = preloaded ?? (await loadOutbox(userIdRef.current));
      if (!mountedRef.current) return;

      const decision = shouldRunOutboxSync({
        isOnline: online,
        syncing: syncingRef.current,
        hasPendingWork: hasPendingOutboxWork(queue),
      });

      if (!decision) {
        // Nothing to replay: do not touch the queue and do not re-arm a timer
        // for work that does not exist.
        armRetryTimerRef.current(queue);
        return;
      }

      syncingRef.current = true;
      setIsSyncingOutbox(true);

      try {
        const remaining: OutboxMutation[] = [];
        const retryOrPark = (mutation: OutboxMutation) => {
          const next = withIncrementedAttempt(mutation);
          remaining.push(next);
          if (next.status === 'needs_review') {
            toast({
              title: 'Retry limit reached',
              description: next.conflictMessage || 'This update needs manual review before it can sync.',
              variant: 'destructive',
            });
          }
        };

        for (const mutation of queue) {
          if (mutation.status === 'needs_review') {
            remaining.push(mutation);
            continue;
          }
          if (mutation.status === 'full') {
            // A refused mutation was never stored — there is nothing to replay.
            continue;
          }
          try {
            const result = await applyMutationRef.current(mutation);
            // A mutation that was already applied counts as SUCCESS: it is
            // removed from the queue, never retried.
            if (result.ok) continue;
            if (result.conflict) {
              remaining.push(markNeedsReview(mutation, result.conflict));
              continue;
            }
            retryOrPark(mutation);
          } catch (error) {
            // A TERMINAL failure (the database rejected the write) must never
            // be retried in a loop — it is parked for review instead.
            const parked = parkTerminalOutboxFailure(mutation, error);
            if (parked) {
              remaining.push(parked);
              // A mutation that was already parked is skipped by the
              // `needs_review` branch above, so this toast fires exactly
              // once per terminal failure.
              toast({
                title: 'Sync paused',
                description: parked.conflictMessage,
                variant: 'destructive',
              });
              continue;
            }
            retryOrPark(mutation);
          }
        }

        if (!mountedRef.current) return;
        commitQueueRef.current(remaining);
        armRetryTimerRef.current(remaining);
      } finally {
        syncingRef.current = false;
        if (mountedRef.current) setIsSyncingOutbox(false);
      }
    } finally {
      syncInFlightRef.current = false;
    }
  }, []);

  const syncRef = useRef<(preloaded?: OutboxMutation[]) => Promise<void>>(syncOutboxNow);
  syncRef.current = syncOutboxNow;

  /* ------------------------------- triggers ------------------------------ */

  /**
   * Hydrates the queue and performs the first replay.
   *
   * The effect re-runs when the signed-in user changes: the queue of the
   * previous user is dropped, never reused.
   */
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;

    // The previous user's queue must never be shown or replayed.
    outboxRef.current = [];
    setOutbox([]);

    void (async () => {
      const queue = await loadOutbox(userIdRef.current);
      if (cancelled || !mountedRef.current) return;
      outboxRef.current = queue;
      setOutbox(queue);
      // The first replay reuses the queue that was just read, so mounting
      // costs a single durable read.
      await syncRef.current?.(queue);
    })();

    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [userId]);

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const update = () => setIsOnline(navigator.onLine !== false);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  /** Trigger: the device regained its connection. */
  useEffect(() => {
    const onOnline = () => {
      void syncRef.current?.();
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
    };
  }, []);

  /** Trigger: the app became visible again. */
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      void syncRef.current?.();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== null) {
        if (typeof window !== 'undefined') window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  /* ----------------------------- conflict UI ---------------------------- */

  const resolveOutboxConflict = useCallback(
    async (mutationId: string, resolution: OutboxConflictResolution) => {
      const queue = await loadOutbox(userIdRef.current);
      const target = queue.find((mutation) => mutation.id === mutationId);
      if (!target) return;

      if (resolution === 'merge_discard') {
        commitQueueRef.current(removeFromOutbox(queue, mutationId));
        return;
      }

      if (resolution === 'retry') {
        if (
          target.status !== 'needs_review' ||
          (target.conflictReason !== 'retry_exhausted' && target.conflictReason !== 'staff_profile')
        ) return;
        const retried: OutboxMutation = {
          ...target,
          status: 'queued',
          attempts: 0,
          conflictMessage: undefined,
          conflictReason: undefined,
          nextAttemptAt: Date.now(),
        };
        const nextQueue = queue.map((mutation) => mutation.id === mutationId ? retried : mutation);
        commitQueueRef.current(nextQueue);
        await syncOutboxNow(nextQueue);
        return;
      }

      // `force_create`: apply the mutation even though a duplicate was detected.
      let applied = false;
      try {
        const result = await applyMutationRef.current({
          ...target,
          payload: { ...target.payload, forceSave: true },
        });
        applied = result.ok === true;
      } catch {
        applied = false;
      }

      if (!applied) {
        // The forced apply failed — the mutation stays parked so the field user
        // can retry instead of losing the work silently.
        setLastError(
          'Could not save the queued update. It is still pending review — please try again.',
        );
        return;
      }

      setLastError(null);
      commitQueueRef.current(removeFromOutbox(queue, mutationId));
    },
    [],
  );

  const recoverDuplicateLeadAsActivity = useCallback(
    async (mutationId: string, leadId: string, requestCollab = false, requestMessage = '') => {
      const recovery = await runWithRecoveryLock(recoveryLocksRef.current, mutationId, async () => {
      const queue = await loadOutbox(userIdRef.current);
      const target = queue.find((mutation) => mutation.id === mutationId);
      if (!target || target.kind !== 'create_lead' || target.status !== 'needs_review' || target.conflictReason !== 'duplicate_db') return;
      const userId = userIdRef.current;
      if (!userId) throw new Error('Sign in again before recovering this queued lead.');
      const lead = toRecord(target.payload.lead);
      const name = readString(lead.name) || readString(lead.full_name) || 'Offline lead entry';
      const notes = readString(lead.notes) || '';
      const details = [
        `Queued lead: ${name}`,
        readString(lead.phone) ? `Phone: ${readString(lead.phone)}` : '',
        readString(lead.site_location) ? `Site: ${readString(lead.site_location)}` : '',
        notes ? `Notes: ${notes}` : '',
      ].filter(Boolean).join('\n');
      const uploaded: CrossOwnerActivityAttachment[] = [];
      // REVIEW FIX: the in-flight flag and the error are PER-MUTATION. A
      // failure is recorded against this mutation id only, so the drawer
      // keeps every other card's state untouched.
      setRecoveringIds((current) => ({ ...current, [mutationId]: true }));
      setRecoveryErrors((current) => {
        if (!(mutationId in current)) return current;
        const next = { ...current };
        delete next[mutationId];
        return next;
      });
      try {
        try {
        const files = Array.isArray(target.payload.offline_attachments) ? target.payload.offline_attachments : [];
        for (const rawFile of files) {
          const attachment = toRecord(rawFile);
          const dataUrl = readString(attachment.data_url);
          const originalName = readString(attachment.name) || 'offline-attachment';
          if (!dataUrl || !dataUrl.startsWith('data:')) throw new Error('A queued photo is not available as a durable offline attachment. The original lead is still queued.');
          const blob = await (await fetch(dataUrl)).blob();
          if (!blob.size || blob.size > 5 * 1024 * 1024) throw new Error('A queued attachment is empty or exceeds the 5 MB limit. The original lead is still queued.');
          const safeName = `${crypto.randomUUID()}-${originalName.replace(/[^A-Za-z0-9._-]/g, '_')}`;
          const filePath = buildCrossOwnerAttachmentPath(leadId, userId, safeName);
          const { error: uploadError } = await supabase.storage.from('crm-attachments').upload(filePath, blob, {
            upsert: false,
            contentType: readString(attachment.type) || blob.type || 'application/octet-stream',
          });
          if (uploadError) throw uploadError;
          uploaded.push({
            id: crypto.randomUUID(), file_path: filePath, file_name: originalName,
            mime_type: readString(attachment.type) || blob.type || 'application/octet-stream', file_size: blob.size,
          });
        }
        await logCrossOwnerLeadActivity({
          leadId,
          activityType: 'custom_note',
          title: `Offline lead duplicate recovery · ${name}`,
          description: details || 'Offline lead details saved as activity after a duplicate was detected.',
          metadata: { source: 'mobile_duplicate_outbox_recovery', client_mutation_id: target.client_mutation_id },
          attachments: uploaded,
          requestCollab,
          requestMessage: requestCollab ? requestMessage.trim() || null : null,
        });
      } catch (error) {
        if (uploaded.length) await supabase.storage.from('crm-attachments').remove(uploaded.map((attachment) => attachment.file_path));
        const message = error instanceof Error ? error.message : 'Could not save queued lead details as activity.';
        setLastError(message);
        setRecoveryErrors((current) => ({ ...current, [mutationId]: message }));
        throw error;
      }
      setLastError(null);
      // REVIEW FIX: re-load the durable queue IMMEDIATELY BEFORE the commit.
      // The queue snapshot above was taken before the (potentially slow)
      // attachment uploads: a sync, a replay or a second recovery that ran in
      // between would be silently overwritten by committing the stale list.
      const freshQueue = await loadOutbox(userIdRef.current);
      const stillQueued = freshQueue.some((mutation) => mutation.id === mutationId);
      commitQueueRef.current(
        stillQueued
          ? removeFromOutbox(freshQueue, mutationId)
          : freshQueue,
      );
      } finally {
        setRecoveringIds((current) => { const next = { ...current }; delete next[mutationId]; return next; });
      }
      });
      if (!recovery.acquired) throw new Error('Recovery for this queued lead is already in progress.');
    },
    [],
  );

  const discardOutboxMutation = useCallback(
    async (mutationId: string) => {
      const queue = await loadOutbox(userIdRef.current);
      // Offline lead photos are stored inside the queued payload itself, so
      // removing the mutation also discards every staged photo it carried.
      commitQueueRef.current(removeFromOutbox(queue, mutationId));
    },
    [],
  );

  const clearLastError = useCallback(() => setLastError(null), []);

  const conflictCount = useMemo(
    () => outbox.filter((mutation) => mutation.status === 'needs_review').length,
    [outbox],
  );

  const value = useMemo<WeakSignalOutboxContextValue>(
    () => ({
      outbox,
      isOnline,
      isSyncingOutbox,
      conflictCount,
      lastError,
      clearLastError,
      enqueue,
      syncOutboxNow,
      resolveOutboxConflict,
      discardOutboxMutation,
      recoverDuplicateLeadAsActivity,
      recoveringIds,
      recoveryErrors,
    }),
    [
      clearLastError,
      conflictCount,
      discardOutboxMutation,
      enqueue,
      recoverDuplicateLeadAsActivity,
      isOnline,
      isSyncingOutbox,
      lastError,
      outbox,
      recoveringIds,
      recoveryErrors,
      resolveOutboxConflict,
      syncOutboxNow,
    ],
  );

  return (
    <WeakSignalOutboxContext.Provider value={value}>{children}</WeakSignalOutboxContext.Provider>
  );
};

/**
 * Access the weak-signal outbox.
 *
 * Returns a safe no-op implementation when used outside the provider so a
 * screen can be rendered in isolation (for example in a test) without
 * crashing.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useWeakSignalOutbox(): WeakSignalOutboxContextValue {
  const context = useContext(WeakSignalOutboxContext);
  if (context) return context;

  return {
    outbox: [],
    isOnline: true,
    isSyncingOutbox: false,
    conflictCount: 0,
    lastError: null,
    clearLastError: () => undefined,
    enqueue: (input) =>
      buildOutboxMutation({
        kind: input.kind,
        label: input.label,
        payload: input.payload,
        clientMutationId: input.clientMutationId,
      }),
    syncOutboxNow: async () => undefined,
    resolveOutboxConflict: async () => undefined,
    discardOutboxMutation: async () => undefined,
    recoverDuplicateLeadAsActivity: async () => undefined,
    recoveringIds: {},
    recoveryErrors: {},
  };
}
