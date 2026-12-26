import { supabase } from "@/integrations/supabase/client";

export type TaskLifecycleAction =
  | "complete"
  | "outcome_reschedule"
  | "cancel"
  | "reopen";

export type TaskLifecycleSource = "desktop" | "mobile" | "outbox";

export interface TaskLifecycleFollowUpInput {
  title: string;
  dueDate: string;
  dueTime?: string | null;
  priority?: string | null;
  assignedTo?: string | null;
  type?: string | null;
  description?: string | null;
  reminder?: boolean;
  reminderTime?: string | null;
  reminderOffsetHours?: number | null;
  customReminderAt?: string | null;
  isStarred?: boolean;
  isRecurring?: boolean;
  recurrenceFrequency?: string | null;
  recurrenceInterval?: number | null;
  recurrenceDaysOfWeek?: string[] | null;
  recurrenceDayOfMonth?: number | null;
  recurrenceResetFromCompletion?: boolean;
  recurrenceEndType?: string | null;
  recurrenceEndDate?: string | null;
  recurrenceOccurrencesLimit?: number | null;
}

export interface TaskLifecycleRescheduleReminderInput {
  reminder?: boolean;
  reminderTime?: string | null;
  reminderOffsetHours?: number | null;
  customReminderAt?: string | null;
}

export interface TaskLifecycleInput {
  action: TaskLifecycleAction;
  taskId: string;
  clientMutationId?: string | null;
  completionStatus?: string | null;
  completionOutcome?: string | null;
  outcomeNotes?: string | null;
  newDueDate?: string | null;
  newDueTime?: string | null;
  rescheduleReason?: string | null;
  followUp?: TaskLifecycleFollowUpInput | null;
  source?: TaskLifecycleSource;
  createNextRecurring?: boolean;
  rescheduleReminder?: TaskLifecycleRescheduleReminderInput | null;
  nextActionType?: string | null;
  nextActionPayload?: Record<string, unknown> | null;
  dealReady?: boolean;
}

export interface TaskLifecycleResult {
  ok: true;
  action: TaskLifecycleAction;
  task: Record<string, unknown>;
  child_task_id: string | null;
  child_task_kind: string | null;
  idempotent_replay: boolean;
}

export interface SnoozeTaskLifecycleInput {
  taskId: string;
  snoozedUntil: string;
  dueDate?: string | null;
  dueTime?: string | null;
  hoursAdded?: number | null;
  userId?: string | null;
  userName?: string | null;
  leadId?: string | null;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  taskTitle?: string | null;
}

export interface LinkLeadProfessionalsPayload {
  leadId: string;
  contacts: readonly {
    id?: string | null;
    phone?: string | null;
    role?: string | null;
  }[];
  clientMutationId?: string | null;
}

interface RpcError {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

interface RpcResponse {
  data: unknown;
  error: RpcError | null;
}

interface LifecycleRpcClient {
  rpc(name: string, args: Record<string, unknown>): Promise<RpcResponse>;
}

const lifecycleClient = supabase as unknown as LifecycleRpcClient;

export class TaskLifecycleServiceError extends Error {
  readonly code: string | undefined;
  readonly details: string | undefined;
  readonly hint: string | undefined;

