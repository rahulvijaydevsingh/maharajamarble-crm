import { supabase } from "@/integrations/supabase/client";
import { coordinatesToPlusCode, decodePlusCode } from "@/lib/plusCode";
import { fillLeadSitePlusCodeIfEmpty } from "@/lib/leadCollaboration";

export interface VisitGpsSample {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export const VISIT_GPS_MAX_AGE_MS = 120_000;

/** True only for a finite GPS fix captured no more than two minutes ago. */
export function isVisitGpsSampleFresh(sample: VisitGpsSample | null | undefined, nowMs: number = Date.now()): boolean {
  return Boolean(
    sample &&
    Number.isFinite(sample.timestamp) &&
    Number.isFinite(nowMs) &&
    sample.timestamp > 0 &&
    sample.timestamp <= nowMs &&
    nowMs - sample.timestamp <= VISIT_GPS_MAX_AGE_MS
  );
}

export interface SiteVisitPriorAnchor {
  lat: number;
  lng: number;
  timestampIso: string;
  source: "attendance_clock_in" | "attendance_clock_out" | "prior_site_visit";
}

export interface SiteVisitLocationAudit {
  audit_flagged: boolean;
  audit_severity: "clean" | "amber" | "red";
  audit_reasons: string[];
  distance_from_site_m: number | null;
  travel_speed_kmh: number | null;
  plus_code: string;
  gps_accuracy_m: number;
  exif_vs_live_m: number | null;
  /** Seconds between the recorded GPS fix and the audited submission. */
  gps_age_s: number | null;
  client_captured_at: string;
}

export const SITE_VISIT_AUDIT_REASON_LABELS: Record<string, string> = {
  exif_gps_mismatch: "EXIF/GPS mismatch",
  impossible_travel: "Unusual travel speed",
  far_from_saved_site: "Far from saved site",
  synthetic_zero_accuracy: "Synthetic GPS reading",
  stale_gps: "Stale GPS",
};

export type VisitLocationCaptureResult =
  | { ok: true; sample1: VisitGpsSample; sample2: VisitGpsSample | null; bestSample: VisitGpsSample; plusCode: string; singleSample: boolean }
  | { ok: false; code: "insecure_context" | "geolocation_unavailable" | "permission_denied" | "gps_unavailable" | "gps_timeout" | "accuracy_too_low" | "gps_stale"; message: string; accuracyM?: number };

function mapGeolocationError(error: GeolocationPositionError): Exclude<VisitLocationCaptureResult, { ok: true }> {
  if (error.code === 1) {
    return { ok: false, code: "permission_denied", message: "Location permission is blocked. Enable GPS permission in browser/phone settings to log a visit." };
  }
  if (error.code === 2) {
    return { ok: false, code: "gps_unavailable", message: "GPS is turned off or signal unavailable. Turn on device Location (High Accuracy) and retry." };
  }
  return { ok: false, code: "gps_timeout", message: "GPS could not get a location fix. Move to an open area and retry." };
}

function captureOnePosition(): Promise<VisitGpsSample> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
        timestamp: position.timestamp,
      }),
      reject,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Captures two fresh high-accuracy GPS fixes and fails closed on weak or denied location. */
