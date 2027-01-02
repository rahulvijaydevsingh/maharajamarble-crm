// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const state = {
    authUser: { id: "user-1", email: "riya@example.com" } as
      | { id: string; email?: string }
      | null,
    profile: {
      id: "user-1",
      full_name: "Riya Shah",
      email: "riya@example.com",
    } as Record<string, unknown>,
    toast: vi.fn(),
    openTask: vi.fn(),
    leadsRows: [] as any[],
    customersRows: [] as any[],
    tasksRows: [] as any[],
    professionalsRows: [] as any[],
    dbCalls: [] as any[],
    rpcCalls: [] as Array<{ name: string; args: any }>,
    rpcQueue: [] as Array<{ data: any; error: any }>,
  };

  const createQuery = (tableName: string) => {
    const record: any = {
      table: tableName,
      op: "select",
      payload: undefined,
      filters: [] as any[],
    };

    const result = () => {
      if (record.op !== "select") {
        return { data: null, error: null };
      }
      if (tableName === "leads") return { data: state.leadsRows, error: null };
      if (tableName === "customers") return { data: state.customersRows, error: null };
      if (tableName === "tasks") return { data: state.tasksRows, error: null };
      if (tableName === "professionals") return { data: state.professionalsRows, error: null };
      if (tableName === "profiles") return { data: state.profile, error: null };
      return { data: [], error: null };
    };

    const chain: any = {};
    for (const method of [
      "select",
      "eq",
      "neq",
      "in",
      "not",
      "or",
      "order",
      "limit",
      "range",
      "update",
      "insert",
      "upsert",
      "delete",
      "is",
    ]) {
      chain[method] = (...args: any[]) => {
        if (
          method === "update" ||
          method === "insert" ||
          method === "upsert" ||
          method === "delete"
        ) {
          record.op = method;
          if (args.length > 0) record.payload = args[0];
          state.dbCalls.push(record);
        } else if (
          method === "eq" ||
          method === "neq" ||
          method === "is" ||
          method === "in" ||
          method === "not"
        ) {
          record.filters.push([method, ...args]);
        }
        return chain;
      };
    }

    chain.maybeSingle = async () => {
      if (tableName === "profiles") return { data: state.profile, error: null };
      if (tableName === "tasks") return { data: state.tasksRows[0] ?? null, error: null };
      return { data: null, error: null };
    };
    chain.single = async () => ({
      data: tableName === "profiles" ? state.profile : null,
      error: null,
    });
    chain.then = (resolve: (value: any) => unknown) =>
      Promise.resolve(result()).then(resolve);
    chain.catch = (reject: (reason: any) => unknown) =>
      Promise.resolve(result()).catch(reject);
    return chain;
  };

  const supabase = {
    from: (tableName: string) => createQuery(tableName),
    rpc: async (name: string, args: any) => {
      state.rpcCalls.push({ name, args });
      if (name === "get_all_staff_roles") return { data: [], error: null };
      const next = state.rpcQueue.shift();
      return next ?? { data: null, error: null };
    },
    channel: () => ({
      on: () => ({ subscribe: () => ({}) }),
      subscribe: () => ({}),
      unsubscribe: () => Promise.resolve(),
    }),
    removeChannel: () => Promise.resolve(),
    auth: {
      getSession: async () => ({
        data: {
          session: state.authUser ? { user: state.authUser } : null,
        },
      }),
    },
  };

  return { state, supabase };
});

vi.mock("@/integrations/supabase/client", () => ({ supabase: h.supabase }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: h.state.authUser,
    profile: h.state.profile,
    role: "admin",
    loading: false,
    isAdmin: () => true,
    hasRole: () => true,
    signOut: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: h.state.toast }),
}));

vi.mock("@/hooks/useActiveStaff", () => ({
  useActiveStaff: () => ({
    staffMembers: [
      { id: "u1", name: "Riya Shah", email: "riya@example.com", role: "admin", phone: null },
    ],
    loading: false,
    refetch: vi.fn(),
  }),
  useActiveStaffOptions: () => ({
    options: [{ id: "u1", name: "Riya Shah", label: "Riya Shah" }],
    loading: false,
  }),
}));

