// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: rpcMock },
}));

import {
  createAttemptKey,
  enqueueLeadActionAttemptOffline,
  flushQueuedLeadActionAttempts,
  formatAttemptTimestampIst,
  recordLeadActionAttempt,
  sanitizeAttemptError,
} from "./leadActionAttempts";

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
  clear(): void { this.values.clear(); }
}

const userId = "user-test-187";
const storageKey = `mm_lead_attempt_queue_v1:${userId}`;
const baseInput = (attemptKey: string, outcome: "opened" | "succeeded" = "opened") => ({
  userId,
  leadId: "lead-test-187",
  attemptKey,
  attemptType: "manual_activity" as const,
  entrySource: "mobile_quick_add" as const,
  outcome,
  activityType: "phone_call",
  clientTimestamp: "2026-12-25T06:00:00.000Z",
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rpcMock.mockReset();
});

describe("lead action attempt audit helper", () => {
  it("creates UUID v4 attempt keys", () => {
    expect(createAttemptKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it("sanitizes error codes, stacks, emails, phone numbers, and tokens", () => {
    const result = sanitizeAttemptError({
      code: "42501",
      message: "Bearer abcdefghijklmnop secret eyJabcdefghijk.abcdefghijkl.abcdefghijkl user@example.com 9876543210\n at submit.ts:22",
    });
    expect(result.failureCode).toBe("42501");
    expect(result.failureMessage).not.toContain("abcdefghijklmnop");
    expect(result.failureMessage).not.toContain("user@example.com");
    expect(result.failureMessage).not.toContain("9876543210");
    expect(result.failureMessage.length).toBeLessThanOrEqual(500);
  });

  it("queues offline attempts, deduplicates key/outcome pairs, and caps storage at 50", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });

    await recordLeadActionAttempt(baseInput("same-key", "opened"));
    await recordLeadActionAttempt(baseInput("same-key", "opened"));
    const deduplicated = JSON.parse(store.getItem(storageKey) || "[]") as Array<{ attemptKey: string; outcome: string }>;
    expect(deduplicated).toHaveLength(1);
    expect(deduplicated[0].attemptKey).toBe("same-key");
    for (let index = 0; index < 55; index += 1) {
      await recordLeadActionAttempt(baseInput(`unique-key-${index}`, "opened"));
    }

    const queue = JSON.parse(store.getItem(storageKey) || "[]") as Array<{ attemptKey: string; outcome: string }>;
    expect(queue).toHaveLength(50);
    expect(queue.filter((item) => item.attemptKey === "same-key" && item.outcome === "opened")).toHaveLength(0);
    expect(queue.some((item) => item.attemptKey === "unique-key-54")).toBe(true);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("flushes accepted attempts and drops terminal 4xx/validation failures", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });
    await recordLeadActionAttempt(baseInput("flush-ok"));
    await recordLeadActionAttempt(baseInput("flush-invalid"));
    vi.stubGlobal("navigator", { onLine: true });
    rpcMock
      .mockResolvedValueOnce({ data: { recorded: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "22023", message: "Invalid outcome", status: 400 } });

    await expect(flushQueuedLeadActionAttempts(userId)).resolves.toBe(1);
    expect(store.getItem(storageKey)).toBeNull();
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it("retains queued attempts after transient RPC failures without throwing", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });
    await recordLeadActionAttempt(baseInput("retry-later"));
    vi.stubGlobal("navigator", { onLine: true });
    rpcMock.mockRejectedValueOnce(new Error("network unavailable"));

    await expect(flushQueuedLeadActionAttempts(userId)).resolves.toBe(0);
    expect(JSON.parse(store.getItem(storageKey) || "[]")).toHaveLength(1);
  });


  it("preserves attempts enqueued while a flush is in flight", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });
    await recordLeadActionAttempt(baseInput("flush-in-flight"));
    vi.stubGlobal("navigator", { onLine: true });
    let resolveRpc!: (value: { data: unknown; error: { code?: string; message?: string; status?: number } | null }) => void;
    rpcMock.mockReturnValueOnce(new Promise((resolve) => { resolveRpc = resolve; }));
    const firstFlush = flushQueuedLeadActionAttempts(userId);
    const concurrentFlush = flushQueuedLeadActionAttempts(userId);
    enqueueLeadActionAttemptOffline(baseInput("queued-during-flush"));
    resolveRpc({ data: { recorded: true }, error: null });
    await expect(Promise.all([firstFlush, concurrentFlush])).resolves.toEqual([1, 1]);
    const remaining = JSON.parse(store.getItem(storageKey) || "[]") as Array<{ attemptKey: string }>;
    expect(remaining.map((item) => item.attemptKey)).toEqual(["queued-during-flush"]);
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it("retains queued attempts after HTTP 401 / PGRST301 auth failures", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });
    await recordLeadActionAttempt(baseInput("auth-retry"));
    vi.stubGlobal("navigator", { onLine: true });
    rpcMock.mockResolvedValueOnce({ data: null, error: { code: "PGRST301", message: "JWT expired", status: 401 } });
    await expect(flushQueuedLeadActionAttempts(userId)).resolves.toBe(0);
    const queued = JSON.parse(store.getItem(storageKey) || "[]") as Array<{ attemptKey: string }>;
    expect(queued.map((item) => item.attemptKey)).toEqual(["auth-retry"]);
  });

  it("synchronously persists stage detail and replays p_stage_detail", async () => {
    const store = new MemoryStorage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("navigator", { onLine: false });
    enqueueLeadActionAttemptOffline({
      ...baseInput("stage-detail"),
      stageDetail: { watermarkApplied: true, gpsSampleCount: 2 },
    });
    const queued = JSON.parse(store.getItem(storageKey) || "[]") as Array<{ stageDetail?: { watermarkApplied?: boolean; gpsSampleCount?: number } }>;
    expect(queued[0].stageDetail).toEqual({ watermarkApplied: true, gpsSampleCount: 2 });
    vi.stubGlobal("navigator", { onLine: true });
    rpcMock.mockResolvedValueOnce({ data: { recorded: true }, error: null });
    await expect(flushQueuedLeadActionAttempts(userId)).resolves.toBe(1);
    expect(rpcMock).toHaveBeenCalledWith("record_lead_action_attempt", expect.objectContaining({
      p_stage_detail: { watermark_applied: true, gps_sample_count: 2 },
    }));
  });

  it("formats the IST date on timestamps crossing UTC midnight", () => {
    expect(formatAttemptTimestampIst("2026-12-24T18:30:00.000Z")).toBe("25 Dec 2026, 00:00");
    expect(formatAttemptTimestampIst("2026-12-24T23:59:00.000Z")).toBe("25 Dec 2026, 05:29");
  });
});
