// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { LeadDetailView } from "@/components/leads/LeadDetailView";
import { CustomerDetailView } from "@/components/customers/CustomerDetailView";
import { ProfessionalDetailView } from "@/components/professionals/ProfessionalDetailView";
import { TaskDetailView } from "@/components/tasks/TaskDetailView";

const fixtures = vi.hoisted(() => ({
  lead: {
    id: "lead-1",
    name: "Asha Mehta",
    phone: "9876543210",
    alternate_phone: null,
    email: "asha@example.com",
    designation: "owner",
    firm_name: "Asha Interiors",
    site_location: "Pune",
    site_plus_code: null,
    construction_stage: "plastering",
    estimated_quantity: null,
    material_interests: [],
    source: "walk_in",
    assigned_to: "Owner One",
    priority: 3,
    notes: null,
    next_follow_up: null,
    status: "new",
    is_converted: false,
    converted_to_customer_id: null,
    created_by: "Owner One",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    additional_contacts: [],
    referred_by: null,
    address: "Pune",
  },
  customer: {
    id: "customer-1",
    name: "Marble House",
    phone: "9876543210",
    alternate_phone: null,
    email: null,
    address: "Pune",
    site_plus_code: null,
    status: "active",
    assigned_to: "Owner One",
    created_by: "Owner One",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    notes: null,
    referred_by: null,
  },
  professional: {
    id: "professional-1",
    name: "Ravi Stoneworks",
    phone: "9876543210",
    alternate_phone: null,
    email: null,
    firm_name: "Ravi Stones",
    professional_type: "contractor",
    status: "active",
    city: "pune",
    priority: 3,
    verified: true,
    site_plus_code: null,
    address: "Pune",
    assigned_to: "Owner One",
    created_by: "Owner One",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    additional_phones: [],
  },
  task: {
    id: "task-1",
    title: "Follow up on quote",
    status: "Pending",
    priority: 3,
    task_type: "follow_up",
    due_date: "2026-01-05",
    description: null,
    assigned_to: "Owner One",
    created_by: "Owner One",
    lead_id: null,
    related_entity_type: null,
    related_entity_id: null,
    parent_task_id: null,
    is_recurring: false,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
}));

const helpers = vi.hoisted(() => ({
  noopAsync: () => vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/hooks/useLeads", () => ({
  useLeads: () => ({
    leads: [fixtures.lead],
    addLead: vi.fn(),
    updateLead: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
  }),
}));

vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: () => ({
    customers: [fixtures.customer],
    addCustomer: vi.fn(),
    updateCustomer: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
  }),
}));

vi.mock("@/hooks/useProfessionals", () => ({
  useProfessionals: () => ({
    professionals: [fixtures.professional],
    loading: false,
    addProfessional: vi.fn(),
    updateProfessional: helpers.noopAsync(),
    deleteProfessional: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
  }),
}));

vi.mock("@/hooks/useTasks", () => ({
  useTasks: () => ({
    tasks: [fixtures.task],
    loading: false,
    updateTask: helpers.noopAsync(),
    addTask: helpers.noopAsync(),
    deleteTask: helpers.noopAsync(),
    snoozeTask: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
    runTaskLifecycleAction: helpers.noopAsync(),
    createNextRecurringInstance: helpers.noopAsync(),
    previewNextRecurringDueDate: vi.fn(),
  }),
}));

vi.mock("@/hooks/useSubtasks", () => ({
  useSubtasks: () => ({
    subtasks: [],
    loading: false,
    addSubtask: helpers.noopAsync(),
    toggleSubtask: helpers.noopAsync(),
    deleteSubtask: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
  }),
}));

vi.mock("@/hooks/useActivityLog", () => ({
  useActivityLog: () => ({
    activities: [],
    loading: false,
    hasMore: false,
    loadMore: vi.fn(),
    deleteActivity: helpers.noopAsync(),
    updateActivity: helpers.noopAsync(),
    refetch: helpers.noopAsync(),
  }),
  useLogActivity: () => ({ logActivity: helpers.noopAsync() }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    canEdit: () => true,
    canDelete: () => true,
  }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () => ({
    user: { id: "user-1" },
    profile: { full_name: "Owner One", email: "owner@example.com" },
    isAdmin: () => true,
    role: "admin",
  }),
}));

vi.mock("@/hooks/useControlPanelSettings", () => ({
  useControlPanelSettings: () => ({
    getOptionLabel: (
      _entity: string,
      _field: string,
      value: string | null | undefined,
    ) => String(value ?? ""),
    getFieldOptions: () => [],
    loading: false,
  }),
}));

