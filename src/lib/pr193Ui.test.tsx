// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  enqueue: vi.fn((_input?: unknown) => ({ status: "queued" as const })),
  updateLead: vi.fn(async (id: string, updates: Record<string, unknown>) => ({ id, ...updates })),
  addLead: vi.fn(async (payload: Record<string, unknown>) => ({ id: "new-lead", ...payload })),
  runTaskLifecycleAction: vi.fn(async (_input?: unknown) => ({ ok: true, child_task_id: null })),
  onSave: vi.fn(async () => undefined),
  gps: vi.fn(async () => ({
    ok: true as const,
    plusCode: "NEWCODE11+22",
    lat: 30.7046,
    lng: 76.7179,
    accuracyM: 6,
  })),
  isOnline: true,
  leads: [] as Array<Record<string, unknown>>,
  tasks: [] as Array<Record<string, unknown>>,
  staffMembers: [] as Array<Record<string, unknown>>,
  staffLoading: false,
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

vi.mock("@/hooks/useLeads", () => ({
  useLeads: () => ({
    leads: mocks.leads,
    loading: false,
    addLead: mocks.addLead,
    updateLead: mocks.updateLead,
    deleteLead: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    refreshLeadsByIds: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/hooks/useProfessionals", () => ({
  useProfessionals: () => ({ professionals: [], loading: false }),
}));

vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: () => ({ customers: [], loading: false }),
}));

vi.mock("@/hooks/useTasks", () => ({
  useTasks: () => ({
    tasks: mocks.tasks,
    loading: false,
    addTask: vi.fn(async () => ({ id: "task-new" })),
    updateTask: vi.fn(async () => ({ id: "task-1" })),
    runTaskLifecycleAction: mocks.runTaskLifecycleAction,
    createNextRecurringInstance: vi.fn(async () => null),
    snoozeTask: vi.fn(async () => ({ id: "task-1" })),
    refetch: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/hooks/useReminders", () => ({
  useReminders: () => ({ reminders: [], addReminder: vi.fn(async () => ({ id: "rem-1" })) }),
}));

vi.mock("@/hooks/useSystemSettings", () => ({
  useSystemSettings: () => ({ defaultRemindersEnabled: false }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}));

vi.mock("@/hooks/useActiveStaff", () => ({
  useActiveStaff: () => ({ staffMembers: mocks.staffMembers, loading: mocks.staffLoading }),
  useActiveStaffOptions: () => ({
    options: mocks.staffMembers.map((member) => ({
      id: String(member.id),
      name: String(member.name),
      label: String(member.name),
    })),
    loading: mocks.staffLoading,
  }),
}));

vi.mock("@/hooks/useActivityLog", () => ({
  useLogActivity: () => ({ logActivity: vi.fn(async () => undefined) }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", email: "riya@example.com" },
    profile: { id: "user-1", full_name: "Riya Shah", email: "riya@example.com" },
    role: "admin",
    loading: false,
  }),
}));

vi.mock("@/hooks/useLeadConversion", () => ({
  useLeadConversion: () => ({
    checkDuplicate: vi.fn(async () => null),
    convertLead: vi.fn(async () => ({ warnings: [], extensionErrors: [] })),
    isConverting: false,
    defaultRemindersEnabled: false,
    activeStaffOptions: [],
    actorName: "Riya Shah",
    isActorReady: true,
  }),
}));

vi.mock("@/mobile/outbox/WeakSignalOutboxContext", () => ({
  useWeakSignalOutbox: () => ({
    isOnline: mocks.isOnline,
    enqueue: mocks.enqueue,
    isSyncingOutbox: false,
    conflictCount: 0,
    lastError: null,
    clearLastError: vi.fn(),
    syncOutboxNow: vi.fn(async () => undefined),
    resolveOutboxConflict: vi.fn(async () => false),
    discardOutboxMutation: vi.fn(async () => undefined),
    recoverDuplicateLeadAsActivity: vi.fn(async () => undefined),
    recoveringIds: {},
    recoveryErrors: {},
  }),
}));

vi.mock("@/mobile/hooks/useCallIntentWatcher", () => ({
  recordCallIntent: vi.fn(),
  useCallIntentWatcher: vi.fn(),
}));

vi.mock("@/mobile/lib/photoPipeline", () => ({
  extractExifThenCompress: vi.fn(async (file: File) => ({
    file: new File([file], file.name, { type: "image/jpeg" }),
    exifGps: null,
  })),
}));

vi.mock("@/mobile/lib/mobileLocationCapture", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/mobile/lib/mobileLocationCapture")>();
  return {
    ...actual,
    captureCurrentSiteLocation: (...args: unknown[]) => mocks.gps(...(args as [])),
    overwriteLeadSitePlusCode: vi.fn(async (_id: string, plusCode: string) => ({
      status: "updated" as const,
      plusCode,
    })),
  };
});

vi.mock("@/mobile/lib/leadAttachments", () => ({
  uploadLeadAttachmentFiles: vi.fn(async () => ({ uploaded: 1, failed: 0 })),
}));

vi.mock("@/lib/staffActivityLogger", () => ({
  logToStaffActivity: vi.fn(async () => undefined),
}));

vi.mock("@/mobile/lib/taskActivity", () => ({
  logTaskActivity: vi.fn(async () => undefined),
}));

vi.mock("@/lib/leadDuplicateCheck", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/leadDuplicateCheck")>();
  return {
    ...actual,
    checkActiveLeadPhoneDuplicate: vi.fn(async () => ({
      ok: true as const,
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
    })),
  };
});

