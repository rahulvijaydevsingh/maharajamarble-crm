import { supabase } from '@/integrations/supabase/client';
import { coordinatesToPlusCode } from '@/lib/plusCode';
import { resolveSafeStaffName } from '@/lib/staffAttribution';

export type MobileGpsErrorCode =
  | 'insecure_context'
  | 'unsupported'
  | 'permission_denied'
  | 'timeout'
  | 'unavailable';

export type MobileGpsCaptureResult =
  | { ok: true; plusCode: string; lat: number; lng: number; accuracyM: number }
  | { ok: false; code: MobileGpsErrorCode; message: string };

export type LeadLocationUpdateResult =
  | { status: 'updated'; plusCode: string }
  | { status: 'already_filled'; existingPlusCode: string }
  | { status: 'denied_or_missing'; message: string }
  | { status: 'error'; message: string };

export interface SourceOptionLike {
  value: string;
  label?: string;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;

/** True only for image site photos; PDFs and other documents never qualify. */
export function isSitePhotoImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = (file.type || '').trim().toLowerCase().split(';')[0];
  if (mime === 'application/pdf') return false;
  if (mime.startsWith('image/')) return true;
  if (!mime || mime === 'application/octet-stream') {
    return IMAGE_EXT_RE.test(file.name.trim());
  }
  return false;
}

export function normalizePlusCode(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase();
}

export function isSamePlusCode(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = normalizePlusCode(a);
  const right = normalizePlusCode(b);
  return Boolean(left && right && left === right);
}

/** Only the three explicitly approved role tokens may review an overwrite. */
export function isMobileLocationReviewRole(role: string | null | undefined): boolean {
  return role === 'super_admin' || role === 'admin' || role === 'manager';
}

/** Lightweight GPS capture for normal site photos; it does not alter Log Visit. */
export async function captureCurrentSiteLocation(
  timeoutMs = 15_000,
): Promise<MobileGpsCaptureResult> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return {
      ok: false,
      code: 'insecure_context',
      message: 'GPS requires a secure HTTPS connection.',
    };
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'This device does not support GPS location.',
    };
  }

  // iOS Safari and embedded browsers may reject permissions.query; geolocation
  // itself remains authoritative and is attempted when this pre-check is unavailable.
  try {
    if (navigator.permissions?.query) {
      const permission = await navigator.permissions.query({
        name: 'geolocation' as PermissionName,
      });
      if (permission.state === 'denied') {
        return {
          ok: false,
          code: 'permission_denied',
          message: 'Location permission is blocked. Enable GPS for this site and tap Retry Location.',
        };
      }
    }
  } catch {
    // Unsupported Permissions API query: fall through to getCurrentPosition.
  }

  return new Promise<MobileGpsCaptureResult>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        try {
          resolve({
            ok: true,
            plusCode: coordinatesToPlusCode(latitude, longitude, 10),
            lat: latitude,
            lng: longitude,
            accuracyM: Number.isFinite(accuracy) ? Math.round(accuracy) : 0,
          });
        } catch {
          resolve({
            ok: false,
            code: 'unavailable',
            message: 'Received invalid GPS coordinates. Tap Retry Location.',
          });
        }
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          resolve({
            ok: false,
            code: 'permission_denied',
            message: 'Location permission denied. Allow GPS access and tap Retry Location.',
          });
        } else if (error.code === error.TIMEOUT) {
          resolve({
            ok: false,
            code: 'timeout',
            message: 'GPS timed out. Move to an open area and tap Retry Location.',
          });
        } else {
          resolve({
            ok: false,
            code: 'unavailable',
            message: 'Could not detect GPS location. Check that Location is turned on and retry.',
          });
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
    );
  });
}

function resolveValidatedActor(signedInFullName: string | null | undefined): string | null {
  const safe = resolveSafeStaffName(null, signedInFullName ?? null);
  if (!safe || ['system', 'staff'].includes(safe.toLowerCase())) return null;
  return safe;
}

