import type { MobileCallTarget } from '@/mobile/types/crmTypes';
import { normalizePhone10 } from '@/lib/phone';
import { buildTelUrl } from '@/mobile/lib/format';

export type MobilePhoneCallTarget = Omit<MobileCallTarget, 'phone'>;

export interface MobilePhoneCallAction {
  href: string;
  target: MobileCallTarget;
}

/**
 * Build a tel: URL and the exact call-log target for the number the user tapped.
 * The raw clicked number is preserved in target.phone, including an alternate
 * number with a country prefix or formatting characters.
 */
export function buildMobilePhoneCallAction(
  phone: string | null | undefined,
  target: MobilePhoneCallTarget,
): MobilePhoneCallAction | null {
  const phone10 = normalizePhone10(phone ?? '');
  if (!phone10 || !/^[6-9][0-9]{9}$/.test(phone10)) return null;

  return {
    href: buildTelUrl(phone10),
    target: {
      ...target,
      phone: phone ?? phone10,
    },
  };
}