vi.mock("@/mobile/lib/controlPanelContext", () => ({
  useMobileControlPanel: () => ({
    getFieldOptions: (entity: string, field: string) => {
      if (entity === "leads" && field === "designation") {
        return [{ value: "owner", label: "Owner", isDefault: true }];
      }
      if (entity === "leads" && field === "priority") {
        return [{ value: "3", label: "Medium", isDefault: true }];
      }
      if (entity === "leads" && field === "source") {
        return [{ value: "walk_in", label: "Walk-in", isDefault: true }];
      }
      if (entity === "materials" && field === "materials") {
        return [{ value: "italian_marble", label: "Italian Marble", isDefault: true }];
      }
      if (entity === "tasks" && field === "type") {
        return [{ value: "Follow-up Call", label: "Follow-up Call", isDefault: true }];
      }
      return [];
    },
    getOptionLabel: (_entity: string, _field: string, value: string) => value,
  }),
}));

vi.mock("@/hooks/useTaskCompletionTemplates", () => ({
  useTaskCompletionTemplates: () => ({ templates: [], hasTemplates: false, loading: false }),
}));

vi.mock("@/hooks/useControlPanelSettings", () => ({
  useControlPanelSettings: () => ({
    getFieldOptions: (entity: string, field: string) => {
      if (entity === "leads" && field === "status") {
        return [
          { value: "new", label: "New" },
          { value: "deal_ready", label: "Deal Ready" },
          { value: "won", label: "Won" },
        ];
      }
      return [];
    },
    getOptionLabel: (_entity: string, _field: string, value: string) => value,
  }),
}));

vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  const methods = [
    "select",
    "eq",
    "in",
    "is",
    "not",
    "ilike",
    "order",
    "limit",
    "update",
    "insert",
    "delete",
    "upsert",
  ];
  for (const method of methods) {
    chain[method] = () => chain;
  }
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.single = async () => ({ data: null, error: null });
  chain.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return {
    supabase: {
      from: () => chain,
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => chain },
    },
  };
});

import { AddToCustomerDialog } from "@/components/leads/actions/AddToCustomerDialog";
import { TaskCompletionDialog } from "@/components/tasks/TaskCompletionDialog";
import { EditTouchDialog } from "@/components/kit/EditTouchDialog";
import { AddTouchDialog } from "@/components/kit/AddTouchDialog";
import { LeadKanbanView } from "@/components/leads/LeadKanbanView";
import { CallOutcomeSheet } from "@/mobile/screens/DailyWorkScreens";
import { MobileLeadForm } from "@/mobile/screens/LeadScreens";
import { MANUAL_WON_BLOCKED_HINT } from "@/lib/leadStatusOptions";

const makeLead = (overrides: Record<string, unknown> = {}) => ({
  id: "lead-1",
  name: "Legacy Lead",
  phone: "9876543210",
  alternate_phone: null,
  email: null,
  designation: "owner",
  firm_name: null,
  additional_contacts: [],
  site_location: "Sector 82 Mohali",
  site_plus_code: null,
  address: null,
  construction_stage: "",
  estimated_quantity: null,
  material_interests: ["italian_marble"],
  source: "walk_in",
  referred_by: null,
  notes: null,
  assigned_to: "Riya Shah",
  priority: 3,
  status: "new",
  location_source: null,
  next_follow_up: null,
  last_follow_up: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  created_by: "Riya Shah",
  updated_by: "Riya Shah",
  ...overrides,
});