/** Atomically fills leads.site_plus_code only when it is still blank. */
export async function fillBlankLeadSitePlusCode(
  leadId: string,
  plusCode: string,
  signedInFullName: string | null | undefined,
): Promise<LeadLocationUpdateResult> {
  const cleanedCode = plusCode.trim();
  if (!leadId || !cleanedCode) {
    return { status: 'error', message: 'Missing lead ID or Plus Code.' };
  }

  const actor = resolveValidatedActor(signedInFullName);
  if (!actor) {
    return {
      status: 'denied_or_missing',
      message: 'Your staff profile needs a valid full name before updating location.',
    };
  }

  const { data, error } = await supabase
    .from('leads')
    .update({ site_plus_code: cleanedCode, updated_by: actor })
    .eq('id', leadId)
    .is('deleted_at', null)
    .or('site_plus_code.is.null,site_plus_code.eq.')
    .select('id, site_plus_code');

  if (error) {
    return { status: 'error', message: error.message || 'Could not save site location.' };
  }
  if (data?.[0]?.site_plus_code) {
    return { status: 'updated', plusCode: data[0].site_plus_code };
  }

  // Zero updated rows: distinguish a concurrent fill from RLS denial or a missing lead.
  // The soft-delete filter keeps a deleted lead in the denied_or_missing bucket.
  const { data: current, error: probeError } = await supabase
    .from('leads')
    .select('id, site_plus_code')
    .eq('id', leadId)
    .is('deleted_at', null)
    .maybeSingle();

  if (!probeError && current?.site_plus_code?.trim()) {
    return { status: 'already_filled', existingPlusCode: current.site_plus_code.trim() };
  }

  return {
    status: 'denied_or_missing',
    message: 'You do not have permission to update this lead’s location, or the lead no longer exists.',
  };
}

/** Explicit overwrite; UI callers must gate this to Admin/Manager roles.
 *
 * Never reports `already_filled` (that outcome belongs to the blank-fill
 * helper), so callers can rely on `message` after excluding `updated`.
 */
export async function overwriteLeadSitePlusCode(
  leadId: string,
  plusCode: string,
  signedInFullName: string | null | undefined,
): Promise<Exclude<LeadLocationUpdateResult, { status: 'already_filled' }>> {
  const cleanedCode = plusCode.trim();
  if (!leadId || !cleanedCode) {
    return { status: 'error', message: 'Missing lead ID or Plus Code.' };
  }

  const actor = resolveValidatedActor(signedInFullName);
  if (!actor) {
    return {
      status: 'denied_or_missing',
      message: 'Your staff profile needs a valid full name before updating location.',
    };
  }

  const { data, error } = await supabase
    .from('leads')
    .update({ site_plus_code: cleanedCode, updated_by: actor })
    .eq('id', leadId)
    .is('deleted_at', null)
    .select('id, site_plus_code');

  if (error) {
    return { status: 'error', message: error.message || 'Could not update site location.' };
  }
  if (data?.[0]?.site_plus_code) {
    return { status: 'updated', plusCode: data[0].site_plus_code };
  }

  return {
    status: 'denied_or_missing',
    message: 'Location was not updated (permission denied or lead not found).',
  };
}

export function normalizeSourceToken(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function findCanonicalSourceOption(
  options: readonly SourceOptionLike[],
  targetSlug: 'walk_in' | 'field_visit',
): string | null {
  const match = options.find(
    (option) =>
      normalizeSourceToken(option.value) === targetSlug ||
      normalizeSourceToken(option.label) === targetSlug,
  );
  return match?.value ?? null;
}

/** Auto-select field_visit only for an unsaved New Lead still on default walk_in. */
export function resolveAutoFieldVisitSource(params: {
  mode: 'create' | 'edit';
  isFormSavedOrClosed: boolean;
  sourceManuallyChanged: boolean;
  currentSource: string;
  defaultSource: string;
  sourceOptions: readonly SourceOptionLike[];
}): string | null {
  if (
    params.mode !== 'create' ||
    params.isFormSavedOrClosed ||
    params.sourceManuallyChanged
  ) {
    return null;
  }

  const canonicalWalkIn = findCanonicalSourceOption(params.sourceOptions, 'walk_in') ?? 'walk_in';
  const canonicalFieldVisit = findCanonicalSourceOption(params.sourceOptions, 'field_visit');
  const effectiveCurrent = params.currentSource || params.defaultSource;
  const isWalkIn =
    normalizeSourceToken(effectiveCurrent) === 'walk_in' ||
    effectiveCurrent === canonicalWalkIn;

  if (!isWalkIn) return null;
  return canonicalFieldVisit ?? 'field_visit';
}

/**
 * Returns the one safe post-save location patch for an online New Lead.
 *
 * This is deliberately location-only: a GPS response that arrives after the
 * form was saved must never retrospectively alter the lead source.
 */
export function resolveLateCreatedLeadLocationPatch(params: {
  isOnline: boolean;
  mode: 'create' | 'edit';
  submittedPlusCode: string | null | undefined;
  gpsResult: MobileGpsCaptureResult;
}): string | null {
  if (
    !params.isOnline ||
    params.mode !== 'create' ||
    Boolean(params.submittedPlusCode?.trim()) ||
    params.gpsResult.ok === false
  ) {
    return null;
  }
  return params.gpsResult.plusCode;
}
