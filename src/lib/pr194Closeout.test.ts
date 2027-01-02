import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import {
  OUTBOX_TERMINAL_SQL_CODES,
  parkTerminalOutboxFailure,
  readOutboxSqlStateCode,
} from "@/mobile/outbox/weakSignalOutbox";
import { resolveCanonicalStaffName } from "../../supabase/functions/_shared/staffSecurity";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}

function makeMutation(overrides: Record<string, unknown> = {}) {
  return {
    id: "mutation-1",
    client_mutation_id: "client-1",
    kind: "task_action",
    label: "Save task outcome",
    payload: {},
    status: "pending",
    attempts: 0,
    created_at: 1,
    nextAttemptAt: null,
    ...overrides,
  } as any;
}

describe("PR 194 Track 1 — floating windows and privacy", () => {
  it("raises base dialog, alert-dialog and sheet primitives to z-[80]", () => {
    for (const file of [
      "src/components/ui/dialog.tsx",
      "src/components/ui/alert-dialog.tsx",
      "src/components/ui/sheet.tsx",
    ]) {
      const source = readSource(file);
      expect(source, file).toContain("z-[80]");
      expect(source, file).not.toMatch(/\bz-50\b/);
    }

    const dialog = readSource("src/components/ui/dialog.tsx");
    expect(dialog).toContain(
      '"fixed inset-0 z-[80] bg-black/80  data-[state=open]:animate-in',
    );
    expect(dialog).toContain(
      'className={cn("fixed inset-0 z-[80] bg-transparent", overlayClassName)}',
    );
    expect(dialog).toContain('"fixed left-[50%] top-[50%] z-[80] grid');

    const alertDialog = readSource("src/components/ui/alert-dialog.tsx");
    expect(alertDialog).toContain(
      '"fixed inset-0 z-[80] bg-black/80  data-[state=open]:animate-in',
    );
    expect(alertDialog).toContain(
      '"fixed left-[50%] top-[50%] z-[80] grid',
    );

    const sheet = readSource("src/components/ui/sheet.tsx");
    expect(sheet).toContain(
      '"fixed inset-0 z-[80] bg-black/80  data-[state=open]:animate-in',
    );
    expect(sheet).toContain('"fixed z-[80] gap-4 bg-background');
  });

  it("keeps SmartLeadForm yield branch explicitly behind floating windows and default above dialogs", () => {
    const source = readSource("src/components/leads/SmartLeadForm.tsx");

    expect(source).toContain('yieldToFloatingWindows ? " z-50" : " z-[85]"');
    expect(source).toContain(
      'overlayClassName={yieldToFloatingWindows ? "z-50" : "z-[85]"}',
    );
    expect(source).toContain("modal={!yieldToFloatingWindows}");
    expect(source).toContain("openedAtSeq");
    expect(source).toContain("setOpenedAtSeq");

    // cn() (tailwind-merge) lets an explicit z-50 override the base z-[80].
    const yielded = cn("fixed z-[80] grid", "z-50");
    expect(yielded).toContain("z-50");
    expect(yielded).not.toContain("z-[80]");

    const raised = cn("fixed z-[80] grid", "z-[85]");
    expect(raised).toContain("z-[85]");
    expect(raised).not.toContain("z-[80]");
  });

  it("preserves the strict stacking ladder across every layer", () => {
    const ladder = [50, 60, 74, 75, 80, 85, 110, 115, 120, 130, 199, 200, 220];
    for (let index = 1; index < ladder.length; index += 1) {
      expect(ladder[index]).toBeGreaterThan(ladder[index - 1]);
    }

    const windows = readSource("src/lib/desktopWindows.ts");
    expect(windows).toContain("DESKTOP_WINDOW_Z_BASE = 60");
    expect(windows).toContain("DESKTOP_WINDOW_Z_CEILING = 74");
    expect(windows).toContain("DESKTOP_TASKBAR_Z_INDEX = 75");
    expect(windows).toContain("DESKTOP_PORTAL_Z_INDEX = 220");

    expect(readSource("src/components/desktop-windows/DesktopWindowTaskbar.tsx")).toContain(
      "z-[75]",
    );
    expect(readSource("src/components/leads/DuplicateLeadModal.tsx")).toContain(
      'z-[110]',
    );
    expect(
      readSource("src/components/leads/DuplicateLeadActionDialog.tsx"),
    ).toContain('z-[110]');
    expect(readSource("src/components/tasks/TaskCompletionDialog.tsx")).toContain(
      'overlayClassName="z-[110]"',
    );
    expect(readSource("src/components/shared/ShareCrmDialog.tsx")).toContain(
      "z-[115]",
    );
    expect(readSource("src/components/leads/MarkAsLostDialog.tsx")).toContain(
      'overlayClassName="z-[120]"',
    );
    expect(
      readSource("src/components/leads/activity/AddManualActivityDialog.tsx"),
    ).toContain('overlayClassName="z-[120]"');
    expect(readSource("src/components/tasks/TaskDetailView.tsx")).toContain(
      'overlayClassName="z-[130]"',
    );
    expect(readSource("src/mobile/screens/DailyWorkScreens.tsx")).toContain(
      'overlayClassName="z-[199]"',
    );
    for (const portal of [
      "src/components/ui/select.tsx",
      "src/components/ui/popover.tsx",
      "src/components/ui/dropdown-menu.tsx",
      "src/components/ui/tooltip.tsx",
    ]) {
      expect(readSource(portal), portal).toContain("z-[220]");
    }
  });

  it("closes floating windows and wipes shared stores when the user signs out", () => {
    const context = readSource("src/contexts/DesktopWindowContext.tsx");
    expect(context).toContain("const { user } = useAuth();");
    expect(context).toContain("useEffect(() => {\n    closeAllWindows();\n  }, [user?.id, closeAllWindows]);");

    const leads = readSource("src/hooks/useLeads.ts");
    expect(leads).toContain("if (!user) {");
    expect(leads).toContain("setLeads([]);");

    const tasks = readSource("src/hooks/useTasks.ts");
    expect(tasks).toContain("if (!user) {");
    expect(tasks).toContain("setTasks([]);");

    const customers = readSource("src/hooks/useCustomers.ts");
    expect(customers).toContain("if (!userId) {");
    expect(customers).toContain("setCustomers([]);");

    const professionals = readSource("src/hooks/useProfessionals.ts");
    expect(professionals).toContain("if (!user) {");
    expect(professionals).toContain("setProfessionals([]);");
  });

  it("wires hasUnsavedChanges through Lead/Customer detail views into the floating window metadata", () => {
    const lead = readSource("src/components/leads/LeadDetailView.tsx");
    expect(lead).toContain("onDirtyChange?: (dirty: boolean) => void;");
    expect(lead).toContain(
      "useEffect(() => {\n    onDirtyChange?.(isEditing);\n    return () => {\n      onDirtyChange?.(false);\n    };\n  }, [isEditing, onDirtyChange]);",
    );

    const customer = readSource("src/components/customers/CustomerDetailView.tsx");
    expect(customer).toContain("onDirtyChange?: (dirty: boolean) => void;");
    expect(customer).toContain("onDirtyChange?.(isEditing);");
    expect(customer).toContain("onDirtyChange?.(false);");

    const body = readSource(
      "src/components/desktop-windows/DesktopProfileWindowBody.tsx",
    );
    expect(body).toContain("useCallback(");
    expect(body).toContain(
      "updateWindowMeta(windowState.id, { hasUnsavedChanges: dirty });",
    );
    expect(body.match(/onDirtyChange=\{handleDirtyChange\}/g)?.length).toBe(2);
  });

  it("keys customer and task form hydration on entity identity, not object reference", () => {
    const customerForm = readSource(
      "src/components/customers/EditSmartCustomerForm.tsx",
    );
    expect(customerForm).toContain("}, [customer?.id]);");
    expect(customerForm).not.toContain("}, [customer, staffMembers]);");
    expect(customerForm).toContain("const assignmentTouchedRef = useRef(false);");
    expect(customerForm).toContain(
      "const { staffMembers, loading: staffLoading } = useActiveStaff();",
    );
    expect(customerForm).toContain("if (staffLoading || assignmentTouchedRef.current) return;");
    expect(customerForm).toContain(
      "}, [customer?.id, customer?.assigned_to, staffMembers, staffLoading]);",
    );

    const editTask = readSource("src/components/tasks/EditTaskDialog.tsx");
    expect(editTask).toContain("}, [open, taskData?.id]);");
    expect(editTask).toContain(
      "}, [open, taskData?.id, staffLoading, staffMembers]);",
    );
    expect(editTask).not.toContain("}, [taskData]);");
    expect(editTask).not.toContain("}, [taskData, staffLoading, staffMembers]);");

    const completion = readSource(
      "src/components/tasks/TaskCompletionDialog.tsx",
    );
    expect(completion).toContain("}, [open, task?.id, defaultRemindersEnabled]);");
    expect(completion).toContain("}, [nextAction, task?.id]);");
    expect(completion).not.toContain("}, [nextAction, task]);");
  });

  it("keeps Escape in external page inputs and Global Search from closing windows", () => {
    const context = readSource("src/contexts/DesktopWindowContext.tsx");
    expect(context).toContain("function isEditableElementOutsideWindow(");
    expect(context).toContain('if (target.closest("[data-window-id]")) return false;');
    expect(context).toContain('tag === "INPUT" ||');
    expect(context).toContain('tag === "TEXTAREA" ||');
    expect(context).toContain('tag === "SELECT" ||');
    expect(context).toContain("target.isContentEditable");
    expect(context).toContain("if (isEditableElementOutsideWindow(event.target)) {");

    const header = readSource("src/components/shared/Header.tsx");
    expect(header).toContain(
      '} else if (e.key === "Escape") {\n      e.preventDefault();\n      setSearchOpen(false);\n    }',
    );
  });

  it("adds keyboard window focus/move and customer phone/Plus Code click isolation", () => {
    const floating = readSource(
      "src/components/desktop-windows/FloatingProfileWindow.tsx",
    );
    expect(floating).toContain("const KEYBOARD_MOVE_STEP = 16;");
    expect(floating).toContain("node.focus({ preventScroll: true });");
    expect(floating).toContain("tabIndex={-1}");
    expect(floating).toContain("tabIndex={0}");
    expect(floating).toContain("handleTitleKeyDown");
    expect(floating).toContain('case "ArrowLeft":');
    expect(floating).toContain('case "ArrowRight":');
    expect(floating).toContain('case "ArrowUp":');
    expect(floating).toContain('case "ArrowDown":');
    expect(floating).toContain("windowState.x + deltaX");
    expect(floating).toContain("windowState.y + deltaY");
    expect(floating).toContain("focus-visible:ring-accent");

    const table = readSource(
      "src/components/customers/EnhancedCustomerTable.tsx",
    );
    const phoneStart = table.lastIndexOf('case "phone":');
    const phoneEnd = table.indexOf('case "email":', phoneStart);
    expect(table.slice(phoneStart, phoneEnd)).toContain(
      "onClick={(e) => e.stopPropagation()}",
    );
    const plusStart = table.lastIndexOf('case "sitePlusCode":');
    const plusEnd = table.indexOf('case "company_name":', plusStart);
    expect(table.slice(plusStart, plusEnd)).toContain(
      "onClick={(e) => e.stopPropagation()}",
    );
  });
});

