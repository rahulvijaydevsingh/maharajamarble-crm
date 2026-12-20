import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn() },
}));
vi.mock('@/lib/plusCode', () => ({
  coordinatesToPlusCode: vi.fn(() => '7JRQWR7M+4C'),
}));
vi.mock('@/lib/staffAttribution', () => ({
  resolveSafeStaffName: vi.fn((_fallback: string | null, name: string | null) => name?.trim() || null),
}));

import { supabase } from '@/integrations/supabase/client';
import { coordinatesToPlusCode } from '@/lib/plusCode';
import {
  findCanonicalSourceOption,
  fillBlankLeadSitePlusCode,
  captureCurrentSiteLocation,
  isMobileLocationReviewRole,
  isSamePlusCode,
  isSitePhotoImageFile,
  normalizePlusCode,
  overwriteLeadSitePlusCode,
  resolveLateCreatedLeadLocationPatch,
  resolveAutoFieldVisitSource,
} from './mobileLocationCapture';

function setLeadWriteResult(result: { data: unknown; error: unknown }) {
  const select = vi.fn().mockResolvedValue(result);
  const or = vi.fn().mockReturnValue({ select });
  const is = vi.fn().mockReturnValue({ or });
  const eq = vi.fn().mockReturnValue({ is });
  const update = vi.fn().mockReturnValue({ eq });
  vi.mocked(supabase.from).mockReturnValueOnce({ update } as never);
  return { update, eq, is, or, select };
}

function setLeadProbeResult(result: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const is = vi.fn().mockReturnValue({ maybeSingle });
  const eq = vi.fn().mockReturnValue({ is });
  const select = vi.fn().mockReturnValue({ eq });
  vi.mocked(supabase.from).mockReturnValueOnce({ select } as never);
  return { select, eq, is, maybeSingle };
}

function mockGeolocation(
  callback: (success: (position: unknown) => void, failure: (error: unknown) => void) => void,
  permissionQuery: () => Promise<{ state: PermissionState }> = async () => ({ state: 'granted' }),
) {
  const getCurrentPosition = vi.fn((success: (position: unknown) => void, failure: (error: unknown) => void) => {
    callback(success, failure);
  });
  vi.stubGlobal('window', { isSecureContext: true });
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition },
    permissions: { query: vi.fn(permissionQuery) },
  });
  return getCurrentPosition;
}

describe('mobile site-photo classification', () => {
  it.each([
    [{ name: 'site.jpg', type: 'image/jpeg' }, true],
    [{ name: 'site.PNG', type: 'image/png' }, true],
    [{ name: 'site.webp', type: 'image/webp' }, true],
    [{ name: 'site.heic', type: 'image/heic' }, true],
    [{ name: 'site.heif', type: 'application/octet-stream' }, true],
    [{ name: 'scan.pdf', type: 'application/pdf' }, false],
    [{ name: 'plan.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, false],
    [{ name: 'unknown.bin', type: 'application/octet-stream' }, false],
  ])('classifies %s', (file, expected) => {
    expect(isSitePhotoImageFile(file)).toBe(expected);
  });
});

describe('Plus Code normalization and role gating', () => {
  it('normalizes whitespace and case before comparing', () => {
    expect(normalizePlusCode('  7jrqwr7m+4c ')).toBe('7JRQWR7M+4C');
    expect(isSamePlusCode('7JRQWR7M+4C', ' 7jrqwr7m+4c ')).toBe(true);
    expect(isSamePlusCode('', '7JRQWR7M+4C')).toBe(false);
  });

  it.each(['super_admin', 'admin', 'manager'])('allows %s to review', (role) => {
    expect(isMobileLocationReviewRole(role)).toBe(true);
  });

  it.each(['sales_user', 'sales_viewer', 'field_agent', null, undefined])(
    'does not allow %s to review',
    (role) => expect(isMobileLocationReviewRole(role)).toBe(false),
  );
});

describe('current GPS capture', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('returns a Plus Code and rounded accuracy from live coordinates', async () => {
    const getCurrentPosition = mockGeolocation((success) => {
      success({ coords: { latitude: 30.7, longitude: 76.7, accuracy: 6.6 } });
    });
    const result = await captureCurrentSiteLocation();
    expect(result).toEqual({
      ok: true,
      plusCode: '7JRQWR7M+4C',
      lat: 30.7,
      lng: 76.7,
      accuracyM: 7,
    });
    expect(coordinatesToPlusCode).toHaveBeenCalledWith(30.7, 76.7, 10);
    expect(getCurrentPosition).toHaveBeenCalledOnce();
  });

  it('fails before GPS when the browser context is insecure', async () => {
    vi.stubGlobal('window', { isSecureContext: false });
    vi.stubGlobal('navigator', {});
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: false,
      code: 'insecure_context',
    });
  });

  it('reports unsupported devices without throwing', async () => {
    vi.stubGlobal('window', { isSecureContext: true });
    vi.stubGlobal('navigator', {});
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: false,
      code: 'unsupported',
    });
  });

  it('honours a denied Permissions API state', async () => {
    const getCurrentPosition = mockGeolocation(() => {
      throw new Error('GPS must not run after denied permission');
    }, async () => ({ state: 'denied' }));
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: false,
      code: 'permission_denied',
    });
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('maps geolocation permission-denied and timeout errors', async () => {
    mockGeolocation((_success, failure) => failure({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 }));
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: false,
      code: 'permission_denied',
    });

    mockGeolocation((_success, failure) => failure({ code: 3, PERMISSION_DENIED: 1, TIMEOUT: 3 }));
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: false,
      code: 'timeout',
    });
  });

  it('falls through when the iOS Safari Permissions API query throws', async () => {
    mockGeolocation((success) => {
      success({ coords: { latitude: 1, longitude: 2, accuracy: 4 } });
    }, async () => {
      throw new Error('Permissions API unavailable in this WebView');
    });
    await expect(captureCurrentSiteLocation()).resolves.toMatchObject({
      ok: true,
      plusCode: '7JRQWR7M+4C',
    });
  });
});

