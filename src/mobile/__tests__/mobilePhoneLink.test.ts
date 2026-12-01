import { describe, expect, it } from 'vitest';

import { buildMobilePhoneCallAction } from '@/mobile/lib/mobilePhoneLink';

describe('buildMobilePhoneCallAction', () => {
  const target = {
    entityType: 'lead' as const,
    entityId: 'lead-1',
    entityName: 'Test Lead',
  };

  it('preserves the exact primary phone in the tel URL and call target', () => {
    const action = buildMobilePhoneCallAction('8872500010', target);

    expect(action?.href).toBe('tel:+918872500010');
    expect(action?.target.phone).toBe('8872500010');
  });

  it('preserves the exact alternate phone when that number is tapped', () => {
    const alternatePhone = '+91 98765 43210';
    const action = buildMobilePhoneCallAction(alternatePhone, target);

    expect(action?.href).toBe('tel:+919876543210');
    expect(action?.target.phone).toBe(alternatePhone);
  });

  it('preserves taskId on a task-scoped call target', () => {
    const action = buildMobilePhoneCallAction('8872500010', {
      ...target,
      taskId: 'task-9',
    });

    expect(action?.target.taskId).toBe('task-9');
  });

  it('returns null for an invalid or empty phone number', () => {
    expect(buildMobilePhoneCallAction('', target)).toBeNull();
    expect(buildMobilePhoneCallAction('invalid', target)).toBeNull();
    expect(buildMobilePhoneCallAction('1234567890', target)).toBeNull();
  });
});
