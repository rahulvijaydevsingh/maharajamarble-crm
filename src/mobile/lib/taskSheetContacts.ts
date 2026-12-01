import { normalizePhone10 } from '@/lib/phone';

export type TaskSheetEntityKind = 'lead' | 'customer' | 'professional';

export interface TaskSheetProfileTarget {
  entityType: TaskSheetEntityKind;
  entityId: string;
}

export interface TaskSheetContactPerson {
  key: string;
  name: string;
  /** Designation / role badge label (e.g. "Homeowner", "Architect", "Builder", "Site Manager"). */
  role: string;
  /** Entity kind for EntityBadge styling ('lead' | 'customer' | 'professional'). */
  badgeKind: TaskSheetEntityKind;
  /** Profile route target when clickable (Primary Lead/Customer/Professional, or linked Professional). Null for plain non-linked site contacts. */
  profileTarget: TaskSheetProfileTarget | null;
  /** Deduplicated list of valid phone strings (primary + alternate_phone, etc.) preserving original display formatting. */
  phones: string[];
  /** Call-log entity attribution passed to MobilePhoneLink. */
  callTargetBase: {
    entityType: TaskSheetEntityKind;
    entityId: string;
    entityName: string;
    taskId: string;
  };
  isPrimary: boolean;
}

export interface TaskSheetLinkedProfessionalInput {
  id: string;
  name: string;
  professionalType?: string | null;
  professional_type?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  alternate_phone?: string | null;
}

export interface TaskSheetAdditionalContactInput {
  id?: string | null;
  name?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  alternate_phone?: string | null;
  relation?: string | null;
  designation?: string | null;
  professional_id?: string | null;
  is_primary_contact?: boolean;
  is_professional?: boolean;
  linkedProfessional?: TaskSheetLinkedProfessionalInput | null;
}

export interface BuildTaskSheetContactsInput {
  taskId: string;
  primaryEntity: {
    entityType: TaskSheetEntityKind;
    entityId: string;
    name: string;
    role: string;
    phone?: string | null;
    alternatePhone?: string | null;
    alternate_phone?: string | null;
  };
  additionalContacts?: readonly TaskSheetAdditionalContactInput[] | null;
}

function firstNonEmpty(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return '';
}

function getValidPhones(values: Array<string | null | undefined>): string[] {
  const phones = new Map<string, string>();
  values.forEach((value) => {
    const displayValue = typeof value === 'string' ? value.trim() : '';
    if (!displayValue) return;
    const normalized = normalizePhone10(displayValue);
    if (!normalized || phones.has(normalized)) return;
    phones.set(normalized, displayValue);
  });
  return [...phones.values()];
}