const makeTask = (overrides: Record<string, unknown> = {}) => ({
  id: "task-1",
  title: "Call Happy ji",
  description: null,
  type: "Follow-up Call",
  priority: "Medium",
  status: "Pending",
  assigned_to: "Riya Shah",
  due_date: "2026-12-31",
  due_time: "10:00",
  reminder: false,
  lead_id: "lead-1",
  related_entity_type: "lead",
  related_entity_id: "lead-1",
  is_recurring: false,
  is_deleted: false,
  is_starred: false,
  attempt_count: 0,
  completion_outcome: null,
  completion_notes: null,
  next_action_type: null,
  created_by: "Riya Shah",
  updated_by: "Riya Shah",
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

beforeEach(() => {
  mocks.toast.mockReset();
  mocks.enqueue.mockReset();
  mocks.enqueue.mockImplementation(() => ({ status: "queued" }));
  mocks.updateLead.mockReset();
  mocks.updateLead.mockImplementation(async (id: string, updates: Record<string, unknown>) => ({ id, ...updates }));
  mocks.addLead.mockReset();
  mocks.runTaskLifecycleAction.mockReset();
  mocks.runTaskLifecycleAction.mockImplementation(async () => ({ ok: true, child_task_id: null }));
  mocks.onSave.mockReset();
  mocks.onSave.mockImplementation(async () => undefined);
  mocks.gps.mockReset();
  mocks.gps.mockImplementation(async () => ({
    ok: true as const,
    plusCode: "NEWCODE11+22",
    lat: 30.7046,
    lng: 76.7179,
    accuracyM: 6,
  }));
  mocks.isOnline = true;
  mocks.leads = [];
  mocks.tasks = [];
  mocks.staffMembers = [
    { id: "u1", name: "Riya Shah", email: "riya@example.com", role: "admin", phone: null },
  ];
  mocks.staffLoading = false;
  if (!("ResizeObserver" in window)) {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {
        return undefined;
      }
      unobserve() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    };
  }
  const scrollTarget = HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
  if (typeof scrollTarget.scrollIntoView !== "function") {
    scrollTarget.scrollIntoView = () => undefined;
  }
  const elementProto = Element.prototype as unknown as {
    hasPointerCapture?: () => boolean;
    releasePointerCapture?: () => void;
  };
  if (typeof elementProto.hasPointerCapture !== "function") {
    elementProto.hasPointerCapture = () => false;
  }
  if (typeof elementProto.releasePointerCapture !== "function") {
    elementProto.releasePointerCapture = () => undefined;
  }
  if (typeof URL.createObjectURL !== "function") {
    URL.createObjectURL = () => "blob:mock-preview";
  }
  if (typeof URL.revokeObjectURL !== "function") {
    URL.revokeObjectURL = () => undefined;
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Track A — AddToCustomerDialog retires convert_and_keep", () => {
  it("shows no Convert & Keep option and explains the customer profile repeat-order path", () => {
    render(
      <AddToCustomerDialog
        open
        onOpenChange={() => undefined}
        leadData={{ id: "lead-12345678", name: "Happy ji", phone: "9876543210" }}
        onConvert={() => undefined}
      />,
    );
    expect(screen.queryByText(/Convert & Keep in Leads/i)).toBeNull();
    expect(screen.queryByText(/Convert & Remove from Leads/i)).toBeNull();
    expect(screen.getByText(/moves this lead out of Active Leads/i)).toBeTruthy();
    expect(screen.getByText(/Convert to Lead/i)).toBeTruthy();
  });
});

describe("Track B — Desktop convert_to_deal always closes and uses the lifecycle RPC", () => {
  it("locks Close Task checked and submits dealReady through execute_task_lifecycle_action", async () => {
    const onOpenChange = vi.fn();
    const task = makeTask({
      completion_outcome: "Successful",
      next_action_type: "convert_to_deal",
    });
    render(
      <TaskCompletionDialog
        open
        onOpenChange={onOpenChange}
        task={task as never}
        updateTask={vi.fn(async () => undefined)}
        addTask={vi.fn(async () => undefined)}
      />,
    );

    const closeTaskCheckbox = screen.getByRole("checkbox") as HTMLButtonElement;
    await waitFor(() => {
      expect(closeTaskCheckbox.getAttribute("data-state")).toBe("checked");
    });
    expect(closeTaskCheckbox.disabled).toBe(true);
    expect(
      screen.getByText("Convert to Deal automatically closes this task and triggers the Deal Ready workflow"),
    ).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/Write what happened/i), {
      target: { value: "Client confirmed the order, delivery scheduled tomorrow." },
    });

    fireEvent.click(screen.getByRole("button", { name: "Close Task" }));

    await waitFor(() => {
      expect(mocks.runTaskLifecycleAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "complete",
          taskId: "task-1",
          nextActionType: "convert_to_deal",
          dealReady: true,
          nextActionPayload: { source: "task_completion" },
          createNextRecurring: false,
        }),
      );
    });
  });
});

