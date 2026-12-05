import type { Lead, Professional } from '@/mobile/types/crmTypes';
import { getProfessionalLeadRoleBadges, type ProfessionalLeadLink } from '@/lib/professionalLeadAssociations';
import {
  resolveProfessionalForProfessionalLead,
  type ProfessionalLeadCandidate,
} from '@/lib/professionalResolver';
import { extractReferredBy } from '@/lib/referredBy';

export interface ProfessionalLinkedLead {
  lead: Lead;
  roles: string[];
}

interface RankedProfessionalLinkedLead extends ProfessionalLinkedLead {
  directLink: boolean;
  sourceIndex: number;
}

/**
 * Merges the active leads with the supplementary leads.
 *
 * The supplementary leads are the rows the active lead list never carries —
 * a converted or a lost lead. A lead that exists in both lists is kept
 * once, and the active row wins because it is the fresher read.
 */
export function mergeProfessionalLeadSources(
  activeLeads: Lead[],
  supplementaryLeads: Lead[],
): Lead[] {
  if (!supplementaryLeads.length) return activeLeads;
  const byLeadId = new Map<string, Lead>();
  activeLeads.forEach((lead) => byLeadId.set(lead.id, lead));
  supplementaryLeads.forEach((lead) => {
    if (!byLeadId.has(lead.id)) byLeadId.set(lead.id, lead);
  });
  return Array.from(byLeadId.values());
}

/**
 * The site role of every professional type the CRM knows about.
 *
 * The badge has to describe the professional, so a consultant is a
 * "Site Consultant" — labelling every non-contractor as "Site Architect"
 * misreported the whole directory.
 */
const SITE_ROLE_BY_PROFESSIONAL_TYPE: Record<string, string> = {
  contractor: 'Site Contractor',
  architect: 'Site Architect',
  consultant: 'Site Consultant',
  interior_designer: 'Site Interior Designer',
  kitchen_maker: 'Site Kitchen Maker',
};

/**
 * Derives the site role badge from the professional type.
 *
 * A known type maps to its own badge, an unknown snake_case type is title
 * cased, and a missing type falls back to the generic "Site Professional".
 */
export function resolveProfessionalSiteRole(
  professionalType: string | null | undefined,
): string {
  const normalized = (professionalType ?? '').trim().toLowerCase();
  if (!normalized) return 'Site Professional';
  const known = SITE_ROLE_BY_PROFESSIONAL_TYPE[normalized];
  if (known) return known;
  const titled = normalized
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
  return `Site ${titled}`;
}

/** Pure resolver for all professional -> lead relationship sources. */
export function resolveProfessionalLinkedLeads(
  professional: Professional,
  leads: Lead[],
  professionalCandidates: ProfessionalLeadCandidate[],
  professionalLeadLinks: ProfessionalLeadLink[],
): ProfessionalLinkedLead[] {
  const professionalName = (professional.full_name || '').trim().toLowerCase();
  const siteRole = resolveProfessionalSiteRole(professional.professional_type);
  const ranked: RankedProfessionalLinkedLead[] = [];

  leads.forEach((lead, sourceIndex) => {
    if (lead.is_deleted) return;
    const hasJunctionLink = professionalLeadLinks.some(
      (link) => link.lead_id === lead.id && link.professional_id === professional.id,
    );
    const addedViaLead = professional.added_via_lead_id === lead.id;
    const roles = getProfessionalLeadRoleBadges(
      professional.id,
      professional.phone,
      {
        id: lead.id,
        designation: lead.designation,
        phone: lead.phone,
        professional_id: lead.professional_id ?? null,
        referred_by: lead.referred_by,
        additional_contacts: lead.additional_contacts,
      },
      professionalLeadLinks,
    );

    const referred = extractReferredBy(lead.referred_by);
    const referredName = (referred.name || '').trim().toLowerCase();
    const isReferrer =
      (!!referred.id && referred.id === professional.id) ||
      (!!professionalName && !!referredName && referredName === professionalName);
    if (isReferrer && !roles.includes('Referrer')) roles.push('Referrer');

    // A lead can carry several professionals. The additional contacts are
    // therefore matched against **this** professional instead of taking the
    // first contact's id, which used to hide every professional that was not
    // listed first.
    const isAdditionalContact = lead.additional_contacts.some(
      (contact) => contact.professional_id === professional.id,
    );
    const resolvedPrimaryProfessionalId = resolveProfessionalForProfessionalLead(
      lead.designation,
      lead.phone,
      professionalCandidates,
    );
    if (
      (isAdditionalContact || resolvedPrimaryProfessionalId === professional.id) &&
      !roles.some((role) => role.startsWith('Site '))
    ) {
      roles.push(siteRole);
    }
    if (addedViaLead && !roles.includes('Added via Lead')) roles.push('Added via Lead');

    if (roles.length > 0 || hasJunctionLink || addedViaLead) {
      ranked.push({
        lead,
        roles,
        directLink: hasJunctionLink || addedViaLead,
        sourceIndex,
      });
    }
  });

  // A directly linked lead comes first; the rest keep the order they had.
  ranked.sort((a, b) => {
    if (a.directLink !== b.directLink) return a.directLink ? -1 : 1;
    return a.sourceIndex - b.sourceIndex;
  });

  const byLeadId = new Map<string, ProfessionalLinkedLead>();
  ranked.forEach(({ lead, roles }) => {
    const existing = byLeadId.get(lead.id);
    if (!existing) {
      byLeadId.set(lead.id, { lead, roles: [...roles] });
      return;
    }
    roles.forEach((role) => {
      if (!existing.roles.includes(role)) existing.roles.push(role);
    });
  });
  return Array.from(byLeadId.values());
}
