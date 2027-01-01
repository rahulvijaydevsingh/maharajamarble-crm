// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async (..._args: unknown[]) => ({ data: null as unknown, error: null as { message: string } | null })),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: vi.fn(),
  },
}));

import { notifyAssignedStaff } from "@/lib/assigneeNotification";

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry) && !full.includes("__tests__")) {
      files.push(full);
    }
  }
  return files;
}

describe("notifyAssignedStaff", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: null, error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls the notify_assigned_staff RPC with the expected arguments", async () => {
    const result = await notifyAssignedStaff({
      entityType: "lead",
      entityId: "lead-1",
      recipientIdentifier: "riya@example.com",
      title: "New Lead Assigned",
      message: "A new lead is assigned to you.",
      type: "success",
      priority: "important",
    });
    expect(result).toEqual({ error: null });
    expect(mocks.rpc).toHaveBeenCalledWith("notify_assigned_staff", {
      p_entity_type: "lead",
      p_entity_id: "lead-1",
      p_recipient_identifier: "riya@example.com",
      p_title: "New Lead Assigned",
      p_message: "A new lead is assigned to you.",
      p_type: "success",
      p_priority: "important",
    });
  });

  it("normalizes invalid types and priorities to CHECK-valid values", async () => {
    await notifyAssignedStaff({
      entityType: "leave_request",
      entityId: "leave-1",
      recipientIdentifier: "staff-1",
      title: "Leave Request Approved",
      message: "Approved.",
      type: "lead_assigned",
      priority: "whatever",
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "notify_assigned_staff",
      expect.objectContaining({ p_type: "info", p_priority: "normal" }),
    );

    for (const type of ["info", "success", "warning", "error", "automation"]) {
      mocks.rpc.mockClear();
      await notifyAssignedStaff({
        entityType: "lead",
        entityId: "lead-1",
        recipientIdentifier: "Riya Shah",
        title: "Hello",
        message: "World",
        type,
        priority: "urgent",
      });
      expect(mocks.rpc).toHaveBeenCalledWith(
        "notify_assigned_staff",
        expect.objectContaining({ p_type: type, p_priority: "urgent" }),
      );
    }
  });

  it("reports RPC errors and thrown failures without throwing", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "Active working staff authentication is required" } });
    expect(
      await notifyAssignedStaff({
        entityType: "lead",
        entityId: "lead-1",
        recipientIdentifier: "riya@example.com",
        title: "Hello",
        message: "World",
        type: "info",
        priority: "normal",
      }),
    ).toEqual({ error: "Active working staff authentication is required" });

    mocks.rpc.mockRejectedValueOnce(new Error("network down"));
    expect(
      await notifyAssignedStaff({
        entityType: "lead",
        entityId: "lead-1",
        recipientIdentifier: "riya@example.com",
        title: "Hello",
        message: "World",
        type: "info",
        priority: "normal",
      }),
    ).toEqual({ error: "network down" });
  });

  it("leaves zero direct notifications inserts in src", () => {
    const root = resolve(process.cwd(), "src");
    const pattern = /\.from\(['"]notifications['"]\)\.insert\(/;
    const offenders = collectSourceFiles(root).filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("migrates all three callers to notifyAssignedStaff", () => {
    const root = resolve(process.cwd());
    const callers = [
      "src/mobile/screens/LeadScreens.tsx",
      "src/pages/Leads.tsx",
      "src/pages/HRLeaveApprovals.tsx",
    ];
    for (const relative of callers) {
      const text = readFileSync(resolve(root, relative), "utf8");
      expect(text).toContain("notifyAssignedStaff({");
      expect(text).not.toMatch(/\.from\(['"]notifications['"]\)\.insert\(/);
    }
    const effects = readFileSync(resolve(root, "src/mobile/lib/leadCreateEffects.ts"), "utf8");
    expect(effects).not.toContain("lead_assigned");
  });
});
