// @vitest-environment node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  interpolateLeadTokens,
  resolveLinkedLeadIdFromRow,
  shouldSkipFieldUpdate,
} from "../../supabase/functions/_shared/dealReadyAutomation.ts";
import {
  filterManualLeadStatusOptions,
  isActiveLeadRow,
  isLeadEligibleForDealReady,
  isManualLeadStatusSelectable,
  MANUAL_WON_BLOCKED_HINT,
} from "@/lib/leadStatusOptions";
import { getLeadKanbanDropUpdates } from "@/lib/kanbanGrouping";
import { findExistingOpenTasksForEntity } from "@/lib/followUpGuards";
import {
  buildLeadConversionPatch,
  type ConversionOption,
} from "@/lib/leadConversionPipeline";
import {
  ENTITY_FIELDS,
  LEAD_STATUS_FIELD_OPTIONS,
} from "@/constants/automationConstants";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("dealReadyAutomation shared helpers", () => {
  it("skips every protected lead status and soft-delete / converted guard", () => {
    const skip = ["won", "lost", "deleted"];
    for (const current of ["won", "lost", "deleted", " WON ", "Lost"]) {
      expect(shouldSkipFieldUpdate(current, skip, { isLeadStatus: true })).toBe(true);
    }
    // Soft-deleted and already-converted leads are always protected.
    expect(shouldSkipFieldUpdate("new", skip, { isLeadStatus: true, deletedAt: "2026-12-30T10:00:00Z" })).toBe(true);
    expect(shouldSkipFieldUpdate("new", skip, { isLeadStatus: true, isConverted: true })).toBe(true);
    // Open statuses are still updated.
    for (const current of ["new", "in-progress", "quoted", "deal_ready"]) {
      expect(shouldSkipFieldUpdate(current, skip, { isLeadStatus: true, deletedAt: null, isConverted: false })).toBe(false);
    }
    // Non-status fields keep the plain skip list semantics.
    expect(shouldSkipFieldUpdate("won", skip, { isLeadStatus: false, isConverted: true })).toBe(true);
    expect(shouldSkipFieldUpdate("open", skip, { isLeadStatus: false, isConverted: true })).toBe(false);
    expect(shouldSkipFieldUpdate(null, skip)).toBe(false);
    expect(shouldSkipFieldUpdate("anything", undefined)).toBe(false);
  });

  it("interpolates lead and entity tokens with a Lead fallback", () => {
    expect(interpolateLeadTokens("Delivery / Convert to Customer: {{lead_name}}", { leadName: "  Happy ji " })).toBe(
      "Delivery / Convert to Customer: Happy ji",
    );
    expect(interpolateLeadTokens("Deal Ready: {{lead_name}}", { leadName: "  ", entityName: "Fallback Entity" })).toBe(
      "Deal Ready: Fallback Entity",
    );
    expect(interpolateLeadTokens("{{entity_name}} is Deal Ready", { entityName: "Happy ji" })).toBe(
      "Happy ji is Deal Ready",
    );
    expect(interpolateLeadTokens("Deal Ready: {{lead_name}}", {})).toBe("Deal Ready: Lead");
    expect(interpolateLeadTokens("Deal Ready: {{lead_name}}", null)).toBe("Deal Ready: Lead");
  });

  it("resolves the linked lead id from every trigger shape", () => {
    expect(resolveLinkedLeadIdFromRow("tasks", "task-1", { lead_id: " lead-9 " })).toBe("lead-9");
    expect(resolveLinkedLeadIdFromRow("tasks", "task-1", { related_entity_type: "lead", related_entity_id: "lead-7" })).toBe("lead-7");
    expect(resolveLinkedLeadIdFromRow("tasks", "task-1", { related_entity_type: "leads", related_entity_id: "lead-8" })).toBe("lead-8");
    expect(resolveLinkedLeadIdFromRow("leads", "lead-5", {})).toBe("lead-5");
    expect(resolveLinkedLeadIdFromRow("tasks", "task-1", { related_entity_type: "customer", related_entity_id: "cust-1" })).toBeNull();
    expect(resolveLinkedLeadIdFromRow("tasks", "task-1", null)).toBeNull();
  });
});

