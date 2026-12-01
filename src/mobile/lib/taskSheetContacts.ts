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
  /**
   * True only for the primary task entity (index 0 of the built list).
   *
   * A secondary contact saved with `is_primary_contact` is still a secondary
   * person — that flag only orders the secondary rows — so it never carries
   * `isPrimary: true`.
   */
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

/**
 * True when both people share a normalized name and at least one normalized
 * 10-digit phone — the same person recorded twice.
 */
function isSamePersonByNameAndPhone(
  left: TaskSheetContactPerson,
  right: TaskSheetContactPerson,
): boolean {
  const leftName = normalizedName(left.name);
  const rightName = normalizedName(right.name);
  if (!leftName || leftName !== rightName) return false;

  const leftPhones = phoneKeys(left.phones);
  const rightPhones = phoneKeys(right.phones);
  if (leftPhones.size === 0 && rightPhones.size === 0) return true;

  return [...leftPhones].some((phone) => rightPhones.has(phone));
}

/**
 * Decides whether two contact rows describe the same person.
 *
 * - The same entity id always merges.
 * - Two rows that both point at a profile merge only when they point at the
 *   same profile, or when they are the same person recorded twice (same
 *   normalized name + a shared phone) — e.g. a lead who is also a professional.
 * - A plain site contact (no profile target) merges with a linked professional
 *   as soon as they share a normalized 10-digit phone, even when the names
 *   differ slightly ("Meera" vs "Meera Kapoor").
 * - Two plain site contacts merge on a shared normalized name + phone.
 */
function shouldMergePeople(
  existing: TaskSheetContactPerson,
  candidate: TaskSheetContactPerson,
): boolean {
  if (existing.key === candidate.key) return true;

  const existingHasProfile = Boolean(existing.profileTarget);
  const candidateHasProfile = Boolean(candidate.profileTarget);

  if (existingHasProfile && candidateHasProfile) {
    if (sameProfile(existing.profileTarget, candidate.profileTarget)) return true;
    return isSamePersonByNameAndPhone(existing, candidate);
  }

  // Exactly one side is a plain site contact — a shared phone is enough to
  // treat them as one person and to keep the linked profile target.
  if (existingHasProfile !== candidateHasProfile) {
    const plain = existingHasProfile ? candidate : existing;
    const linked = existingHasProfile ? existing : candidate;
    const plainPhones = phoneKeys(plain.phones);
    const linkedPhones = phoneKeys(linked.phones);
    if (plainPhones.size === 0 || linkedPhones.size === 0) {
      return normalizedName(plain.name) === normalizedName(linked.name);
    }
    return [...plainPhones].some((phone) => linkedPhones.has(phone));
  }

  return isSamePersonByNameAndPhone(existing, candidate);
}

function mergePhones(left: string[], right: string[]): string[] {
  return getValidPhones([...left, ...right]);
}

/**
 * Builds the ordered contact list shown below the Mobile Task Sheet actions.
 * The primary entity is first, explicitly primary site contacts follow, and
 * the remaining site contacts retain their saved order.
 *
 * Only index 0 — the primary task entity — carries `isPrimary: true`.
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
    const callTargetName = name;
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
      isPrimary: false,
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
    // A linked professional is the canonical record — its name, badge and call
    // attribution win over a plain site contact that shares the phone.
    const linkedWins = !existingHasProfile && candidateHasProfile;
    people[duplicateIndex] = {
      ...existing,
      key: existingHasProfile ? existing.key : candidateHasProfile ? candidate.key : existing.key,
      name: existing.isPrimary
        ? existing.name
        : linkedWins
          ? candidate.name
          : firstNonEmpty(existing.name, candidate.name),
      role: linkedWins
        ? candidate.role
        : existing.role && existing.role !== 'Site Contact'
          ? existing.role
          : candidate.role,
      badgeKind: linkedWins
        ? candidate.badgeKind
        : existingHasProfile
          ? existing.badgeKind
          : candidate.badgeKind,
      profileTarget: existing.profileTarget ?? candidate.profileTarget,
      phones: mergePhones(existing.phones, candidate.phones),
      callTargetBase: existingHasProfile ? existing.callTargetBase : candidate.callTargetBase,
      // `isPrimary` belongs to the primary task entity only — a merged
      // secondary contact never turns into a second primary row.
      isPrimary: existing.isPrimary,
    };
  });

  return people;
}
