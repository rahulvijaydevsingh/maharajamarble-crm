import { describe, expect, it } from 'vitest';
import type { Lead, Professional } from '@/mobile/types/crmTypes';
import type { ProfessionalLeadCandidate } from '@/lib/professionalResolver';
import type { ProfessionalLeadLink } from '@/lib/professionalLeadAssociations';
import {
  mergeProfessionalLeadSources,
  resolveProfessionalLinkedLeads,
  resolveProfessionalSiteRole,
} from '@/mobile/lib/professionalLinkedLeads';

function makeLead(id: string, overrides: Partial<Lead> = {}): Lead {
  return {
    id,
    full_name: id,
    phone: '',
    designation: 'owner',
    site_location: '',
    material_interests: [],
    construction_stage: '',
    lead_source: '',
    priority: 3,
    status: 'new',
    next_action_at: '',
    reminder_enabled: false,
    assigned_to: '',
    created_by: '',
    updated_by: '',
    created_at: '',
    updated_at: '',
    additional_contacts: [],
    attachments: [],
    ...overrides,
  };
}

function makeProfessional(overrides: Partial<Professional> = {}): Professional {
  return {
    id: 'professional-1',
    full_name: 'Harmeet Ji',
    phone: '8146428915',
    professional_type: 'consultant',
    firm_name: 'Inovik Modular Kitchen',
    office_location: 'Ambala',
    preferred_materials: [],
    professional_status: 'active',
    assigned_to: 'Mandeep singh',
    created_by: 'Mandeep singh',
    updated_by: 'Mandeep singh',
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

const candidates: ProfessionalLeadCandidate[] = [
  { id: 'professional-1', phone: '8146428915', alternate_phone: null, status: 'active' },
];
const noLinks: ProfessionalLeadLink[] = [];

describe('resolveProfessionalLinkedLeads', () => {
  it('resolves junction links', () => {
    const lead = makeLead('lead-1', { designation: 'consultant', phone: '8146428915' });
    const links: ProfessionalLeadLink[] = [
      {
        lead_id: 'lead-1',
        professional_id: 'professional-1',
        is_primary_contact: true,
        contact_designation: 'consultant',
      },
    ];
    const result = resolveProfessionalLinkedLeads(makeProfessional(), [lead], candidates, links);
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('uses added_via_lead_id without a junction row', () => {
    const result = resolveProfessionalLinkedLeads(
      makeProfessional({ added_via_lead_id: 'lead-origin' }),
      [makeLead('lead-origin')],
      candidates,
      noLinks,
    );
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Added via Lead');
  });

  it('deduplicates the same lead when junction and added_via both match', () => {
    const lead = makeLead('lead-both', { designation: 'consultant', phone: '8146428915' });
    const links: ProfessionalLeadLink[] = [
      {
        lead_id: 'lead-both',
        professional_id: 'professional-1',
        is_primary_contact: true,
        contact_designation: 'consultant',
      },
    ];
    const result = resolveProfessionalLinkedLeads(
      makeProfessional({ added_via_lead_id: 'lead-both' }),
      [lead],
      candidates,
      links,
    );
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Added via Lead');
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('resolves referrals without matching unrelated homeowner phone numbers', () => {
    const referred = makeLead('referral', { referred_by: { id: 'professional-1', name: 'Harmeet Ji' } });
    const homeowner = makeLead('homeowner', { phone: '8146428915', designation: 'owner' });
    const result = resolveProfessionalLinkedLeads(makeProfessional(), [homeowner, referred], candidates, noLinks);
    expect(result.map((item) => item.lead.id)).toEqual(['referral']);
    expect(result[0].roles).toContain('Referrer');
  });

  it('filters deleted leads and leaves independent professionals unlinked', () => {
    const result = resolveProfessionalLinkedLeads(
      makeProfessional({ id: 'independent', full_name: 'Independent Designer', phone: '7000000000' }),
      [
        makeLead('deleted', { is_deleted: true, designation: 'consultant', phone: '7000000000' }),
        makeLead('homeowner', { designation: 'owner', phone: '7000000000' }),
      ],
      [{ id: 'independent', phone: '7000000000', status: 'active' }],
      noLinks,
    );
    expect(result).toEqual([]);
  });

  it('keeps a converted and a lost lead but drops a deleted one', () => {
    const converted = makeLead('lead-converted', {
      designation: 'consultant',
      phone: '8146428915',
      status: 'converted',
      is_converted: true,
    });
    const lost = makeLead('lead-lost', {
      designation: 'consultant',
      phone: '8146428915',
      status: 'lost',
    });
    const deleted = makeLead('lead-deleted', {
      designation: 'consultant',
      phone: '8146428915',
      is_deleted: true,
    });

    const result = resolveProfessionalLinkedLeads(
      makeProfessional(),
      [converted, lost, deleted],
      candidates,
      noLinks,
    );
    expect(result.map((item) => item.lead.id)).toEqual(['lead-converted', 'lead-lost']);
  });
});

describe('multi professional leads', () => {
  const multiCandidates: ProfessionalLeadCandidate[] = [
    { id: 'professional-1', phone: '9111111111', alternate_phone: null, status: 'active' },
    { id: 'professional-2', phone: '9222222222', alternate_phone: null, status: 'active' },
    { id: 'professional-3', phone: '9333333333', alternate_phone: null, status: 'active' },
  ];

  it('links the professional that sits at index 1 of the additional contacts', () => {
    const lead = makeLead('lead-multi-contact', {
      designation: 'owner',
      phone: '9000000000',
      additional_contacts: [
        {
          id: 'ac-1',
          name: 'Pro One',
          phone: '9111111111',
          designation: 'contractor',
          professional_id: 'professional-1',
        },
        {
          id: 'ac-2',
          name: 'Pro Two',
          phone: '9222222222',
          designation: 'consultant',
          professional_id: 'professional-2',
        },
      ],
    });

    const result = resolveProfessionalLinkedLeads(
      makeProfessional({
        id: 'professional-2',
        full_name: 'Pro Two',
        phone: '9222222222',
        professional_type: 'consultant',
      }),
      [lead],
      multiCandidates,
      noLinks,
    );

    expect(result).toHaveLength(1);
    expect(result[0].lead.id).toBe('lead-multi-contact');
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('links the professional that matches the primary lead designation and phone', () => {
    const lead = makeLead('lead-primary-match', {
      designation: 'consultant',
      phone: '9222222222',
      additional_contacts: [
        {
          id: 'ac-1',
          name: 'Pro One',
          phone: '9111111111',
          designation: 'contractor',
          professional_id: 'professional-1',
        },
      ],
    });

    const result = resolveProfessionalLinkedLeads(
      makeProfessional({
        id: 'professional-2',
        full_name: 'Pro Two',
        phone: '9222222222',
        professional_type: 'consultant',
      }),
      [lead],
      multiCandidates,
      noLinks,
    );

    expect(result).toHaveLength(1);
    expect(result[0].lead.id).toBe('lead-primary-match');
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('does not let another professional additional contact hide the matching professional', () => {
    // The lead belongs to professional-1 and carries professional-3 as an
    // additional contact, while its phone number is professional-2's. The
    // additional contact must not short circuit the phone resolution.
    const lead = makeLead('lead-three-professionals', {
      designation: 'consultant',
      phone: '9222222222',
      professional_id: 'professional-1',
      additional_contacts: [
        {
          id: 'ac-1',
          name: 'Pro Three',
          phone: '9333333333',
          designation: 'architect',
          professional_id: 'professional-3',
        },
      ],
    });

    const result = resolveProfessionalLinkedLeads(
      makeProfessional({
        id: 'professional-2',
        full_name: 'Pro Two',
        phone: '9222222222',
        professional_type: 'consultant',
      }),
      [lead],
      multiCandidates,
      noLinks,
    );

    expect(result).toHaveLength(1);
    expect(result[0].lead.id).toBe('lead-three-professionals');
    expect(result[0].roles).toContain('Site Consultant');
  });
});

describe('resolveProfessionalSiteRole', () => {
  it('maps every known professional type to its own site role', () => {
    expect(resolveProfessionalSiteRole('contractor')).toBe('Site Contractor');
    expect(resolveProfessionalSiteRole('architect')).toBe('Site Architect');
    expect(resolveProfessionalSiteRole('consultant')).toBe('Site Consultant');
    expect(resolveProfessionalSiteRole('interior_designer')).toBe('Site Interior Designer');
    expect(resolveProfessionalSiteRole('kitchen_maker')).toBe('Site Kitchen Maker');
  });

  it('title cases an unknown snake_case type', () => {
    expect(resolveProfessionalSiteRole('real_estate_developer')).toBe('Site Real Estate Developer');
  });

  it('falls back to a generic role when the type is missing', () => {
    expect(resolveProfessionalSiteRole('')).toBe('Site Professional');
    expect(resolveProfessionalSiteRole(null)).toBe('Site Professional');
  });
});

describe('the site role of a multi professional lead', () => {
  const multiCandidates: ProfessionalLeadCandidate[] = [
    { id: 'professional-1', phone: '9111111111', alternate_phone: null, status: 'active' },
    { id: 'professional-2', phone: '9222222222', alternate_phone: null, status: 'active' },
    { id: 'professional-3', phone: '9333333333', alternate_phone: null, status: 'active' },
  ];

  const lead = makeLead('lead-three-professionals', {
    designation: 'consultant',
    phone: '9222222222',
    professional_id: 'professional-1',
    additional_contacts: [
      {
        id: 'ac-1',
        name: 'Pro Three',
        phone: '9333333333',
        designation: 'architect',
        professional_id: 'professional-3',
      },
    ],
  });

  it('calls a consultant a site consultant', () => {
    const result = resolveProfessionalLinkedLeads(
      makeProfessional({
        id: 'professional-2',
        full_name: 'Pro Two',
        phone: '9222222222',
        professional_type: 'consultant',
      }),
      [lead],
      multiCandidates,
      noLinks,
    );
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('calls an interior designer a site interior designer', () => {
    const result = resolveProfessionalLinkedLeads(
      makeProfessional({
        id: 'professional-2',
        full_name: 'Pro Two',
        phone: '9222222222',
        professional_type: 'interior_designer',
      }),
      [lead],
      multiCandidates,
      noLinks,
    );
    expect(result[0].roles).toContain('Site Interior Designer');
  });
});

describe('mergeProfessionalLeadSources', () => {
  it('keeps a lead that exists in both lists only once', () => {
    const active = makeLead('lead-active');
    const supplementary = makeLead('lead-active');
    const merged = mergeProfessionalLeadSources([active], [supplementary]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('lead-active');
  });

  it('appends the leads the active list does not carry', () => {
    const merged = mergeProfessionalLeadSources(
      [makeLead('lead-active')],
      [makeLead('lead-lost'), makeLead('lead-converted')],
    );
    expect(merged.map((lead) => lead.id)).toEqual([
      'lead-active',
      'lead-lost',
      'lead-converted',
    ]);
  });

  it('returns the active list untouched when there is nothing supplementary', () => {
    const active = [makeLead('lead-active')];
    expect(mergeProfessionalLeadSources(active, [])).toBe(active);
  });
});