describe("Track B — Mobile CallOutcomeSheet Convert to Deal parity", () => {
  const renderSheet = (overrides: Partial<React.ComponentProps<typeof CallOutcomeSheet>> = {}) => {
    const onDismiss = vi.fn();
    render(
      <CallOutcomeSheet
        open
        mode="complete"
        openedAfterCall={false}
        target={{
          entityType: "lead",
          entityId: "lead-1",
          entityName: "Happy ji",
          phone: "9876543210",
          taskId: "task-1",
        }}
        onDismiss={onDismiss}
        onTaskClosed={vi.fn()}
        onLeadLifecycleAction={vi.fn()}
        {...overrides}
      />,
    );
    return { onDismiss };
  };

  it("disables Convert to Deal for unsuccessful outcomes and submits via the lifecycle RPC for successful ones", async () => {
    mocks.leads = [makeLead({ id: "lead-1", name: "Happy ji", status: "new" })];
    mocks.tasks = [makeTask()];
    renderSheet();

    // Unsuccessful outcome disables the option.
    fireEvent.click(screen.getByRole("button", { name: "Not Interested" }));
    const disabledButton = screen.getByRole("button", { name: "Convert to Deal" }) as HTMLButtonElement;
    expect(disabledButton.disabled).toBe(true);

    // Successful outcome enables it.
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    const enabledButton = screen.getByRole("button", { name: "Convert to Deal" }) as HTMLButtonElement;
    expect(enabledButton.disabled).toBe(false);
    expect(enabledButton.className).toContain("min-h-[44px]");
    fireEvent.click(enabledButton);

    fireEvent.click(screen.getByRole("button", { name: "Complete Task" }));

    await waitFor(() => {
      expect(mocks.runTaskLifecycleAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "complete",
          taskId: "task-1",
          nextActionType: "convert_to_deal",
          dealReady: true,
          nextActionPayload: { source: "mobile_call_outcome" },
          createNextRecurring: false,
        }),
      );
    });
  });

  it("queues the convert_to_deal lifecycle action through the offline task_action outbox", async () => {
    mocks.isOnline = false;
    mocks.leads = [makeLead({ id: "lead-1", name: "Happy ji", status: "new" })];
    mocks.tasks = [makeTask()];
    renderSheet();

    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert to Deal" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete Task" }));

    await waitFor(() => {
      expect(mocks.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "task_action",
          payload: expect.objectContaining({
            taskId: "task-1",
            action: "complete",
            lifecycleInput: expect.objectContaining({
              nextActionType: "convert_to_deal",
              dealReady: true,
              nextActionPayload: { source: "mobile_call_outcome" },
              createNextRecurring: false,
            }),
          }),
        }),
      );
    });
  });
});

describe("Track C — 189-F6 EditTouchDialog waits for staffLoading", () => {
  it("keeps touch.assigned_to when staffMembers arrive after opening and allows Save", async () => {
    mocks.staffLoading = true;
    mocks.staffMembers = [];
    const touch = {
      id: "touch-1",
      method: "call",
      scheduled_date: "2026-12-31",
      scheduled_time: "10:00",
      assigned_to: "Riya Shah",
    };
    const { rerender } = render(
      <EditTouchDialog open onOpenChange={() => undefined} touch={touch as never} onSave={mocks.onSave} />,
    );

    mocks.staffLoading = false;
    mocks.staffMembers = [
      { id: "u1", name: "Riya Shah", email: "riya@example.com", role: "admin", phone: null },
    ];
    rerender(
      <EditTouchDialog open onOpenChange={() => undefined} touch={touch as never} onSave={mocks.onSave} />,
    );

    const saveButton = screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;
    await waitFor(() => expect(saveButton.disabled).toBe(false));
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mocks.onSave).toHaveBeenCalledWith(
        expect.objectContaining({ assignedTo: "Riya Shah" }),
      );
    });
  });
});

