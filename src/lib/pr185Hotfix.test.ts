import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveSafeStaffName } from "@/lib/staffAttribution";

function readSource(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("PR #185 hotfix regressions", () => {
  it("prefers a valid chosen assignee over the actor and falls back only for unsafe choices", () => {
    const actorName = "Current Actor";
    expect(resolveSafeStaffName("Chosen Assignee", null) ?? actorName).toBe("Chosen Assignee");

    const invalidChoices = [
      "",
      "   ",
      "staff@example.com",
      "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
      "System",
      "Staff",
      "__unassigned__",
    ];

    for (const chosenAssignee of invalidChoices) {
      expect(resolveSafeStaffName(chosenAssignee, null) ?? actorName).toBe(actorName);
    }
  });

  it("waits for lead-professional persistence before closing the lead editor", () => {
    const editForm = readSource("src/components/leads/EditSmartLeadForm.tsx");
    const leadDetail = readSource("src/components/leads/LeadDetailView.tsx");
    const saveIndex = editForm.indexOf("await onSave(lead.id, updatedData);");
    const lastLinkPersistenceIndex = editForm.lastIndexOf('.from("lead_professionals")');
    const successToastIndex = editForm.indexOf('title: "Lead Updated"');
    const savedCallbackIndex = editForm.indexOf("onSaved?.();");

    expect(editForm).toContain("onSaved?: () => void;");
    expect(saveIndex).toBeGreaterThan(-1);
    expect(lastLinkPersistenceIndex).toBeGreaterThan(saveIndex);
    expect(successToastIndex).toBeGreaterThan(lastLinkPersistenceIndex);
    expect(savedCallbackIndex).toBeGreaterThan(successToastIndex);

    const saveStart = leadDetail.indexOf("const handleSaveEdit");
    const cancelStart = leadDetail.indexOf("const handleCancelEdit", saveStart);
    const saveHandler = leadDetail.slice(saveStart, cancelStart);
    expect(saveHandler).toContain("await refetch();");
    expect(saveHandler).not.toContain("setIsEditing(false)");
    expect(leadDetail).toContain("onSaved={() => setIsEditing(false)}");
  });

  it("writes KIT assignees only from resolvable active staff names", () => {
    const kitDialog = readSource("src/components/kit/KitActivationDialog.tsx");
    expect(kitDialog).toContain("resolveSafeStaffName(staff.name, null)");
    expect(kitDialog).toContain("value={staffFullName}");
    expect(kitDialog).toContain("resolveSafeStaffName(assignedTo, null)");
    expect(kitDialog).not.toContain("value={staff.email || staff.id}");
  });

  it("fails closed on backup retention attribution without a canonical profile name", () => {
    const backupPanel = readSource("src/components/settings/BackupRestorePanel.tsx");
    expect(backupPanel).toContain("resolveSafeStaffName(profile?.full_name, null)");
    expect(backupPanel).toContain("updated_by: updatedBy");
    expect(backupPanel).not.toContain("user?.email ||");
    expect(backupPanel).not.toContain('|| "Unknown"');
  });

  it("fails closed on HR leave attribution without a canonical profile name", () => {
    const hrPanel = readSource("src/components/settings/StaffHRSettingsPanel.tsx");
    expect(hrPanel).toContain("resolveSafeStaffName(profile?.full_name, null)");
    expect(hrPanel).toContain("user_name: actorFullName as string");
    expect(hrPanel).not.toContain('user?.email || "System"');
  });

  it("keeps chunked lead refresh conversion filtering in parity with fetchLeads", () => {
    const useLeads = readSource("src/hooks/useLeads.ts");
    const refreshStart = useLeads.indexOf("const refreshLeadsByIds");
    const addLeadStart = useLeads.indexOf("const addLead", refreshStart);
    const refreshHandler = useLeads.slice(refreshStart, addLeadStart);
    const nonConvertedFilter = '.or("is_converted.is.null,is_converted.eq.false")';

    expect(useLeads.slice(0, refreshStart)).toContain(nonConvertedFilter);
    expect(refreshHandler).toContain(nonConvertedFilter);
    expect(refreshHandler).toContain('.is("deleted_at", null)');
    // PR #193: won leads also exit Active Leads, in both queries.
    expect(useLeads.slice(0, refreshStart)).toContain(".not(\"status\", \"in\", '(\"lost\",\"deleted\",\"won\")')");
    expect(refreshHandler).toContain(".not(\"status\", \"in\", '(\"lost\",\"deleted\",\"won\")')");
    expect(refreshHandler).not.toContain('.eq("is_converted", false)');
  });

  it("synchronizes KIT assignee state after staff loading and deduplicates canonical names", () => {
    const kitDialog = readSource("src/components/kit/KitActivationDialog.tsx");

    expect(kitDialog).toContain("import { useToast } from '@/hooks/use-toast';");
    expect(kitDialog).toContain("const { toast } = useToast();");
    expect(kitDialog).toContain("loading: staffLoading");
    expect(kitDialog).toContain("React.useEffect(");
    expect(kitDialog).toContain("setAssignedTo(");
    expect(kitDialog).toContain("activeStaffFullNames.includes(assignedTo)");
    expect(kitDialog).toContain("!staffLoading");
    expect(kitDialog).toContain("const seenNames = new Set<string>();");
    expect(kitDialog).toContain("seenNames.has(staffFullName)");
    expect(kitDialog).toContain("seenNames.add(staffFullName)");
  });

  it("preserves post-save professional-link warnings instead of replacing them with success", () => {
    const editForm = readSource("src/components/leads/EditSmartLeadForm.tsx");
    const guardIndex = editForm.indexOf("if (!hadLinkWarning) {");
    const successToastIndex = editForm.indexOf('title: "Lead Updated"');
    const savedCallbackIndex = editForm.indexOf("onSaved?.();");

    expect(editForm).toContain("let hadLinkWarning = false;");
    expect(editForm).toContain("hadLinkWarning = true;");
    expect(guardIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeLessThan(successToastIndex);
    expect(savedCallbackIndex).toBeGreaterThan(successToastIndex);
  });

  it("fails closed on mobile professional creation without a canonical actor name", () => {
    const mobileScreens = readSource("src/mobile/screens/LeadScreens.tsx");
    const resolveStart = mobileScreens.indexOf("const resolveProfessional = async (");
    const resolveEnd = mobileScreens.indexOf("    /** One entry per professional", resolveStart);
    const resolveProfessional = mobileScreens.slice(resolveStart, resolveEnd);

    expect(resolveProfessional).toContain(
      "const safeActorName = resolveSafeStaffName(profile?.full_name ?? null, null);",
    );
    expect(resolveProfessional).toContain("if (!safeActorName)");
    expect(resolveProfessional).toContain("return { id: null, failed: true };");
    expect(resolveProfessional).toContain("created_by: safeActorName");
    expect(resolveProfessional).not.toContain("created_by: actorName");
    expect(resolveProfessional).not.toContain("created_by: 'System'");
  });
});
