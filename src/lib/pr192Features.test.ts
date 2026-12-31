import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  findCallerOpenTasksForEntity,
  resolveInitialCallOutcomeTaskId,
} from "./followUpGuards";
import { canManageLostLeadArchive } from "./lostLeadDeepLink";
import {
  isUrgentNotification,
  resolveDesktopNotificationAction,
} from "./notificationRouting";
import { resolveAlertTargetRoute } from "@/mobile/lib/mobileNotifications";
import { canActorGrantShareAccess } from "./crmShare";
import { DEFAULT_WINDOW_WIDTH } from "./desktopWindows";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const readSource = (relative: string) => readFileSync(resolve(ROOT, relative), "utf8");

const DAY = "2026-12-31";

describe("CallOutcomeSheet task context helpers", () => {
  const tasks = [
    { id: "mine-open", title: "Call Aarav", assigned_to: "Riya Shah", due_date: DAY, status: "Pending", related_entity_type: "lead", related_entity_id: "lead-1" },
    { id: "mine-email", title: "Email quote", assigned_to: "riya@example.com", due_date: DAY, status: "Pending", lead_id: "lead-1" },
    { id: "colleague", title: "Colleague task", assigned_to: "Amit Patil", due_date: DAY, status: "Pending", lead_id: "lead-1" },
    { id: "done", title: "Completed", assigned_to: "Riya Shah", due_date: DAY, status: "Completed", lead_id: "lead-1" },
    { id: "deleted", title: "Deleted", assigned_to: "Riya Shah", due_date: DAY, status: "Pending", is_deleted: true, lead_id: "lead-1" },
  ];

  it("filters to caller-assigned open tasks only", () => {
    const result = findCallerOpenTasksForEntity(tasks, "lead", "lead-1", {
      userId: "user-1",
      profileId: "profile-1",
      fullName: "Riya Shah",
      email: "riya@example.com",
    });
    expect(result.map((task) => task.id)).toEqual(["mine-open", "mine-email"]);
  });

  it("returns no tasks when caller identity is missing", () => {
    expect(findCallerOpenTasksForEntity(tasks, "lead", "lead-1", null)).toEqual([]);
  });

  it("auto-selects sourceTaskId only when it is one of the caller's open tasks", () => {
    const callerOpenTasks = [{ id: "mine-open" }, { id: "mine-email" }];
    expect(
      resolveInitialCallOutcomeTaskId({ sourceTaskId: "mine-open", callerOpenTasks }),
    ).toBe("mine-open");
    expect(
      resolveInitialCallOutcomeTaskId({ sourceTaskId: "colleague", callerOpenTasks }),
    ).toBeNull();
    expect(
      resolveInitialCallOutcomeTaskId({ callerOpenTasks }),
    ).toBeNull();
    expect(
      resolveInitialCallOutcomeTaskId({ targetTaskId: "explicit", sourceTaskId: "mine-open", callerOpenTasks }),
    ).toBe("explicit");
  });

  it("wires sourceTaskId through the mobile flow and effectiveTaskId into the sheet", () => {
    const daily = readSource("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("sourceTaskId: task.id");
    expect(daily).toContain("findCallerOpenTasksForEntity");
    expect(daily).toContain("resolveInitialCallOutcomeTaskId");
    expect(daily).toContain("const effectiveTaskId = target?.taskId ?? resolvedSelectedOpenTaskId;");
    expect(daily).toContain('Which task is this call for?');
    expect(daily).toContain("Log call only");
    expect(daily).toContain("Update open task:");
    expect(daily).toContain("min-h-[44px]");

    const people = readSource("src/mobile/screens/PeopleScreens.tsx");
    expect(people).toContain("sourceTaskId");
    expect(people).not.toContain("sourceTaskId: entityType === 'lead' ? sourceTaskId : null");
    expect(people).toContain("entityName,\n                    phone: entityPhone,\n                    sourceTaskId,");
    expect(people).toContain("target={{ entityType, entityId, entityName: contact.name, sourceTaskId }}");
    expect(people).toContain("target={{ entityType: 'customer', entityId: customer.id, entityName: customer.full_name, sourceTaskId }}");
    expect(people).toContain("target={{ entityType: 'customer', entityId: customer.id, entityName: customer.full_name, sourceTaskId }}");
    expect(people).toContain("target={{ entityType: 'professional', entityId: professional.id, entityName: professional.full_name, sourceTaskId }}");

    const types = readSource("src/mobile/types/crmTypes.ts");
    expect(types).toContain("sourceTaskId?: string | null;");
    expect(types).toContain("| 'lost'");

    const routing = readSource("src/mobile/routing/workspacePreference.ts");
    expect(routing).toContain("sourceTaskId=");
  });
});

describe("Lost leads archive access", () => {
  it("allows admin/manager only for archive management", () => {
    expect(canManageLostLeadArchive("admin", true)).toBe(true);
    expect(canManageLostLeadArchive("super_admin", false)).toBe(true);
    expect(canManageLostLeadArchive("manager", false)).toBe(true);
    expect(canManageLostLeadArchive("sales_user", false)).toBe(false);
    expect(canManageLostLeadArchive("field_agent", false)).toBe(false);
    expect(canManageLostLeadArchive(null, false)).toBe(false);
  });

  it("unlocks the Archive tab for working staff roles behind roleResolved and excludes sales_viewer", () => {
    const leads = readSource("src/pages/Leads.tsx");
    const archiveGate = 'const canSeeArchive = roleResolved && (isAdmin() || role === "manager" || role === "sales_user" || role === "field_agent");';
    expect(leads).toContain(archiveGate);
    expect(archiveGate).not.toContain("sales_viewer");
    expect(leads).toContain("if (!roleResolved) return;");

    const archive = readSource("src/components/leads/LeadArchive.tsx");
    expect(archive).toContain("canManageArchive = canManageLostLeadArchive(role, isAdmin())");
    expect(archive).toContain("canManageArchive && (");
    expect(archive).toContain("openProfileWindowOrFallback");
    expect(archive).not.toContain("is_deleted");
    expect(archive).toContain("fetchAllPages");
  });

  it("adds the mobile Lost pill with paginated, ordered on-demand loading and error recovery", () => {
    const people = readSource("src/mobile/screens/PeopleScreens.tsx");
    expect(people).toContain("if (filter !== 'lost') return undefined;");
    expect(people).toContain(".eq('status', 'lost')");
    expect(people).toContain(".is('deleted_at', null)");
    expect(people).toContain("fetchAllPages");
    expect(people).toContain(".order('updated_at', { ascending: false })");
    expect(people).toContain(".order('id', { ascending: true })");
    expect(people).toContain("lostReloadSeq");
    expect(people).toContain("setLostError('Could not load lost leads. Please try again.')");
    expect(people).toContain("count: lostLoaded ? lostLeads.length : undefined");
    expect(people).toContain("typeof pill.count === 'number'");
    expect(people).toContain("role=\"alert\"");
    expect(people).toContain("setLostReloadSeq((value) => value + 1);");
    expect(people).toContain("Retry");
    expect(people).toContain("min-h-[44px] rounded-[10px] bg-primary px-4");
  });
});

describe("Notification routing", () => {
  it("routes coalesced bulk-share alerts to the conversation thread", () => {
    expect(
      resolveDesktopNotificationAction({ entity_type: "conversation", entity_id: "conv-9" }),
    ).toEqual({ kind: "route", url: "/messages?conversation=conv-9" });
    expect(resolveAlertTargetRoute({ entity_type: "conversation", entity_id: "conv-9" })).toEqual({
      name: "messages",
      threadId: "conv-9",
    });
  });

  it("routes single lead/task alerts to floating profile windows", () => {
    expect(
      resolveDesktopNotificationAction({ entity_type: "lead", entity_id: "lead-1", title: "New lead" }),
    ).toEqual({ kind: "profile_window", entityType: "lead", entityId: "lead-1" });
    expect(
      resolveDesktopNotificationAction({ entity_type: "task", entity_id: "task-1", title: "Task" }),
    ).toEqual({ kind: "profile_window", entityType: "task", entityId: "task-1" });
  });

  it("keeps pending_lost alerts on the approval list", () => {
    expect(
      resolveDesktopNotificationAction({
        entity_type: "lead",
        entity_id: "lead-2",
        title: "Lead pending lost approval",
      }),
    ).toEqual({ kind: "route", url: "/leads?status=pending_lost" });
  });

  it("does not let share notes hijack share and collaborator alerts", () => {
    expect(
      resolveDesktopNotificationAction({
        entity_type: "lead",
        entity_id: "lead-5",
        title: "Special Attention: Lead shared with you",
        message: "Note: follow up on pending lost docs",
      }),
    ).toEqual({ kind: "profile_window", entityType: "lead", entityId: "lead-5" });
    expect(
      resolveDesktopNotificationAction({
        entity_type: "lead",
        entity_id: "lead-6",
        title: "Collaborator activity on your lead",
        message: "pending lost approval is not relevant",
      }),
    ).toEqual({ kind: "profile_window", entityType: "lead", entityId: "lead-6" });
  });

  it("detects urgent notifications for Special Attention badges", () => {
    expect(isUrgentNotification({ priority: "urgent" })).toBe(true);
    expect(isUrgentNotification({ priority: "high" })).toBe(false);
    expect(isUrgentNotification(null)).toBe(false);
  });

  it("wires the dropdown, Messages page and mobile shell", () => {
    const dropdown = readSource("src/components/shared/NotificationDropdown.tsx");
    expect(dropdown).toContain("resolveDesktopNotificationAction");
    expect(dropdown).toContain("openProfileWindowOrFallback");
    expect(dropdown).toContain("Special Attention");
    expect(dropdown).toContain("if (action.entityType === 'task') {\n        openTask(action.entityId);\n        return;\n      }");
    expect(dropdown).toContain("`/leads?view=${encodeURIComponent(action.entityId)}`");
    expect(dropdown).not.toContain("`/tasks?view=${encodeURIComponent(action.entityId)}`");

    const messages = readSource("src/pages/Messages.tsx");
    expect(messages).toContain('searchParams.get("conversation")');
    expect(messages).toContain("setSelectedConversationId(conversationParam)");

    const shell = readSource("src/mobile/shell/MobileShell.tsx");
    expect(shell).toContain("alert.priority === 'urgent'");
    expect(shell).toContain("Special Attention");
    expect(shell).toContain("resolveAlertTargetRoute(alert)");
  });
});

describe("Share UI wiring and clickable cards", () => {
  it("wires ShareCrmDialog into desktop and mobile entry points", () => {
    expect(readSource("src/components/tasks/TaskDetailView.tsx")).toContain("<ShareCrmDialog");
    const leadDetail = readSource("src/components/leads/LeadDetailView.tsx");
    expect(leadDetail.match(/onClick=\{\(\) => setShareOpen\(true\)\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(leadDetail).toContain("<ShareCrmDialog");
    expect(readSource("src/components/leads/EnhancedLeadTable.tsx")).toContain("Share Selected");
    expect(readSource("src/components/leads/EnhancedLeadTable.tsx")).toContain("<ShareCrmDialog");
    expect(readSource("src/components/tasks/EnhancedTaskTable.tsx")).toContain("<ShareCrmDialog");
    expect(readSource("src/mobile/screens/DailyWorkScreens.tsx")).toContain('aria-label="Share task"');
    expect(readSource("src/mobile/screens/PeopleScreens.tsx")).toContain("Share Lead");
  });

  it("hydrates message metadata and renders clickable share cards on desktop and mobile", () => {
    const chat = readSource("src/hooks/useChat.ts");
    expect(chat).toContain("metadata?: unknown;");
    expect(chat).toContain("metadata: rawMetadata ?? null");
    expect(chat).toContain('.select("*")');

    const card = readSource("src/components/shared/CrmShareMessageCard.tsx");
    expect(card).toContain("min-h-[44px]");
    expect(card).toContain("Special Attention");
    expect(card).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const desktopChat = readSource("src/components/messages/ChatArea.tsx");
    expect(desktopChat).toContain("CrmShareMessageCard");
    expect(desktopChat).toContain("openProfileWindowOrFallback");

    const mobileMessages = readSource("src/mobile/screens/CommsAndMoreScreens.tsx");
    expect(mobileMessages).toContain("CrmShareMessageCard");
    expect(mobileMessages).toContain("name: 'work', taskId: item.entityId");
    expect(mobileMessages).toContain("name: 'entity_profile'");

    const mobileApp = readSource("src/mobile/MobileApp.tsx");
    expect(mobileApp).toContain("onNavigate={onNavigate}");
  });

  it("shows collaborator expiry chips and filters expired collaborators", () => {
    const hook = readSource("src/hooks/useLeadCollaboration.ts");
    expect(hook).toContain("expires_at");
    expect(hook).toContain("isCollaboratorExpired");
    const section = readSource("src/components/leads/LeadCollaboratorsSection.tsx");
    expect(section).toContain("formatCollaboratorExpiryIst");
    expect(section).toContain("isCollaboratorExpired");
  });
});

describe("Floating window fixes and z-index ladder contract", () => {
  it("uses a 1060px default window width", () => {
    expect(DEFAULT_WINDOW_WIDTH).toBe(1060);
  });

  it("routes task links through floating windows from tasks and detail tabs", () => {
    const taskView = readSource("src/components/tasks/TaskDetailView.tsx");
    expect(taskView.match(/openProfileWindowOrFallback\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(taskView).toContain('entityType: "lead"');
    expect(taskView).toContain('entityType: "customer"');
    expect(taskView).toContain('entityType: "professional"');

    for (const file of [
      "src/components/leads/detail-tabs/LeadTasksTab.tsx",
      "src/components/customers/detail-tabs/CustomerTasksTab.tsx",
      "src/components/professionals/ProfessionalDetailView.tsx",
    ]) {
      const source = readSource(file);
      expect(source, file).toContain("openProfileWindowOrFallback");
      expect(source, file).toContain("entityType: 'task'");
      expect(source, file).toContain("isTaskSoftDeleted");
    }
  });

  it("preserves the strict z-index ladder", () => {
    const windows = readSource("src/lib/desktopWindows.ts");
    expect(windows).toContain("DESKTOP_WINDOW_Z_BASE = 60");
    expect(windows).toContain("DESKTOP_WINDOW_Z_CEILING = 74");
    expect(windows).toContain("DESKTOP_TASKBAR_Z_INDEX = 75");
    expect(windows).toContain("DESKTOP_PORTAL_Z_INDEX = 220");

    const smartLead = readSource("src/components/leads/SmartLeadForm.tsx");
    expect(smartLead).toContain("z-[85]");
    expect(smartLead).toContain("modal={!yieldToFloatingWindows}");
    expect(smartLead).toContain("openedAtSeq");
    expect(smartLead).toContain("setOpenedAtSeq");
    expect(smartLead).toContain("windowOpenSeq");
    expect(smartLead).toContain("hasOpenFloatingWindows");
    expect(smartLead).toContain("yieldToFloatingWindows");
    expect(smartLead).toContain("border-t-2 border-t-accent");
    expect(smartLead).toContain("NEW LEAD");
    expect(smartLead).toContain("min-w-[28px] min-h-[28px]");
    expect(smartLead).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    expect(readSource("src/components/leads/DuplicateLeadModal.tsx")).toContain(
      'z-[110]\" overlayClassName=\"z-[110]\"',
    );
    expect(readSource("src/components/leads/DuplicateLeadActionDialog.tsx")).toContain(
      'z-[110]\" overlayClassName=\"z-[110]\"',
    );

    const completion = readSource("src/components/tasks/TaskCompletionDialog.tsx");
    expect(completion).not.toContain("z-[100]");
    expect(completion).toContain('overlayClassName="z-[110]"');
    expect(completion).toContain("rounded-[10px]");
    expect(completion).toContain("border-t-2 border-t-accent");
    expect(completion).toContain("COMPLETE TASK");
    expect(completion).toContain("min-w-[28px] min-h-[28px]");
    expect(completion).toContain("pointer-events-none");
    expect(completion).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const share = readSource("src/components/shared/ShareCrmDialog.tsx");
    expect(share).toContain("z-[115]");
    expect(share).toContain('overlayClassName="z-[115]"');
    expect(share).toContain("rounded-[10px]");
    expect(share).toContain("border-t-2 border-t-accent");
    expect(share).toContain("SHARE LEAD");
    expect(share).toContain("SHARE TASK");
    expect(share).toContain("BULK SHARE");
    expect(share).toContain("min-w-[44px] min-h-[44px] sm:min-w-[28px] sm:min-h-[28px]");
    expect(share).toContain("min-h-[44px] sm:h-[40px]");
    expect(share).toContain("bg-accent/20 text-accent");
    expect(share).toContain("Could not complete share. Please try again.");
    expect(share).not.toContain('variant: result.success === false ? "destructive" : undefined,');
    expect(share).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    expect(readSource("src/components/leads/MarkAsLostDialog.tsx")).toContain(
      'overlayClassName="z-[120]"',
    );
    expect(readSource("src/components/leads/activity/AddManualActivityDialog.tsx")).toContain(
      'overlayClassName="z-[120]"',
    );
    expect(readSource("src/components/tasks/TaskDetailView.tsx")).toContain(
      'overlayClassName="z-[130]"',
    );
  });
});

describe("PR 192 audit polish regressions", () => {
  const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-primary";
  const countOccurrences = (source: string, needle: string) => source.split(needle).length - 1;

  it("uses effectiveTaskId for CallOutcomeSheet follow-up and handoff gating", () => {
    const daily = readSource("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("const shouldCreateFollowUp = canEditTasks && (effectiveTaskId");
    expect(daily).toContain("effectiveTaskId && canEditTasks && taskAction === 'complete' &&");
    expect(daily).not.toContain("const shouldCreateFollowUp = canEditTasks && (target.taskId");
    expect(daily).not.toContain("target.taskId && canEditTasks && taskAction === 'complete'");
  });

  it("keys the CallOutcomeSheet session by sourceTaskId and resolves the initial task directly", () => {
    const daily = readSource("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("`${mode}:${target.taskId ?? 'no-task'}:${target.sourceTaskId ?? ''}:${target.entityType}:${target.entityId}`");
    expect(daily).toContain("sourceTaskId: initTarget.sourceTaskId");
    expect(daily).toContain("tasksRef.current.find((item) => item.id === initialResolvedTaskId)");
  });

  it("resets and re-derives selector state when the open task changes", () => {
    const daily = readSource("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("onChange={(event) => handleOpenTaskSelectChange(event.target.value)}");
    expect(daily).toContain("setSelectedOpenTaskId(nextTaskId);");
    expect(daily).toContain("setSaveError(null);");
    expect(daily).toContain("setTaskAction(nextTaskId && canEditTasks ? 'reschedule' : 'keep_open');");
    expect(daily).toContain("setNextStep(requiresLeadNextStep ? 'create' : 'none');");
    expect(daily).toContain("setRescheduleReason('');");
    expect(daily).toContain("setReminderAlarm(chosenTask.reminder ?? defaultRemindersEnabled);");
  });

  it("gates desktop lost-lead mutations behind canManageLostLeadArchive", () => {
    const leadDetail = readSource("src/components/leads/LeadDetailView.tsx");
    expect(leadDetail).toContain('const isLostLead = Boolean(isArchived || String(currentLead?.status ?? "").trim().toLowerCase() === "lost");');
    expect(leadDetail).toContain("const canManageArchivedLead = canManageLostLeadArchive(role, isAdmin());");
    expect(leadDetail).toContain("const canMutateLostLead = !isLostLead || canManageArchivedLead;");
    expect(countOccurrences(leadDetail, "canManageLeadFields && !isArchived && canMutateLostLead")).toBeGreaterThanOrEqual(4);
    expect(countOccurrences(leadDetail, "{canMutateLostLead && (conversionAction === 'converted' ? (")).toBe(2);
    expect(countOccurrences(leadDetail, "{canMutateLostLead && (\n")).toBe(2);
    expect(countOccurrences(leadDetail, "canManageLeadFields && canMutateLostLead && !['won', 'lost', 'deleted', 'pending_lost']")).toBe(2);
    expect(countOccurrences(leadDetail, "onDelete && isAdmin() && canMutateLostLead && !['deleted']")).toBe(2);
    expect(leadDetail).toContain("<Share2 className=\"h-4 w-4 mr-1\" />");
  });

  it("gates mobile lost-lead edit and lifecycle controls while keeping read actions", () => {
    const people = readSource("src/mobile/screens/PeopleScreens.tsx");
    expect(people).toContain("const isLostLead = Boolean(lead && String(lead.status ?? '').trim().toLowerCase() === 'lost');");
    expect(people).toContain("const canManageArchivedLead = canManageLostLeadArchive(role, checkIsAdmin());");
    expect(people).toContain("disabled={entityType === 'lead' && (!canManageLeadFields || (isLostLead && !canManageArchivedLead))}");
    expect(people).toContain("{lead && canManageLeadFields && (!isLostLead || canManageArchivedLead) && (conversionAction !== 'hidden' || canMarkLost) ? (");
    expect(people).toContain("if (isLostLead && !canManageArchivedLead) return;");
    expect(people).toContain("Share Lead");
    expect(people).toContain("Log Visit");
    expect(people).toContain("onOpenCallOutcome");
  });

  it("computes task share grants per selected row and fails closed on mixed selections", () => {
    const table = readSource("src/components/tasks/EnhancedTaskTable.tsx");
    expect(table).toContain('import { isEntityTypeMatch } from "@/lib/entityType";');
    expect(table).toContain("const canGrant = selectedTaskRows.length > 0 && selectedTaskRows.every((task) => {");
    expect(table).toContain('isEntityTypeMatch(task.related_entity_type, "lead")');
    expect(table).toContain("leads.find((item) => item.id === linkedLeadId)?.assigned_to ??");
    expect(table).toContain("isLeadLinkedTask: Boolean(linkedLeadId),");
    expect(table).not.toContain("allLeadLinked");

    const detail = readSource("src/components/tasks/TaskDetailView.tsx");
    expect(detail).toContain("(task as { lead?: { assigned_to?: string | null } | null }).lead?.assigned_to;");
    expect(readSource("src/mobile/screens/DailyWorkScreens.tsx")).toContain(
      "(liveTask as { lead?: { assigned_to?: string | null } | null }).lead?.assigned_to;",
    );

    const baseActor = { role: "sales_user", isActive: true, isTaskAssignee: false, isTaskCreator: false };
    const nonOwnedLeadTaskGrant = canActorGrantShareAccess({
      actor: { ...baseActor, isLeadOwner: false },
      entityType: "task",
      isLeadLinkedTask: true,
    });
    const assignedNonLeadTaskGrant = canActorGrantShareAccess({
      actor: { ...baseActor, isTaskAssignee: true },
      entityType: "task",
      isLeadLinkedTask: false,
    });
    expect(nonOwnedLeadTaskGrant).toBe(false);
    expect(assignedNonLeadTaskGrant).toBe(true);
    expect(nonOwnedLeadTaskGrant && assignedNonLeadTaskGrant).toBe(false);
  });

  it("adds WCAG focus rings to all four custom close buttons", () => {
    const smartLead = readSource("src/components/leads/SmartLeadForm.tsx");
    const completion = readSource("src/components/tasks/TaskCompletionDialog.tsx");
    const share = readSource("src/components/shared/ShareCrmDialog.tsx");
    expect(countOccurrences(smartLead, focusRing)).toBeGreaterThanOrEqual(1);
    expect(countOccurrences(completion, focusRing)).toBeGreaterThanOrEqual(2);
    expect(countOccurrences(share, focusRing)).toBeGreaterThanOrEqual(1);
    expect(share).toContain("min-w-[44px] min-h-[44px] sm:min-w-[28px] sm:min-h-[28px]");
    expect(share).toContain("focus-visible:ring-offset-primary");
  });
});