describe("Track C — MobileLeadForm location provenance and offline photo fixes", () => {
  const renderEditForm = () =>
    render(
      <MobileLeadForm
        mode="edit"
        leadId="lead-1"
        onCancel={vi.fn()}
        onNavigate={vi.fn()}
        onOpenQuickAddMode={vi.fn()}
      />,
    );

  const renderCreateForm = () =>
    render(
      <MobileLeadForm
        mode="create"
        onCancel={vi.fn()}
        onNavigate={vi.fn()}
        onOpenQuickAddMode={vi.fn()}
      />,
    );

  it("189-F1: a pre-existing Plus Code survives photo removal and restores its location source", async () => {
    const user = userEvent.setup();
    mocks.leads = [
      makeLead({
        site_plus_code: "7JRQWR7M+4C",
        location_source: "unknown_legacy",
      }),
    ];
    mocks.gps.mockImplementation(async () => ({
      ok: true as const,
      plusCode: "7JRQWR7M+4C",
      lat: 30.7,
      lng: 76.7,
      accuracyM: 5,
    }));

    const { container } = renderEditForm();
    const plusCodeInput = container.querySelector("#lead-pluscode") as HTMLInputElement;
    await waitFor(() => expect(plusCodeInput.value).toBe("7JRQWR7M+4C"));

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["photo"], "site.jpg", { type: "image/jpeg" }));

    const removeButton = await screen.findByLabelText("Remove site.jpg");
    await waitFor(() => expect(typeof mocks.gps).toBe("function"));
    // Wait for the captured GPS to mark the photo-derived source.
    await act(async () => {
      await Promise.resolve();
    });

    await user.click(removeButton);
    await waitFor(() => expect(screen.queryByLabelText("Remove site.jpg")).toBeNull());

    // The pre-existing Plus Code is untouched by the removal.
    expect(plusCodeInput.value).toBe("7JRQWR7M+4C");

    await user.click(screen.getByRole("button", { name: /Save Lead/i }));
    await waitFor(() => expect(mocks.updateLead).toHaveBeenCalled());
    const updates = mocks.updateLead.mock.calls[0][1] as Record<string, unknown>;
    // Restored to the pre-photo source: no location_source rewrite happens.
    expect(updates.location_source).toBeUndefined();
  });

  it("189-F1: a photo-filled Plus Code clears cleanly when the last photo is removed", async () => {
    const user = userEvent.setup();
    mocks.leads = [];
    const { container } = renderCreateForm();
    const plusCodeInput = container.querySelector("#lead-pluscode") as HTMLInputElement;
    expect(plusCodeInput.value).toBe("");

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["photo"], "site.jpg", { type: "image/jpeg" }));

    await waitFor(() => expect(plusCodeInput.value).toBe("NEWCODE11+22"));
    await user.click(await screen.findByLabelText("Remove site.jpg"));
    await waitFor(() => expect(plusCodeInput.value).toBe(""));
  });

  it("189-F1: a review-confirmed Plus Code still clears cleanly when the last photo is removed", async () => {
    const user = userEvent.setup();
    mocks.leads = [];
    mocks.gps.mockImplementation(async () => ({
      ok: true as const,
      plusCode: "REVIEWED+99",
      lat: 30.7,
      lng: 76.7,
      accuracyM: 5,
    }));
    const { container } = renderCreateForm();
    const plusCodeInput = container.querySelector("#lead-pluscode") as HTMLInputElement;
    fireEvent.change(plusCodeInput, { target: { value: "PREEXIST+11" } });
    expect(plusCodeInput.value).toBe("PREEXIST+11");

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["photo"], "site.jpg", { type: "image/jpeg" }));

    const confirmButton = await screen.findByRole("button", { name: /Update location to current GPS/i });
    await user.click(confirmButton);
    await waitFor(() => expect(plusCodeInput.value).toBe("REVIEWED+99"));

    await user.click(await screen.findByLabelText("Remove site.jpg"));
    await waitFor(() => expect(plusCodeInput.value).toBe(""));
  });

  it("189-F2: an offline Edit save keeps staged photos in the update_lead outbox payload", async () => {
    const user = userEvent.setup();
    mocks.isOnline = false;
    mocks.leads = [makeLead({ site_plus_code: "7JRQWR7M+4C" })];

    const { container } = renderEditForm();
    await waitFor(() =>
      expect((container.querySelector("#lead-pluscode") as HTMLInputElement).value).toBe("7JRQWR7M+4C"),
    );
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["photo"], "site.jpg", { type: "image/jpeg" }));
    await screen.findByLabelText("Remove site.jpg");

    await user.click(screen.getByRole("button", { name: /Save Lead/i }));

    await waitFor(() => expect(mocks.enqueue).toHaveBeenCalled());
    const queued = mocks.enqueue.mock.calls[0][0] as {
      kind: string;
      payload: { offline_attachments?: Array<{ name: string; data_url: string }> };
    };
    expect(queued.kind).toBe("update_lead");
    expect(queued.payload).not.toHaveProperty("offlineAttachments");
    expect(queued.payload.offline_attachments).toHaveLength(1);
    expect(queued.payload.offline_attachments?.[0].name).toBe("site.jpg");
    expect(queued.payload.offline_attachments?.[0].data_url.startsWith("data:")).toBe(true);
  });

  it("189-F5: an Edit save on a legacy lead without a Plus Code never stamps manual_address", async () => {
    const user = userEvent.setup();
    mocks.leads = [makeLead({ site_plus_code: null, location_source: null })];

    const { container } = renderEditForm();
    await waitFor(() =>
      expect((container.querySelector("#lead-fullname") as HTMLInputElement).value).toBe("Legacy Lead"),
    );
    await user.click(screen.getByRole("button", { name: /Save Lead/i }));

    await waitFor(() => expect(mocks.updateLead).toHaveBeenCalled());
    const updates = mocks.updateLead.mock.calls[0][1] as Record<string, unknown>;
    expect(updates.location_source).not.toBe("manual_address");
    expect(updates.location_source).toBeUndefined();
  });
});