describe('empty-only and explicit lead location updates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(supabase.from).mockReset();
  });

  it('writes the safe full staff name when a blank location is filled', async () => {
    const write = setLeadWriteResult({
      data: [{ id: 'lead-1', site_plus_code: '7JRQWR7M+4C' }],
      error: null,
    });
    await expect(fillBlankLeadSitePlusCode('lead-1', '7JRQWR7M+4C', 'Alex Morgan'))
      .resolves.toEqual({ status: 'updated', plusCode: '7JRQWR7M+4C' });
    expect(write.update).toHaveBeenCalledWith({
      site_plus_code: '7JRQWR7M+4C',
      updated_by: 'Alex Morgan',
    });
    expect(write.is).toHaveBeenCalledWith('deleted_at', null);
    expect(write.or).toHaveBeenCalledWith('site_plus_code.is.null,site_plus_code.eq.');
  });

  it('distinguishes a concurrent fill from a denied/missing lead', async () => {
    setLeadWriteResult({ data: [], error: null });
    const probe = setLeadProbeResult({
      data: { id: 'lead-1', site_plus_code: 'OLD+CODE' },
      error: null,
    });
    await expect(fillBlankLeadSitePlusCode('lead-1', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toEqual({ status: 'already_filled', existingPlusCode: 'OLD+CODE' });
    expect(probe.is).toHaveBeenCalledWith('deleted_at', null);
    expect(probe.maybeSingle).toHaveBeenCalledOnce();

    setLeadWriteResult({ data: [], error: null });
    setLeadProbeResult({ data: null, error: null });
    await expect(fillBlankLeadSitePlusCode('lead-1', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toMatchObject({ status: 'denied_or_missing' });
  });

  it('never reports already_filled for a soft-deleted lead', async () => {
    // Both the write and the probe filter deleted_at, so a soft-deleted row
    // returns zero updated rows and a null probe — denied_or_missing, never
    // already_filled with a stale location from a deleted lead.
    const write = setLeadWriteResult({ data: [], error: null });
    const probe = setLeadProbeResult({ data: null, error: null });
    await expect(fillBlankLeadSitePlusCode('lead-1', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toMatchObject({ status: 'denied_or_missing' });
    expect(write.is).toHaveBeenCalledWith('deleted_at', null);
    expect(probe.is).toHaveBeenCalledWith('deleted_at', null);
  });

  it('returns database errors and rejects a missing staff full name', async () => {
    setLeadWriteResult({ data: null, error: { message: 'database unavailable' } });
    await expect(fillBlankLeadSitePlusCode('lead-1', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toEqual({ status: 'error', message: 'database unavailable' });

    vi.mocked(supabase.from).mockReset();
    await expect(fillBlankLeadSitePlusCode('lead-1', 'NEW+CODE', ''))
      .resolves.toMatchObject({ status: 'denied_or_missing' });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('reports an explicit overwrite only when the update returns the persisted row', async () => {
    const select = vi.fn().mockResolvedValue({
      data: [{ id: 'lead-1', site_plus_code: 'NEW+CODE' }],
      error: null,
    });
    const is = vi.fn().mockReturnValue({ select });
    const eq = vi.fn().mockReturnValue({ is });
    const update = vi.fn().mockReturnValue({ eq });
    vi.mocked(supabase.from).mockReturnValue({ update } as never);
    await expect(overwriteLeadSitePlusCode('lead-1', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toEqual({ status: 'updated', plusCode: 'NEW+CODE' });
    expect(update).toHaveBeenCalledWith({
      site_plus_code: 'NEW+CODE',
      updated_by: 'Alex Morgan',
    });
    expect(eq).toHaveBeenCalledWith('id', 'lead-1');
    expect(is).toHaveBeenCalledWith('deleted_at', null);

    const emptySelect = vi.fn().mockResolvedValue({ data: [], error: null });
    vi.mocked(supabase.from).mockReturnValue({
      update: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({ select: emptySelect }),
        }),
      }),
    } as never);
    await expect(overwriteLeadSitePlusCode('missing-lead', 'NEW+CODE', 'Alex Morgan'))
      .resolves.toMatchObject({ status: 'denied_or_missing' });
  });
});

describe('New Lead source auto-switch', () => {
  const options = [
    { value: 'Walk In', label: 'Walk In' },
    { value: 'Field Visit', label: 'Field Visit' },
  ];

  it('finds the canonical option by normalized label or value', () => {
    expect(findCanonicalSourceOption(options, 'field_visit')).toBe('Field Visit');
  });

  it('returns canonical field_visit for an untouched unsaved New Lead', () => {
    expect(resolveAutoFieldVisitSource({
      mode: 'create',
      isFormSavedOrClosed: false,
      sourceManuallyChanged: false,
      currentSource: 'Walk In',
      defaultSource: 'Walk In',
      sourceOptions: options,
    })).toBe('Field Visit');
  });

  it.each([
    { mode: 'edit' as const, isFormSavedOrClosed: false, sourceManuallyChanged: false },
    { mode: 'create' as const, isFormSavedOrClosed: true, sourceManuallyChanged: false },
    { mode: 'create' as const, isFormSavedOrClosed: false, sourceManuallyChanged: true },
  ])('preserves edit, saved, or manually selected source state', (overrides) => {
    expect(resolveAutoFieldVisitSource({
      ...overrides,
      currentSource: 'Walk In',
      defaultSource: 'Walk In',
      sourceOptions: options,
    })).toBeNull();
  });

  it('does not change a non-walk-in source and supports custom option casing', () => {
    expect(resolveAutoFieldVisitSource({
      mode: 'create',
      isFormSavedOrClosed: false,
      sourceManuallyChanged: false,
      currentSource: 'Website',
      defaultSource: 'Walk In',
      sourceOptions: options,
    })).toBeNull();
    expect(findCanonicalSourceOption([
      { value: 'FIELD-VISIT', label: 'FIELD VISIT' },
    ], 'field_visit')).toBe('FIELD-VISIT');
  });

  it('falls back to the field_visit token while source options are loading', () => {
    expect(resolveAutoFieldVisitSource({
      mode: 'create',
      isFormSavedOrClosed: false,
      sourceManuallyChanged: false,
      currentSource: '',
      defaultSource: 'walk_in',
      sourceOptions: [],
    })).toBe('field_visit');
  });
});

describe('late GPS reconciliation after New Lead save', () => {
  const successfulGps = {
    ok: true as const,
    plusCode: '7JRQWR7M+4C',
    lat: 30.7,
    lng: 76.7,
    accuracyM: 7,
  };

  it('allows only an online New Lead with a blank submitted location to receive the late location patch', () => {
    expect(resolveLateCreatedLeadLocationPatch({
      isOnline: true,
      mode: 'create',
      submittedPlusCode: '',
      gpsResult: successfulGps,
    })).toBe('7JRQWR7M+4C');
  });

  it.each([
    { isOnline: false, mode: 'create' as const, submittedPlusCode: '' },
    { isOnline: true, mode: 'edit' as const, submittedPlusCode: '' },
    { isOnline: true, mode: 'create' as const, submittedPlusCode: 'OLD+CODE' },
  ])('does not patch offline, edit, or already-located submissions', (params) => {
    expect(resolveLateCreatedLeadLocationPatch({ ...params, gpsResult: successfulGps })).toBeNull();
  });

  it('does not patch after a failed GPS request, leaving source changes impossible after save', () => {
    expect(resolveLateCreatedLeadLocationPatch({
      isOnline: true,
      mode: 'create',
      submittedPlusCode: '',
      gpsResult: { ok: false, code: 'timeout', message: 'GPS timed out.' },
    })).toBeNull();
  });
});