function normalizedName(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function phoneKeys(phones: string[]): Set<string> {
  return new Set(
    phones
      .map((phone) => normalizePhone10(phone))
      .filter((phone): phone is string => Boolean(phone)),
  );
}

function sameProfile(
  left: TaskSheetProfileTarget | null,
  right: TaskSheetProfileTarget | null,
): boolean {
  return Boolean(
    left &&
      right &&
      left.entityType === right.entityType &&
      left.entityId === right.entityId,
  );
}

function shouldMergePeople(
  existing: TaskSheetContactPerson,
  candidate: TaskSheetContactPerson,
): boolean {
  if (existing.key === candidate.key) return true;
  if (existing.profileTarget && candidate.profileTarget) {
    return sameProfile(existing.profileTarget, candidate.profileTarget);
  }

  const leftName = normalizedName(existing.name);
  const rightName = normalizedName(candidate.name);
  if (!leftName || leftName !== rightName) return false;

  const leftPhones = phoneKeys(existing.phones);
  const rightPhones = phoneKeys(candidate.phones);
  if (leftPhones.size === 0 && rightPhones.size === 0) return true;

  return [...leftPhones].some((phone) => rightPhones.has(phone));
}

function mergePhones(left: string[], right: string[]): string[] {
  return getValidPhones([...left, ...right]);
}

/**
 * Builds the ordered contact list shown below the Mobile Task Sheet actions.
 * The primary entity is first, explicitly primary site contacts follow, and
 * the remaining site contacts retain their saved order.
 */
export function buildTaskSheetContacts({
  taskId,
  primaryEntity,
  additionalContacts = [],
}: BuildTaskSheetContactsInput): TaskSheetContactPerson[] {
  const entityId = primaryEntity.entityId.trim();
  const primaryName = firstNonEmpty(primaryEntity.name, 'Contact');
  if (!taskId.trim() || !entityId) return [];

  const primaryProfileTarget: TaskSheetProfileTarget = {
    entityType: primaryEntity.entityType,
    entityId,
  };
  const primaryPhones = getValidPhones([
    primaryEntity.phone,
    primaryEntity.alternatePhone,
    primaryEntity.alternate_phone,
  ]);
  const people: TaskSheetContactPerson[] = [
    {
      key: `${primaryEntity.entityType}:${entityId}`,
      name: primaryName,
      role: firstNonEmpty(primaryEntity.role, 'Contact'),
      badgeKind: primaryEntity.entityType,
      profileTarget: primaryProfileTarget,
      phones: primaryPhones,
      callTargetBase: {
        entityType: primaryEntity.entityType,
        entityId,
        entityName: primaryName,
        taskId,
      },
      isPrimary: true,
    },
  ];

  const orderedContacts = [...additionalContacts].sort(
    (left, right) =>
      Number(right?.is_primary_contact === true) -
      Number(left?.is_primary_contact === true),
  );

  orderedContacts.forEach((contact, index) => {
    if (!contact || typeof contact !== 'object') return;

    const linkedProfessional = contact.linkedProfessional ?? null;
    const professionalId = firstNonEmpty(
      linkedProfessional?.id,
      contact.professional_id,
    );
    const isLinkedProfessional = Boolean(professionalId);
    const name = firstNonEmpty(
      linkedProfessional?.name,
      contact.name,
    );
    if (!name) return;

    const professionalType = firstNonEmpty(
      linkedProfessional?.professionalType,
      linkedProfessional?.professional_type,
    );
    const role = firstNonEmpty(
      contact.relation,
      contact.designation,
      professionalType,
      contact.is_professional ? 'Professional' : 'Site Contact',
    );
    const profileTarget: TaskSheetProfileTarget | null = isLinkedProfessional
      ? { entityType: 'professional', entityId: professionalId }
      : null;
    const badgeKind: TaskSheetEntityKind = isLinkedProfessional || contact.is_professional
      ? 'professional'
      : primaryEntity.entityType;
    const phones = getValidPhones([
      contact.phone,
      contact.alternatePhone,
      contact.alternate_phone,
      linkedProfessional?.phone,
      linkedProfessional?.alternatePhone,
      linkedProfessional?.alternate_phone,
    ]);
    const callTargetEntityType = profileTarget?.entityType ?? primaryEntity.entityType;
    const callTargetEntityId = profileTarget?.entityId ?? entityId;
    const callTargetName = profileTarget ? name : name;
    const fallbackKey = [
      normalizedName(name),
      [...phoneKeys(phones)].sort().join(','),
    ].join(':');
    const key = profileTarget
      ? `professional:${profileTarget.entityId}`
      : `site-contact:${firstNonEmpty(contact.id, fallbackKey, String(index))}`;
    const candidate: TaskSheetContactPerson = {
      key,
      name,
      role,
      badgeKind,
      profileTarget,
      phones,
      callTargetBase: {
        entityType: callTargetEntityType,
        entityId: callTargetEntityId,
        entityName: callTargetName,
        taskId,
      },
      isPrimary: contact.is_primary_contact === true,
    };

    const duplicateIndex = people.findIndex((person) =>
      shouldMergePeople(person, candidate),
    );
    if (duplicateIndex === -1) {
      people.push(candidate);
      return;
    }

    const existing = people[duplicateIndex];
    const candidateHasProfile = Boolean(candidate.profileTarget);
    const existingHasProfile = Boolean(existing.profileTarget);
    people[duplicateIndex] = {
      ...existing,
      key: existingHasProfile ? existing.key : candidateHasProfile ? candidate.key : existing.key,
      name: existing.isPrimary ? existing.name : firstNonEmpty(existing.name, candidate.name),
      role:
        existing.role && existing.role !== 'Site Contact'
          ? existing.role
          : candidate.role,
      badgeKind: existingHasProfile ? existing.badgeKind : candidate.badgeKind,
      profileTarget: existing.profileTarget ?? candidate.profileTarget,
      phones: mergePhones(existing.phones, candidate.phones),
      callTargetBase: existingHasProfile ? existing.callTargetBase : candidate.callTargetBase,
      isPrimary: existing.isPrimary || candidate.isPrimary,
    };
  });

  return people;
}