vi.mock("@/hooks/useActiveStaff", () => ({
  useActiveStaff: () => ({ staffMembers: [], loading: false }),
}));

vi.mock("@/hooks/useReminders", () => ({
  useReminders: () => ({
    reminders: [],
    loading: false,
    addReminder: helpers.noopAsync(),
    dismissReminder: helpers.noopAsync(),
    snoozeReminder: helpers.noopAsync(),
    deleteReminder: helpers.noopAsync(),
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("@/hooks/useWhatsAppSettings", () => ({
  useWhatsAppSettings: () => ({ settings: null, loading: false }),
}));

vi.mock("@/hooks/useWhatsAppSession", () => ({
  useWhatsAppSession: () => ({ session: null, loading: false }),
}));

vi.mock("@/hooks/useQuotations", () => ({
  useQuotations: () => ({ quotations: [], loading: false, refetch: helpers.noopAsync() }),
}));

vi.mock("@/hooks/useTaskActivityLog", () => ({
  useTaskActivityLog: () => ({ entries: [], loading: false, refetch: helpers.noopAsync() }),
}));

vi.mock("@/contexts/TaskDetailModalContext", () => ({
  useTaskDetailModal: () => ({ openTask: vi.fn() }),
}));

vi.mock("@/contexts/ZLayerContext", () => ({
  useZLayer: () => ({ zIndex: 80 }),
}));

vi.mock("@/contexts/DesktopWindowContext", () => ({
  useDesktopWindow: () => ({
    windows: [],
    viewport: { width: 1280, height: 800 },
    hasOpenFloatingWindows: false,
    windowOpenSeq: 0,
    openProfileWindow: () => ({ windows: [], status: "invalid", windowId: null }),
    focusWindow: vi.fn(),
    minimizeWindow: vi.fn(),
    toggleMaximizeWindow: vi.fn(),
    moveWindow: vi.fn(),
    resizeWindow: vi.fn(),
    updateWindowMeta: vi.fn(),
    closeWindow: vi.fn(),
    requestCloseWindow: vi.fn(),
    cancelCloseRequest: vi.fn(),
    closeAllWindows: vi.fn(),
  }),
}));

vi.mock("@/integrations/supabase/client", () => {
  const emptyResult = { data: null, error: null, count: 0 };
  const query: Record<string, unknown> = {};
  const chain = () => query;
  query.select = chain;
  query.eq = chain;
  query.neq = chain;
  query.in = chain;
  query.not = chain;
  query.order = chain;
  query.limit = chain;
  query.range = chain;
  query.update = chain;
  query.insert = chain;
  query.delete = chain;
  query.is = chain;
  query.or = chain;
  query.single = () => Promise.resolve(emptyResult);
  query.maybeSingle = () => Promise.resolve(emptyResult);
  query.then = (resolve: (value: typeof emptyResult) => unknown) =>
    Promise.resolve(emptyResult).then(resolve);

  return {
    supabase: {
      from: () => query,
      rpc: () => Promise.resolve(emptyResult),
      channel: () => ({
        on: () => ({ subscribe: () => ({}) }),
        subscribe: () => ({}),
        unsubscribe: () => Promise.resolve(),
      }),
      removeChannel: () => Promise.resolve(),
    },
  };
});

vi.mock("@/components/leads/detail-tabs/LeadProfileTab", () => ({
  LeadProfileTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadQuotationsTab", () => ({
  LeadQuotationsTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadTasksTab", () => ({
  LeadTasksTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadAttachmentsTab", () => ({
  LeadAttachmentsTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadRemindersTab", () => ({
  LeadRemindersTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadNotesTab", () => ({
  LeadNotesTab: () => null,
}));
vi.mock("@/components/leads/detail-tabs/LeadActivityTab", () => ({
  LeadActivityTab: () => null,
}));
vi.mock("@/components/leads/EditSmartLeadForm", () => ({
  EditSmartLeadForm: () => null,
}));
vi.mock("@/components/kit/KitProfileTab", () => ({
  KitProfileTab: () => null,
}));
vi.mock("@/components/quotations/AddQuotationDialog", () => ({
  AddQuotationDialog: () => null,
}));
vi.mock("@/components/leads/detail-tabs/AddReminderDialog", () => ({
  AddReminderDialog: () => null,
}));
vi.mock("@/components/tasks/AddTaskDialog", () => ({
  AddTaskDialog: () => null,
}));
vi.mock("@/components/leads/MarkAsLostDialog", () => ({
  MarkAsLostDialog: () => null,
}));
vi.mock("@/components/leads/PendingLostBanner", () => ({
  PendingLostBanner: () => null,
}));
vi.mock("@/components/leads/actions/AddToCustomerDialog", () => ({
  AddToCustomerDialog: () => null,
}));
vi.mock("@/components/whatsapp/SendWhatsAppDialog", () => ({
  SendWhatsAppDialog: () => null,
}));

vi.mock("@/components/customers/detail-tabs/CustomerProfileTab", () => ({
  CustomerProfileTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerQuotationsTab", () => ({
  CustomerQuotationsTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerTasksTab", () => ({
  CustomerTasksTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerAttachmentsTab", () => ({
  CustomerAttachmentsTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerRemindersTab", () => ({
  CustomerRemindersTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerNotesTab", () => ({
  CustomerNotesTab: () => null,
}));
vi.mock("@/components/customers/detail-tabs/CustomerActivityTab", () => ({
  CustomerActivityTab: () => null,
}));
vi.mock("@/components/customers/EditSmartCustomerForm", () => ({
  EditSmartCustomerForm: () => null,
}));

vi.mock("@/components/shared/EntityAttachmentsTab", () => ({
  EntityAttachmentsTab: () => null,
}));
vi.mock("@/components/shared/PhoneLink", () => ({
  PhoneLink: ({ phone }: { phone: string | null }) => <span>{phone}</span>,
}));
vi.mock("@/components/shared/PlusCodeLink", () => ({
  PlusCodeLink: () => null,
}));
vi.mock("@/components/tasks/form/SnoozeMenu", () => ({
  SnoozeMenu: () => null,
}));
vi.mock("@/components/tasks/EditTaskDialog", () => ({
  EditTaskDialog: () => null,
}));
vi.mock("@/components/tasks/TaskCompletionDialog", () => ({
  TaskCompletionDialog: () => null,
}));
vi.mock("@/components/tasks/TaskActivityTimeline", () => ({
  TaskActivityTimeline: () => null,
}));
vi.mock("@/components/tasks/TaskSubtasksCard", () => ({
  TaskSubtasksCard: () => null,
}));
vi.mock("@/components/professionals/AddProfessionalDialog", () => ({
  AddProfessionalDialog: () => null,
}));
vi.mock("@/components/leads/activity/ActivityLogItem", () => ({
  ActivityLogItem: () => null,
}));
vi.mock("@/components/leads/activity/AddManualActivityDialog", () => ({
  AddManualActivityDialog: () => null,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("window-mode detail views render without a Radix Dialog", () => {
  it("renders LeadDetailView with an accessible window-mode heading", () => {
    render(
      <MemoryRouter>
        <LeadDetailView
          lead={fixtures.lead as never}
          open
          onOpenChange={vi.fn()}
          renderMode="window"
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Lead Details: Asha Mehta" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^close/i })).toBeNull();
  });

  it("stays in detail view when archived even with initialMode edit", () => {
    render(
      <MemoryRouter>
        <LeadDetailView
          lead={fixtures.lead as never}
          open
          onOpenChange={vi.fn()}
          renderMode="window"
          initialMode="edit"
          isArchived={true}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Lead Details: Asha Mehta" }),
    ).toBeTruthy();
  });

  it("renders CustomerDetailView with an accessible window-mode heading", () => {
    render(
      <MemoryRouter>
        <CustomerDetailView
          customer={fixtures.customer as never}
          open
          onOpenChange={vi.fn()}
          renderMode="window"
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Customer Details: Marble House" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^close/i }),
    ).toBeNull();
  });

  it("renders ProfessionalDetailView and switches tabs in window mode", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <ProfessionalDetailView
          professional={fixtures.professional as never}
          open
          onOpenChange={vi.fn()}
          renderMode="window"
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", {
        name: "Professional Details: Ravi Stoneworks",
      }),
    ).toBeTruthy();

    expect(
      screen.queryByRole("button", { name: /^close/i }),
    ).toBeNull();

    await user.click(screen.getByRole("tab", { name: /Tasks/ }));
    expect(screen.getByRole("tab", { name: /Tasks/ })).toBeTruthy();
  });

  it("renders TaskDetailView with an accessible window-mode heading", () => {
    render(
      <MemoryRouter>
        <TaskDetailView
          taskId={fixtures.task.id}
          open
          onOpenChange={vi.fn()}
          renderMode="window"
        />
      </MemoryRouter>,
    );

    const headings = screen.getAllByRole("heading", {
      name: "Follow up on quote",
    });
    expect(headings.length).toBeGreaterThanOrEqual(1);
    expect(
      screen.queryByRole("button", { name: /^close/i }),
    ).toBeNull();
  });
});
