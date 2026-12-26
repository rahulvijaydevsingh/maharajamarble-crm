// @vitest-environment node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("PR #189 field-operations and attribution hardening contracts", () => {
  it("replays offline staged photos after lead creation and treats photo errors as non-fatal", () => {
    const outbox = source("src/mobile/outbox/WeakSignalOutboxContext.tsx");
    expect(outbox).toContain("let replayedLead: { id: string }");
    expect(outbox).toContain("uploadOfflineLeadAttachments");
    expect(outbox).toContain("Lead saved; ${attachmentUpload.failed} photo(s) failed to upload — attach from the lead profile");
    expect(outbox).toContain("return { ok: true }");
  });
  it("tracks location provenance and clears a photo-derived location after the last photo is removed", () => {
    const mobile = source("src/mobile/screens/LeadScreens.tsx");
    expect(mobile).not.toContain("setLocationSource('live_gps_button');");
    expect(mobile).toContain("captureGpsForCurrentLead(requestId, 'live_gps_button')");
    expect(mobile).toContain("captureGpsForCurrentLead(requestId, 'live_gps_photo_pick')");
    expect(mobile).toContain("source === 'live_gps_button' ? 'live_gps_button' : (current === 'live_gps_button' ? current : 'live_gps_photo_pick')");
    expect(mobile).toContain("applyLiveGpsLocationSource(pending.source)");
    expect(mobile).toContain("!plusCode.trim() && (rawLocationSource === 'live_gps_button' || rawLocationSource === 'live_gps_photo_pick')");
    expect(mobile).toContain("remainingPhotos.length === 0 && locationSource === 'live_gps_photo_pick'");
    expect(mobile).toContain("setPlusCodeValue('')");
    expect(mobile).toContain("location_source: resolvedLocationSource");
    expect(mobile).toContain("updatePayloadWithLocation");
    expect(mobile).toContain("staged_photo_count: stagedAttachments.filter((attachment) => attachment.type === 'image').length");
    expect(mobile).toContain("setLocationSource(e.target.value.trim() ? 'manual_plus_code' : null)");
    expect(mobile).toContain("setLocationSource(e.target.value.trim() ? 'manual_address' : null)");
  });
  it("keeps all six backlog fixes on canonical full_name selectors and writers", () => {
    for (const path of [
      "src/components/kit/AddTouchDialog.tsx", "src/components/kit/EditTouchDialog.tsx",
      "src/components/kit/KitTouchCard.tsx", "src/components/calendar/CalendarEventCard.tsx",
    ]) {
      const text = source(path);
      expect(text).toContain("buildCanonicalStaffGroups");
      expect(text).toContain("canonicalFullName");
      expect(text).not.toContain("member.email || member.id");
    }
    const backups = source("src/hooks/useBackupJobs.ts");
    expect(backups).toContain("resolveSafeStaffName(profile?.full_name ?? null, null)");
    expect(backups).not.toContain("useToast");
    expect(backups).not.toContain("variant: 'destructive'");
    const backupPanel = source("src/components/settings/BackupRestorePanel.tsx");
    expect(backupPanel).toContain('toast({ title: "Could not start backup", description: msg, variant: "destructive" });');
    const smartLead = source("src/components/leads/EditSmartLeadForm.tsx");
    expect(smartLead).toContain("resolveSafeStaffName(assignedMember?.name ?? null, null)");
    expect(smartLead).toContain("assigned_to: assignedToName");
  });
  it("reassigns deleted staff by both identities and writes server-resolved targetFullName", () => {
    const panel = source("src/components/settings/StaffManagementPanel.tsx");
    const edge = source("supabase/functions/delete-staff-user/index.ts");
    expect(panel).toContain('.in("assigned_to", lookupValues)');
    expect(panel).toContain("reassign_to_user_id: transferStaff.id");
    expect(edge).toContain('.in("assigned_to", deletedLookupValues)');
    expect(edge).toContain("assigned_to: targetFullName");
    expect(edge).not.toContain("assigned_to: transferToEmail");
    expect(edge).toContain('if (targetUserId === requestingUser.id)');
    expect(edge).toContain('roleRow?.role !== "super_admin" && roleRow?.role !== "admin"');
    expect(edge).toContain('if (adminProfile?.is_active !== true) return jsonError("Inactive admin account", 403);');
    expect(edge).toContain('if (reassignProfile.is_active !== true)');
    expect(edge).toContain('Another active staff member shares this full name; rename one profile before deleting.');
  });
  it("keeps migration DDL forward-only and out of generated Supabase types", () => {
    const migration = source("supabase/migrations/20261226120000_lead_location_source_provenance.sql");
    expect(migration.startsWith("SET LOCAL lock_timeout = '5s';")).toBe(true);
    expect(migration).toMatch(/ALTER TABLE public\.leads\s+ADD COLUMN IF NOT EXISTS location_source text;/);
    expect(migration).toContain("leads_location_source_check");
    expect(migration).not.toContain("CREATE TRIGGER");
    expect(migration).toContain("\nEND;\n$$;");
    const staffSelect = source("src/lib/staffSelect.ts");
    expect(staffSelect).toContain("if (!matched) return null;");
  });
});
