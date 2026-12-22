import type { ProfessionalLeadLink } from "@/lib/professionalLeadAssociations";

export function shouldRefreshLeadProfessionalLinks(
  leadId: string,
  eventType: string,
  newRow?: { lead_id?: string } | null,
  oldRow?: { id?: string; lead_id?: string } | null,
  loadedLinkIds?: ReadonlySet<string>,
): boolean {
  if (eventType === "DELETE") {
    if (oldRow?.lead_id) return oldRow.lead_id === leadId;
    if (oldRow?.id && loadedLinkIds) return loadedLinkIds.has(oldRow.id);
    return Boolean(loadedLinkIds && loadedLinkIds.size > 0 && !oldRow?.id && !oldRow?.lead_id);
  }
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