describe("PR 194 Convert to Customer floating-window regression", () => {
  it("keeps the fallback conversion dialog mounted until success, then closes the floating window", () => {
    const lead = readSource("src/components/leads/LeadDetailView.tsx");

    const fallbackStart = lead.indexOf("if (conversionAction === 'fallback')");
    const fallbackEnd = lead.indexOf("\n    }\n  };", fallbackStart);
    expect(fallbackStart).toBeGreaterThan(-1);
    expect(fallbackEnd).toBeGreaterThan(fallbackStart);
    const fallbackSlice = lead.slice(fallbackStart, fallbackEnd);
    expect(fallbackSlice).not.toMatch(/^\s*onOpenChange\(false\);/m);
    expect(fallbackSlice).toContain("if (renderMode === 'dialog') onOpenChange(false);");
    expect(lead).toContain("if (renderMode === 'dialog') onOpenChange(false);");

    const dialogStart = lead.indexOf("const fallbackConversionDialog");
    const dialogEnd = lead.indexOf("// Reset to profile tab", dialogStart);
    const dialog = lead.slice(dialogStart, dialogEnd);
    expect(dialog).toContain("await refetch();");
    expect(dialog).toContain("await onLeadUpdated?.();");
    expect(dialog).toContain("if (renderMode === 'window')");
    expect(dialog).toContain("onCloseWindow?.();");
    expect(dialog).toContain("onOpenChange(false);");

    const cancelStart = lead.indexOf("const handleFallbackConversionOpenChange");
    const cancelEnd = lead.indexOf("const fallbackConversionDialog", cancelStart);
    expect(lead.slice(cancelStart, cancelEnd)).not.toContain("onCloseWindow");
  });
});