describe("Commit 3 — UI audit fixes", () => {
  it("Kanban omits Won from active base columns and toasts when a drop targets won", () => {
    const onLeadUpdate = vi.fn();
    const newLead = makeLead({ id: "lead-1", name: "New Lead", status: "new" });
    const { unmount } = render(
      <LeadKanbanView leads={[newLead as never]} onLeadUpdate={onLeadUpdate} onEditLead={vi.fn()} />,
    );
    expect(screen.queryByText("Won")).toBeNull();
    expect(screen.getByText("Deal Ready")).toBeTruthy();
    unmount();

    mocks.toast.mockReset();
    const wonLead = makeLead({ id: "lead-2", name: "Won Lead", status: "won" });
    render(
      <LeadKanbanView leads={[newLead, wonLead] as never[]} onLeadUpdate={onLeadUpdate} onEditLead={vi.fn()} />,
    );
    const card = screen.getByText("New Lead").closest('[draggable="true"]') as HTMLElement;
    const wonColumn = screen.getByText("Won").closest(".flex-shrink-0") as HTMLElement;
    expect(card).toBeTruthy();
    expect(wonColumn).toBeTruthy();
    const dataTransfer = { effectAllowed: "", dropEffect: "", setData: vi.fn(), getData: vi.fn(() => "") };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(wonColumn, { dataTransfer });
    fireEvent.drop(wonColumn, { dataTransfer });
    expect(onLeadUpdate).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: MANUAL_WON_BLOCKED_HINT }),
    );
  });

  it("desktop resets Convert to Deal and restores the prior Close Task value on an unsuccessful outcome", async () => {
    mocks.leads = [makeLead({ id: "lead-1", status: "new" })];
    const task = makeTask({
      completion_outcome: "Not Interested",
      next_action_type: "convert_to_deal",
    });
    render(
      <TaskCompletionDialog
        open
        onOpenChange={() => undefined}
        task={task as never}
        updateTask={vi.fn(async () => undefined)}
        addTask={vi.fn(async () => undefined)}
      />,
    );
    const checkbox = screen.getByRole("checkbox") as HTMLButtonElement;
    await waitFor(() => expect(checkbox.getAttribute("data-state")).toBe("unchecked"));
    expect(checkbox.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Save Outcome" })).toBeTruthy();
  });

  it("desktop clears Convert to Deal for a terminal linked lead", async () => {
    mocks.leads = [makeLead({ id: "lead-1", status: "won" })];
    const task = makeTask({
      completion_outcome: "Successful",
      next_action_type: "convert_to_deal",
    });
    render(
      <TaskCompletionDialog
        open
        onOpenChange={() => undefined}
        task={task as never}
        updateTask={vi.fn(async () => undefined)}
        addTask={vi.fn(async () => undefined)}
      />,
    );
    const checkbox = screen.getByRole("checkbox") as HTMLButtonElement;
    await waitFor(() => expect(checkbox.getAttribute("data-state")).toBe("unchecked"));
    expect(checkbox.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Save Outcome" })).toBeTruthy();
  });

  it("mobile hides Convert to Deal on terminal and converted leads", () => {
    const renderSheet = () =>
      render(
        <CallOutcomeSheet
          open
          mode="complete"
          openedAfterCall={false}
          target={{
            entityType: "lead",
            entityId: "lead-1",
            entityName: "Happy ji",
            phone: "9876543210",
            taskId: "task-1",
          }}
          onDismiss={vi.fn()}
          onTaskClosed={vi.fn()}
          onLeadLifecycleAction={vi.fn()}
        />,
      );

    mocks.tasks = [makeTask()];
    mocks.leads = [makeLead({ id: "lead-1", status: "lost" })];
    const first = renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    expect(screen.queryByRole("button", { name: "Convert to Deal" })).toBeNull();
    first.unmount();

    mocks.leads = [makeLead({ id: "lead-1", status: "new", is_converted: true })];
    renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    expect(screen.queryByRole("button", { name: "Convert to Deal" })).toBeNull();
  });

  it("mobile resets Convert to Deal when the outcome switches to unsuccessful", async () => {
    mocks.leads = [makeLead({ id: "lead-1", status: "new" })];
    mocks.tasks = [makeTask(), makeTask({ id: "task-2", title: "Second task" })];
    render(
      <CallOutcomeSheet
        open
        mode="complete"
        openedAfterCall={false}
        target={{
          entityType: "lead",
          entityId: "lead-1",
          entityName: "Happy ji",
          phone: "9876543210",
          taskId: "task-1",
        }}
        onDismiss={vi.fn()}
        onTaskClosed={vi.fn()}
        onLeadLifecycleAction={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert to Deal" }));
    fireEvent.click(screen.getByRole("button", { name: "Not Interested" }));
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete Task" }));

    await waitFor(() => expect(mocks.runTaskLifecycleAction).toHaveBeenCalled());
    const call = mocks.runTaskLifecycleAction.mock.calls[0][0] as Record<string, unknown>;
    expect(call.nextActionType).not.toBe("convert_to_deal");
    expect(call.dealReady).toBe(false);
  });

  it("mobile hides the recurring rollover banner while Convert to Deal is selected", () => {
    mocks.leads = [makeLead({ id: "lead-1", status: "new" })];
    mocks.tasks = [makeTask({ is_recurring: true })];
    render(
      <CallOutcomeSheet
        open
        mode="complete"
        openedAfterCall={false}
        target={{
          entityType: "lead",
          entityId: "lead-1",
          entityName: "Happy ji",
          phone: "9876543210",
          taskId: "task-1",
        }}
        onDismiss={vi.fn()}
        onTaskClosed={vi.fn()}
        onLeadLifecycleAction={vi.fn()}
      />,
    );
    expect(screen.getByText("Next recurring occurrence will be created automatically")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Successful" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert to Deal" }));
    expect(screen.queryByText("Next recurring occurrence will be created automatically")).toBeNull();
  });

  it("189-F6 sibling: AddTouchDialog keeps defaultAssignee when staffMembers arrive late", async () => {
    const onAdd = vi.fn(async () => true);
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      subscriptionId: "sub-1",
      defaultAssignee: "Riya Shah",
      entityName: "Aarav",
      onAdd,
    };
    mocks.staffLoading = true;
    mocks.staffMembers = [];
    const { rerender } = render(<AddTouchDialog {...props} />);

    mocks.staffLoading = false;
    mocks.staffMembers = [
      { id: "u1", name: "Riya Shah", email: "riya@example.com", role: "admin", phone: null },
    ];
    rerender(<AddTouchDialog {...props} />);

    fireEvent.click(screen.getByRole("button", { name: /Add Touch/i }));
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ assignedTo: "Riya Shah" }));
    });
  });
});