describe("Track A — converted leads always exit Active Leads and manual won is blocked", () => {
  it("excludes won alongside lost and deleted in both lead queries", () => {
    const hook = source("src/hooks/useLeads.ts");
    const matches = hook.match(/\.not\("status", "in", '\(\"lost\",\"deleted\",\"won\"\)'\)/g) ?? [];
    expect(matches).toHaveLength(2);
    expect(hook).not.toContain('.not("status", "in", \'("lost","deleted")\')');
    // Both queries keep the converted-state filter.
    expect(hook.match(/\.or\("is_converted\.is\.null,is_converted\.eq\.false"\)/g)?.length).toBe(2);
  });

  it("forces full conversion semantics for every option, including the retired keep option", () => {
    const retiredKeep = "convert_and_keep" as unknown as ConversionOption;
    const patch = buildLeadConversionPatch({
      option: retiredKeep,
      customerId: "customer-1",
      actorName: "Riya Shah",
      nowIso: "2026-12-31T10:00:00.000Z",
    });
    expect(patch).toEqual({
      is_converted: true,
      converted_at: "2026-12-31T10:00:00.000Z",
      converted_to_customer_id: "customer-1",
      status: "won",
      updated_by: "Riya Shah",
    });
    const pipeline = source("src/lib/leadConversionPipeline.ts");
    expect(pipeline).not.toContain("Lead remains active (convert_and_keep)");
    expect(pipeline).not.toContain("conversionOption === 'convert_and_keep'");
  });

  it("removes the Convert & Keep in Leads option from Desktop and Mobile", () => {
    const dialog = source("src/components/leads/actions/AddToCustomerDialog.tsx");
    expect(dialog).not.toContain("Convert & Keep in Leads");
    expect(dialog).not.toContain("convert_and_keep");
    expect(dialog).toContain("Converting moves this lead out of Active Leads");
    expect(dialog).toContain("Convert to Lead");

    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).not.toContain("Convert & Keep in Leads");
    expect(mobile).not.toContain("convert_and_keep");
    expect(mobile).not.toContain("setConversionOption");
    expect(mobile).toContain("conversionOption: 'convert_and_remove'");
    expect(mobile).toContain("Converting moves this lead out of Active Leads");
  });

  it("blocks selecting won on non-won leads in every manual status picker", () => {
    expect(MANUAL_WON_BLOCKED_HINT).toBe("Use Convert to Customer to mark a lead Won");
    expect(isManualLeadStatusSelectable("won", "new")).toBe(false);
    expect(isManualLeadStatusSelectable("won", null)).toBe(false);
    expect(isManualLeadStatusSelectable("won", "won")).toBe(true);
    expect(isManualLeadStatusSelectable("deal_ready", "new")).toBe(true);
    expect(
      filterManualLeadStatusOptions(
        [{ value: "new" }, { value: "deal_ready" }, { value: "won" }],
        "new",
      ).map((option) => option.value),
    ).toEqual(["new", "deal_ready"]);
    expect(
      filterManualLeadStatusOptions(
        [{ value: "new" }, { value: "won" }],
        "won",
      ).map((option) => option.value),
    ).toEqual(["new", "won"]);

    const profileTab = source("src/components/leads/detail-tabs/LeadProfileTab.tsx");
    expect(profileTab).toContain("isManualLeadStatusSelectable(value, lead.status)");
    expect(profileTab).toContain("MANUAL_WON_BLOCKED_HINT");
    const table = source("src/components/leads/EnhancedLeadTable.tsx");
    expect(table).toContain("isManualLeadStatusSelectable(key, null)");
    expect(table).toContain("MANUAL_WON_BLOCKED_HINT");
  });
});

