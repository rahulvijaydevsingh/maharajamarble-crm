import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AddManualActivityDialog } from "@/components/leads/activity/AddManualActivityDialog";
import { useLeadCollaboration } from "@/hooks/useLeadCollaboration";
import type { LeadPhoneDuplicateResult } from "@/lib/leadDuplicateCheck";

interface DuplicateLeadActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  match: LeadPhoneDuplicateResult | null;
}

function displayToken(value: string | null): string {
  if (!value) return "Lead";
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function DuplicateLeadActionDialog({ open, onOpenChange, match }: DuplicateLeadActionDialogProps) {
  const leadId = match?.matchedLeadId ?? null;
  const { requestCollaboration, isMutating } = useLeadCollaboration(leadId);
  const [activityOpen, setActivityOpen] = useState(false);
  const [message, setMessage] = useState("");
  const requestAllowed = Boolean(
    match && match.isMine === false &&
    match.collaborationStatus !== "owner" &&
    match.collaborationStatus !== "collaborator" &&
    match.collaborationStatus !== "task_access" &&
    match.collaborationStatus !== "pending" &&
    match.collaborationStatus !== "denied_cooldown"
  );

  const requestAccess = async () => {
    if (!leadId) return;
    setMessage("");
    try {
      const result = await requestCollaboration({ id: leadId });
      setMessage(result.alreadyPending ? "A collaboration request is already pending." : "Collaboration request sent.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not request collaboration.");
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Existing lead match</DialogTitle>
            <DialogDescription>
              {match?.assignedTo
                ? `Exists — Assigned to ${match.assignedTo}`
                : "An existing lead matches this phone number."}
            </DialogDescription>
          </DialogHeader>
          {match && <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {displayToken(match.matchScope)}{match.status ? ` · ${displayToken(match.status)}` : ""}
              {match.matchedOn ? ` · matched on ${displayToken(match.matchedOn)}` : ""}
            </p>
            <div className="flex flex-wrap gap-2">
              {leadId && <Button type="button" onClick={() => { onOpenChange(false); setActivityOpen(true); }}>Log Activity</Button>}
              {requestAllowed && <Button type="button" variant="outline" disabled={isMutating} onClick={() => void requestAccess()}>
                {isMutating ? "Sending…" : "Request Collaboration"}
              </Button>}
            </div>
            {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
          </div>}
        </DialogContent>
      </Dialog>
      {leadId && <AddManualActivityDialog
        open={activityOpen}
        onOpenChange={setActivityOpen}
        leadId={leadId}
        blindDrop
        onLogged={() => { setActivityOpen(false); onOpenChange(false); }}
      />}
    </>
  );
}
