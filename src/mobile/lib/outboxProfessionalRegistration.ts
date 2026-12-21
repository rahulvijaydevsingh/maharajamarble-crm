import { isProfessionalDesignation } from "@/lib/professionalResolver";

export interface OutboxProfessionalRegistrationDeps<TPayload, TLead extends { id: string }> {
  addLead: (payload: TPayload) => Promise<TLead>;
  registerProfessionalLink: (lead: TLead, payload: TPayload) => Promise<void>;
  onLinkFailure: (error: unknown) => void;
}

/**
 * Creates the lead once, then attempts its professional association. Link
 * failures are intentionally non-fatal because the lead now exists and must
 * never be re-created by a retry of this follow-up step.
 */
export async function createLeadAndRegisterProfessionalLink<
  TPayload extends { designation?: unknown },
  TLead extends { id: string },
>(
  payload: TPayload,
  deps: OutboxProfessionalRegistrationDeps<TPayload, TLead>,
): Promise<TLead> {
  const lead = await deps.addLead(payload);
  if (typeof payload.designation === "string" && isProfessionalDesignation(payload.designation)) {
    try {
      await deps.registerProfessionalLink(lead, payload);
    } catch (error) {
      deps.onLinkFailure(error);
    }
  }
  return lead;
}
