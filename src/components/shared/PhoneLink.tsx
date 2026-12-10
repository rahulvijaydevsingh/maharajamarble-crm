import React, { useRef } from 'react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { resolveCanonicalActivityActorName } from '@/lib/activityAttribution';
import { logToStaffActivity } from '@/lib/staffActivityLogger';

function toTelHref(phone: string): string | null {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('+')
    ? '+' + trimmed.slice(1).replace(/[^\d]/g, '')
    : trimmed.replace(/[^\d]/g, '');
  if (!normalized || normalized === '+') return null;
  return `tel:${normalized}`;
}

export function PhoneLink({
  phone,
  className,
  onClick,
  log,
}: {
  phone: string | null | undefined;
  className?: string;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
  log?: {
    leadId?: string;
    customerId?: string;
    relatedEntityType?: string;
    relatedEntityId?: string;
  };
}) {
  const { user, profile } = useAuth();
  const isLoggingRef = useRef(false);

  if (!phone) return null;

  const href = toTelHref(phone);

  if (!href) {
    return (
      <span className={cn('text-muted-foreground', className)}>
        {phone}
      </span>
    );
  }

  const handleClick: React.MouseEventHandler<HTMLAnchorElement> = (e) => {
    // Fire any external onClick handler
    onClick?.(e);

    // Prevent double logging within 3 seconds
    if (isLoggingRef.current) return;

    // Log activity completely asynchronously —
    // never awaited, never blocks the tel: link,
    // never throws to React
    if (log?.leadId || log?.customerId || log?.relatedEntityType) {
      isLoggingRef.current = true;

      Promise.resolve()
        .then(() => import('@/integrations/supabase/client'))
        .then(async ({ supabase }) => {
          const userName = await resolveCanonicalActivityActorName({
            userId: user?.id,
            userEmail: user?.email,
            profileFullName: profile?.full_name,
          });
          const { error } = await supabase.from('activity_log').insert({
            lead_id: log?.leadId ?? null,
            customer_id: log?.customerId ?? null,
            user_id: user?.id ?? null,
            user_name: userName,
            activity_type: 'phone_call',
            activity_category: 'communication',
            title: 'Phone Call Initiated',
            description: `Called ${phone}`,
            metadata: { phone, source: 'ui_click' },
            related_entity_type: log?.relatedEntityType ?? null,
            related_entity_id: log?.relatedEntityId ?? null,
          });
          if (error) throw error;
          if (user) {
            const entityType = log?.relatedEntityType || (log?.leadId ? 'lead' : log?.customerId ? 'customer' : undefined);
            const entityId = log?.relatedEntityId || log?.leadId || log?.customerId;
            await logToStaffActivity('log_call', user.email || '', user.id, `Called ${phone}`, entityType, entityId, {
              phone,
              source: 'ui_click',
            });
          }
        })
        .catch(() => {
          // Logging failure must never surface to UI
        })
        .finally(() => {
          setTimeout(() => {
            isLoggingRef.current = false;
          }, 3000);
        });
    }
    // tel: link fires natively — DO NOT call
    // e.preventDefault() here
  };

  return (
    <a
      href={href}
      className={cn(
        'text-primary hover:underline underline-offset-4 whitespace-nowrap',
        className
      )}
      onClick={handleClick}
      target="_top"
      rel="noopener noreferrer"
    >
      {phone}
    </a>
  );
}
