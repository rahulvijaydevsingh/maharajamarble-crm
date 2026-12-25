import { supabase } from "@/integrations/supabase/client";

export type LeadAttemptType = "duplicate_phone_lookup" | "site_visit" | "manual_activity";
export type LeadAttemptEntrySource = "duplicate_gate" | "lead_profile" | "desktop_activity" | "mobile_quick_add";
export type LeadAttemptOutcome =
  | "opened"
  | "matched"
  | "gps_locked"
  | "gps_failed"
  | "photo_rejected"
  | "submit_failed"
  | "abandoned"
  | "succeeded";

export interface AttemptStageEvent {
  outcome: LeadAttemptOutcome;
  ts: string;
  client_ts?: string | null;
  code?: string | null;
  message?: string | null;
  plus_code?: string | null;
  accuracy_m?: number | null;
  watermark_applied?: boolean;
  gps_sample_count?: number;
  matched_on?: string;
  match_scope?: string;
  blocked?: boolean;
  collaboration_status?: string;
}

export interface LeadActionAttemptRecord {
  id: string;
  lead_id: string;
  user_id: string;
  actor_name: string;
  actor_role: string | null;
  attempt_key: string;
  attempt_type: LeadAttemptType;
  entry_source: LeadAttemptEntrySource;
  outcome: LeadAttemptOutcome;
  activity_type: string | null;
  blind_drop: boolean;
  matched_on: string | null;
  match_scope: string | null;
  gps_plus_code: string | null;
  gps_accuracy_m: number | null;
  failure_code: string | null;
  failure_message: string | null;
  activity_id: string | null;
  stage_events: AttemptStageEvent[];
  client_timestamp: string | null;
  created_at: string;
  updated_at: string;
}

export interface RecordLeadAttemptInput {
  userId: string;
  leadId: string;
  attemptKey: string;
  attemptType: LeadAttemptType;
  entrySource: LeadAttemptEntrySource;
  outcome: LeadAttemptOutcome;
  activityType?: string | null;
  blindDrop?: boolean;
  gpsPlusCode?: string | null;
  gpsAccuracyM?: number | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  activityId?: string | null;
  clientTimestamp?: string | null;
  stageDetail?: {
    watermarkApplied?: boolean;
    gpsSampleCount?: number;
  };
}

interface RpcError {
  code?: string;
  message?: string;
  status?: number;
}

interface RpcResult {
  data: unknown;
  error: RpcError | null;
}

interface QueryResult {
  data: unknown[] | null;
  error: RpcError | null;
}

interface AttemptsClient {
  rpc(name: string, args: Record<string, unknown>): Promise<RpcResult>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        order(column: string, options: { ascending: boolean }): {
          limit(count: number): Promise<QueryResult>;
        };
      };
    };
  };
}

interface QueuedAttempt {
  leadId: string;
  attemptKey: string;
  attemptType: LeadAttemptType;
  entrySource: LeadAttemptEntrySource;
  outcome: LeadAttemptOutcome;
  activityType?: string | null;
  blindDrop?: boolean;
  gpsPlusCode?: string | null;
  gpsAccuracyM?: number | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  activityId?: string | null;
  clientTimestamp?: string | null;
  stageDetail?: { watermarkApplied?: boolean; gpsSampleCount?: number };
}

const QUEUE_PREFIX = "mm_lead_attempt_queue_v1:";
const MAX_QUEUE_ITEMS = 50;
const client = supabase as unknown as AttemptsClient;
const inFlightFlushes = new Map<string, Promise<number>>();

