import { describe, expect, it } from "vitest";
import { coordinatesToPlusCode } from "@/lib/plusCode";
import {
  calculateHaversineMeters,
  evaluateSiteVisitAudit,
  isVisitGpsSampleFresh,
  VISIT_GPS_MAX_AGE_MS,
  validateLiveVisitPhotoRecency,
} from "@/lib/visitAudit";

const sample = (lat: number, lng: number, accuracy = 12, timestamp = Date.parse("2026-12-10T10:00:00.000Z")) => ({
  lat, lng, accuracy, timestamp,
});

describe("visit audit helpers", () => {
  it("calculates Haversine distance in metres", () => {
    expect(Math.round(calculateHaversineMeters(0, 0, 0, 1))).toBe(111195);
  });

  it("requires a GPS fix no older than 120 seconds and rejects future or invalid timestamps", () => {
    const now = Date.parse("2026-12-14T10:00:00.000Z");
    expect(VISIT_GPS_MAX_AGE_MS).toBe(120_000);
    expect(isVisitGpsSampleFresh(sample(1, 1, 10, now - 120_000), now)).toBe(true);
    expect(isVisitGpsSampleFresh(sample(1, 1, 10, now - 120_001), now)).toBe(false);
    expect(isVisitGpsSampleFresh(sample(1, 1, 10, now + 1), now)).toBe(false);
    expect(isVisitGpsSampleFresh(sample(1, 1, 10, Number.NaN), now)).toBe(false);
  });

  it("rejects stale photos older than ten minutes and accepts fresh photos", () => {
    const now = Date.parse("2026-12-10T10:00:00.000Z");
    expect(validateLiveVisitPhotoRecency(now - 11 * 60_000, null, now).valid).toBe(false);
    expect(validateLiveVisitPhotoRecency(now - 2 * 60_000, null, now).valid).toBe(true);
  });

  it("blocks a stale EXIF capture even when the file timestamp is fresh", () => {
    // A gallery photo whose file timestamp was refreshed by the picker must
    // still be rejected when its EXIF capture time is old.
    const now = Date.parse("2026-12-10T10:00:00.000Z");
    const freshFileStamp = now - 30_000;
    const staleExifCapture = now - 45 * 60_000;
    const result = validateLiveVisitPhotoRecency(freshFileStamp, staleExifCapture, now);
    expect(result.valid).toBe(false);
    // The EXIF capture time is the reference, not the file timestamp.
    expect(result.referenceAtMs).toBe(staleExifCapture);
  });

  it("keeps audit_flagged a real boolean on a clean on-site visit", () => {
    const location = sample(30.7046, 76.7179);
    const result = evaluateSiteVisitAudit({
      sample1: location,
      sample2: sample(30.70461, 76.71791),
      exifGps: null,
      savedPlusCode: coordinatesToPlusCode(30.7046, 76.7179),
      capturedAtIso: "2026-12-10T10:00:00.000Z",
    });
    expect(result.audit_flagged).toBe(false);
    expect(result.audit_severity).toBe("clean");
    expect(typeof result.audit_flagged).toBe("boolean");
  });

  it("marks a roughly 450m distance from the saved site amber", () => {
    const result = evaluateSiteVisitAudit({
      sample1: sample(0.00405, 0),
      sample2: null,
      exifGps: null,
      savedPlusCode: coordinatesToPlusCode(0, 0),
      capturedAtIso: "2026-12-10T10:00:00.000Z",
    });
    expect(result.audit_flagged).toBe(true);
    expect(result.audit_severity).toBe("amber");
    expect(result.audit_reasons).toContain("far_from_saved_site");
  });

  it("marks a 1500m saved-site distance red", () => {
    const result = evaluateSiteVisitAudit({
      sample1: sample(0.0135, 0),
      sample2: null,
      exifGps: null,
      savedPlusCode: coordinatesToPlusCode(0, 0),
      capturedAtIso: "2026-12-10T10:00:00.000Z",
    });
    expect(result.audit_severity).toBe("red");
    expect(result.audit_reasons).toContain("far_from_saved_site");
  });

  it("flags an EXIF/live mismatch over 500m red", () => {
    const result = evaluateSiteVisitAudit({
      sample1: sample(0, 0),
      sample2: null,
      exifGps: { latitude: 0, longitude: 0.01 },
      capturedAtIso: "2026-12-10T10:00:00.000Z",
    });
    expect(result.audit_severity).toBe("red");
    expect(result.audit_reasons).toContain("exif_gps_mismatch");
  });

  it("flags travel above 120km/h only when displacement exceeds 2km", () => {
    const capturedAt = "2026-12-10T10:10:00.000Z";
    const anchor = { lat: 0, lng: 0, timestampIso: "2026-12-10T10:00:00.000Z", source: "attendance_clock_in" as const };
    const jitter = evaluateSiteVisitAudit({
      sample1: sample(0.003, 0), sample2: null, exifGps: null, priorAnchor: anchor, capturedAtIso: capturedAt,
    });
    expect(jitter.audit_reasons).not.toContain("impossible_travel");
    const impossible = evaluateSiteVisitAudit({
      sample1: sample(0.225, 0), sample2: null, exifGps: null, priorAnchor: anchor, capturedAtIso: capturedAt,
    });
    expect(impossible.audit_severity).toBe("red");
    expect(impossible.audit_reasons).toContain("impossible_travel");
  });

  it("flags synthetic zero-accuracy GPS and never emits string booleans", () => {
    const result = evaluateSiteVisitAudit({
      sample1: sample(0, 1, 0),
      sample2: null,
      exifGps: null,
      capturedAtIso: "2026-12-10T10:00:00.000Z",
    });
    expect(result.audit_reasons).toContain("synthetic_zero_accuracy");
    expect(result.audit_severity).toBe("red");
    expect(typeof result.audit_flagged).toBe("boolean");
  });
});
