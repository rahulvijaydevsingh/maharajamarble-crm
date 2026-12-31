import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, Share2, Users, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { useAuth } from "@/contexts/AuthContext";
import {
  SHAREABLE_STAFF_ROLES,
  shareCrmEntities,
  type ShareAccessPreset,
  type ShareEntityType,
} from "@/lib/crmShare";

export interface ShareCrmTargetItem {
  id: string;
  label: string;
}

export interface ShareCrmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entityType: ShareEntityType;
  items: ShareCrmTargetItem[];
  /** True when the signed-in actor may grant temporary/permanent access. */
  canGrantAccess: boolean;
  onShared?: () => void;
  /** Optional single-item deep link for the secondary "Copy link" action. */
  copyUrl?: string | null;
}

const DURATION_OPTIONS: Array<{ value: ShareAccessPreset; label: string }> = [
  { value: "notify_only", label: "Notify & chat only" },
  { value: "24h", label: "24 hours" },
  { value: "3d", label: "3 days" },
  { value: "7d", label: "7 days" },
  { value: "custom", label: "Custom IST" },
  { value: "permanent", label: "Permanent" },
];

export function ShareCrmDialog({
  open,
  onOpenChange,
  entityType,
  items,
  canGrantAccess,
  onShared,
  copyUrl,
}: ShareCrmDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const { staffMembers, loading: staffLoading } = useActiveStaff();
  const [recipientIds, setRecipientIds] = useState<string[]>([]);
  const [isUrgent, setIsUrgent] = useState(false);
  const [note, setNote] = useState("");
  const [preset, setPreset] = useState<ShareAccessPreset>("notify_only");
  const [customDate, setCustomDate] = useState("");
  const [customTime, setCustomTime] = useState("14:00");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleStaff = useMemo(
    () =>
      staffMembers.filter((staff) => {
        if (staff.id === user?.id) return false;
        const role = String(staff.role ?? "").trim().toLowerCase();
        if (role === "sales_viewer" || role === "viewer") return false;
        if (role && !SHAREABLE_STAFF_ROLES.has(role)) return false;
        return true;
      }),
    [staffMembers, user?.id],
  );

  useEffect(() => {
    if (!open) return;
    setRecipientIds([]);
    setIsUrgent(false);
    setNote("");
    setPreset("notify_only");
    setCustomDate("");
    setCustomTime("14:00");
    setError(null);
    setSubmitting(false);
  }, [open]);

  useEffect(() => {
    if (!canGrantAccess && preset !== "notify_only") setPreset("notify_only");
  }, [canGrantAccess, preset]);

  const toggleRecipient = (id: string) => {
    setRecipientIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  const title =
    items.length > 1 ? "BULK SHARE" : entityType === "lead" ? "SHARE LEAD" : "SHARE TASK";
  const singleItem = items.length === 1 ? items[0] : null;

  const handleCopyLink = async () => {
    if (!singleItem || !copyUrl) return;
    try {
      await navigator.clipboard.writeText(copyUrl);
      toast({ title: "Link copied" });
    } catch {
      setError("Could not copy the link. Please copy it from the address bar.");
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (recipientIds.length === 0) {
      setError("Select at least one recipient.");
      return;
    }
    if (preset === "custom" && canGrantAccess && (!customDate || !customTime)) {
      setError("Choose both an expiry date and time (IST).");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await shareCrmEntities({
        entityType,
        entityIds: items.map((item) => item.id),
        recipientUserIds: recipientIds,
        note,
        isUrgent,
        preset: canGrantAccess ? preset : "notify_only",
        customDateIst: customDate,
        customTimeIst: customTime,
      });
      if (result.success !== true) {
        setError("Could not complete share. Please try again.");
        return;
      }
      const extras: string[] = [];
      if (result.skippedRecipientCount > 0) {
        extras.push(`${result.skippedRecipientCount} recipient${result.skippedRecipientCount === 1 ? "" : "s"} skipped`);
      }
      if (result.accessGrantsSkipped > 0) {
        extras.push(`${result.accessGrantsSkipped} access grant${result.accessGrantsSkipped === 1 ? "" : "s"} skipped`);
      }
      toast({
        title: items.length > 1 ? "Items shared" : `${entityType === "lead" ? "Lead" : "Task"} shared`,
        description: `Shared with ${result.recipientCount || recipientIds.length} staff member${(result.recipientCount || recipientIds.length) === 1 ? "" : "s"}.${extras.length ? ` ${extras.join(" · ")}.` : ""}`,
      });
      onOpenChange(false);
      onShared?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not share. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="z-[115] max-w-2xl max-h-[90vh] p-0 overflow-hidden flex flex-col rounded-[10px] gap-0 [&>button]:hidden"
        overlayClassName="z-[115]"
      >
        <div className="min-h-[44px] sm:h-[40px] shrink-0 bg-primary text-primary-foreground border-t-2 border-t-accent px-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center rounded-full bg-accent/20 text-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
              {title}
            </span>
            <DialogTitle className="text-sm font-semibold text-primary-foreground truncate">
              {singleItem ? singleItem.label : `${items.length} items`}
            </DialogTitle>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Close share dialog"
            className="min-w-[44px] min-h-[44px] sm:min-w-[28px] sm:min-h-[28px] inline-flex items-center justify-center rounded-md hover:bg-primary-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-primary"
          >
            <X className="h-4 w-4 pointer-events-none" />
          </button>
        </div>

        <DialogDescription className="sr-only">
          Share CRM records with active staff, optionally grant time-bound access, and mark as urgent.
        </DialogDescription>

        <div className="flex-1 overflow-y-auto p-4 space-y-4" style={{ backgroundColor: "hsl(var(--card))" }}>
          {!singleItem && (
            <div className="space-y-1">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Items ({items.length})
              </div>
              <ul className="max-h-28 overflow-y-auto rounded-md border border-border divide-y divide-border text-sm">
                {items.map((item) => (
                  <li key={item.id} className="px-2.5 py-1.5 truncate">{item.label}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />
              Recipients ({recipientIds.length})
            </div>
            {staffLoading ? (
              <p className="text-sm text-muted-foreground">Loading active staff…</p>
            ) : eligibleStaff.length === 0 ? (
              <p className="text-sm text-muted-foreground">No eligible active staff members.</p>
            ) : (
              <div className="max-h-44 overflow-y-auto rounded-md border border-border divide-y divide-border">
                {eligibleStaff.map((staff) => {
                  const checked = recipientIds.includes(staff.id);
                  return (
                    <label
                      key={staff.id}
                      className="min-h-[44px] px-2.5 py-2 flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleRecipient(staff.id)}
                        aria-label={`Select ${staff.name}`}
                      />
                      <span className="flex-1 min-w-0 truncate">{staff.name}</span>
                      {staff.role ? (
                        <span className="text-[11px] text-muted-foreground shrink-0">
                          {staff.role.replace(/_/g, " ")}
                        </span>
                      ) : null}
                      {checked ? <Check className="h-3.5 w-3.5 text-primary shrink-0" /> : null}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            aria-pressed={isUrgent}
            onClick={() => setIsUrgent((value) => !value)}
            className={`w-full min-h-[44px] rounded-md border px-3 py-2 flex items-center gap-2 text-sm font-medium text-left transition-colors ${
              isUrgent
                ? "border-destructive bg-destructive/10 text-destructive"
                : "border-border bg-background text-foreground hover:bg-muted/50"
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="flex-1">Special Attention (urgent)</span>
            <span className="text-[11px] font-semibold">{isUrgent ? "ON" : "OFF"}</span>
          </button>

          <div className="space-y-1.5">
            <label htmlFor="share-crm-note" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Note (optional)
            </label>
            <textarea
              id="share-crm-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Add context for the recipients…"
              className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Access Duration
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Access duration">
              {DURATION_OPTIONS.map((option) => {
                const disabled = option.value !== "notify_only" && !canGrantAccess;
                const active = preset === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() => setPreset(option.value)}
                    className={`min-h-[44px] px-3 rounded-md border text-xs font-medium transition-colors ${
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background border-border text-foreground hover:bg-muted/50"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {preset === "custom" && canGrantAccess ? (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>Expiry date (IST)</span>
                  <input
                    type="date"
                    value={customDate}
                    onChange={(event) => setCustomDate(event.target.value)}
                    className="w-full min-h-[44px] rounded-md border border-border bg-background px-2 text-sm text-foreground"
                  />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>Expiry time (IST)</span>
                  <input
                    type="time"
                    value={customTime}
                    onChange={(event) => setCustomTime(event.target.value)}
                    className="w-full min-h-[44px] rounded-md border border-border bg-background px-2 text-sm text-foreground"
                  />
                </label>
              </div>
            ) : null}
            {!canGrantAccess ? (
              <p className="text-xs text-muted-foreground">
                Only admins, managers, lead owners, and task assignees for non-lead tasks can grant access.
                You can still share notifications and chat messages.
              </p>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="text-sm font-medium text-destructive">{error}</p>
          ) : null}
        </div>

        <div className="shrink-0 border-t border-border p-3 flex flex-wrap items-center justify-end gap-2">
          {singleItem && copyUrl ? (
            <Button type="button" variant="outline" onClick={() => void handleCopyLink()} disabled={submitting}>
              <Copy className="h-4 w-4 mr-1.5" />
              Copy link
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={submitting || recipientIds.length === 0}>
            {submitting ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <Share2 className="h-4 w-4 mr-1.5" />
            )}
            Share
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
