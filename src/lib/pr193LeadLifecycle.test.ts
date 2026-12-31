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
  isManualLeadStatusSelectable,
  MANUAL_WON_BLOCKED_HINT,
} from "@/lib/leadStatusOptions";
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
    expect(dialog).toContain("if (convertToDealSelected) setCloseTask(true);");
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
    expect(daily).toContain("nextActionType: convertToDeal ? 'convert_to_deal' : taskAction");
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
    expect(mobile).toContain("photoFilled && photoFilled === currentPlusCode");
  });

  it("189-F2: serializes Edit-mode photos offline and replays them in update_lead", () => {
    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).not.toContain("const offlineAttachments = mode === 'create'");
    expect(mobile).toContain("offline_attachments: offlineAttachments,\n                  offlineAttachments,");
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