describe("PR 194 Track 2 — task lifecycle guards and M11", () => {
  it("treats Postgres 22023 as a terminal non-retryable outbox SQLSTATE", () => {
    expect(OUTBOX_TERMINAL_SQL_CODES.has("22023")).toBe(true);
    expect(readOutboxSqlStateCode({ code: "22023" })).toBe("22023");
    expect(
      readOutboxSqlStateCode({
        details: "task lifecycle rejected: (22023) invalid parameter value",
      }),
    ).toBe("22023");

    const parked = parkTerminalOutboxFailure(makeMutation(), {
      code: "22023",
      message: "Task is already completed and cannot accept a stale outbox action",
    });
    expect(parked).not.toBeNull();
    expect(parked?.status).toBe("needs_review");
    expect(parked?.conflictReason).toBe("terminal_db");
    expect(parked?.nextAttemptAt).toBeNull();

    const embedded = parkTerminalOutboxFailure(
      makeMutation({ id: "mutation-2" }),
      new Error("RPC failed: (22023) invalid parameter value"),
    );
    expect(embedded?.conflictReason).toBe("terminal_db");
  });

  it("closes remaining task completion bypasses in bulk status and Dashboard TaskList", () => {
    const table = readSource("src/components/tasks/EnhancedTaskTable.tsx");
    expect(table).not.toContain('<SelectItem value="Completed">Completed</SelectItem>');
    expect(table).toContain("Tasks must be completed individually via Complete");
    expect(table).toContain("<SelectItem value=\"Pending\">Pending</SelectItem>");
    expect(table).toContain(
      "<SelectItem value=\"In Progress\">In Progress</SelectItem>",
    );

    const dashboardList = readSource("src/components/tasks/TaskList.tsx");
    expect(dashboardList).not.toContain("updateTask(task.id, { status: 'Completed' })");
    expect(dashboardList).toContain("setTaskToComplete(task)");
    expect(dashboardList).toContain("<TaskCompletionDialog");
    expect(dashboardList).toContain("onCheckedChange={() => setTaskToComplete(task)}");
    expect(dashboardList).toContain("checked={false}");
  });

  it("keeps bulk Pending updates for open tasks while reopening terminal tasks only", () => {
    const table = readSource("src/components/tasks/EnhancedTaskTable.tsx");
    const start = table.indexOf('if (bulkActionType === "status" && bulkActionValue === "Pending") {');
    const end = table.indexOf('if (bulkActionType === "status") return updateTask(taskId, { status: bulkActionValue });', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const branch = table.slice(start, end);

    expect(branch).toContain("if (!selectedTask) return Promise.resolve();");
    expect(branch).toContain("if (isTerminalTaskStatus(selectedTask.status)) {");
    expect(branch).toContain('action: "reopen"');
    expect(branch).toContain('if (selectedTask.status === "Pending") return Promise.resolve();');
    expect(table.slice(end)).toContain('if (bulkActionType === "status") return updateTask(taskId, { status: bulkActionValue });');

    const incompleteStart = table.indexOf('if (type === "incomplete")');
    const incompleteEnd = table.indexOf('if (type === "star")', incompleteStart);
    expect(table.slice(incompleteStart, incompleteEnd)).toContain(
      "if (!selectedTask || !isTerminalTaskStatus(selectedTask.status)) return Promise.resolve();",
    );
  });

  it("passes computed nextActionType to the mobile lifecycle RPC payload", () => {
    const daily = readSource("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("nextActionType,");
    expect(daily).not.toContain(
      "nextActionType: convertToDeal ? 'convert_to_deal' : taskAction",
    );
  });

  it("surfaces Kanban cancel/reopen failures with a destructive toast", () => {
    const tasksPage = readSource("src/pages/Tasks.tsx");
    const start = tasksPage.indexOf("const handleKanbanLifecycleAction");
    const end = tasksPage.indexOf("const handleProfessionalClick", start);
    const handler = tasksPage.slice(start, end);
    expect(handler).toContain("try {");
    expect(handler).toContain("} catch (error) {");
    expect(handler).toContain('variant: "destructive"');
    expect(handler).toContain("toast({");
  });

  it("filters bulk reopen to terminal tasks only", () => {
    const table = readSource("src/components/tasks/EnhancedTaskTable.tsx");
    expect(table).toContain(
      "if (!selectedTask || !isTerminalTaskStatus(selectedTask.status)) return Promise.resolve();",
    );
    expect(table.match(/isTerminalTaskStatus\(selectedTask\.status\)/g)?.length).toBeGreaterThanOrEqual(3);

    expect(isTerminalTaskStatus("Completed")).toBe(true);
    expect(isTerminalTaskStatus("Cancelled")).toBe(true);
    expect(isTerminalTaskStatus("Suspended")).toBe(true);
    expect(isTerminalTaskStatus("Pending")).toBe(false);
    expect(isTerminalTaskStatus("In Progress")).toBe(false);
  });

  it("reuses one client_mutation_id per TaskCompletionDialog open and rotates after success", () => {
    const dialog = readSource("src/components/tasks/TaskCompletionDialog.tsx");
    expect(dialog).toContain('const mutationIdRef = useRef<string>("");');
    expect(dialog).toContain(
      "mutationIdRef.current = createTaskMutationId(\"desktop-task\");",
    );
    expect(dialog).toContain(
      "mutationIdRef.current || (mutationIdRef.current = createTaskMutationId(\"desktop-task\"));",
    );
    expect(dialog).toContain("clientMutationId,");
    expect(dialog).toContain("}, [open, task?.id]);");
  });

  it("M11: resets converted won leads on deleteCustomer so they never strand", () => {
    const customers = readSource("src/hooks/useCustomers.ts");
    const start = customers.indexOf("const deleteCustomer = async");
    const end = customers.indexOf("useEffect(() => {", start);
    const handler = customers.slice(start, end);

    expect(handler).toContain("converted_to_customer_id: null");
    expect(handler).toContain("is_converted: false");
    expect(handler).toContain("converted_at: null");
    expect(handler).toContain('status: "in-progress"');
    expect(handler).toContain('.eq("status", "won")');
    expect(handler).toContain('.neq("status", "won")');
    expect(handler).toContain('.is("deleted_at", null)');
    expect(handler).toContain('.neq("status", "deleted")');

    const unlinkStart = handler.indexOf("remainingLinkedLeadUnlinkError");
    const customerDeleteStart = handler.indexOf('.from("customers")');
    expect(unlinkStart).toBeGreaterThan(-1);
    expect(customerDeleteStart).toBeGreaterThan(unlinkStart);
    const remainingCleanup = handler.slice(unlinkStart, customerDeleteStart);
    expect(remainingCleanup).toContain(".update({ converted_to_customer_id: null })");
    expect(remainingCleanup).toContain('.eq("converted_to_customer_id", id)');
    expect(remainingCleanup).not.toContain("deleted_at");
    expect(remainingCleanup).not.toContain("is_converted");
  });
});

describe("PR 194 Track 3 — Edge function and security hygiene", () => {
  it("crm-backup-delete fails closed on newest-backup lookup errors", () => {
    const source = readSource("supabase/functions/crm-backup-delete/index.ts");
    expect(source).toContain(
      "const { data: newestCompleted, error: newestCompletedError } = await admin",
    );
    expect(source).toContain("if (newestCompletedError) {");
    expect(source).toContain('error: "Could not verify newest backup protection"');
    expect(source).toContain("{ status: 500 }");
  });

  it("crm-backup-delete checks Storage removal errors before marking a job deleted", () => {
    const source = readSource("supabase/functions/crm-backup-delete/index.ts");
    expect(source).toContain("function isMissingStorageObjectError(error: any): boolean");
    expect(source).toContain(
      "const { data: removed, error: removeErr } = await admin.storage.from(\"crm-backups\").remove(pathsToDelete);",
    );
    expect(source).toContain(
      "if (removeErr && !isMissingStorageObjectError(removeErr)) {",
    );
    expect(source).toContain(
      "const { data: removedTables, error: removeTablesErr } = await admin.storage.from(\"crm-backups\").remove(tablePathsToDelete);",
    );
    expect(source).toContain(
      "if (removeTablesErr && !isMissingStorageObjectError(removeTablesErr)) {",
    );
    expect(source).toContain("if (storageCleanup.error) {");
    expect(source).toContain("Failed to delete backup storage files:");

    const cleanupIndex = source.indexOf("if (storageCleanup.error) {");
    const markDeletedIndex = source.indexOf('status: "manually_deleted"');
    expect(cleanupIndex).toBeGreaterThan(-1);
    expect(markDeletedIndex).toBeGreaterThan(cleanupIndex);
  });

  it("staffSecurity blocks 'unknown' as a reserved staff attribution name", () => {
    const source = readSource("supabase/functions/_shared/staffSecurity.ts");
    expect(source).toContain('"unknown",');
    expect(resolveCanonicalStaffName("unknown")).toBeNull();
    expect(resolveCanonicalStaffName("Unknown")).toBeNull();
    expect(resolveCanonicalStaffName("Riya Shah")).toBe("Riya Shah");
  });
});
