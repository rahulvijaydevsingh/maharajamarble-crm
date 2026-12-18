import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/hooks/usePermissions";
import { useLeadCollaboration } from "@/hooks/useLeadCollaboration";

function isLeadOwner(assignedTo: string | null | undefined, fullName: string | null | undefined, email: string | null | undefined): boolean {
  const owner = String(assignedTo ?? "").trim().toLocaleLowerCase();
  if (!owner) return false;
  return [fullName, email].some((value) => String(value ?? "").trim().toLocaleLowerCase() === owner);
}

export function LeadCollaborationBanner({ leadId, assignedTo }: { leadId: string; assignedTo?: string | null }) {
  const { profile } = useAuth();
  const { role } = usePermissions();
  const { requests, isLoading, respondToRequest } = useLeadCollaboration(leadId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = role === "admin" || role === "super_admin";
  const canManage = isAdmin || isLeadOwner(assignedTo, profile?.full_name, profile?.email);
  const pending = canManage ? requests.filter((request) => request.status === "pending") : [];

  if (!canManage || isLoading || pending.length === 0) return null;

  const decide = async (requestId: string, decision: "approved" | "denied") => {
    setBusyId(requestId);
    setError(null);
    try {
      await respondToRequest({ requestId, decision });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the collaboration request.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3" aria-label="Pending collaboration requests">
      <h3 className="text-sm font-semibold">Collaboration requests ({pending.length})</h3>
      {pending.map((request) => (
        <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-white p-3">
          <div className="min-w-0">
            <p className="font-medium">{request.requester_name}</p>
            <p className="text-xs text-muted-foreground">Requested {new Date(request.created_at).toLocaleString()}</p>
            {request.message && <p className="mt-1 text-sm whitespace-pre-wrap">{request.message}</p>}
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busyId === request.id} onClick={() => void decide(request.id, "approved")} className="min-h-[44px] sm:min-h-0 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">Approve</button>
            <button type="button" disabled={busyId === request.id} onClick={() => void decide(request.id, "denied")} className="min-h-[44px] sm:min-h-0 rounded-md border px-3 py-2 text-sm disabled:opacity-50">Deny</button>
          </div>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
