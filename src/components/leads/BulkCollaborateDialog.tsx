import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { useAuth } from "@/contexts/AuthContext";
import { useLeadCollaboration } from "@/hooks/useLeadCollaboration";
import { useToast } from "@/hooks/use-toast";
import type { CollaborationRoleTag } from "@/lib/leadCollaboration";

const WORKING_ROLES = new Set(["admin", "super_admin", "manager", "sales_user", "field_agent"]);

export function BulkCollaborateDialog({ open, onOpenChange, leadIds, onSuccess }: { open: boolean; onOpenChange: (open: boolean) => void; leadIds: string[]; onSuccess?: () => void }) {
  const { staffMembers, loading } = useActiveStaff();
  // REVIEW FIX: the signed-in user must never appear in the staff pool —
  // adding yourself as a collaborator on leads you already access is a
  // self-authorization the server rejects for every selected lead.
  const { profile } = useAuth();
  const { manageCollaborators, isMutating } = useLeadCollaboration(null);
  const { toast } = useToast();
  const [action, setAction] = useState<"add" | "remove">("add");
  const [roleTag, setRoleTag] = useState<CollaborationRoleTag>("collaborator");
  const [selected, setSelected] = useState<string[]>([]);
  const staff = useMemo(
    () => staffMembers.filter((member) => WORKING_ROLES.has(String(member.role ?? "").toLowerCase()) && member.id !== profile?.id),
    [staffMembers, profile?.id],
  );
  const submit = async () => {
    if (!leadIds.length || !selected.length) return;
    try {
      const result = await manageCollaborators({ leadIds, userIds: selected, action, roleTag });
      toast({ title: `Collaboration updated: ${result.affectedLeads} lead${result.affectedLeads === 1 ? "" : "s"}`, description: `${result.addedCount} added · ${result.removedCount} removed${result.skippedLeadIds.length ? ` · ${result.skippedLeadIds.length} skipped (not owner/admin or unavailable)` : ""}` });
      setSelected([]);
      onOpenChange(false);
      // REVIEW FIX: the table clears its stale selection after a successful
      // bulk grant so the "Bulk Actions (N)" chip never outlives the action.
      onSuccess?.();
    } catch (error) {
      toast({ title: "Could not update collaborators", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    }
  };
  return <Dialog open={open} onOpenChange={(next) => { if (!isMutating) onOpenChange(next); }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Bulk Collaborate</DialogTitle><DialogDescription>Update collaborator access for {leadIds.length} selected lead(s). The server skips leads you cannot manage.</DialogDescription></DialogHeader>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-sm"><input type="radio" checked={action === "add"} onChange={() => setAction("add")} />Add</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" checked={action === "remove"} onChange={() => setAction("remove")} />Remove</label>
          {action === "add" && <select aria-label="Collaborator role tag" className="rounded-md border bg-background px-2 py-1 text-sm" value={roleTag} onChange={(event) => setRoleTag(event.target.value as CollaborationRoleTag)}><option value="collaborator">Collaborator</option><option value="field_support">Field support</option><option value="showroom_assist">Showroom assist</option></select>}
        </div>
        {loading ? <p className="text-sm text-muted-foreground">Loading active staff…</p> : <div className="max-h-64 space-y-1 overflow-auto rounded-md border p-2">{staff.map((member) => <label key={member.id} className="flex items-center justify-between gap-3 rounded px-2 py-1.5 text-sm hover:bg-muted"><span>{member.name}</span><span className="flex items-center gap-2"><span className="text-xs text-muted-foreground">{member.role?.replace(/_/g, " ")}</span><input type="checkbox" checked={selected.includes(member.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id))} /></span></label>)}</div>}
        <p className="text-xs text-muted-foreground">{selected.length} staff selected · {leadIds.length} leads selected</p>
      </div>
      <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)} disabled={isMutating}>Cancel</Button><Button onClick={() => void submit()} disabled={loading || !selected.length || !leadIds.length || isMutating}>{isMutating ? "Saving…" : `${action === "add" ? "Add" : "Remove"} Collaborators`}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
