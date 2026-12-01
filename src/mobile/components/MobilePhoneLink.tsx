import React from 'react';
import { Phone } from 'lucide-react';

import { formatPhoneDisplay } from '@/mobile/lib/format';
import type { MobileCallTarget } from '@/mobile/types/crmTypes';
import { buildMobilePhoneCallAction } from '@/mobile/lib/mobilePhoneLink';

export interface MobilePhoneLinkProps {
  phone: string | null | undefined;
  target: Omit<MobileCallTarget, 'phone'>;
  onBeginCall?: (target: MobileCallTarget) => void;
  onOpenCallOutcome?: (target: MobileCallTarget) => void;
  stopPropagation?: boolean;
  showIcon?: boolean;
  className?: string;
  displayText?: string;
}

/** A displayed phone number that dials natively and records the same post-call intent as Profile Call. */
export const MobilePhoneLink: React.FC<MobilePhoneLinkProps> = ({
  phone,
  target,
  onBeginCall,
  onOpenCallOutcome,
  stopPropagation = true,
  showIcon = false,
  className,
  displayText,
}) => {
  const text = displayText ?? formatPhoneDisplay(phone);
  const action = buildMobilePhoneCallAction(phone, target);
  const classes = className ??
    'inline-flex items-center gap-1 font-utility text-xs font-semibold text-[#1A1A2E] underline decoration-[#C9A84C] underline-offset-2 active:opacity-70';

  if (!action) {
    return <span className={classes}>{text || phone || '—'}</span>;
  }

  return (
    <a
      href={action.href}
      aria-label={`Call ${text || formatPhoneDisplay(phone)}`}
      className={classes}
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation();
        if (onBeginCall) onBeginCall(action.target);
        else onOpenCallOutcome?.(action.target);
      }}
    >
      {showIcon ? <Phone className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
      <span>{text}</span>
    </a>
  );
};