export async function captureVerifiedVisitLocation(): Promise<VisitLocationCaptureResult> {
  if (typeof window === "undefined" || !window.isSecureContext) {
    return { ok: false, code: "insecure_context", message: "Location capture requires a secure HTTPS connection. Open the CRM over HTTPS and retry." };
  }
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return { ok: false, code: "geolocation_unavailable", message: "This browser does not provide GPS location. Use a device browser with Location enabled." };
  }

  try {
    if (navigator.permissions && typeof navigator.permissions.query === "function") {
      try {
        const permission = await navigator.permissions.query({ name: "geolocation" });
        if (permission.state === "denied") {
          return { ok: false, code: "permission_denied", message: "Location permission is blocked. Enable GPS permission in browser/phone settings to log a visit." };
        }
      } catch {
        // Permission APIs are optional; the real location request below is authoritative.
      }
    }

    let sample1: VisitGpsSample;
    try {
      sample1 = await captureOnePosition();
    } catch (error) {
      return mapGeolocationError(error as GeolocationPositionError);
    }

    await delay(1200);
    let sample2: VisitGpsSample | null = null;
    let singleSample = false;
    try {
      sample2 = await captureOnePosition();
    } catch (error) {
      const geoError = error as GeolocationPositionError;
      if (geoError && geoError.code === 3) {
        singleSample = true;
      } else {
        return mapGeolocationError(geoError);
      }
    }

    const freshSamples = [sample1, sample2]
      .filter((sample): sample is VisitGpsSample => sample !== null && isVisitGpsSampleFresh(sample));
    if (freshSamples.length === 0) {
      return {
        ok: false,
        code: "gps_stale",
        message: "The GPS reading is older than two minutes. Retry GPS before logging the visit.",
      };
    }

    const bestSample = freshSamples.reduce((best, sample) => sample.accuracy < best.accuracy ? sample : best);
    if (!Number.isFinite(bestSample.accuracy) || bestSample.accuracy > 150) {
      return {
        ok: false,
        code: "accuracy_too_low",
        accuracyM: bestSample.accuracy,
        message: "GPS accuracy is too weak (" + Math.round(bestSample.accuracy) + "m). Step outside or wait a few seconds for a lock under 150m.",
      };
    }

    return {
      ok: true,
      sample1: freshSamples[0],
      sample2: freshSamples[1] || null,
      bestSample,
      plusCode: coordinatesToPlusCode(bestSample.lat, bestSample.lng),
      singleSample: singleSample || freshSamples.length < 2,
    };
  } catch (error) {
    console.warn("[site visit] GPS capture failed.", error);
    return { ok: false, code: "gps_unavailable", message: "GPS is turned off or signal unavailable. Turn on device Location (High Accuracy) and retry." };
  }
}

/** Rejects gallery images older than ten minutes and future-clock anomalies over five minutes. */
export function validateLiveVisitPhotoRecency(
  fileLastModifiedMs: number,
  exifCapturedAtMs: number | null,
  nowMs: number = Date.now(),
): { valid: boolean; message?: string; referenceAtMs: number } {
  const referenceAtMs = exifCapturedAtMs !== null && Number.isFinite(exifCapturedAtMs)
    ? exifCapturedAtMs
    : fileLastModifiedMs;
  if (!Number.isFinite(referenceAtMs) || !Number.isFinite(nowMs)) {
    return { valid: false, message: "The photo capture time could not be verified.", referenceAtMs };
  }
  if (nowMs - referenceAtMs > 10 * 60 * 1000) {
    return { valid: false, message: "Choose a photo captured within the last 10 minutes. Older gallery photos cannot be used as visit proof.", referenceAtMs };
  }
  if (referenceAtMs - nowMs > 5 * 60 * 1000) {
    return { valid: false, message: "The photo timestamp is too far in the future. Check the device clock and capture a new photo.", referenceAtMs };
  }
  return { valid: true, referenceAtMs };
}

export function calculateHaversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const earthRadiusM = 6371008.8;
  const toRadians = (value: number) => value * Math.PI / 180;
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLng = toRadians(lng2 - lng1);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(deltaLng / 2) ** 2;
  return 2 * earthRadiusM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface EvaluateSiteVisitAuditInput {
  sample1: VisitGpsSample;
  sample2: VisitGpsSample | null;
  exifGps: { latitude: number; longitude: number } | null;
  savedPlusCode?: string | null;
  priorAnchor?: SiteVisitPriorAnchor | null;
  capturedAtIso: string;
  /** Clock used for the GPS age; defaults to the real time (tests pass a fixed one). */
  nowMs?: number;
}

