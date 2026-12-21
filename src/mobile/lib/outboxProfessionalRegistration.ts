import { isProfessionalDesignation } from "@/lib/professionalResolver";
import { normalizePhone10 } from "@/lib/phone";

export interface OutboxProfessionalContactCandidate {
  professionalId: string | null;
  name: string;
  phone: string;
  alternatePhone: string | null;
  email: string | null;
  firmName: string | null;
  designation: string;
  isPrimaryContact: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readProfessionalContact(
  record: Record<string, unknown>,
  isPrimaryContact: boolean,
): OutboxProfessionalContactCandidate | null {
  const designation = typeof record.designation === "string" ? record.designation : "";
  const professionalId = typeof record.professional_id === "string" && record.professional_id.trim()
    ? record.professional_id.trim()
    : null;
  const explicitProfessional = typeof record.is_professional === "boolean"
    ? record.is_professional
    : typeof record.isProfessional === "boolean"
      ? record.isProfessional
      : null;
  const isProfessional = Boolean(professionalId)
    || explicitProfessional === true
    || (explicitProfessional === null && isProfessionalDesignation(designation));
  if (!isProfessional) return null;

  return {
    professionalId,
    name: typeof record.name === "string" ? record.name.trim() : "",
    phone: typeof record.phone === "string" ? record.phone : "",
    alternatePhone:
      typeof record.alternate_phone === "string"
        ? record.alternate_phone
        : typeof record.alternatePhone === "string"
          ? record.alternatePhone
          : null,
    email: typeof record.email === "string" ? record.email : null,
    firmName:
      typeof record.firm_name === "string"
        ? record.firm_name
        : typeof record.firmName === "string"
          ? record.firmName
          : null,
    designation,
    isPrimaryContact,
  };
}

/** Extracts the primary contact and professional Additional Contacts in save order. */
export function getOutboxProfessionalContacts(
  payload: Record<string, unknown>,
): OutboxProfessionalContactCandidate[] {
  const candidates: OutboxProfessionalContactCandidate[] = [];
  const primary = readProfessionalContact(payload, true);
  if (primary) candidates.push(primary);

  if (Array.isArray(payload.additional_contacts)) {
    for (const entry of payload.additional_contacts) {
      const record = asRecord(entry);
      if (!record) continue;
      const candidate = readProfessionalContact(record, false);
      if (candidate) candidates.push(candidate);
    }
  }

  // A selected primary contact must win when the same professional is also
  // repeated in Additional Contacts; resolve by stable ID or normalized phone.
  const byContactKey = new Map<string, OutboxProfessionalContactCandidate>();
  for (const candidate of candidates) {
    const phone10 = normalizePhone10(candidate.phone);
    const key = candidate.professionalId
      ? `id:${candidate.professionalId}`
      : phone10
        ? `phone:${phone10}`
        : null;
    if (!key) continue;

    const existing = byContactKey.get(key);
    if (!existing || (candidate.isPrimaryContact && !existing.isPrimaryContact)) {
      byContactKey.set(key, candidate);
    }
  }
  return Array.from(byContactKey.values());
}

function hasStructuredProfessionalReferrer(value: unknown): boolean {
  const record = asRecord(value);
  return typeof record?.id === "string" && Boolean(record.id.trim());
}

export interface OutboxProfessionalRegistrationDeps<TPayload, TLead extends { id: string }> {
  addLead: (payload: TPayload) => Promise<TLead>;
  registerProfessionalLink: (lead: TLead, payload: TPayload) => Promise<void>;
  onLinkFailure: (error: unknown) => void;
}

/**
 * Runs the Group 1 / Group 3 link step for an already-created lead. This is
 * also used when replay recovers a lead inserted by an earlier interrupted
 * attempt, so the junction rows can be repaired without another lead insert.
 */
export async function registerProfessionalLinksForLead<
  TPayload extends { designation?: unknown; additional_contacts?: unknown; referred_by?: unknown },
  TLead extends { id: string },
>(
  lead: TLead,
  payload: TPayload,
  deps: Pick<OutboxProfessionalRegistrationDeps<TPayload, TLead>, "registerProfessionalLink" | "onLinkFailure">,
): Promise<void> {
  const record = payload as Record<string, unknown>;
  if (
    getOutboxProfessionalContacts(record).length === 0
    && !hasStructuredProfessionalReferrer(record.referred_by)
  ) {
    return;
  }

  try {
    await deps.registerProfessionalLink(lead, payload);
  } catch (error) {
    deps.onLinkFailure(error);
  }
}

/**
 * Creates the lead once, then runs the same repairable Group 1 / Group 3 link
 * step used by replay recovery. Link failures are non-fatal: the lead now
 * exists and must never be re-created by a retry of this follow-up step.
 */
export async function createLeadAndRegisterProfessionalLink<
  TPayload extends { designation?: unknown; additional_contacts?: unknown; referred_by?: unknown },
  TLead extends { id: string },
>(
  payload: TPayload,
  deps: OutboxProfessionalRegistrationDeps<TPayload, TLead>,
): Promise<TLead> {
  const lead = await deps.addLead(payload);
  await registerProfessionalLinksForLead(lead, payload, deps);
  return lead;
}