vi.mock("@/hooks/useControlPanelSettings", () => ({
  useControlPanelSettings: () => ({
    getOptionLabel: (_table: string, _field: string, value: string) => value,
    getFieldOptions: () => [],
  }),
}));

vi.mock("@/hooks/useSystemSettings", () => ({
  useSystemSettings: () => ({
    defaultRemindersEnabled: false,
    systemSettings: {},
    loading: false,
  }),
}));

vi.mock("@/hooks/useTaskCompletionTemplates", () => ({
  useTaskCompletionTemplates: () => ({
    templates: [],
    hasTemplates: false,
    loading: false,
  }),
}));

vi.mock("@/hooks/useActivityLog", () => ({
  useLogActivity: () => ({ logActivity: vi.fn(async () => undefined) }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    canCreate: () => true,
    role: "admin",
    isAdmin: () => true,
  }),
}));

vi.mock("@/hooks/useReminders", () => ({
  useReminders: () => ({
    reminders: [],
    loading: false,
    addReminder: vi.fn(async () => ({ id: "rem-1" })),
    dismissReminder: vi.fn(async () => undefined),
    snoozeReminder: vi.fn(async () => undefined),
    deleteReminder: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/hooks/useWhatsAppSettings", () => ({
  useWhatsAppSettings: () => ({ settings: null, loading: false }),
}));

vi.mock("@/hooks/useWhatsAppSession", () => ({
  useWhatsAppSession: () => ({ session: null, loading: false }),
}));

vi.mock("@/contexts/ZLayerContext", () => ({
  useZLayer: () => ({ zIndex: 80 }),
}));

vi.mock("@/contexts/TaskDetailModalContext", () => ({
  useTaskDetailModal: () => ({ openTask: h.state.openTask }),
}));

vi.mock("@/lib/staffActivityLogger", () => ({
  logToStaffActivity: vi.fn(async () => undefined),
}));

vi.mock("@/lib/leadCollaboration", () => ({
  notifyTaskReassignmentBatch: vi.fn(async () => ({ notified: true })),
}));

vi.mock("@/components/leads/detail-tabs/LeadProfileTab", () => ({ LeadProfileTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadQuotationsTab", () => ({ LeadQuotationsTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadTasksTab", () => ({ LeadTasksTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadAttachmentsTab", () => ({ LeadAttachmentsTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadRemindersTab", () => ({ LeadRemindersTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadNotesTab", () => ({ LeadNotesTab: () => null }));
vi.mock("@/components/leads/detail-tabs/LeadActivityTab", () => ({ LeadActivityTab: () => null }));
vi.mock("@/components/leads/EditSmartLeadForm", () => ({
  EditSmartLeadForm: () => <div>Edit Lead Form</div>,
}));
vi.mock("@/components/kit/KitProfileTab", () => ({ KitProfileTab: () => null }));
vi.mock("@/components/quotations/AddQuotationDialog", () => ({ AddQuotationDialog: () => null }));
vi.mock("@/components/leads/detail-tabs/AddReminderDialog", () => ({ AddReminderDialog: () => null }));
vi.mock("@/components/tasks/AddTaskDialog", () => ({ AddTaskDialog: () => null }));
vi.mock("@/components/leads/MarkAsLostDialog", () => ({ MarkAsLostDialog: () => null }));
vi.mock("@/components/leads/PendingLostBanner", () => ({ PendingLostBanner: () => null }));
vi.mock("@/components/leads/actions/AddToCustomerDialog", () => ({ AddToCustomerDialog: () => null }));
vi.mock("@/components/shared/ShareCrmDialog", () => ({ ShareCrmDialog: () => null }));
vi.mock("@/components/whatsapp/SendWhatsAppDialog", () => ({ SendWhatsAppDialog: () => null }));
vi.mock("@/components/customers/CustomerDetailView", () => ({ CustomerDetailView: () => null }));
vi.mock("@/components/professionals/ProfessionalDetailView", () => ({
  ProfessionalDetailView: () => null,
}));
vi.mock("@/components/professionals/AddProfessionalDialog", () => ({
  AddProfessionalDialog: () => null,
}));
vi.mock("@/components/tasks/TaskDetailView", () => ({ TaskDetailView: () => null }));

vi.mock("@/components/leads/smart-form/ContactDetailsSection", () => ({
  ContactDetailsSection: () => null,
}));
vi.mock("@/components/leads/smart-form/SourceRelationshipSection", () => ({
  SourceRelationshipSection: () => null,
}));
vi.mock("@/components/customers/CustomerAddressSection", () => ({
  CustomerAddressSection: () => null,
  isValidCustomerPlusCode: () => true,
}));
vi.mock("@/components/customers/CustomerDetailsSection", () => ({
  CustomerDetailsSection: () => null,
}));
vi.mock("@/components/customers/CustomerPurchaseSection", () => ({
  CustomerPurchaseSection: () => null,
}));

import { DesktopWindowProvider, useDesktopWindow } from "@/contexts/DesktopWindowContext";
import { DesktopWindowLayer } from "@/components/desktop-windows/DesktopWindowLayer";
import { DesktopProfileWindowBody } from "@/components/desktop-windows/DesktopProfileWindowBody";
import { LeadsProvider, useLeads } from "@/hooks/useLeads";
import { CustomersProvider, useCustomers } from "@/hooks/useCustomers";
import { ProfessionalsProvider } from "@/hooks/useProfessionals";
import { TasksProvider } from "@/hooks/useTasks";
import { EditSmartCustomerForm } from "@/components/customers/EditSmartCustomerForm";
import { TaskCompletionDialog } from "@/components/tasks/TaskCompletionDialog";
import { TaskList } from "@/components/tasks/TaskList";

const makeLead = (overrides: Record<string, unknown> = {}) => ({
  id: "lead-1",
  name: "Asha Mehta",
  phone: "9876543210",
  alternate_phone: null,
  email: null,
  designation: "owner",
  firm_name: null,
  additional_contacts: [],
  site_location: "Sector 82 Mohali",
  site_photo_url: null,
  site_plus_code: null,
  construction_stage: null,
  estimated_quantity: null,
  material_interests: null,
  source: "walk_in",
  referred_by: null,
  assigned_to: "Riya Shah",
  status: "new",
  priority: 3,
  notes: null,
  address: null,
  last_follow_up: null,
  next_follow_up: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  created_by: "Riya Shah",
  updated_by: "Riya Shah",
  ...overrides,
});

const makeCustomer = (overrides: Record<string, unknown> = {}) => ({
  id: "cust-1",
  name: "Marble House",
  phone: "9876543210",
  alternate_phone: null,
  email: null,
  company_name: null,
  address: "Sector 82",
  city: null,
  customer_type: "individual",
  industry: null,
  status: "active",
  priority: 3,
  total_orders: 0,
  total_spent: 0,
  notes: "Original note",
  source: "walk_in",
  lead_id: null,
  assigned_to: "Riya Shah",
  created_by: "Riya Shah",
  last_purchase: null,
  last_follow_up: null,
  next_follow_up: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  created_from_lead_id: null,
  is_repeat_customer: null,
  original_lead_id: null,
  site_plus_code: null,
  additional_contacts: [],
  referred_by: null,
  referred_by_professional_id: null,
  profession: null,
  materials_purchased: [],
  quantity_purchased: null,
  quantity_unit: "sqft",
  bill_number: null,
  pending_followups: [],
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
  lead_id: null,
  related_entity_type: null,
  related_entity_id: null,
  reminder: false,
  reminder_time: null,
  completed_at: null,
  attempt_count: 0,
  completion_outcome: null,
  completion_notes: null,
  next_action_type: null,
  next_action_payload: null,
  is_starred: false,
  is_recurring: false,
  recurrence_frequency: null,
  recurrence_interval: 1,
  recurrence_days_of_week: null,
  recurrence_day_of_month: null,
  recurrence_month: null,
  recurrence_reset_from_completion: false,
  recurrence_end_type: "never",
  recurrence_end_date: null,
  recurrence_occurrences_limit: null,
  recurrence_occurrences_count: 0,
  parent_task_id: null,
  snoozed_until: null,
  original_due_date: null,
  is_deleted: false,
  deleted_at: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  created_by: "Riya Shah",
  updated_by: "Riya Shah",
  ...overrides,
});

function resetState() {
  h.state.authUser = { id: "user-1", email: "riya@example.com" };
  h.state.profile = { id: "user-1", full_name: "Riya Shah", email: "riya@example.com" };
  h.state.toast.mockReset();
  h.state.openTask.mockReset();
  h.state.leadsRows = [];
  h.state.customersRows = [];
  h.state.tasksRows = [];
  h.state.professionalsRows = [];
  h.state.dbCalls = [];
  h.state.rpcCalls = [];
  h.state.rpcQueue = [];
}

beforeEach(() => {
  resetState();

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

function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <LeadsProvider>
        <CustomersProvider>
          <ProfessionalsProvider>
            <TasksProvider>
              <DesktopWindowProvider>{children}</DesktopWindowProvider>
            </TasksProvider>
          </ProfessionalsProvider>
        </CustomersProvider>
      </LeadsProvider>
    </MemoryRouter>
  );
}

describe("PR 194 Track 1 UI regressions", () => {
  it("190-4: signing out closes floating windows and clears the leads store", async () => {
    h.state.leadsRows = [makeLead()];

    function Harness() {
      const { openProfileWindow } = useDesktopWindow();
      const { leads } = useLeads();
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              openProfileWindow({
                entityType: "lead",
                entityId: "lead-1",
                title: "Asha Mehta",
              })
            }
          >
            Open Asha
          </button>
          <span data-testid="lead-count">{leads.length}</span>
          <DesktopWindowLayer
            renderWindowContent={(windowState) => (
              <div>Body for {windowState.title}</div>
            )}
          />
        </div>
      );
    }

    const user = userEvent.setup();
    const { rerender } = render(
      <AppProviders>
        <Harness />
      </AppProviders>,
    );

    await waitFor(() => expect(screen.getByTestId("lead-count").textContent).toBe("1"));
    await user.click(screen.getByRole("button", { name: "Open Asha" }));
    expect(screen.getByRole("region", { name: /Asha Mehta/ })).toBeTruthy();

    // Simulate SIGNED_OUT: auth user becomes null on the shared showroom PC.
    h.state.authUser = null;
    rerender(
      <AppProviders>
        <Harness />
      </AppProviders>,
    );

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: /Asha Mehta/ })).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByTestId("lead-count").textContent).toBe("0");
    });
  });

  it("190-2: entering edit mode in a floating profile window sets hasUnsavedChanges and prompts on close", async () => {
    h.state.leadsRows = [makeLead()];

    function Harness() {
      const { openProfileWindow } = useDesktopWindow();
      const { leads } = useLeads();
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              openProfileWindow({
                entityType: "lead",
                entityId: "lead-1",
                title: "Asha Mehta",
                mode: "edit",
              })
            }
          >
            Open lead in edit
          </button>
          <span data-testid="lead-count">{leads.length}</span>
          <DesktopWindowLayer
            renderWindowContent={(windowState) => (
              <DesktopProfileWindowBody windowState={windowState} />
            )}
          />
        </div>
      );
    }

    const user = userEvent.setup();
    render(
      <AppProviders>
        <Harness />
      </AppProviders>,
    );

    await waitFor(() => expect(screen.getByTestId("lead-count").textContent).toBe("1"));
    await user.click(screen.getByRole("button", { name: "Open lead in edit" }));

    await waitFor(() => {
      expect(screen.getByRole("region", { name: /Asha Mehta/ })).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Close window" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard & Close" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep Editing" })).toBeTruthy();
    expect(screen.getByRole("region", { name: /Asha Mehta/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Keep Editing" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("190-6: Escape inside an external page input does not close the top floating window", async () => {
    function Harness() {
      const { openProfileWindow } = useDesktopWindow();
      return (
        <div>
          <input aria-label="Global search input" />
          <button
            type="button"
            onClick={() =>
              openProfileWindow({
                entityType: "lead",
                entityId: "lead-1",
                title: "Asha Mehta",
              })
            }
          >
            Open Asha
          </button>
          <DesktopWindowLayer
            renderWindowContent={(windowState) => (
              <div>Body for {windowState.title}</div>
            )}
          />
        </div>
      );
    }

    const user = userEvent.setup();
    render(
      <AppProviders>
        <Harness />
      </AppProviders>,
    );

    await user.click(screen.getByRole("button", { name: "Open Asha" }));
    expect(screen.getByRole("region", { name: /Asha Mehta/ })).toBeTruthy();

    const pageInput = screen.getByLabelText("Global search input");
    await user.click(pageInput);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: /Asha Mehta/ })).toBeTruthy();

    // A non-editable target outside the window still closes the top window.
    await user.click(screen.getByRole("button", { name: "Open Asha" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: /Asha Mehta/ })).toBeNull();
  });

  it("190-3: typed customer fields survive a background update with a new object and same id", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => undefined);
    const firstCustomer = makeCustomer();
    const { rerender } = render(
      <EditSmartCustomerForm customer={firstCustomer as never} onSave={onSave} onCancel={vi.fn()} />,
    );

    const noteField = screen.getByLabelText("Initial note") as HTMLTextAreaElement;
    await user.clear(noteField);
    await user.type(noteField, "My in-progress edit");
    expect(noteField.value).toBe("My in-progress edit");

    const backgroundUpdate = makeCustomer({
      name: "Background Renamed",
      notes: "Server background note",
    });
    expect(backgroundUpdate).not.toBe(firstCustomer);
    rerender(
      <EditSmartCustomerForm customer={backgroundUpdate as never} onSave={onSave} onCancel={vi.fn()} />,
    );

    expect((screen.getByLabelText("Initial note") as HTMLTextAreaElement).value).toBe(
      "My in-progress edit",
    );

    // Switching to a different customer id still rehydrates from the new record.
    const nextCustomer = makeCustomer({ id: "cust-2", notes: "Fresh customer note" });
    rerender(
      <EditSmartCustomerForm customer={nextCustomer as never} onSave={onSave} onCancel={vi.fn()} />,
    );
    expect((screen.getByLabelText("Initial note") as HTMLTextAreaElement).value).toBe(
      "Fresh customer note",
    );
  });
});

