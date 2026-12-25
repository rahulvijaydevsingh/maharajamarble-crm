import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Camera, Check, Loader2, MapPin, Paperclip, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { createAttemptKey, recordLeadActionAttempt, sanitizeAttemptError, type LeadAttemptEntrySource, type LeadAttemptOutcome } from "@/lib/leadActionAttempts";
import { MANUAL_ACTIVITY_TYPES } from "@/constants/activityLogConstants";
import {
  MANUAL_ACTIVITY_MAX_FILES,
  MOBILE_QUICK_NOTE_CHIPS,
  submitManualActivity,
  validateManualActivityInput,
  type ManualActivityEntityType,
} from "@/lib/manualActivityService";
import { buildCrossOwnerAttachmentPath, logCrossOwnerLeadActivity, type CrossOwnerActivityAttachment, type CollaborationStatus } from "@/lib/leadCollaboration";

/**
 * The manual activity types the mobile sheet may file.
 *
 * `site_visit` is deliberately NOT offered here: a mobile site visit has to
 * go through the audited Log Visit sheet, which captures a live GPS fix and a
 * watermarked photo. A sheet entry would carry no location audit at all.
 */
const MOBILE_ACTIVITY_TYPES = MANUAL_ACTIVITY_TYPES.filter((item) => item.value !== "site_visit");

function toLocalDateTimeInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export interface MobileAddActivitySheetProps {
  open: boolean;
  entityType: ManualActivityEntityType;
  entityId: string;
  entityName: string;
  onOpenChange: (open: boolean) => void;
  onLogged?: () => void;
  /**
   * Opens the audited Log Visit sheet. When it is not provided the sheet
   * simply does not offer the site-visit shortcut.
   */
  onSwitchToLogVisit?: () => void;
  blindDrop?: boolean;
  collaborationStatus?: CollaborationStatus | null;
  entrySource?: LeadAttemptEntrySource;
}

