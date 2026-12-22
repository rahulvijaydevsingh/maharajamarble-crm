import { describe, expect, it } from 'vitest';

import {
  isEmailLike,
  isSafeStaffName,
  isUuidLike,
  requireSafeStaffName,
  resolveReminderAttribution,
  resolveSafeStaffName,
  staffNameFromOptionLabel,
} from '@/lib/staffAttribution';

describe('the shared INVARIANT-04 guard', () => {
  it('recognises email addresses', () => {
    expect(isEmailLike('nipuntantia@maharajamarble.com')).toBe(true);
    expect(isEmailLike('Mandeep Singh')).toBe(false);
    expect(isEmailLike(null)).toBe(false);
  });

  it('recognises UUIDs', () => {
    expect(isUuidLike('3f2504e0-4f89-11d3-9a0c-0305e82c3301')).toBe(true);
    expect(isUuidLike('Mandeep Singh')).toBe(false);
  });

  it('accepts a plain staff name', () => {
    expect(isSafeStaffName('Mandeep Singh')).toBe(true);
    expect(isSafeStaffName('')).toBe(false);
    expect(isSafeStaffName('  ')).toBe(false);
  });

  it('prefers the signed-in profile over a candidate label', () => {
    expect(resolveSafeStaffName('Some Label', 'Mandeep Singh')).toBe('Mandeep Singh');
    expect(resolveSafeStaffName('Some Label', null)).toBe('Some Label');
    expect(resolveSafeStaffName('someone@example.com', 'Mandeep Singh')).toBe('Mandeep Singh');
    expect(resolveSafeStaffName(null, null)).toBeNull();
  });

  it('falls back to a known-safe value', () => {
    expect(requireSafeStaffName(null, null)).toBe('System');
    expect(requireSafeStaffName(null, 'Mandeep Singh')).toBe('Mandeep Singh');
  });

  it('strips the role suffix of a staff option label', () => {
    expect(staffNameFromOptionLabel('Mandeep Singh (Sales)')).toBe('Mandeep Singh');
  });
});

describe('the manual reminder attribution', () => {
  it('writes the canonical staff full name of the signed-in profile', () => {
    const attribution = resolveReminderAttribution({
      profileFullName: 'Mandeep Singh',
      candidateAssignedTo: 'Nipun Tanti',
    });

    if (!attribution) throw new Error('Expected safe reminder attribution.');
    expect(attribution.created_by).toBe('Mandeep Singh');
    expect(attribution.assigned_to).toBe('Nipun Tanti');
  });

  it('never writes an email address into created_by', () => {
    const attribution = resolveReminderAttribution({
      candidateCreatedBy: 'nipuntantia@maharajamarble.com',
      profileFullName: null,
    });

    expect(attribution).toBeNull();
  });

  it('never writes a UUID into created_by', () => {
    const attribution = resolveReminderAttribution({
      candidateCreatedBy: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
      profileFullName: null,
    });

    expect(attribution).toBeNull();
  });

  it('returns null when both creator sources are missing or unsafe', () => {
    expect(resolveReminderAttribution({})).toBeNull();
    expect(resolveReminderAttribution({
      candidateCreatedBy: 'someone@example.com',
      profileFullName: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    })).toBeNull();
  });

  it('falls back to the creator when the assignee is an email address', () => {
    const attribution = resolveReminderAttribution({
      candidateCreatedBy: 'Mandeep Singh',
      candidateAssignedTo: 'nipuntantia@maharajamarble.com',
      profileFullName: 'Mandeep Singh',
    });

    expect(attribution.assigned_to).toBe('Mandeep Singh');
  });
});

describe('reserved non-human staff names', () => {
  it('rejects all reserved sentinels as human profile names', () => {
    expect(isSafeStaffName('System')).toBe(false);
    expect(isSafeStaffName('Staff')).toBe(false);
    expect(isSafeStaffName('__unassigned__')).toBe(false);
    expect(isSafeStaffName('automation')).toBe(false);
    expect(resolveSafeStaffName(null, 'System')).toBeNull();
  });
});
