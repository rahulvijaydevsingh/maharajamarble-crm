import type { Lead, Professional } from '@/mobile/types/crmTypes';
import { getProfessionalLeadRoleBadges, type ProfessionalLeadLink } from '@/lib/professionalLeadAssociations';
import {
  resolveProfessionalForProfessionalLead,
  type ProfessionalLeadCandidate,
} from '@/lib/professionalResolver';
import { extractReferredBy } from '@/lib/referredBy';

export interface ProfessionalLinkedLead { lead: Lead; roles: string[] }
interface RankedProfessionalLinkedLead extends ProfessionalLinkedLead {
  directLink: boolean;
  sourceIndex: number;
}

/** Pure resolver for all professional -> lead relationship sources. */
export function resolveProfessionalLinkedLeads(
  professional: Professional,
  leads: Lead[],
  professionalCandidates: ProfessionalLeadCandidate[],
  professionalLeadLinks: ProfessionalLeadLink[],
): ProfessionalLinkedLead[] {
  const professionalName = (professional.full_name || '').trim().toLowerCase();
  const siteRole = (professional.professional_type || '').toLowerCase() === 'contractor'
    ? 'Site Contractor'
    : 'Site Architect';
  const ranked: RankedProfessionalLinkedLead[] = [];

  leads.forEach((lead, sourceIndex) => {
    if (lead.is_deleted) return;
    const hasJunctionLink = professionalLeadLinks.some(
      link => link.lead_id === lead.id && link.professional_id === professional.id,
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
    const isReferrer = (!!referred.id && referred.id === professional.id) ||
      (!!professionalName && !!referredName && referredName === professionalName);
    if (isReferrer && !roles.includes('Referrer')) roles.push('Referrer');

    const contactProfessionalId = lead.additional_contacts.find(contact => contact.professional_id)
      ?.professional_id;
    const resolvedProfessionalId = contactProfessionalId ||
      resolveProfessionalForProfessionalLead(lead.designation, lead.phone, professionalCandidates);
    if (resolvedProfessionalId === professional.id && !roles.some(role => role.startsWith('Site '))) {
      roles.push(siteRole);
    }
    if (addedViaLead && !roles.includes('Added via Lead')) roles.push('Added via Lead');

    if (roles.length > 0 || hasJunctionLink || addedViaLead) {
      ranked.push({ lead, roles, directLink: hasJunctionLink || addedViaLead, sourceIndex });
    }
  });

  ranked.sort((a,b) => a.directLink !== b.directLink ? (a.directLink ? -1 : 1) : a.sourceIndex - b.sourceIndex);
  const byLeadId = new Map<string, ProfessionalLinkedLead>();
  ranked.forEach(({lead,roles}) => {
    const existing = byLeadId.get(lead.id);
    if (!existing) {
      byLeadId.set(lead.id,{lead,roles:[...roles]});
      return;
    }
    roles.forEach(role => { if (!existing.roles.includes(role)) existing.roles.push(role); });
  });
  return Array.from(byLeadId.values());
}
