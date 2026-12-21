import type { ProfessionalLeadLink } from "@/lib/professionalLeadAssociations";

export function shouldRefreshLeadProfessionalLinks(
  leadId: string,
  eventType: string,
  newRow?: { lead_id?: string } | null,
  oldRow?: { lead_id?: string } | null,
): boolean {
  if (eventType === "DELETE") return oldRow?.lead_id === leadId;
  return newRow?.lead_id === leadId || oldRow?.lead_id === leadId;
}

export function getMissingProfessionalIds(
  links: readonly Pick<ProfessionalLeadLink, "professional_id">[],
  availableIds: readonly string[],
): string[] {
  const available = new Set(availableIds);
  return Array.from(new Set(
    links
      .map((link) => link.professional_id)
      .filter((professionalId) => Boolean(professionalId) && !available.has(professionalId)),
  ));
}