describe("Track B — Deal Ready automation, constants, status rendering and lifecycle", () => {
  it("exposes deal_ready and the task condition fields in the automation builder", () => {
    const values = LEAD_STATUS_FIELD_OPTIONS.map((option) => option.value);
    expect(values).toContain("deal_ready");
    expect(values.indexOf("deal_ready")).toBe(values.indexOf("quoted") + 1);
    expect(LEAD_STATUS_FIELD_OPTIONS.find((option) => option.value === "deal_ready")?.label).toBe("Deal Ready");

    const taskFields = ENTITY_FIELDS.tasks;
    const dealReady = taskFields.find((field) => field.name === "deal_ready");
    expect(dealReady).toBeDefined();
    expect(dealReady?.options?.map((option) => option.value)).toEqual(["true", "false"]);
    const nextAction = taskFields.find((field) => field.name === "next_action_type");
    expect(nextAction?.options?.map((option) => option.value)).toEqual([
      "reschedule",
      "follow_up",
      "convert_to_deal",
      "none",
    ]);
  });

  it("renders the Deal Ready label with semantic classes and zero raw hex in the new UI code", () => {
    const kanban = source("src/components/leads/LeadKanbanView.tsx");
    expect(kanban).toContain('deal_ready: "Deal Ready"');
    expect(kanban).toContain('deal_ready: "bg-teal-100 border-teal-300"');
    const detail = source("src/components/leads/LeadDetailView.tsx");
    expect(detail).toContain("'deal_ready': { label: 'Deal Ready', className: 'bg-teal-100 text-teal-700' }");
    const table = source("src/components/leads/EnhancedLeadTable.tsx");
    expect(table).toContain("'deal_ready': { label: 'Deal Ready', className: 'bg-teal-50 text-teal-700 hover:bg-teal-50' }");
    const people = source("src/mobile/screens/PeopleScreens.tsx");
    expect(people.match(/lead\.status === 'deal_ready'/g)?.length).toBe(2);
    expect(people).toContain("'Deal Ready'");

    for (const path of [
      "src/lib/leadStatusOptions.ts",
      "supabase/functions/_shared/dealReadyAutomation.ts",
    ]) {
      expect(source(path)).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    }
    for (const path of [
      "src/components/leads/LeadKanbanView.tsx",
      "src/components/leads/LeadDetailView.tsx",
      "src/components/leads/EnhancedLeadTable.tsx",
      "src/components/leads/detail-tabs/LeadProfileTab.tsx",
      "src/mobile/screens/PeopleScreens.tsx",
    ]) {
      const text = source(path);
      // Every deal_ready style entry added by PR #193 uses semantic classes.
      expect(text).not.toMatch(/deal_ready[^\n]*#[0-9a-fA-F]{6}/);
    }
  });

  it("upgrades run-automations with the shared helper, skip guard, lead linkage, reminder and idempotency", () => {
    const edge = source("supabase/functions/run-automations/index.ts");
    expect(edge).toContain('from "../_shared/dealReadyAutomation.ts"');
    expect(edge).toContain("shouldSkipFieldUpdate(currentVal, skipValues");
    expect(edge).toContain("skip_if_current_values");
    expect(edge).toContain("${field}, deleted_at, is_converted");
    expect(edge).toContain("lead_already_converted");
    expect(edge).toContain("lead_soft_deleted");
    expect(edge).toContain("interpolateLeadTokens(String(config.title || \"Automated Task\")");
    expect(edge).toContain("config.link_to_lead === true && linkedLeadId");
    expect(edge).toContain("taskData.parent_task_id = entityId");
    expect(edge).toContain("already_created_for_parent_task");
    expect(edge).toContain('eq("parent_task_id", entityId)');
    expect(edge).toContain("if (config.reminder === true)");
    expect(edge).toContain("const leadScopedNotification");
    expect(edge).toContain("entity_type: notificationEntityType");
    // Loop guard, Vault secret auth and updated_by = 'automation' stay intact.
    expect(edge).toContain("updated_by === 'automation'");
    expect(edge).toContain("updated_by: 'automation'");
    expect(edge).toContain("verifyInternalSecret");
    expect(edge).toContain('req.headers.get("x-internal-secret")');
    expect(edge).toContain('created_by: "system"');
  });

  it("auto-closes and locks the task for convert_to_deal and always uses the lifecycle RPC", () => {
    const dialog = source("src/components/tasks/TaskCompletionDialog.tsx");
    expect(dialog).toContain("closeTaskBeforeConvertRef.current = closeTask;");
    expect(dialog).toContain("setCloseTask(true);");
    expect(dialog).toContain("setCloseTask(closeTaskBeforeConvertRef.current);");
    expect(dialog).toContain("disabled={convertToDealSelected}");
    expect(dialog).toContain("Convert to Deal automatically closes this task and triggers the Deal Ready workflow");
    expect(dialog).toContain("|| nextAction === \"convert_to_deal\") {");
    expect(dialog).toContain("dealReady: nextAction === \"convert_to_deal\"");
    expect(dialog).toContain('? { source: "task_completion" }');
    // The legacy non-lifecycle branch no longer writes deal_ready.
    expect(dialog).not.toContain("deal_ready: nextAction === \"convert_to_deal\" ? true");
  });

  it("wires the Mobile convert_to_deal option through the lifecycle service and offline outbox", () => {
    const daily = source("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("canConvertToDealOption");
    expect(daily).toContain("convertToDealDisabled");
    expect(daily).toContain("label: 'Convert to Deal'");
    expect(daily).toContain("setNextStep('convert_to_deal')");
    expect(daily).toContain("convertToDeal ? { source: 'mobile_call_outcome' } : null");
    expect(daily).toContain("dealReady: convertToDeal");
    expect(daily).toContain("nextActionType,");
    expect(daily).not.toContain("nextActionType: convertToDeal ? 'convert_to_deal' : taskAction");
    expect(daily).toContain("kind: 'task_action'");
    expect(daily).toContain("'Convert to Deal needs a successful outcome.'");
  });
});

describe("Track C — PR #189 cleanup queue", () => {
  it("189-F1: tracks photo-filled and pre-existing Plus Codes separately", () => {
    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).toContain("const photoFilledPlusCodeRef = useRef<string | null>(null);");
    expect(mobile).toContain("const prevLocationSourceBeforePhotoRef = useRef<");
    expect(mobile).toContain("photoFilledPlusCodeRef.current = result.plusCode;");
    expect(mobile).toContain("photoFilledPlusCodeRef.current = pending.plusCode;");
    expect(mobile).toContain("prevLocationSourceBeforePhotoRef.current = locationSourceRef.current;");
    expect(mobile).toContain("photoFilledPlusCodeRef.current = null;");
    expect(mobile).toContain("setLocationSource(prevLocationSourceBeforePhotoRef.current ?? null);");
    // Guarded by the preserved PR #189 contract string.
    expect(mobile).toContain("remainingPhotos.length === 0 && locationSource === 'live_gps_photo_pick'");
    expect(mobile).toContain("isSamePlusCode(currentPlusCode, photoFilled)");
  });

  it("189-F2: serializes Edit-mode photos offline and replays them in update_lead", () => {
    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).not.toContain("const offlineAttachments = mode === 'create'");
    expect(mobile).toContain("offline_attachments: offlineAttachments,");
    expect(mobile).not.toContain("offline_attachments: offlineAttachments,\n                  offlineAttachments,");
    expect(mobile).toContain("setOfflineAttachmentError(`Could not save offline: ${message} Reconnect and try again.`);");

    const outbox = source("src/mobile/outbox/WeakSignalOutboxContext.tsx");
    expect(outbox).toContain("payload.offline_attachments ?? payload.offlineAttachments");
    expect(outbox).toContain("const editAttachmentUpload = await uploadOfflineLeadAttachments({");
    expect(outbox).toContain("Lead updated; ${editAttachmentUpload.failed} photo(s) failed to upload — attach from the lead profile");
  });

  it("189-F5: limits the manual_address provenance inference to Create mode", () => {
    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).toContain("?? (mode === 'create' && !plusCode.trim() && siteLocation.trim() ? 'manual_address' : null);");
    expect(mobile).not.toContain("?? (!plusCode.trim() && siteLocation.trim() ? 'manual_address' : null);");
  });

  it("189-F6: waits for staffLoading before resolving the assignee", () => {
    const dialog = source("src/components/kit/EditTouchDialog.tsx");
    expect(dialog).toContain("const { staffMembers, loading: staffLoading } = useActiveStaff();");
    expect(dialog).toContain("if (staffLoading) return;");
    expect(dialog).toContain("const base = assigneeTouchedRef.current ? current : (touch.assigned_to || '');");
    expect(dialog).toContain("}, [touch?.id, touch?.assigned_to, staffMembers, staffLoading]);");
  });
});