export function evaluateSiteVisitAudit(input: EvaluateSiteVisitAuditInput): SiteVisitLocationAudit {
  const live = input.sample2 && input.sample2.accuracy < input.sample1.accuracy ? input.sample2 : input.sample1;
  const reasons: string[] = [];
  let severity: "clean" | "amber" | "red" = "clean";

  // How old the recorded fix was when the visit was submitted. A fix older
  // than the two-minute freshness window means the submit happened with a
  // stale lock: flagged amber as "stale_gps" rather than silently accepted.
  const nowMs = input.nowMs === undefined ? Date.now() : input.nowMs;
  const liveTimestampMs = live.timestamp;
  const gpsAgeS = Number.isFinite(liveTimestampMs) && liveTimestampMs > 0 && Number.isFinite(nowMs) && nowMs >= liveTimestampMs
    ? Math.round((nowMs - liveTimestampMs) / 1000)
    : null;
  if (gpsAgeS !== null && gpsAgeS > VISIT_GPS_MAX_AGE_MS / 1000) {
    reasons.push("stale_gps");
    if (severity === "clean") severity = "amber";
  }

  const isSynthetic =
    input.sample1.accuracy <= 0 ||
    (input.sample1.lat === 0 && input.sample1.lng === 0) ||
    Boolean(input.sample2 &&
      input.sample1.accuracy < 1 &&
      input.sample2.accuracy < 1 &&
      input.sample1.lat.toFixed(6) === input.sample2.lat.toFixed(6) &&
      input.sample1.lng.toFixed(6) === input.sample2.lng.toFixed(6));
  if (isSynthetic) {
    reasons.push("synthetic_zero_accuracy");
    severity = "red";
  }

  let exifVsLiveM: number | null = null;
  if (input.exifGps) {
    exifVsLiveM = calculateHaversineMeters(live.lat, live.lng, input.exifGps.latitude, input.exifGps.longitude);
    if (exifVsLiveM > 500) {
      reasons.push("exif_gps_mismatch");
      severity = "red";
    }
  }

  let travelSpeedKmh: number | null = null;
  if (input.priorAnchor) {
    const distanceM = calculateHaversineMeters(input.priorAnchor.lat, input.priorAnchor.lng, live.lat, live.lng);
    const elapsedHours = (new Date(input.capturedAtIso).getTime() - new Date(input.priorAnchor.timestampIso).getTime()) / 3600000;
    if (distanceM > 2000) {
      if (elapsedHours <= 0) {
        reasons.push("impossible_travel");
        severity = "red";
      } else {
        travelSpeedKmh = (distanceM / 1000) / elapsedHours;
        if (travelSpeedKmh > 120) {
          reasons.push("impossible_travel");
          severity = "red";
        }
      }
    }
  }

  let distanceFromSiteM: number | null = null;
  const savedCenter = decodePlusCode(input.savedPlusCode);
  if (savedCenter) {
    distanceFromSiteM = calculateHaversineMeters(live.lat, live.lng, savedCenter.lat, savedCenter.lng);
    if (distanceFromSiteM > 1000) {
      reasons.push("far_from_saved_site");
      severity = "red";
    } else if (distanceFromSiteM > 300) {
      reasons.push("far_from_saved_site");
      if (severity === "clean") severity = "amber";
    }
  }

  return {
    audit_flagged: reasons.length > 0,
    audit_severity: severity,
    audit_reasons: reasons,
    distance_from_site_m: distanceFromSiteM === null ? null : Math.round(distanceFromSiteM),
    travel_speed_kmh: travelSpeedKmh === null ? null : Number(travelSpeedKmh.toFixed(1)),
    plus_code: coordinatesToPlusCode(live.lat, live.lng),
    gps_accuracy_m: Number(live.accuracy.toFixed(1)),
    exif_vs_live_m: exifVsLiveM === null ? null : Math.round(exifVsLiveM),
    gps_age_s: gpsAgeS,
    client_captured_at: input.capturedAtIso,
  };
}

