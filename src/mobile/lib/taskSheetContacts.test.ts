import { describe, expect, it } from 'vitest';

import { buildTaskSheetContacts } from './taskSheetContacts';

const primaryEntity = {
  entityType: 'lead' as const,
  entityId: 'lead-1',
  name: 'Aarav Sharma',
  role: 'Homeowner',
  phone: '+91 98765 43210',
  alternatePhone: '9876543211',
};

describe('buildTaskSheetContacts', () => {
  it('puts the primary entity first and preserves both valid phone display strings', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-1',
      primaryEntity,
    });

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      key: 'lead:lead-1',
      name: 'Aarav Sharma',
      role: 'Homeowner',
      badgeKind: 'lead',
      profileTarget: { entityType: 'lead', entityId: 'lead-1' },
      phones: ['+91 98765 43210', '9876543211'],
      callTargetBase: {
        entityType: 'lead',
        entityId: 'lead-1',
        entityName: 'Aarav Sharma',
        taskId: 'task-1',
      },
      isPrimary: true,
    });
  });

  it('keeps plain site contacts non-clickable and attributes their calls to the owning entity', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-2',
      primaryEntity,
      additionalContacts: [
        {
          id: 'site-contact-1',
          name: 'Rakesh Kumar',
          phone: '9876543212',
          alternate_phone: '+91 98765 43213',
          relation: 'Site Manager',
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toMatchObject({
      name: 'Rakesh Kumar',
      role: 'Site Manager',
      badgeKind: 'lead',
      profileTarget: null,
      phones: ['9876543212', '+91 98765 43213'],
      callTargetBase: {
        entityType: 'lead',
        entityId: 'lead-1',
        entityName: 'Rakesh Kumar',
        taskId: 'task-2',
      },
      isPrimary: false,
    });
  });

  it('resolves a linked professional to the professional profile and call-log target', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-3',
      primaryEntity,
      additionalContacts: [
        {
          id: 'architect-contact',
          name: 'Architect Contact',
          phone: '+91 98765 43214',
          relation: 'Architect',
          professional_id: 'professional-1',
          linkedProfessional: {
            id: 'professional-1',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543214',
            alternate_phone: '9876543215',
          },
        },
      ],
    });

    expect(contacts[1]).toMatchObject({
      key: 'professional:professional-1',
      name: 'Meera Kapoor',
      role: 'Architect',
      badgeKind: 'professional',
      profileTarget: {
        entityType: 'professional',
        entityId: 'professional-1',
      },
      phones: ['+91 98765 43214', '9876543215'],
      callTargetBase: {
        entityType: 'professional',
        entityId: 'professional-1',
        entityName: 'Meera Kapoor',
        taskId: 'task-3',
      },
    });
  });

  it('places explicitly primary additional contacts before ordinary site contacts', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-4',
      primaryEntity,
      additionalContacts: [
        { id: 'site-1', name: 'First Saved', phone: '9876543216', relation: 'Site Contact' },
        {
          id: 'site-2',
          name: 'Primary Site Contact',
          phone: '9876543217',
          relation: 'Builder',
          is_primary_contact: true,
        },
      ],
    });

    expect(contacts.map((contact) => contact.name)).toEqual([
      'Aarav Sharma',
      'Primary Site Contact',
      'First Saved',
    ]);
  });

  it('keeps isPrimary true only on the primary entity even when a secondary contact is flagged primary', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-4b',
      primaryEntity,
      additionalContacts: [
        {
          id: 'site-2',
          name: 'Primary Site Contact',
          phone: '9876543217',
          relation: 'Builder',
          is_primary_contact: true,
        },
        { id: 'site-1', name: 'First Saved', phone: '9876543216', relation: 'Site Contact' },
      ],
    });

    expect(contacts.map((contact) => contact.isPrimary)).toEqual([true, false, false]);
    expect(contacts.filter((contact) => contact.isPrimary)).toHaveLength(1);
    expect(contacts[0].isPrimary).toBe(true);
    expect(contacts[1].name).toBe('Primary Site Contact');
  });

  it('deduplicates a repeated linked professional and merges valid phones in source order', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-5',
      primaryEntity,
      additionalContacts: [
        {
          id: 'linked-a',
          name: 'Meera Kapoor',
          phone: '+91 98765 43218',
          professional_id: 'professional-2',
          linkedProfessional: {
            id: 'professional-2',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543218',
          },
        },
        {
          id: 'linked-b',
          name: 'Meera Kapoor',
          phone: '9876543219',
          alternatePhone: '9876543220',
          professional_id: 'professional-2',
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[1].key).toBe('professional:professional-2');
    expect(contacts[1].phones).toEqual([
      '+91 98765 43218',
      '9876543219',
      '9876543220',
    ]);
  });

  it('deduplicates plain site contacts by matching name and normalized phone', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-6',
      primaryEntity,
      additionalContacts: [
        {
          id: 'duplicate-a',
          name: 'Rakesh Kumar',
          phone: '+91 98765 43221',
          alternatePhone: '9876543222',
          relation: 'Site Supervisor',
        },
        {
          id: 'duplicate-b',
          name: '  rakesh   kumar ',
          phone: '09876543221',
          alternate_phone: '+91 98765 43222',
          designation: 'Builder',
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[1].phones).toEqual(['+91 98765 43221', '9876543222']);
    expect(contacts[1].role).toBe('Site Supervisor');
  });

  it('merges a plain site contact with a linked professional that shares the same phone', () => {
    const linkedProfessional = {
      id: 'professional-9',
      name: 'Meera Kapoor',
      professional_type: 'Architect',
      phone: '9876543240',
      alternate_phone: '9876543241',
    };

    const contacts = buildTaskSheetContacts({
      taskId: 'task-9',
      primaryEntity,
      additionalContacts: [
        {
          id: 'site-contact-meera',
          name: 'Meera',
          phone: '9876543240',
          relation: 'Site Coordinator',
        },
        {
          id: 'linked-meera',
          name: 'Meera Kapoor',
          professional_id: 'professional-9',
          linkedProfessional,
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toMatchObject({
      key: 'professional:professional-9',
      name: 'Meera Kapoor',
      role: 'Architect',
      badgeKind: 'professional',
      profileTarget: { entityType: 'professional', entityId: 'professional-9' },
      phones: ['9876543240', '9876543241'],
      isPrimary: false,
    });
    expect(contacts[1].callTargetBase).toMatchObject({
      entityType: 'professional',
      entityId: 'professional-9',
      entityName: 'Meera Kapoor',
      taskId: 'task-9',
    });
  });

  it('merges the plain site contact into the linked professional regardless of the order they arrive in', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-10',
      primaryEntity,
      additionalContacts: [
        {
          id: 'linked-meera',
          name: 'Meera Kapoor',
          professional_id: 'professional-9',
          linkedProfessional: {
            id: 'professional-9',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543240',
            alternate_phone: '9876543241',
          },
        },
        {
          id: 'site-contact-meera',
          name: 'Meera',
          phone: '9876543240',
          relation: 'Site Coordinator',
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toMatchObject({
      key: 'professional:professional-9',
      name: 'Meera Kapoor',
      badgeKind: 'professional',
      profileTarget: { entityType: 'professional', entityId: 'professional-9' },
      phones: ['9876543240', '9876543241'],
      isPrimary: false,
    });
  });

  it('deduplicates a dual-linked professional and a lead_professionals entry into one architect row', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-11',
      primaryEntity,
      additionalContacts: [
        {
          id: 'dual-linked-professional',
          name: 'Meera Kapoor',
          phone: '9876543230',
          professional_id: 'professional-2',
          linkedProfessional: {
            id: 'professional-2',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543230',
            alternate_phone: '9876543231',
          },
        },
        {
          id: 'lead-professionals-junction',
          name: 'Meera Kapoor',
          phone: '9876543230',
          professional_id: 'professional-2',
          is_primary_contact: true,
          linkedProfessional: {
            id: 'professional-2',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543230',
          },
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[0]).toMatchObject({
      key: 'lead:lead-1',
      name: 'Aarav Sharma',
      profileTarget: { entityType: 'lead', entityId: 'lead-1' },
      isPrimary: true,
    });
    expect(contacts[1]).toMatchObject({
      key: 'professional:professional-2',
      name: 'Meera Kapoor',
      role: 'Architect',
      badgeKind: 'professional',
      profileTarget: { entityType: 'professional', entityId: 'professional-2' },
      phones: ['9876543230', '9876543231'],
      isPrimary: false,
    });
  });

  it('does not render a duplicate card for a professional-designation lead that is the linked professional', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-12',
      primaryEntity: {
        entityType: 'lead',
        entityId: 'lead-1',
        name: 'Meera Kapoor',
        role: 'Architect',
        phone: '9876543230',
      },
      additionalContacts: [
        {
          id: 'linked-meera',
          name: 'Meera Kapoor',
          professional_id: 'professional-2',
          linkedProfessional: {
            id: 'professional-2',
            name: 'Meera Kapoor',
            professional_type: 'Architect',
            phone: '9876543230',
          },
        },
      ],
    });

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      key: 'lead:lead-1',
      name: 'Meera Kapoor',
      profileTarget: { entityType: 'lead', entityId: 'lead-1' },
      isPrimary: true,
    });
  });

  it('keeps a genuinely different linked professional on a homeowner lead', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-13',
      primaryEntity,
      additionalContacts: [
        {
          id: 'site-architect',
          name: 'Vikram Rao',
          professional_id: 'professional-3',
          linkedProfessional: {
            id: 'professional-3',
            name: 'Vikram Rao',
            professional_type: 'Architect',
            phone: '9876543250',
          },
        },
      ],
    });

    expect(contacts).toHaveLength(2);
    expect(contacts[0].name).toBe('Aarav Sharma');
    expect(contacts[1]).toMatchObject({
      name: 'Vikram Rao',
      badgeKind: 'professional',
      profileTarget: { entityType: 'professional', entityId: 'professional-3' },
      isPrimary: false,
    });
  });

  it('supports both alternatePhone and alternate_phone and excludes invalid numbers', () => {
    const contacts = buildTaskSheetContacts({
      taskId: 'task-7',
      primaryEntity,
      additionalContacts: [
        {
          id: 'mixed-phone-keys',
          name: 'Valid Contact',
          phone: '9876543223',
          alternatePhone: '+91 98765 43224',
          alternate_phone: '12345',
        },
        {
          id: 'invalid-contact',
          name: 'Invalid Contact',
          phone: '12345',
          alternate_phone: '0000000000',
        },
      ],
    });

    expect(contacts[1].phones).toEqual(['9876543223', '+91 98765 43224']);
    expect(contacts[2].phones).toEqual([]);
  });

  it('returns no contacts without a task id or primary entity id', () => {
    expect(
      buildTaskSheetContacts({
        taskId: '',
        primaryEntity,
      }),
    ).toEqual([]);
    expect(
      buildTaskSheetContacts({
        taskId: 'task-8',
        primaryEntity: { ...primaryEntity, entityId: '' },
      }),
    ).toEqual([]);
  });
});
