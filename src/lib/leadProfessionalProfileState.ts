import type { ProfessionalLeadLink } from "@/lib/professionalLeadAssociations";

export function shouldRefreshLeadProfessionalLinks(
  leadId: string,
  eventType: string,
  newRow?: { lead_id?: string } | null,
  oldRow?: { lead_id?: string } | null,
): boolean {
  // With the default REPLICA IDENTITY, DELETE payloads may omit lead_id.
  // Refetching on any DELETE avoids leaving stale links in the open profile.
  if (eventType === "DELETE") return true;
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