/** Returns the latest same-UTC-day attendance or site-visit GPS anchor without blocking a visit. */
export async function fetchSameDayStaffLocationAnchor(userId: string): Promise<SiteVisitPriorAnchor | null> {
  try {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const dayStart = day + "T00:00:00.000Z";
    const nextDay = new Date(new Date(dayStart).getTime() + 86400000).toISOString();

    const attendanceResult = await supabase
      .from("attendance_records")
      .select("clock_in, clock_out, clock_in_latitude, clock_in_longitude, clock_out_latitude, clock_out_longitude")
      .eq("staff_id", userId)
      .eq("date", day)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let attendanceAnchor: SiteVisitPriorAnchor | null = null;
    if (!attendanceResult.error && attendanceResult.data) {
      const row = attendanceResult.data;
      if (row.clock_out && row.clock_out_latitude !== null && row.clock_out_longitude !== null) {
        attendanceAnchor = {
          lat: row.clock_out_latitude,
          lng: row.clock_out_longitude,
          timestampIso: row.clock_out,
          source: "attendance_clock_out",
        };
      } else if (row.clock_in && row.clock_in_latitude !== null && row.clock_in_longitude !== null) {
        attendanceAnchor = {
          lat: row.clock_in_latitude,
          lng: row.clock_in_longitude,
          timestampIso: row.clock_in,
          source: "attendance_clock_in",
        };
      }
    }

    const activityResult = await supabase
      .from("activity_log")
      .select("activity_timestamp, metadata")
      .eq("user_id", userId)
      .eq("activity_type", "site_visit")
      .gte("activity_timestamp", dayStart)
      .lt("activity_timestamp", nextDay)
      .order("activity_timestamp", { ascending: false })
      .limit(1)
      .maybeSingle();

    let activityAnchor: SiteVisitPriorAnchor | null = null;
    if (!activityResult.error && activityResult.data) {
      const metadata = activityResult.data.metadata as Record<string, any> | null;
      const plusCode = metadata?.location_audit?.plus_code || metadata?.plus_code;
      const decoded = decodePlusCode(plusCode);
      if (decoded && activityResult.data.activity_timestamp) {
        activityAnchor = {
          lat: decoded.lat,
          lng: decoded.lng,
          timestampIso: activityResult.data.activity_timestamp,
          source: "prior_site_visit",
        };
      }
    }

    if (!attendanceAnchor) return activityAnchor;
    if (!activityAnchor) return attendanceAnchor;
    return new Date(attendanceAnchor.timestampIso).getTime() >= new Date(activityAnchor.timestampIso).getTime()
      ? attendanceAnchor
      : activityAnchor;
  } catch (error) {
    console.warn("[site visit] Could not load prior location anchor.", error);
    return null;
  }
}

/**
 * Atomically fills a blank saved-site Plus Code; a concurrent value is never overwritten.
 *
 * Two write paths, same blank-only rule:
 * 1. Direct table update — the fast path for owners/admins whose RLS allows
 *    writing the lead row.
 * 2. `fill_lead_site_plus_code_if_empty` RPC — REVIEW FIX (Commit 3 review):
 *    an APPROVED COLLABORATOR cannot write the lead's owner fields through
 *    RLS, so their direct update silently affects 0 rows and the Plus Code
 *    was never saved. The RPC is SECURITY DEFINER with the same blank-only
 *    guard and collaborator access check, so for leads the fallback saves
 *    the value the collaborator verified on site. Professionals keep the
 *    direct path only.
 */
export async function fillMissingEntityPlusCode(
  entityType: "lead" | "professional",
  entityId: string,
  plusCode: string,
  actorFullName: string,
  auditSeverity: "clean" | "amber" | "red",
): Promise<{ updated: boolean }> {
  if (!entityId || !decodePlusCode(plusCode) || auditSeverity === "red" || !actorFullName.trim()) {
    return { updated: false };
  }
  try {
    const table = entityType === "lead" ? "leads" : "professionals";
    const result = await supabase
      .from(table)
      .update({ site_plus_code: plusCode, updated_by: actorFullName })
      .eq("id", entityId)
      .or("site_plus_code.is.null,site_plus_code.eq.")
      .select("id")
      .maybeSingle();
    if (result.error) throw result.error;
    if (result.data?.id) return { updated: true };
    // 0 rows affected: either the record was concurrently filled (fine) or
    // RLS hid the row from this actor. The RPC answers that question — it
    // reports updated=false for an already-filled Plus Code and performs the
    // write only when the actor may collaborate on the lead.
    if (entityType === "lead") {
      return await fillLeadSitePlusCodeIfEmpty(entityId, plusCode);
    }
    return { updated: false };
  } catch (error) {
    // A hard direct-write failure (RLS or connectivity) on a lead still gets
    // the RPC chance; a professional write failure is reported as before.
    if (entityType === "lead") {
      console.warn("[site visit] Direct lead Plus Code write failed, trying the collaborator RPC.", error);
      try { return await fillLeadSitePlusCodeIfEmpty(entityId, plusCode); }
      catch (rpcError) { console.warn("[site visit] Collaborator Plus Code RPC failed.", rpcError); return { updated: false }; }
    }
    console.warn("[site visit] Could not auto-fill the saved site Plus Code.", error);
    return { updated: false };
  }
}