describe("Commit 3 — audit fix regressions", () => {
  it("Kanban drop rejects won and omits won from active base columns", () => {
    expect(getLeadKanbanDropUpdates({ status: "new" }, "status", "won")).toBeNull();
    expect(getLeadKanbanDropUpdates({ status: "won" }, "status", "won")).toBeNull();
    expect(getLeadKanbanDropUpdates({ status: "new" }, "status", "deal_ready")).toEqual({ status: "deal_ready" });
    const kanban = source("src/components/leads/LeadKanbanView.tsx");
    expect(kanban).toContain('option.value.trim().toLowerCase() !== "won"');
    expect(kanban).toContain("MANUAL_WON_BLOCKED_HINT");
    expect(kanban).toContain("onLeadUpdate(draggedLead.id, updates as Partial<Lead>)");
  });

  it("run-automations uses PostgREST tuple filters, fail-closed guards, automation attribution and retry dedup", () => {
    const edge = source("supabase/functions/run-automations/index.ts");
    expect(edge).not.toContain('.not("status", "in", [');
    const tupleFilter = '.not("status", "in", \'("Completed","Cancelled")\')';
    expect(edge.split(tupleFilter).length - 1).toBeGreaterThanOrEqual(2);
    expect(edge).toContain('.is("deleted_at", null)');
    expect(edge).toContain(".limit(1)");
    expect(edge).toContain("if (parentCheckError) return { status: \"failed\", error: parentCheckError.message };");
    expect(edge).toContain("if (existingTaskError) return { status: \"failed\", error: existingTaskError.message };");
    expect(edge).toContain("if (selectError) return { status: \"failed\", error: selectError.message };");
    expect(edge).toContain("if (guardLeadError) return { status: \"failed\", error: guardLeadError.message };");
    expect(edge).toContain('reason: "no_linked_lead"');
    expect(edge).toContain('details: "Skipped: no linked lead found"');
    expect(edge.match(/reason: "lead_terminal_or_converted"/g)?.length).toBe(2);
    expect(edge).toContain('updated_by: "automation",');
    expect(edge).toContain("const leadScopedNotification = entityType === \"tasks\" &&\n          Boolean(notificationLeadId) &&\n          usedLeadToken;");
    expect(edge).not.toContain('relatedEntityTypeForNotification === "lead"');
    expect(edge).toContain("related_automation_rule_id");
    expect(edge).toContain('.gte("created_at", sinceIso)');
    expect(edge).toContain("notification_already_sent");
  });

  it("bulk Convert to Customers routes through convertLead with no bare won update", () => {
    const table = source("src/components/leads/EnhancedLeadTable.tsx");
    expect(table).toContain("useLeadConversion()");
    expect(table).toContain('conversionOption: "convert_and_remove"');
    expect(table).toContain('duplicateResolution: existingCustomer ? "link_existing" : "create_new"');
    expect(table).toContain('const existingCustomer = await checkDuplicate(lead.phone || "");');
    expect(table).toContain("Converted ${convertedCount} of ${total} leads to customers");
    expect(table).not.toContain('updateLead(leadId, { status: "won" })');
    expect(table).not.toContain("await addCustomer({");
  });

  it("desktop and mobile suppress rollover, hide ineligible Convert to Deal and reset the option", () => {
    const dialog = source("src/components/tasks/TaskCompletionDialog.tsx");
    expect(dialog).toContain('createNextRecurring: nextAction !== "convert_to_deal"');
    expect(dialog).toContain("isLeadEligibleForDealReady(linkedLead)");
    expect(dialog).toContain("closeTaskBeforeConvertRef.current = closeTask;");
    expect(dialog).toContain("setCloseTask(closeTaskBeforeConvertRef.current);");
    expect(dialog).toContain('if (isUnsuccessful && nextAction === "convert_to_deal")');

    const daily = source("src/mobile/screens/DailyWorkScreens.tsx");
    expect(daily).toContain("createNextRecurring: !convertToDeal,");
    expect(daily).toContain("(!liveLead || isLeadEligibleForDealReady(liveLead))");
    expect(daily).toContain("liveTask?.is_recurring && nextStep !== 'convert_to_deal'");
    expect(daily).toContain("setNextStep(leadOnlyOpenTask ? 'create' : 'none')");
  });

  it("lead eligibility blocks converted, deleted and terminal leads but keeps active ones", () => {
    expect(isLeadEligibleForDealReady({ status: "deal_ready", is_converted: false, deleted_at: null })).toBe(true);
    expect(isLeadEligibleForDealReady({ status: " NEW ", is_converted: null, deleted_at: null })).toBe(true);
    for (const status of ["won", "lost", "pending_lost", "deleted", " WON "]) {
      expect(isLeadEligibleForDealReady({ status, is_converted: false, deleted_at: null })).toBe(false);
    }
    expect(isLeadEligibleForDealReady({ status: "new", is_converted: true, deleted_at: null })).toBe(false);
    expect(isLeadEligibleForDealReady({ status: "new", is_converted: false, deleted_at: "2026-12-31T00:00:00Z" })).toBe(false);
    expect(isLeadEligibleForDealReady(null)).toBe(false);
  });

  it("Dhansham fix: lead tasks linked through tasks.lead_id match even with a professional related entity", () => {
    const tasks = [
      { id: "lead-task-prof", lead_id: "lead-1", related_entity_type: "professional", related_entity_id: "prof-1", status: "Pending", due_date: "2026-12-31" },
      { id: "lead-direct", lead_id: null, related_entity_type: "lead", related_entity_id: "lead-1", status: "Pending", due_date: "2026-12-31" },
      { id: "customer-only", lead_id: "lead-2", related_entity_type: "customer", related_entity_id: "cust-1", status: "Pending", due_date: "2026-12-31" },
      { id: "prof-only", lead_id: "lead-3", related_entity_type: "professional", related_entity_id: "prof-2", status: "Pending", due_date: "2026-12-31" },
    ];
    expect(findExistingOpenTasksForEntity(tasks, "lead", "lead-1").map((t) => t.id).sort()).toEqual(["lead-direct", "lead-task-prof"]);
    expect(findExistingOpenTasksForEntity(tasks, "customer", "cust-1").map((t) => t.id)).toEqual(["customer-only"]);
    expect(findExistingOpenTasksForEntity(tasks, "professional", "prof-2").map((t) => t.id)).toEqual(["prof-only"]);
  });

  it("realtime active-row guard removes won, lost, deleted and converted rows", () => {
    expect(isActiveLeadRow({ status: "new", is_converted: false, deleted_at: null })).toBe(true);
    expect(isActiveLeadRow({ status: "deal_ready", is_converted: null, deleted_at: null })).toBe(true);
    for (const row of [
      { status: "won", is_converted: false, deleted_at: null },
      { status: " LOST ", is_converted: false, deleted_at: null },
      { status: "deleted", is_converted: false, deleted_at: null },
      { status: "new", is_converted: true, deleted_at: null },
      { status: "new", is_converted: false, deleted_at: "2026-12-31T00:00:00Z" },
      null,
    ]) expect(isActiveLeadRow(row)).toBe(false);
    const hook = source("src/hooks/useLeads.ts");
    expect(hook).toContain("if (!isActiveLeadRow(row))");
    expect(hook).toContain("return prev.filter((lead) => lead.id !== row.id);");
  });

  it("lifecycle consumers exclude won and keep bulk status/import options safe", () => {
    expect(source("src/components/shared/Sidebar.tsx")).toContain('.not("status", "in", \'(\"lost\",\"deleted\",\"won\")\')');
    expect(source("src/hooks/useGlobalSearch.ts")).toContain('.neq("status", "won")');
    const table = source("src/components/leads/EnhancedLeadTable.tsx");
    expect(table).toContain('!["lost", "pending_lost", "deleted"].includes(key)');
    const bulk = source("src/components/leads/BulkUploadDialog.tsx");
    expect(bulk).toContain('const STATUS_OPTIONS = ["new", "in-progress", "quoted", "deal_ready", "pending_lost", "lost"];');
    expect(bulk).toContain('const BULK_BLOCKED_IMPORT_STATUSES = ["won", "deleted"];');
    expect(bulk).not.toContain('"quoted", "won"');
    expect(bulk).toContain('? "new"');
    expect(source("src/components/leads/filters/SavedFilterDialog.tsx")).toContain('{ value: "deal_ready", label: "Deal Ready" }');
  });

  it("assignee notification helper and all callers use the RPC with no direct inserts left", () => {
    const helper = source("src/lib/assigneeNotification.ts");
    expect(helper).toContain('"notify_assigned_staff"');
    expect(helper).toContain("p_entity_type");
    expect(helper).toContain("p_recipient_identifier");
    expect(helper).toContain("p_type");
    expect(helper).toContain("p_priority");
    for (const path of [
      "src/mobile/screens/LeadScreens.tsx",
      "src/pages/Leads.tsx",
      "src/pages/HRLeaveApprovals.tsx",
    ]) {
      const text = source(path);
      expect(text).toContain("notifyAssignedStaff");
      expect(text).not.toContain('.from("notifications").insert(');
      expect(text).not.toContain(".from('notifications').insert(");
    }
    expect(source("src/mobile/lib/leadCreateEffects.ts")).not.toContain("lead_assigned");
    expect(source("src/mobile/screens/LeadScreens.tsx")).not.toContain("lead_assigned");
  });

  it("189-F6: AddTouchDialog waits for staffLoading before resolving the assignee", () => {
    const dialog = source("src/components/kit/AddTouchDialog.tsx");
    expect(dialog).toContain("const { staffMembers, loading: staffLoading } = useActiveStaff();");
    expect(dialog).toContain("if (!open || staffLoading) return;");
  });
});