export function MobileAddActivitySheet({
  open,
  entityType,
  entityId,
  entityName,
  onOpenChange,
  onLogged,
  onSwitchToLogVisit,
  blindDrop = false,
  collaborationStatus = null,
  entrySource = "mobile_quick_add",
}: MobileAddActivitySheetProps) {
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const [activityType, setActivityType] = useState<string>("phone_call");
  const [description, setDescription] = useState("");
  const [activityDateTime, setActivityDateTime] = useState(() => toLocalDateTimeInput(new Date()));
  const [showBackdate, setShowBackdate] = useState(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestCollaboration, setRequestCollaboration] = useState(false);
  const [requestMessage, setRequestMessage] = useState("");
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setActivityType("phone_call");
    setDescription("");
    setActivityDateTime(toLocalDateTimeInput(new Date()));
    setShowBackdate(false);
    setAttachments([]);
    setError(null);
    setRequestCollaboration(false);
    setRequestMessage("");
  }, [open, entityId]);

  const selectedActivity = useMemo(
    () => MOBILE_ACTIVITY_TYPES.find((item) => item.value === activityType),
    [activityType],
  );

  const addQuickNote = (note: string) => {
    setDescription((current) => current.trim() ? current.trim() + "\n" + note : note);
    setError(null);
  };

  const handleFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (attachments.length + files.length > MANUAL_ACTIVITY_MAX_FILES) {
      setError("You can attach a maximum of " + MANUAL_ACTIVITY_MAX_FILES + " files.");
      return;
    }
    setAttachments((current) => [...current, ...files]);
    setError(null);
  };

  const handleSubmit = async () => {
    if (submitLockRef.current) return;
    const timestamp = new Date(activityDateTime);
    const attemptKey = entityType === "lead" && user?.id ? createAttemptKey() : null;
    const recordAttempt = (
      outcome: LeadAttemptOutcome,
      details: {
        activityId?: string | null;
        failureCode?: string | null;
        failureMessage?: string | null;
      } = {},
    ) => {
      if (!attemptKey || entityType !== "lead" || !user?.id) return;
      void recordLeadActionAttempt({
        userId: user.id,
        leadId: entityId,
        attemptKey,
        attemptType: "manual_activity",
        entrySource,
        outcome,
        activityType,
        blindDrop,
        clientTimestamp: Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : new Date().toISOString(),
        ...details,
      });
    };
    const validation = validateManualActivityInput({
      activityType,
      description,
      activityTimestamp: timestamp,
      attachments,
    });
    if (!validation.valid) {
      recordAttempt("submit_failed", sanitizeAttemptError(new Error(validation.message || "Check the activity details.")));
      setError(validation.message || "Check the activity details.");
      return;
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      let activityId: string | null = null;
      if (blindDrop) {
        if (entityType !== "lead" || !user?.id) throw new Error("Sign in to log activity on this lead.");
        const uploaded: CrossOwnerActivityAttachment[] = [];
        try {
          for (const file of attachments) {
            const safeName = `${crypto.randomUUID()}-${file.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
            const filePath = buildCrossOwnerAttachmentPath(entityId, user.id, safeName);
            const { error: uploadError } = await supabase.storage.from("crm-attachments").upload(filePath, file, { upsert: false, contentType: file.type || "application/octet-stream" });
            if (uploadError) throw uploadError;
            uploaded.push({ id: crypto.randomUUID(), file_path: filePath, file_name: file.name, mime_type: file.type || "application/octet-stream", file_size: file.size });
          }
          const blindResult = await logCrossOwnerLeadActivity({
            leadId: entityId,
            activityType: activityType as "phone_call" | "meeting" | "email_sent" | "custom_note" | "showroom_visit",
            title: selectedActivity?.label || activityType,
            description: description.trim(),
            metadata: { manual_entry: true, cross_owner_drop: true, source: "mobile_activity_sheet" },
            activityTimestamp: timestamp.toISOString(),
            attachments: uploaded,
            requestCollab: requestCollaboration,
            requestMessage: requestCollaboration ? requestMessage.trim() || null : null,
          });
          activityId = blindResult.activityId;
        } catch (uploadOrLogError) {
          if (uploaded.length) await supabase.storage.from("crm-attachments").remove(uploaded.map((attachment) => attachment.file_path));
          throw uploadOrLogError;
        }
      } else {
        const manualActivity = await submitManualActivity({
          entityType,
          entityId,
          entityName,
          activityType,
          description: description.trim(),
          activityTimestamp: timestamp.toISOString(),
          attachments,
          userId: user?.id ?? null,
          userEmail: user?.email ?? null,
          profileFullName: profile?.full_name ?? null,
          metadata: { manual_entry: true, source: "mobile_activity_sheet" },
        });
        activityId = typeof manualActivity?.id === "string" ? manualActivity.id : null;
      }
      recordAttempt("succeeded", { activityId });
      toast({ title: "Activity logged", description: (selectedActivity?.label || "Activity") + " saved for " + entityName + "." });
      onLogged?.();
      setRequestCollaboration(false);
      setRequestMessage("");
      onOpenChange(false);
    } catch (submitError) {
      recordAttempt("submit_failed", sanitizeAttemptError(submitError));
      setError(submitError instanceof Error ? submitError.message : "The activity could not be saved.");
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/55" role="presentation">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-add-activity-title"
        className="w-full max-h-[94dvh] overflow-y-auto rounded-t-[20px] bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-4"
      >
        <header className="flex items-center justify-between gap-3">
          <div>
            <h2 id="mobile-add-activity-title" className="text-lg font-bold text-[#1A1A2E]">Log Activity</h2>
            <p className="text-xs text-[#64748B] truncate">{entityName}</p>
          </div>
          <button type="button" onClick={() => onOpenChange(false)} aria-label="Close activity sheet" className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center bg-[#F3F4F5] text-[#1A1A2E]">
            <X className="h-5 w-5" />
          </button>
        </header>

        {onSwitchToLogVisit ? (
          <button
            type="button"
            onClick={onSwitchToLogVisit}
            className="w-full min-h-[44px] rounded-[12px] border border-[#C9A84C] bg-[#FFF9E8] px-3 text-xs font-semibold text-[#1A1A2E] flex items-center justify-center gap-2"
          >
            <MapPin className="h-4 w-4" /> Logging a Site Visit? Use Log Visit (GPS + Photo)
          </button>
        ) : null}

        <div className="grid grid-cols-3 gap-2">
          {MOBILE_ACTIVITY_TYPES.map((item) => {
            const Icon = item.icon;
            const active = activityType === item.value;
            return (
              <button
                key={item.value}
                type="button"
                onClick={() => setActivityType(item.value)}
                className={"min-h-[76px] rounded-[12px] border p-2 flex flex-col items-center justify-center gap-1 text-center " + (active ? "border-[#C9A84C] bg-[#FFF9E8] text-[#1A1A2E]" : "border-[#E2E8F0] bg-white text-[#475569]")}
              >
                <Icon className="h-5 w-5" />
                <span className="text-[11px] font-semibold leading-tight">{item.label}</span>
                {active ? <Check className="h-3.5 w-3.5" /> : null}
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-bold text-[#1A1A2E]" htmlFor="mobile-activity-description">Description / Notes *</label>
          <div className="flex flex-wrap gap-2">
            {MOBILE_QUICK_NOTE_CHIPS.map((note) => (
              <button key={note} type="button" onClick={() => addQuickNote(note)} className="min-h-[44px] rounded-full border border-[#E2E8F0] px-3 text-[11px] font-medium text-[#475569]">
                {note}
              </button>
            ))}
          </div>
          <textarea
            id="mobile-activity-description"
            rows={4}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Add details (minimum 10 characters)…"
            className="w-full rounded-[12px] border border-[#CBD5E1] bg-white p-3 text-base text-[#1A1A2E]"
          />
          <p className="text-[11px] text-[#64748B]">{description.trim().length}/10 minimum characters</p>
        </div>

        <div className="rounded-[12px] border border-[#E2E8F0] p-3 space-y-2">
          <button type="button" onClick={() => setShowBackdate((value) => !value)} className="min-h-[44px] flex w-full items-center gap-2 text-sm font-semibold text-[#1A1A2E]">
            <CalendarClock className="h-4 w-4" />
            <span>Backdate date/time</span>
            <span className="ml-auto text-xs text-[#64748B]">{showBackdate ? "Hide" : "Now"}</span>
          </button>
          {showBackdate ? (
            <input
              type="datetime-local"
              value={activityDateTime}
              onChange={(event) => setActivityDateTime(event.target.value)}
              className="min-h-[48px] w-full rounded-[10px] border border-[#CBD5E1] px-3 text-base"
            />
          ) : null}
        </div>

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label htmlFor="mobile-activity-files" className="flex min-h-[48px] items-center justify-center gap-2 rounded-[12px] border border-dashed border-[#94A3B8] text-sm font-semibold text-[#334155]">
              <Paperclip className="h-4 w-4" />
              <span>Attach files</span>
            </label>
            <label htmlFor="mobile-activity-camera" className="flex min-h-[48px] items-center justify-center gap-2 rounded-[12px] border border-dashed border-[#C9A84C] bg-[#FFF9E8] text-sm font-semibold text-[#1A1A2E]">
              <Camera className="h-4 w-4" />
              <span>Take photo</span>
            </label>
          </div>
          <input id="mobile-activity-files" type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif" onChange={handleFiles} className="sr-only" />
          <input id="mobile-activity-camera" type="file" accept="image/*" capture="environment" onChange={handleFiles} className="sr-only" />
          {attachments.length ? (
            <ul className="space-y-1">
              {attachments.map((file, index) => (
                <li key={index} className="flex items-center gap-2 rounded-lg bg-[#F8F9FA] px-3 py-2 text-xs">
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <button type="button" aria-label={"Remove " + file.name} onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))} className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#64748B]"><X className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {blindDrop && collaborationStatus !== "pending" && collaborationStatus !== "denied_cooldown" ? <div className="rounded-[12px] border border-[#E2E8F0] p-3 space-y-2">
          <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={requestCollaboration} onChange={(event) => setRequestCollaboration(event.target.checked)} />Also request collaboration</label>
          {requestCollaboration ? <textarea rows={2} value={requestMessage} onChange={(event) => setRequestMessage(event.target.value)} placeholder="Optional message to the lead owner" className="w-full rounded-[10px] border border-[#CBD5E1] p-3 text-base" /> : null}
        </div> : null}
        {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</p> : null}
        <button type="button" onClick={() => void handleSubmit()} disabled={isSubmitting} className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[12px] bg-[#C9A84C] text-base font-bold text-[#1A1A2E] disabled:opacity-60">
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isSubmitting ? "Saving activity…" : "Save Activity"}
        </button>
      </section>
    </div>
  );
}
