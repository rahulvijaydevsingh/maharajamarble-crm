import { describe, expect, it } from 'vitest';

import {
  computeMobileBellBadgeCount,
  formatIstDateTime,
  formatMobileBadgeCount,
  formatRelativeIstTimestamp,
  resolveAlertTargetRoute,
} from '@/mobile/lib/mobileNotifications';

describe('the mobile bell badge', () => {
  it('adds the due reminders and the unread alerts', () => {
    expect(computeMobileBellBadgeCount(3, 2)).toBe(5);
    expect(computeMobileBellBadgeCount(0, 0)).toBe(0);
    expect(computeMobileBellBadgeCount(7, 0)).toBe(7);
    expect(computeMobileBellBadgeCount(0, 4)).toBe(4);
  });

  it('never returns a negative number', () => {
    expect(computeMobileBellBadgeCount(-2, -5)).toBe(0);
    expect(computeMobileBellBadgeCount(Number.NaN, 2)).toBe(2);
  });

  it('caps the label at 99+', () => {
    expect(formatMobileBadgeCount(5)).toBe('5');
    expect(formatMobileBadgeCount(99)).toBe('99');
    expect(formatMobileBadgeCount(100)).toBe('99+');
    expect(formatMobileBadgeCount(0)).toBe('');
  });
});

describe('the alert route', () => {
  it('routes a lead alert to its profile', () => {
    expect(resolveAlertTargetRoute({ entity_type: 'lead', entity_id: 'l1' })).toEqual({
      name: 'entity_profile',
      entityType: 'lead',
      entityId: 'l1',
      initialTab: 'overview',
    });
  });

  it('routes a customer alert to its profile', () => {
    expect(resolveAlertTargetRoute({ entity_type: 'customers', entity_id: 'c1' })).toEqual({
      name: 'entity_profile',
      entityType: 'customer',
      entityId: 'c1',
      initialTab: 'overview',
    });
  });

  it('routes a professional alert to its profile', () => {
    expect(resolveAlertTargetRoute({ entity_type: 'professional', entity_id: 'p1' })).toEqual({
      name: 'entity_profile',
      entityType: 'professional',
      entityId: 'p1',
      initialTab: 'overview',
    });
  });

  it('routes a task alert to the work queue', () => {
    expect(resolveAlertTargetRoute({ entity_type: 'task', entity_id: 't1' })).toEqual({
      name: 'work',
      taskId: 't1',
    });
  });

  it('has no route for a system-level alert', () => {
    expect(resolveAlertTargetRoute({ entity_type: 'system', entity_id: 'x1' })).toBeUndefined();
    expect(resolveAlertTargetRoute({ entity_type: null, entity_id: null })).toBeUndefined();
    expect(resolveAlertTargetRoute({ entity_type: 'lead', entity_id: '' })).toBeUndefined();
    expect(resolveAlertTargetRoute({ entity_type: 'lead' })).toBeUndefined();
  });
});

describe('the alert timestamp', () => {
  const now = Date.parse('2026-12-08T10:00:00.000Z');

  it('reads the recent alerts as a relative label', () => {
    expect(formatRelativeIstTimestamp('2026-12-08T09:59:30.000Z', now)).toBe('just now');
    expect(formatRelativeIstTimestamp('2026-12-08T09:55:00.000Z', now)).toBe('5m ago');
    expect(formatRelativeIstTimestamp('2026-12-08T07:00:00.000Z', now)).toBe('3h ago');
    expect(formatRelativeIstTimestamp('2026-12-05T10:00:00.000Z', now)).toBe('3d ago');
  });

  it('falls back to an absolute IST label for an older alert', () => {
    const label = formatRelativeIstTimestamp('2026-11-01T10:00:00.000Z', now);
    expect(label).toContain('1 Nov');
    expect(label).toContain('3:30');
  });

  it('pins the time zone to IST', () => {
    // 18:30 UTC is 00:00 IST of the NEXT day.
    expect(formatIstDateTime('2026-12-08T18:30:00.000Z')).toContain('12:00');
  });

  it('survives a missing or invalid timestamp', () => {
    expect(formatRelativeIstTimestamp(null, now)).toBe('—');
    expect(formatRelativeIstTimestamp('not-a-date', now)).toBe('—');
  });
});