export function createAttemptKey(): string {
  const cryptoApi = typeof crypto !== "undefined" ? crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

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
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function cleanFailureMessage(value: string): string {
  const firstLine = value.split(/\r?\n/, 1)[0] || "The action could not be recorded.";
  return firstLine
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted-token]")
    .replace(/\b(?:sb_secret|sb_publishable|service_role)[_-][A-Za-z0-9_-]{12,}\b/gi, "[redacted-token]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, "[redacted-number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500) || "The action could not be recorded.";
}

export function sanitizeAttemptError(err: unknown): {
  failureCode: string;
  failureMessage: string;
} {
  const candidate = typeof err === "object" && err !== null
    ? err as Record<string, unknown>
    : null;
  const rawCode = typeof candidate?.code === "string"
    ? candidate.code
    : err instanceof Error && err.name
      ? err.name
      : "unknown_error";
  const failureCode = /^[A-Za-z0-9_:-]+$/.test(rawCode)
    ? rawCode.slice(0, 80)
    : "unknown_error";
  const rawMessage = err instanceof Error
    ? err.message
    : typeof err === "string"
      ? err
      : typeof candidate?.message === "string"
        ? candidate.message
        : "The action could not be recorded.";
  return {
    failureCode,
    failureMessage: cleanFailureMessage(rawMessage),
  };
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function queueKey(userId: string): string {
  return QUEUE_PREFIX + userId;
}

function readQueue(userId: string): QueuedAttempt[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(queueKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is QueuedAttempt =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof item.leadId === "string" &&
      typeof item.attemptKey === "string" &&
      typeof item.attemptType === "string" &&
      typeof item.entrySource === "string" &&
      typeof item.outcome === "string"
    );
  } catch {
    return [];
  }
}

function writeQueue(userId: string, items: QueuedAttempt[]): void {
  const store = storage();
  if (!store) return;
  try {
    if (items.length === 0) store.removeItem(queueKey(userId));
    else store.setItem(queueKey(userId), JSON.stringify(items.slice(-MAX_QUEUE_ITEMS)));
  } catch {
    // Attempt logging must never interfere with the user-facing lead action.
  }
}

function toQueuedAttempt(input: RecordLeadAttemptInput): QueuedAttempt {
  const failure = sanitizeAttemptError({
    code: input.failureCode || "unknown_error",
    message: input.failureMessage || "",
  });
  return {
    leadId: input.leadId,
    attemptKey: input.attemptKey,
    attemptType: input.attemptType,
    entrySource: input.entrySource,
    outcome: input.outcome,
    activityType: input.activityType ?? null,
    blindDrop: Boolean(input.blindDrop),
    gpsPlusCode: input.gpsPlusCode ? input.gpsPlusCode.slice(0, 32) : null,
    gpsAccuracyM: input.gpsAccuracyM ?? null,
    failureCode: input.failureCode ? failure.failureCode : null,
    failureMessage: input.failureMessage ? failure.failureMessage : null,
    activityId: input.activityId ?? null,
    clientTimestamp: input.clientTimestamp ?? null,
    stageDetail: input.stageDetail ? { ...input.stageDetail } : undefined,
  };
}

function enqueueAttempt(input: RecordLeadAttemptInput): void {
  if (!input.userId || !input.leadId || !input.attemptKey) return;
  const current = readQueue(input.userId);
  const next = toQueuedAttempt(input);
  const existingIndex = current.findIndex((item) =>
    item.attemptKey === next.attemptKey && item.outcome === next.outcome
  );
  if (existingIndex >= 0) current[existingIndex] = next;
  else current.push(next);
  writeQueue(input.userId, current.slice(-MAX_QUEUE_ITEMS));
}

export function enqueueLeadActionAttemptOffline(input: RecordLeadAttemptInput): void {
  if (!input.userId || !input.leadId || !input.attemptKey) return;
  enqueueAttempt(input);
}

function toRpcArgs(input: QueuedAttempt | RecordLeadAttemptInput): Record<string, unknown> {
  const stageDetail = "stageDetail" in input ? input.stageDetail : undefined;
  const failure = input.failureCode || input.failureMessage
    ? sanitizeAttemptError({
      code: input.failureCode ?? "unknown_error",
      message: input.failureMessage ?? "",
    })
    : null;
  return {
    p_lead_id: input.leadId,
    p_attempt_key: input.attemptKey,
    p_attempt_type: input.attemptType,
    p_entry_source: input.entrySource,
    p_outcome: input.outcome,
    p_activity_type: input.activityType ?? null,
    p_blind_drop: Boolean(input.blindDrop),
    p_gps_plus_code: input.gpsPlusCode ?? null,
    p_gps_accuracy_m: input.gpsAccuracyM ?? null,
    p_failure_code: failure?.failureCode ?? null,
    p_failure_message: failure?.failureMessage ?? null,
    p_activity_id: input.activityId ?? null,
    p_client_timestamp: input.clientTimestamp ?? null,
    p_stage_detail: stageDetail ? {
      ...(stageDetail.watermarkApplied === undefined ? {} : { watermark_applied: stageDetail.watermarkApplied }),
      ...(stageDetail.gpsSampleCount === undefined ? {} : { gps_sample_count: stageDetail.gpsSampleCount }),
    } : {},
  };
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isTerminalRpcError(error: RpcError | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "42501" || /^22/.test(code) || /^23/.test(code)) return true;
  const status = Number(error.status);
  return status === 400 || status === 404 || status === 422;
}

/** Records an attempt without ever surfacing an audit-logging failure to the caller. */
export async function recordLeadActionAttempt(input: RecordLeadAttemptInput): Promise<boolean> {
  try {
    if (!input.userId || !input.leadId || !input.attemptKey) return false;
    if (isOffline()) {
      enqueueAttempt(input);
      return false;
    }
    const { data, error } = await client.rpc("record_lead_action_attempt", toRpcArgs(input));
    if (error) {
      if (!isTerminalRpcError(error)) enqueueAttempt(input);
      return false;
    }
    return Boolean(
      data &&
      typeof data === "object" &&
      (data as Record<string, unknown>).recorded === true
    );
  } catch (error) {
    if (!isTerminalRpcError(error as RpcError)) enqueueAttempt(input);
    return false;
  }
}

/** Replays the current user's local attempts and drops terminal validation/permission errors. */
export async function flushQueuedLeadActionAttempts(userId: string): Promise<number> {
  if (!userId) return 0;
  const existingFlush = inFlightFlushes.get(userId);
  if (existingFlush) return existingFlush;

  const flushPromise = (async (): Promise<number> => {
    const queued = readQueue(userId);
    if (queued.length === 0 || isOffline()) return 0;
    const settledKeys = new Set<string>();
    let flushed = 0;
    for (const item of queued) {
      if (isOffline()) break;
      const settledKey = `${item.attemptKey}::${item.outcome}`;
      try {
        const { error } = await client.rpc("record_lead_action_attempt", toRpcArgs(item));
        if (!error) {
          flushed += 1;
          settledKeys.add(settledKey);
        } else if (isTerminalRpcError(error)) {
          settledKeys.add(settledKey);
        } else {
          break;
        }
      } catch (error) {
        if (isTerminalRpcError(error as RpcError)) settledKeys.add(settledKey);
        else break;
      }
    }
    if (settledKeys.size > 0) {
      const latestQueue = readQueue(userId);
      writeQueue(userId, latestQueue.filter((item) => !settledKeys.has(`${item.attemptKey}::${item.outcome}`)));
    }
    return flushed;
  })();

  inFlightFlushes.set(userId, flushPromise);
  try {
    return await flushPromise;
  } finally {
    if (inFlightFlushes.get(userId) === flushPromise) inFlightFlushes.delete(userId);
  }
}

/** Returns up to the latest 50 attempts; database RLS remains the authorization boundary. */
export async function fetchLeadActionAttempts(leadId: string): Promise<LeadActionAttemptRecord[]> {
  try {
    if (!leadId) return [];
    const { data, error } = await client
      .from("lead_action_attempts")
      .select("id, lead_id, user_id, actor_name, actor_role, attempt_key, attempt_type, entry_source, outcome, activity_type, blind_drop, matched_on, match_scope, gps_plus_code, gps_accuracy_m, failure_code, failure_message, activity_id, stage_events, client_timestamp, created_at, updated_at")
      .eq("lead_id", leadId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error || !Array.isArray(data)) return [];
    return data as LeadActionAttemptRecord[];
  } catch {
    return [];
  }
}

/** Formats timestamps using the Indian calendar day regardless of the host timezone. */
export function formatAttemptTimestampIst(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (kind: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === kind)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")}`;
}