  constructor(error: RpcError) {
    super(error.message || "Task lifecycle action failed.");
    this.name = "TaskLifecycleServiceError";
    this.code = error.code;
    this.details = error.details;
    this.hint = error.hint;
  }
}

function nullableText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function toFollowUpRpcValue(
  value: TaskLifecycleFollowUpInput | null | undefined,
): Record<string, unknown> | null {
  if (!value) return null;

  return {
    title: value.title.trim(),
    due_date: value.dueDate.trim(),
    due_time: nullableText(value.dueTime),
    priority: nullableText(value.priority),
    assigned_to: nullableText(value.assignedTo),
    type: nullableText(value.type),
    description: nullableText(value.description),
    reminder: value.reminder ?? false,
    reminder_time: nullableText(value.reminderTime),
    reminder_offset_hours: value.reminderOffsetHours ?? null,
    custom_reminder_at: nullableText(value.customReminderAt),
    is_starred: value.isStarred ?? false,
    is_recurring: value.isRecurring ?? false,
    recurrence_frequency: nullableText(value.recurrenceFrequency),
    recurrence_interval: value.recurrenceInterval ?? 1,
    recurrence_days_of_week: value.recurrenceDaysOfWeek ?? null,
    recurrence_day_of_month: value.recurrenceDayOfMonth ?? null,
    recurrence_reset_from_completion: value.recurrenceResetFromCompletion ?? false,
    recurrence_end_type: nullableText(value.recurrenceEndType) ?? "never",
    recurrence_end_date: nullableText(value.recurrenceEndDate),
    recurrence_occurrences_limit: value.recurrenceOccurrencesLimit ?? null,
  };
}

function toRescheduleReminderRpcValue(
  value: TaskLifecycleRescheduleReminderInput | null | undefined,
): Record<string, unknown> | null {
  if (!value) return null;

  return {
    reminder: value.reminder ?? false,
    reminder_time: nullableText(value.reminderTime),
    reminder_offset_hours: value.reminderOffsetHours ?? null,
    custom_reminder_at: nullableText(value.customReminderAt),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Create one UUIDv4 mutation key and reuse it for retries of the same action. */
export function createTaskMutationId(prefix?: string): string {
  const cryptoApi = typeof globalThis.crypto === "undefined" ? undefined : globalThis.crypto;
  let uuid: string;

  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    uuid = cryptoApi.randomUUID();
  } else {
    const bytes = new Uint8Array(16);
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      cryptoApi.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    uuid = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
  }

  const safePrefix = prefix?.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return safePrefix ? safePrefix + ":" + uuid : uuid;
}

function normalizePhoneForMutationId(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function hash32(value: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Stable across contact order and common phone punctuation/country-code formatting. */
export function buildDeterministicLinkMutationId(
  leadId: string,
  contacts: readonly { id?: string | null; phone?: string | null; role?: string | null }[],
  referralId?: string | null,
): string {
  const normalizedContacts = contacts
    .map((contact) => [
      (contact.id ?? "").trim().toLowerCase(),
      normalizePhoneForMutationId(contact.phone),
      (contact.role ?? "").trim().toLowerCase(),
    ].join("|"))
    .sort();

  const trimmedReferralId = referralId?.trim().toLowerCase() ?? "";
  const canonical = leadId.trim().toLowerCase() + "||" + normalizedContacts.join("||")
    + (trimmedReferralId ? "||ref:" + trimmedReferralId : "");
  const seeds = [2166136261, 2246822519, 3266489917, 668265263];
  const hex = seeds
    .map((seed) => hash32(canonical, seed).toString(16).padStart(8, "0"))
    .join("")
    .slice(0, 32);
  const chars = hex.split("");
  chars[12] = "4";
  chars[16] = ((Number.parseInt(chars[16], 16) & 0x03) | 0x08).toString(16);
  const uuid = [
    chars.slice(0, 8).join(""),
    chars.slice(8, 12).join(""),
    chars.slice(12, 16).join(""),
    chars.slice(16, 20).join(""),
    chars.slice(20, 32).join(""),
  ].join("-");

  return "link-professionals:" + uuid;
}

/** An explicit follow-up child always suppresses automatic recurring rollover. */
export function shouldCreateRecurringContinuation(params: {
  isRecurring: boolean;
  hasExplicitFollowUp: boolean;
  createNextRecurring?: boolean;
}): boolean {
  return params.isRecurring
    && !params.hasExplicitFollowUp
    && (params.createNextRecurring ?? true);
}

function toLifecycleRpcArgs(input: TaskLifecycleInput): Record<string, unknown> {
  return {
    p_action: input.action,
    p_task_id: input.taskId.trim(),
    p_client_mutation_id: nullableText(input.clientMutationId),
    p_completion_status: nullableText(input.completionStatus),
    p_completion_outcome: nullableText(input.completionOutcome),
    p_outcome_notes: nullableText(input.outcomeNotes),
    p_new_due_date: nullableText(input.newDueDate),
    p_new_due_time: nullableText(input.newDueTime),
    p_reschedule_reason: nullableText(input.rescheduleReason),
    p_follow_up: toFollowUpRpcValue(input.followUp),
    p_source: input.source ?? "desktop",
    p_create_next_recurring: input.followUp ? false : (input.createNextRecurring ?? true),
    p_reschedule_reminder: toRescheduleReminderRpcValue(input.rescheduleReminder),
    p_next_action_type: nullableText(input.nextActionType),
    p_next_action_payload: input.nextActionPayload ?? null,
    p_deal_ready: input.dealReady ?? false,
  };
}

/** Executes one server-owned, atomic task lifecycle mutation. */
export async function executeTaskLifecycleAction(
  input: TaskLifecycleInput,
): Promise<TaskLifecycleResult> {
  if (!input.taskId.trim()) {
    throw new Error("taskId is required.");
  }

  const { data, error } = await lifecycleClient.rpc(
    "execute_task_lifecycle_action",
    toLifecycleRpcArgs(input),
  );

  if (error) throw new TaskLifecycleServiceError(error);
  if (!isRecord(data) || data.ok !== true || !isRecord(data.task)) {
    throw new Error("The task lifecycle RPC returned an invalid response.");
  }

  return data as unknown as TaskLifecycleResult;
}

/** Compatibility wrapper for the existing, unchanged snooze_task RPC. */
export async function snoozeTaskViaLifecycle(
  input: SnoozeTaskLifecycleInput,
): Promise<unknown> {
  if (!input.taskId.trim() || !input.snoozedUntil.trim()) {
    throw new Error("taskId and snoozedUntil are required.");
  }

  const { data, error } = await lifecycleClient.rpc("snooze_task", {
    p_task_id: input.taskId.trim(),
    p_snoozed_until: input.snoozedUntil.trim(),
    p_due_date: nullableText(input.dueDate),
    p_due_time: nullableText(input.dueTime),
    p_hours_added: input.hoursAdded ?? null,
    p_user_id: nullableText(input.userId),
    p_user_name: nullableText(input.userName),
    p_lead_id: nullableText(input.leadId),
    p_related_entity_type: nullableText(input.relatedEntityType),
    p_related_entity_id: nullableText(input.relatedEntityId),
    p_task_title: nullableText(input.taskTitle),
  });

  if (error) throw new TaskLifecycleServiceError(error);
  return data;
}

/** Shared follow-up badge contract for Lead, Customer and Professional screens. */
export function formatEntityFollowUpBadge(
  lastFollowUpType: string | null | undefined,
): "Snoozed" | null {
  return lastFollowUpType === "snoozed" || lastFollowUpType === "snooze" ? "Snoozed" : null;
}
