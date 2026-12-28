import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AddManualActivityDialog } from "@/components/leads/activity/AddManualActivityDialog";
import { useLeadCollaboration } from "@/hooks/useLeadCollaboration";
import type { LeadPhoneDuplicateResult } from "@/lib/leadDuplicateCheck";
import type { CollaborationStatus } from "@/lib/leadCollaboration";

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
  const [localRequestStatus, setLocalRequestStatus] = useState<CollaborationStatus | null>(null);
  const [message, setMessage] = useState("");
  /** REVIEW FIX: the optional note travels with the request RPC. */
  const [requestNote, setRequestNote] = useState("");
  // REVIEW FIX #5: open/lead changes reset every piece of dialog state — a
  // stale "sent" banner or half-typed note from the previous match must
  // never leak into the next one.
  useEffect(() => {
    if (open) {
      setMessage("");
      setRequestNote("");
      setActivityOpen(false);
      setLocalRequestStatus(null);
    }
  }, [open]);
  useEffect(() => {
    setMessage("");
    setRequestNote("");
    setActivityOpen(false);
    setLocalRequestStatus(null);
  }, [leadId]);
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
      const result = await requestCollaboration({ id: leadId, message: requestNote.trim() || null });
      setLocalRequestStatus("pending");
      setMessage(result.alreadyPending ? "A collaboration request is already pending." : "Collaboration request sent.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not request collaboration.");
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[480px] z-[110]" overlayClassName="z-[110]">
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
            {/* REVIEW FIX #5: pending and denied-cooldown states are always
                visible — the user must never guess why the request button is
                hidden or when they may ask again. */}
            {match.isMine === false && match.collaborationStatus === "pending" && (
              <p role="status" className="text-sm font-medium text-amber-700">Collaboration request pending approval</p>
            )}
            {match.isMine === false && match.collaborationStatus === "denied_cooldown" && (
              <p role="status" className="text-sm font-medium text-destructive">Collaboration request denied — 24-hour cooldown active</p>
            )}
            <div className="flex flex-wrap gap-2">
              {leadId && <Button type="button" onClick={() => { onOpenChange(false); setActivityOpen(true); }}>Log Activity</Button>}
              {requestAllowed && <Button type="button" variant="outline" disabled={isMutating} onClick={() => void requestAccess()}>
                {isMutating ? "Sending…" : "Request Collaboration"}
              </Button>}
            </div>
            {requestAllowed && (
              <Textarea
                rows={2}
                value={requestNote}
                onChange={(event) => setRequestNote(event.target.value)}
                placeholder="Optional message to the lead owner"
                aria-label="Collaboration request message"
              />
            )}
            {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
          </div>}
        </DialogContent>
      </Dialog>
      {leadId && <AddManualActivityDialog
        collaborationStatus={localRequestStatus ?? match?.collaborationStatus ?? null}
        open={activityOpen}
        onOpenChange={setActivityOpen}
        leadId={leadId}
        entrySource="duplicate_gate"
        blindDrop
        onLogged={() => { setActivityOpen(false); onOpenChange(false); }}
      />}
    </>
  );
}
