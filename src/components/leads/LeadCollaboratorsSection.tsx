import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/hooks/usePermissions";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { useLeadCollaboration } from "@/hooks/useLeadCollaboration";
import type { CollaborationRoleTag } from "@/lib/leadCollaboration";
import { formatCollaboratorExpiryIst, isCollaboratorExpired } from "@/lib/crmShare";

const WORKING_ROLES = new Set(["admin", "super_admin", "manager", "sales_user", "field_agent"]);
const ROLE_LABELS: Record<CollaborationRoleTag, string> = {
  collaborator: "Collaborator",
  field_support: "Field support",
  showroom_assist: "Showroom assist",
};
function isOwner(assignedTo: string | null | undefined, fullName: string | null | undefined, email: string | null | undefined): boolean {
  const owner = String(assignedTo ?? "").trim().toLocaleLowerCase();
  return Boolean(owner && [fullName, email].some((value) => String(value ?? "").trim().toLocaleLowerCase() === owner));
}

export function LeadCollaboratorsSection({ leadId, assignedTo }: { leadId: string; assignedTo?: string | null }) {
  const { profile } = useAuth();
  const { role } = usePermissions();
  const { staffMembers, loading: staffLoading } = useActiveStaff();
  const { collaborators, isLoading, isError, error, manageCollaborators, isMutating } = useLeadCollaboration(leadId);
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<"add" | "remove">("add");
  const [roleTag, setRoleTag] = useState<CollaborationRoleTag>("collaborator");
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { setOpen(false); setSelected([]); setMessage(null); }, [leadId]);
  const isAdmin = role === "admin" || role === "super_admin";
  const canManage = isAdmin || isOwner(assignedTo, profile?.full_name, profile?.email);
  /**
   * REVIEW FIX: the lead's REAL owner is resolved by name OR email against
   * the active staff list and excluded from the selectable pool — an owner
   * must never be added as a collaborator on their own lead (a
   * self-authorization the server would reject, surfaced here as a hidden
   * option instead of a silent server skip).
   */
  const ownerStaffId = useMemo(() => {
    const owner = String(assignedTo ?? "").trim().toLocaleLowerCase();
    if (!owner) return null;
    const match = staffMembers.find((member) =>
      [member.name, member.email].some((value) => String(value ?? "").trim().toLocaleLowerCase() === owner)
    );
    return match?.id ?? null;
  }, [assignedTo, staffMembers]);
  const eligibleStaff = useMemo(
    () => staffMembers.filter((staff) => WORKING_ROLES.has(String(staff.role ?? "").toLowerCase()) && staff.id !== profile?.id && staff.id !== ownerStaffId),
    [staffMembers, profile?.id, ownerStaffId],
  );
  const selectableStaff = action === "add"
    ? eligibleStaff.filter((staff) => !collaborators.some((collaborator) => collaborator.user_id === staff.id))
    : eligibleStaff.filter((staff) => collaborators.some((collaborator) => collaborator.user_id === staff.id));

  const submit = async () => {
    if (!canManage || !selected.length) return;
    setMessage(null);
    try {
      const result = await manageCollaborators({ leadIds: [leadId], userIds: selected, action, roleTag });
      setMessage(`${result.addedCount} added · ${result.removedCount} removed · ${result.affectedLeads} lead updated${result.skippedLeadIds.length ? ` · ${result.skippedLeadIds.length} skipped` : ""}`);
      setSelected([]);
      setOpen(false);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Could not update collaborators.");
    }
  };

  return (
    <section className="space-y-3 border-t pt-4" aria-label="Lead collaborators">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Collaborators</h3>
          <p className="text-xs text-muted-foreground">Approved teammates can log activity, add tasks and attachments, and append project materials.</p>
        </div>
        {canManage && <button type="button" className="min-h-[44px] sm:min-h-0 rounded-md border px-3 py-2 text-sm" onClick={() => { setAction("add"); setOpen((value) => !value); }}>Add Collaborator</button>}
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading collaborators…</p> : isError ? <p role="alert" className="text-sm text-destructive">{error instanceof Error ? error.message : "Could not load collaborators."}</p> : collaborators.length === 0 ? <p className="text-sm text-muted-foreground">No collaborators yet.</p> : (
        <ul className="space-y-2">
          {collaborators.filter((collaborator) => !isCollaboratorExpired(collaborator.expires_at)).map((collaborator) => {
            const staff = staffMembers.find((member) => member.id === collaborator.user_id);
            const expiryLabel = formatCollaboratorExpiryIst(collaborator.expires_at);
            return <li key={collaborator.id} className="flex items-center justify-between gap-3 rounded-md border p-2.5">
              {/* REVIEW FIX: a collaborator whose profile is gone (deactivated
                  or deleted staff) renders as "Former staff" — never a raw
                  UUID (INVARIANT-04). */}
              <div className="min-w-0"><p className="truncate text-sm font-medium">{staff?.name || "Former staff"}</p><p className="text-xs text-muted-foreground">{ROLE_LABELS[collaborator.role_tag]} · added by {collaborator.added_by_name}</p>{expiryLabel ? <span className="mt-1 inline-flex items-center rounded-full border border-accent/60 bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-foreground">{expiryLabel}</span> : null}</div>
              {canManage && <button type="button" disabled={isMutating} className="min-h-[44px] sm:min-h-0 rounded-md border px-2.5 py-1.5 text-xs" onClick={async () => {
                setMessage(null);
                try { const result = await manageCollaborators({ leadIds: [leadId], userIds: [collaborator.user_id], action: "remove" }); setMessage(result.removedCount > 0 ? "Collaborator access removed." : "Could not remove collaborator."); }
                catch (cause) { setMessage(cause instanceof Error ? cause.message : "Could not remove collaborator."); }
              }}>Remove</button>}
            </li>;
          })}
        </ul>
      )}
      {canManage && open && <div className="space-y-3 rounded-md border bg-muted/20 p-3">
        <div className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={action === "add"} onClick={() => { setAction("add"); setSelected([]); }} className={`min-h-[44px] sm:min-h-0 rounded-md px-3 py-2 text-sm ${action === "add" ? "bg-primary text-primary-foreground" : "border"}`}>Add</button>
          <button type="button" aria-pressed={action === "remove"} onClick={() => { setAction("remove"); setSelected([]); }} className={`min-h-[44px] sm:min-h-0 rounded-md px-3 py-2 text-sm ${action === "remove" ? "bg-primary text-primary-foreground" : "border"}`}>Remove</button>
          {action === "add" && <select aria-label="Collaboration role" value={roleTag} onChange={(event) => setRoleTag(event.target.value as CollaborationRoleTag)} className="min-h-[44px] sm:min-h-0 rounded-md border bg-background px-2 text-sm"><option value="collaborator">Collaborator</option><option value="field_support">Field support</option><option value="showroom_assist">Showroom assist</option></select>}
        </div>
        {staffLoading ? <p className="text-sm">Loading active staff…</p> : selectableStaff.length === 0 ? <p className="text-sm text-muted-foreground">No eligible active staff members.</p> : <div className="max-h-48 space-y-1 overflow-auto">{selectableStaff.map((staff) => <label key={staff.id} className="flex min-h-[44px] sm:min-h-0 items-center gap-2 rounded p-2 text-sm hover:bg-muted"><input type="checkbox" checked={selected.includes(staff.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, staff.id] : current.filter((id) => id !== staff.id))} />{staff.name}{staff.role ? <span className="text-xs text-muted-foreground">({staff.role.replace(/_/g, " ")})</span> : null}</label>)}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="min-h-[44px] sm:min-h-0 rounded-md border px-3 py-2 text-sm" onClick={() => { setOpen(false); setSelected([]); }}>Cancel</button><button type="button" disabled={!selected.length || isMutating} className="min-h-[44px] sm:min-h-0 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50" onClick={() => void submit()}>{isMutating ? "Saving…" : action === "add" ? "Add selected" : "Remove selected"}</button></div>
      </div>}
      {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
    </section>
  );
}
