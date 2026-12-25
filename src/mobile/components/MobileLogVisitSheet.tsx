import React, { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Loader2, MapPin, RefreshCw, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { createAttemptKey, enqueueLeadActionAttemptOffline, recordLeadActionAttempt, sanitizeAttemptError, type LeadAttemptOutcome } from "@/lib/leadActionAttempts";
import { supabase } from "@/integrations/supabase/client";
import { resolveCanonicalActivityActorName } from "@/lib/activityAttribution";
import {
  captureVerifiedVisitLocation,
  evaluateSiteVisitAudit,
  fetchSameDayStaffLocationAnchor,
  fillMissingEntityPlusCode,
  isVisitGpsSampleFresh,
  validateLiveVisitPhotoRecency,
  type SiteVisitLocationAudit,
  type VisitLocationCaptureResult,
} from "@/lib/visitAudit";
import { compressAndWatermarkVisitPhotoWithStatus } from "@/lib/visitWatermark";
import { MANUAL_ACTIVITY_MAX_FILE_BYTES, submitManualActivity } from "@/lib/manualActivityService";
import { readExifCaptureTime, readExifGps, revokePreviewUrl } from "@/mobile/lib/photoPipeline";
import { buildCrossOwnerAttachmentPath, logCrossOwnerLeadActivity, type CrossOwnerActivityAttachment, type CollaborationStatus } from "@/lib/leadCollaboration";

export interface MobileLogVisitSheetProps {
  open: boolean;
  entityType: "lead" | "professional";
  entityId: string;
  entityName: string;
  existingPlusCode?: string | null;
  onOpenChange: (open: boolean) => void;
  onLogged?: () => void;
  blindDrop?: boolean;
  collaborationStatus?: CollaborationStatus | null;
  entrySource?: "duplicate_gate" | "lead_profile" | "mobile_quick_add";
}

export function MobileLogVisitSheet({
  open,
  entityType,
  entityId,
  entityName,
  existingPlusCode,
  onOpenChange,
  onLogged,
  blindDrop = false,
  collaborationStatus = null,
  entrySource = "lead_profile",
}: MobileLogVisitSheetProps) {
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const [location, setLocation] = useState<VisitLocationCaptureResult | null>(null);
  const [isCapturingGps, setIsCapturingGps] = useState(false);
  const [watermarkedPhoto, setWatermarkedPhoto] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [exifGps, setExifGps] = useState<{ latitude: number; longitude: number } | null>(null);
  const [note, setNote] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestCollaboration, setRequestCollaboration] = useState(false);
  const [requestMessage, setRequestMessage] = useState("");
  const mountedPreviewUrl = useRef<string | null>(null);
  /** False once the sheet is unmounted — no state update may follow. */
  const mountedRef = useRef(true);
  /** Synchronous guard against two submit handlers running before React rerenders. */
  const submitLockRef = useRef(false);
  /** Incremented for every GPS capture so a late fix is ignored. */
  const gpsRequestIdRef = useRef(0);
  /** Incremented for every photo capture so a late photo is ignored. */
  const photoRequestIdRef = useRef(0);
  /** Whether the IST stamp could be burned into the prepared photo. */
  const [watermarkApplied, setWatermarkApplied] = useState(true);
  const watermarkAppliedRef = useRef(true);
  const attemptKeyRef = useRef<string | null>(null);
  const attemptLeadIdRef = useRef<string | null>(null);
  const succeededRef = useRef(false);

  const recordVisitAttempt = (
    outcome: LeadAttemptOutcome,
    details: {
      activityId?: string | null;
      activityType?: string | null;
      gpsPlusCode?: string | null;
      gpsAccuracyM?: number | null;
      failureCode?: string | null;
      failureMessage?: string | null;
      stageDetail?: { watermarkApplied?: boolean; gpsSampleCount?: number };
    } = {},
  ) => {
    if (entityType !== "lead" || !user?.id || !attemptKeyRef.current) return;
    void recordLeadActionAttempt({
      userId: user.id,
      leadId: entityId,
      attemptKey: attemptKeyRef.current,
      attemptType: "site_visit",
      entrySource,
      outcome,
      blindDrop,
      clientTimestamp: new Date().toISOString(),
      ...details,
    });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !succeededRef.current && attemptKeyRef.current) {
      recordVisitAttempt("abandoned");
      attemptKeyRef.current = null;
      attemptLeadIdRef.current = null;
    }
    onOpenChange(nextOpen);
  };

  const releasePreview = () => {
    if (mountedPreviewUrl.current) revokePreviewUrl(mountedPreviewUrl.current);
    mountedPreviewUrl.current = null;
    setPhotoPreviewUrl(null);
  };

  const acquireGps = async (keepPhoto: boolean = false) => {
    const requestId = ++gpsRequestIdRef.current;
    setIsCapturingGps(true);
    setLocation(null);
    if (!keepPhoto) {
      // A fresh sheet (or an explicit reset) starts photo state over. An
      // automatic re-lock keeps the captured photo and its EXIF so the user
      // does not lose their proof just because the GPS fix went stale.
      setWatermarkedPhoto(null);
      setExifGps(null);
      setWatermarkApplied(true);
      watermarkAppliedRef.current = true;
      releasePreview();
    }
    try {
      const result = await captureVerifiedVisitLocation();
      // A late fix must never overwrite a newer one, and an unmounted sheet
      // must not be updated at all.
      if (!mountedRef.current || requestId !== gpsRequestIdRef.current) return;
      setLocation(result);
      if (result.ok === true) {
        recordVisitAttempt("gps_locked", {
          gpsPlusCode: result.plusCode,
          gpsAccuracyM: result.bestSample.accuracy,
          stageDetail: { gpsSampleCount: result.sample2 ? 2 : 1 },
        });
      } else if (result.ok === false) {
        recordVisitAttempt("gps_failed", {
          failureCode: result.code,
          failureMessage: result.message,
        });
      }
    } finally {
      if (mountedRef.current && requestId === gpsRequestIdRef.current) setIsCapturingGps(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // The sheet is gone: every in-flight capture is invalidated and its
      // blob URL is released.
      mountedRef.current = false;
      gpsRequestIdRef.current += 1;
      photoRequestIdRef.current += 1;
      if (mountedPreviewUrl.current) revokePreviewUrl(mountedPreviewUrl.current);
      mountedPreviewUrl.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open || entityType !== "lead" || !user?.id) {
      const activeAttemptKey = attemptKeyRef.current;
      const activeLeadId = attemptLeadIdRef.current;
      if (activeAttemptKey && activeLeadId && user?.id && entityType === "lead" && !succeededRef.current) {
        void recordLeadActionAttempt({
          userId: user.id,
          leadId: activeLeadId,
          attemptKey: activeAttemptKey,
          attemptType: "site_visit",
          entrySource,
          outcome: "abandoned",
          blindDrop,
          clientTimestamp: new Date().toISOString(),
        });
      }
      attemptKeyRef.current = null;
      attemptLeadIdRef.current = null;
      return;
    }

    const previousAttemptKey = attemptKeyRef.current;
    const previousLeadId = attemptLeadIdRef.current;
    const alreadyOpened = previousAttemptKey !== null && previousLeadId === entityId;
    if (previousAttemptKey && previousLeadId && !alreadyOpened && !succeededRef.current) {
      void recordLeadActionAttempt({
        userId: user.id,
        leadId: previousLeadId,
        attemptKey: previousAttemptKey,
        attemptType: "site_visit",
        entrySource,
        outcome: "abandoned",
        blindDrop,
        clientTimestamp: new Date().toISOString(),
      });
    }
    const attemptKey = alreadyOpened && previousAttemptKey ? previousAttemptKey : createAttemptKey();
    attemptKeyRef.current = attemptKey;
    attemptLeadIdRef.current = entityId;
    if (!alreadyOpened) {
      succeededRef.current = false;
      void recordLeadActionAttempt({
        userId: user.id,
        leadId: entityId,
        attemptKey,
        attemptType: "site_visit",
        entrySource,
        outcome: "opened",
        blindDrop,
        clientTimestamp: new Date().toISOString(),
      });
    }

    const onPageHide = () => {
      if (attemptKeyRef.current !== attemptKey || succeededRef.current) return;
      enqueueLeadActionAttemptOffline({
        userId: user.id,
        leadId: entityId,
        attemptKey,
        attemptType: "site_visit",
        entrySource,
        outcome: "abandoned",
        blindDrop,
        clientTimestamp: new Date().toISOString(),
      });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      // StrictMode re-runs effects in development. Keep the active key across
      // that simulated cleanup; the next closed-state effect records abandon.
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [open, entityType, entityId, user?.id, entrySource, blindDrop]);

  useEffect(() => {
    if (!open) return;
    setWatermarkedPhoto(null);
    setExifGps(null);
    setNote("");
    setError(null);
    setRequestCollaboration(false);
    setRequestMessage("");
    setWatermarkApplied(true);
    watermarkAppliedRef.current = true;
    releasePreview();
    void acquireGps();
    return () => {
      // Closing the sheet (or switching the entity) invalidates every
      // in-flight capture so a late result never lands on a closed sheet.
      gpsRequestIdRef.current += 1;
      photoRequestIdRef.current += 1;
      releasePreview();
    };
  }, [open, entityId]);

  const handlePhotoCapture = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = event.target.files?.[0];
    event.target.value = "";
    if (!rawFile) return;
    const freshLocation = location && location.ok === true ? location : null;
    if (!freshLocation) {
      setError("Lock GPS before capturing the visit photo.");
      return;
    }
    if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
      // The fix went stale: automatically re-lock instead of dead-ending, and
      // keep whatever photo is already captured — freshness is enforced again
      // at submit time.
      recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired before photo capture." });
      void acquireGps(true);
      setError("GPS lock expired. Refreshing your GPS lock — capture the photo again once it is ready.");
      return;
    }
    const requestId = ++photoRequestIdRef.current;
    setWatermarkedPhoto(null);
    setExifGps(null);
    releasePreview();
    setError(null);
    try {
      const exif = await readExifGps(rawFile);
      if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
        if (!mountedRef.current || requestId !== photoRequestIdRef.current) return;
        recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired while preparing the photo." });
        void acquireGps(true);
        setError("GPS lock expired while preparing the photo. Refreshing your GPS lock — capture the photo again once it is ready.");
        return;
      }
      // The EXIF capture time is the authoritative one: a gallery photo whose
      // file timestamp was refreshed by the file picker would otherwise pass.
      const exifCapturedAtMs = await readExifCaptureTime(rawFile);
      const recency = validateLiveVisitPhotoRecency(rawFile.lastModified, exifCapturedAtMs);
      if (!recency.valid) {
        if (!mountedRef.current || requestId !== photoRequestIdRef.current) return;
        setWatermarkedPhoto(null);
        releasePreview();
        recordVisitAttempt("photo_rejected", sanitizeAttemptError(new Error(recency.message || "The photo is too old.")));
        setError(recency.message || "The photo is too old.");
        return;
      }
      setExifGps(exif ? { latitude: exif.latitude, longitude: exif.longitude } : null);
      const actorName = await resolveCanonicalActivityActorName({
        userId: user?.id,
        userEmail: user?.email,
        profileFullName: profile?.full_name,
      });
      if (!actorName || actorName === "System" || actorName === "Staff" || actorName === "Unknown") {
        throw new Error("Your staff profile needs a valid full name before a visit can be logged.");
      }
      const capturedAt = new Date();
      const watermarkResult = await compressAndWatermarkVisitPhotoWithStatus(rawFile, {
        plusCode: freshLocation.plusCode,
        staffName: actorName,
        capturedAt,
        accuracyM: freshLocation.bestSample.accuracy,
      });
      // A late photo must not touch the state of a sheet that was closed or
      // unmounted while the watermark was being burned in.
      if (!mountedRef.current || requestId !== photoRequestIdRef.current) return;
      if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
        recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired while preparing the photo." });
        void acquireGps(true);
        setError("GPS lock expired while preparing the photo. Refreshing your GPS lock — capture the photo again once it is ready.");
        return;
      }
      const watermarked = watermarkResult.file;
      if (watermarked.size > MANUAL_ACTIVITY_MAX_FILE_BYTES) {
        recordVisitAttempt("photo_rejected", { failureCode: "photo_too_large", failureMessage: "The prepared photo exceeded the 5 MB attachment limit." });
        setError("This photo is larger than 5 MB and could not be compressed on this device. Lower your camera resolution or retake the photo.");
        return;
      }
      watermarkAppliedRef.current = watermarkResult.watermarked;
      setWatermarkApplied(watermarkResult.watermarked);
      releasePreview();
      const previewUrl = URL.createObjectURL(watermarked);
      mountedPreviewUrl.current = previewUrl;
      setPhotoPreviewUrl(previewUrl);
      setWatermarkedPhoto(watermarked);
    } catch (photoError) {
      if (!mountedRef.current) return;
      recordVisitAttempt("photo_rejected", sanitizeAttemptError(photoError));
      setError(photoError instanceof Error ? photoError.message : "The visit photo could not be prepared.");
    }
  };

  const handleSubmit = async () => {
    if (submitLockRef.current) return;

    const freshLocation = location && location.ok === true ? location : null;
    if (!freshLocation) {
      setError("A verified live GPS fix is required before logging this visit.");
      return;
    }
    if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
      // Auto re-lock and KEEP the captured photo: the user should not have to
      // recapture their proof just because the submit tap came too late.
      recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired before visit submission." });
      void acquireGps(true);
      setError("GPS lock expired. Refreshing your GPS lock — submit again once it is ready.");
      return;
    }
    const proofPhoto = watermarkedPhoto;
    if (!proofPhoto) {
      setError("Capture a fresh camera photo to continue.");
      return;
    }
    // A failed watermark no longer blocks submission: on some Android WebViews
    // canvas.toBlob simply fails. The visit still carries its live GPS audit;
    // it is saved with `watermark_applied: false` and never earns the
    // "Verified on site" badge.
    if (!user?.id) {
      setError("A signed-in staff account is required to log a site visit.");
      return;
    }

    // Lock synchronously before the first await. State alone cannot stop two
    // taps in the same render frame from creating duplicate activity rows.
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    const capturedAt = new Date();
    try {
      const priorAnchor = await fetchSameDayStaffLocationAnchor(user.id);
      if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
        recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired while saving the visit." });
        void acquireGps(true);
        setError("GPS lock expired while saving. Refreshing your GPS lock — submit again once it is ready.");
        return;
      }
      const audit: SiteVisitLocationAudit = evaluateSiteVisitAudit({
        sample1: freshLocation.sample1,
        sample2: freshLocation.sample2,
        exifGps,
        savedPlusCode: existingPlusCode,
        priorAnchor,
        capturedAtIso: capturedAt.toISOString(),
      });
      const actorName = await resolveCanonicalActivityActorName({
        userId: user.id,
        userEmail: user.email,
        profileFullName: profile?.full_name,
      });
      if (!actorName || actorName === "System" || actorName === "Staff" || actorName === "Unknown") {
        throw new Error("Your staff profile needs a valid full name before a visit can be logged.");
      }
      if (!isVisitGpsSampleFresh(freshLocation.bestSample)) {
        recordVisitAttempt("gps_failed", { failureCode: "gps_stale", failureMessage: "GPS lock expired before the visit was saved." });
        void acquireGps(true);
        setError("GPS lock expired before the visit was saved. Refreshing your GPS lock — submit again once it is ready.");
        return;
      }

      const description = note.trim() || "Site visit logged at " + freshLocation.plusCode;
      // Whether the lead's blank saved Site Plus Code was filled by THIS save.
      // Declared before both write paths: the blind-drop RPC reports its own
      // fill result, the direct path reports the atomic update below.
      let siteSaved = false;
      let activityId: string | null = null;
      const visitMetadata = {
        location_audit: audit,
        entity_name: entityName,
        visit_source: "mobile_log_visit",
        plus_code: freshLocation.plusCode,
        watermark_applied: watermarkAppliedRef.current === true,
      };
      if (blindDrop && entityType === "lead") {
        const safeName = `${crypto.randomUUID()}-${proofPhoto.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
        const filePath = buildCrossOwnerAttachmentPath(entityId, user.id, safeName);
        const { error: uploadError } = await supabase.storage.from("crm-attachments").upload(filePath, proofPhoto, { upsert: false, contentType: proofPhoto.type || "image/jpeg" });
        if (uploadError) throw uploadError;
        const attachment: CrossOwnerActivityAttachment = {
          id: crypto.randomUUID(), file_path: filePath, file_name: proofPhoto.name,
          mime_type: proofPhoto.type || "image/jpeg", file_size: proofPhoto.size,
        };
        try {
          const blindResult = await logCrossOwnerLeadActivity({
            leadId: entityId,
            activityType: "site_visit",
            title: "Site Visit",
            description,
            metadata: visitMetadata,
            activityTimestamp: capturedAt.toISOString(),
            attachments: [attachment],
            requestCollab: requestCollaboration,
            requestMessage: requestCollaboration ? requestMessage.trim() || null : null,
            // A RED audit must never update the lead's saved Site Plus Code:
            // a fake, spoofed or impossible-travel visit cannot be allowed to
            // move the authoritative site location.
            sitePlusCode: audit.audit_severity !== "red" ? freshLocation.plusCode : null,
          });
          // The blind-drop RPC owns the same blank-only fill; the toast below
          // reports exactly what it saved instead of guessing.
          activityId = blindResult.activityId;
          siteSaved = blindResult.plusCodeUpdated;
        } catch (logError) {
          await supabase.storage.from("crm-attachments").remove([filePath]);
          throw logError;
        }
      } else {
        const manualActivity = await submitManualActivity({
          entityType,
          entityId,
          entityName,
          activityType: "site_visit",
          description,
          activityTimestamp: capturedAt.toISOString(),
          attachments: [proofPhoto],
          skipPreparation: true,
          allowShortDescription: true,
          userId: user.id,
          userEmail: user.email ?? null,
          profileFullName: profile?.full_name ?? null,
          metadata: visitMetadata,
        });
        activityId = typeof manualActivity?.id === "string" ? manualActivity.id : null;
      }

      if (!blindDrop && (!existingPlusCode || !existingPlusCode.trim()) && audit.audit_severity !== "red") {
        const fill = await fillMissingEntityPlusCode(entityType, entityId, freshLocation.plusCode, actorName, audit.audit_severity);
        siteSaved = fill.updated;
      }

      succeededRef.current = true;
      recordVisitAttempt("succeeded", { activityId, activityType: "site_visit" });
      toast({
        title: "Site visit logged",
        description: siteSaved ? "Visit saved. Site Plus Code saved." : "Visit saved for " + entityName + ".",
      });
      onLogged?.();
      releasePreview();
      handleOpenChange(false);
    } catch (submitError) {
      const message =
        submitError instanceof Error
          ? submitError.message
          : "The site visit could not be saved.";
      recordVisitAttempt("submit_failed", sanitizeAttemptError(submitError));
      if (mountedRef.current) {
        setError(message);
      }
      toast({
        title: "Site visit not saved",
        description: message,
        variant: "destructive",
      });
    } finally {
      submitLockRef.current = false;
      if (mountedRef.current) setIsSubmitting(false);
    }
  };

  if (!open) return null;
  // The GPS result is a discriminated union. `tsconfig.app.json` runs with
  // `strict: false`, so TypeScript cannot narrow it through a truthiness
  // check — the discriminant is compared explicitly and the narrowed value is
  // kept in its own variable.
  const gpsLocked = location && location.ok === true ? location : null;
  const gpsFailure = location && location.ok === false ? location : null;
  const gpsStale = Boolean(gpsLocked && !isVisitGpsSampleFresh(gpsLocked.bestSample));
  const gpsOk = Boolean(gpsLocked && !gpsStale);

  return (
    <div className="fixed inset-0 z-[85] flex items-end justify-center bg-black/60">
      <section role="dialog" aria-modal="true" aria-labelledby="mobile-log-visit-title" className="w-full max-h-[96dvh] overflow-y-auto rounded-t-[20px] bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-4">
        <header className="flex items-center justify-between gap-3">
          <div>
            <h2 id="mobile-log-visit-title" className="text-lg font-bold text-[#1A1A2E]">Log Visit</h2>
            <p className="text-xs text-[#64748B]">{entityName}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              // M2: while the visit is saving the sheet must not close. The
              // guard lives in the handler (not `disabled`) so a tap during
              // the save gets an explicit destructive explanation instead of
              // dead silence.
              if (isSubmitting) {
                toast({
                  title: "Save in progress",
                  description: "The site visit is still saving. Please wait a moment.",
                  variant: "destructive",
                });
                return;
              }
              handleOpenChange(false);
            }}
            aria-label="Close log visit sheet"
            aria-disabled={isSubmitting}
            className={"min-h-[44px] min-w-[44px] rounded-full bg-[#F3F4F5] flex items-center justify-center" + (isSubmitting ? " opacity-60" : "")}
          ><X className="h-5 w-5" /></button>
        </header>

        <div className={"rounded-[12px] border p-3 " + (gpsOk ? "border-emerald-200 bg-emerald-50" : gpsFailure ? "border-red-200 bg-red-50" : "border-amber-200 bg-amber-50")}>
          <div className="flex items-center gap-2 text-sm font-bold text-[#1A1A2E]">
            {isCapturingGps ? <Loader2 className="h-4 w-4 animate-spin" /> : gpsOk ? <CheckCircle2 className="h-4 w-4 text-emerald-700" /> : <MapPin className="h-4 w-4" />}
            {isCapturingGps ? "Acquiring GPS lock…" : gpsOk ? "GPS Locked" : gpsStale ? "GPS lock expired" : gpsFailure ? "GPS verification blocked" : "GPS not acquired"}
          </div>
          {gpsOk ? (
            <p className="mt-1 text-xs text-emerald-800">{gpsLocked.plusCode} (±{Math.round(gpsLocked.bestSample.accuracy)}m){gpsLocked.singleSample ? " · single sample" : " · two samples"}</p>
          ) : gpsFailure ? (
            <p className="mt-1 text-xs text-red-800">{gpsFailure.message}</p>
          ) : gpsStale ? (
            <p className="mt-1 text-xs text-red-800">GPS lock is older than 120 seconds. Retry GPS before capturing or submitting.</p>
          ) : null}
          {!gpsOk ? (
            <button type="button" onClick={() => void acquireGps(true)} disabled={isCapturingGps || isSubmitting} className="mt-2 min-h-[44px] rounded-[10px] bg-[#1A1A2E] px-4 text-sm font-semibold text-white flex items-center gap-2 disabled:opacity-60">
              <RefreshCw className="h-4 w-4" /> Retry GPS
            </button>
          ) : null}
        </div>

        <div className="space-y-2">
          <label htmlFor="mobile-visit-camera" className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[12px] bg-[#1A1A2E] px-3 text-sm font-semibold text-white">
            <Camera className="h-4 w-4 text-[#C9A84C]" />
            Capture live camera photo
          </label>
          <input id="mobile-visit-camera" type="file" accept="image/*" capture="environment" onChange={(event) => void handlePhotoCapture(event)} disabled={!gpsOk || isSubmitting} className="sr-only" />
          {photoPreviewUrl ? <img src={photoPreviewUrl} alt="Watermarked live site visit proof" className="max-h-56 w-full rounded-[12px] bg-[#F3F4F5] object-contain" /> : <p className="text-xs text-[#64748B]">A fresh camera photo is required. Gallery photos older than 10 minutes are rejected.</p>}
          {watermarkedPhoto && watermarkApplied ? <p className="text-[11px] font-semibold text-emerald-700">Watermarked photo proof ready · {(watermarkedPhoto.size / 1024).toFixed(0)} KB</p> : null}
          {watermarkedPhoto && !watermarkApplied ? (
            <p role="alert" className="text-[11px] font-semibold text-amber-700">
              This photo could not be watermarked on this device. The visit can still be submitted with its live GPS audit, but it will not carry the "Verified on site" badge.
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <label htmlFor="mobile-visit-note" className="block text-xs font-bold text-[#1A1A2E]">Optional visit notes</label>
          <textarea id="mobile-visit-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Add measurements, site status or client feedback…" className="w-full rounded-[12px] border border-[#CBD5E1] p-3 text-base" />
        </div>

        {blindDrop && entityType === "lead" && collaborationStatus !== "pending" && collaborationStatus !== "denied_cooldown" ? <div className="rounded-[12px] border border-[#E2E8F0] p-3 space-y-2">
          <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={requestCollaboration} onChange={(event) => setRequestCollaboration(event.target.checked)} />Also request collaboration</label>
          {requestCollaboration ? <textarea rows={2} value={requestMessage} onChange={(event) => setRequestMessage(event.target.value)} placeholder="Optional message to the lead owner" className="w-full rounded-[10px] border border-[#CBD5E1] p-3 text-base" /> : null}
        </div> : null}

        {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</p> : null}
        <button type="button" onClick={() => void handleSubmit()} disabled={!gpsOk || !watermarkedPhoto || isSubmitting} className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[12px] bg-[#C9A84C] text-base font-bold text-[#1A1A2E] disabled:opacity-50">
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <MapPin className="h-4 w-4" />}
          {isSubmitting ? "Saving verified visit…" : "Log Verified Site Visit"}
        </button>
      </section>
    </div>
  );
}
