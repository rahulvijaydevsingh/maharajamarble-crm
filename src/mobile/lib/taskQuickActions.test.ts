import { describe, expect, it } from 'vitest';
import {
  buildNativeWhatsAppUrl,
  resolveMobileWhatsAppMode,
  resolveTaskDirectionsUrl,
} from './taskQuickActions';

describe('resolveTaskDirectionsUrl', () => {
  it('resolves a Plus Code from the primary entity', () => {
    const url = resolveTaskDirectionsUrl({
      primaryEntity: { site_plus_code: '7JWVMQ7X+2M', site_location: 'Sector 18, Chandigarh' },
    });
    expect(url).toBeTruthy();
    expect(url).toContain('google.com/maps');
  });

  it('resolves a converted Customer or Professional from the linked Lead fallback', () => {
    const url = resolveTaskDirectionsUrl({
      primaryEntity: { site_plus_code: null, address: null },
      linkedLead: { plus_code: '7JWVMQ7X+2M' },
    });
    expect(url).toBeTruthy();
    expect(url).toContain('google.com/maps');
  });

  it('falls back to an encoded site address when no Plus Code exists', () => {
    const url = resolveTaskDirectionsUrl({
      primaryEntity: { site_location: 'SCO 21-22, Sector 18D, Chandigarh' },
    });
    expect(url).toBe(
      'https://www.google.com/maps/search/?api=1&query=SCO%2021-22%2C%20Sector%2018D%2C%20Chandigarh',
    );
  });

  it('returns null when neither a Plus Code nor an address exists', () => {
    expect(resolveTaskDirectionsUrl({ primaryEntity: {}, linkedLead: null })).toBeNull();
  });
});

describe('resolveMobileWhatsAppMode', () => {
  const connected = {
    phone: '+91 88725 00010',
    optedOut: false,
    moduleEnabled: true,
    killSwitch: false,
    isGatewayOnline: true,
    isSafetyPaused: false,
    hasUsableConnectedSlot: true,
  };

  it('disables an empty or invalid phone number', () => {
    expect(resolveMobileWhatsAppMode({ ...connected, phone: '' })).toBe('disabled');
    expect(resolveMobileWhatsAppMode({ ...connected, phone: 'invalid' })).toBe('disabled');
  });

  it('always returns opted_out for a suppressed contact, even when the gateway is offline', () => {
    expect(
      resolveMobileWhatsAppMode({
        ...connected,
        optedOut: true,
        killSwitch: true,
        isGatewayOnline: false,
      }),
    ).toBe('opted_out');
  });

  it('uses the CRM dialog only when every gateway and slot condition is satisfied', () => {
    expect(resolveMobileWhatsAppMode(connected)).toBe('crm_dialog');
  });

  it('uses the native fallback when the module is disabled, killed, offline, paused, or has no slot', () => {
    expect(resolveMobileWhatsAppMode({ ...connected, moduleEnabled: false })).toBe('native_fallback');
    expect(resolveMobileWhatsAppMode({ ...connected, killSwitch: true })).toBe('native_fallback');
    expect(resolveMobileWhatsAppMode({ ...connected, isGatewayOnline: false })).toBe('native_fallback');
    expect(resolveMobileWhatsAppMode({ ...connected, isSafetyPaused: true })).toBe('native_fallback');
    expect(resolveMobileWhatsAppMode({ ...connected, hasUsableConnectedSlot: false })).toBe('native_fallback');
  });

  it('uses the native fallback when CRM settings cannot be read but the phone is valid', () => {
    expect(resolveMobileWhatsAppMode({ phone: '8872500010' })).toBe('native_fallback');
  });
});

describe('buildNativeWhatsAppUrl', () => {
  it('formats Indian numbers with country code and URL-encodes optional text', () => {
    expect(buildNativeWhatsAppUrl('+91 88725 00010')).toBe('https://wa.me/918872500010');
    expect(buildNativeWhatsAppUrl('8872500010', 'Hello there')).toBe(
      'https://wa.me/918872500010?text=Hello%20there',
    );
  });

  it('returns null for an invalid phone number', () => {
    expect(buildNativeWhatsAppUrl('invalid')).toBeNull();
  });
});
