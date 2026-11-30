import { getGoogleMapsUrlFromPlusCode } from '@/lib/plusCode';
import { normalizePhone10 } from '@/lib/phone';

export interface DirectionsEntityCandidate {
  site_plus_code?: string | null;
  plus_code?: string | null;
  site_location?: string | null;
  address?: string | null;
}

export interface TaskDirectionsInput {
  /** Resolved primary entity for this task (Lead, Customer, or Professional). */
  primaryEntity?: DirectionsEntityCandidate | null;
  /** Linked lead fallback, including converted Customers/Professionals. */
  linkedLead?: DirectionsEntityCandidate | null;
}

function firstNonEmpty(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * Resolves the best Google Maps Directions/Search URL for a task across Leads,
 * Customers, and Professionals, including records converted from a linked Lead.
 */
export function resolveTaskDirectionsUrl(input: TaskDirectionsInput): string | null {
  const plusCode = firstNonEmpty(
    input.primaryEntity?.site_plus_code,
    input.primaryEntity?.plus_code,
    input.linkedLead?.site_plus_code,
    input.linkedLead?.plus_code,
  );

  if (plusCode) {
    const plusUrl = getGoogleMapsUrlFromPlusCode(plusCode);
    if (plusUrl) return plusUrl;
  }

  const address = firstNonEmpty(
    input.primaryEntity?.site_location,
    input.primaryEntity?.address,
    input.linkedLead?.site_location,
    input.linkedLead?.address,
  );

  if (!address) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

export type MobileWhatsAppMode =
  | 'crm_dialog'
  | 'native_fallback'
  | 'opted_out'
  | 'disabled';

export interface MobileWhatsAppModeInput {
  phone: string | null | undefined;
  optedOut?: boolean | null;
  moduleEnabled?: boolean | null;
  killSwitch?: boolean | null;
  isGatewayOnline?: boolean | null;
  isSafetyPaused?: boolean | null;
  hasUsableConnectedSlot?: boolean | null;
}

/**
 * Determines the Task Sheet WhatsApp path. Opt-out is checked before gateway
 * state so a STOP contact can never be routed to a native wa.me fallback.
 */
export function resolveMobileWhatsAppMode(input: MobileWhatsAppModeInput): MobileWhatsAppMode {
  const digits = normalizePhone10(input.phone ?? '');
  if (!digits) return 'disabled';
  if (input.optedOut === true) return 'opted_out';

  const canUseCrm =
    input.moduleEnabled === true &&
    input.killSwitch !== true &&
    input.isGatewayOnline === true &&
    input.isSafetyPaused !== true &&
    input.hasUsableConnectedSlot === true;

  return canUseCrm ? 'crm_dialog' : 'native_fallback';
}

/** Builds a clean native wa.me URL for an Indian 10-digit mobile number. */
export function buildNativeWhatsAppUrl(
  phone: string | null | undefined,
  text?: string,
): string | null {
  const digits = normalizePhone10(phone ?? '');
  if (!digits) return null;
  const base = `https://wa.me/91${digits}`;
  const trimmedText = text?.trim();
  return trimmedText ? `${base}?text=${encodeURIComponent(trimmedText)}` : base;
}