describe("PR 194 Track 2 UI regressions", () => {
  it("opens TaskCompletionDialog from the Dashboard TaskList checkbox without a direct Completed update", async () => {
    h.state.tasksRows = [makeTask()];

    render(
      <AppProviders>
        <TaskList />
      </AppProviders>,
    );

    const checkbox = await screen.findByRole("checkbox");
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(checkbox);

    expect(await screen.findByText("COMPLETE TASK")).toBeTruthy();
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
    const directUpdates = h.state.dbCalls.filter(
      (call) => call.table === "tasks" && call.op === "update",
    );
    expect(directUpdates).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByText("COMPLETE TASK")).toBeNull();
    });
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
  });

  it("reuses one client_mutation_id across a failed submit and retry while the dialog stays open", async () => {
    const task = makeTask({
      completion_outcome: "Successful",
      completion_notes: "Client confirmed the order, delivery scheduled tomorrow.",
    });
    const onOpenChange = vi.fn();

    h.state.rpcQueue = [
      { data: null, error: { code: "08006", message: "network connection failed" } },
      {
        data: {
          ok: true,
          action: "complete",
          task: { ...task, status: "Completed" },
          child_task_id: null,
          child_task_kind: null,
          idempotent_replay: false,
        },
        error: null,
      },
    ];

    render(
      <AppProviders>
        <TaskCompletionDialog
          open
          onOpenChange={onOpenChange}
          task={task as never}
          updateTask={vi.fn(async () => undefined)}
          addTask={vi.fn(async () => undefined)}
        />
      </AppProviders>,
    );

    const closeTaskCheckbox = screen.getByRole("checkbox") as HTMLButtonElement;
    await waitFor(() => {
      expect(closeTaskCheckbox.getAttribute("data-state")).toBe("unchecked");
    });
    fireEvent.click(closeTaskCheckbox);
    await waitFor(() => {
      expect(closeTaskCheckbox.getAttribute("data-state")).toBe("checked");
    });

    const submitButton = screen.getByRole("button", { name: "Close Task" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(h.state.rpcCalls.filter((call) => call.name === "execute_task_lifecycle_action")).toHaveLength(1);
    });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText("COMPLETE TASK")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close Task" }));

    await waitFor(() => {
      expect(h.state.rpcCalls.filter((call) => call.name === "execute_task_lifecycle_action")).toHaveLength(2);
    });
    const lifecycleCalls = h.state.rpcCalls.filter(
      (call) => call.name === "execute_task_lifecycle_action",
    );
    const firstId = lifecycleCalls[0].args.p_client_mutation_id;
    const secondId = lifecycleCalls[1].args.p_client_mutation_id;
    expect(typeof firstId).toBe("string");
    expect(firstId.length).toBeGreaterThan(0);
    expect(secondId).toBe(firstId);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("M11: deleteCustomer unlinks and restores converted won leads instead of stranding them", async () => {
    h.state.customersRows = [makeCustomer()];

    function CustomersHarness() {
      const { customers, deleteCustomer } = useCustomers();
      return (
        <div>
          <button type="button" onClick={() => void deleteCustomer("cust-1")}>
            Delete customer
          </button>
          <span data-testid="customer-count">{customers.length}</span>
        </div>
      );
    }

    const user = userEvent.setup();
    render(
      <AppProviders>
        <CustomersHarness />
      </AppProviders>,
    );

    await waitFor(() => expect(screen.getByTestId("customer-count").textContent).toBe("1"));
    await user.click(screen.getByRole("button", { name: "Delete customer" }));

    await waitFor(() => expect(screen.getByTestId("customer-count").textContent).toBe("0"));

    const leadUpdates = h.state.dbCalls.filter(
      (call) => call.table === "leads" && call.op === "update",
    );
    expect(leadUpdates).toHaveLength(3);

    const wonReset = leadUpdates[0];
    expect(wonReset.payload).toEqual({
      converted_to_customer_id: null,
      is_converted: false,
      converted_at: null,
      status: "in-progress",
    });
    expect(wonReset.filters).toEqual(
      expect.arrayContaining([
        ["eq", "converted_to_customer_id", "cust-1"],
        ["eq", "status", "won"],
        ["is", "deleted_at", null],
        ["neq", "status", "deleted"],
      ]),
    );

    const linkedReset = leadUpdates[1];
    expect(linkedReset.payload).toEqual({
      converted_to_customer_id: null,
      is_converted: false,
      converted_at: null,
    });
    expect(linkedReset.filters).toEqual(
      expect.arrayContaining([
        ["eq", "converted_to_customer_id", "cust-1"],
        ["neq", "status", "won"],
        ["is", "deleted_at", null],
        ["neq", "status", "deleted"],
      ]),
    );

    const remainingUnlink = leadUpdates[2];
    expect(remainingUnlink.payload).toEqual({ converted_to_customer_id: null });
    expect(remainingUnlink.filters).toEqual([
      ["eq", "converted_to_customer_id", "cust-1"],
    ]);

    const customerDeleteIndex = h.state.dbCalls.findIndex(
      (call) => call.table === "customers" && call.op === "delete",
    );
    expect(customerDeleteIndex).toBeGreaterThan(
      h.state.dbCalls.indexOf(remainingUnlink),
    );
  });
});
