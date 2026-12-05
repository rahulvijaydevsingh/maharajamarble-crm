import { describe, expect, it } from 'vitest';
import type { Lead, Professional } from '@/mobile/types/crmTypes';
import type { ProfessionalLeadCandidate } from '@/lib/professionalResolver';
import type { ProfessionalLeadLink } from '@/lib/professionalLeadAssociations';
import { resolveProfessionalLinkedLeads } from '@/mobile/lib/professionalLinkedLeads';

function makeLead(id:string, overrides:Partial<Lead> = {}):Lead {
  return {
    id,full_name:id,phone:'',designation:'owner',site_location:'',material_interests:[],
    construction_stage:'',lead_source:'',priority:3,status:'new',next_action_at:'',
    reminder_enabled:false,assigned_to:'',created_by:'',updated_by:'',created_at:'',
    updated_at:'',additional_contacts:[],attachments:[],...overrides,
  };
}
function makeProfessional(overrides:Partial<Professional> = {}):Professional {
  return {
    id:'professional-1',full_name:'Harmeet Ji',phone:'8146428915',
    professional_type:'consultant',firm_name:'Inovik Modular Kitchen',office_location:'Ambala',
    preferred_materials:[],professional_status:'active',assigned_to:'Mandeep singh',
    created_by:'Mandeep singh',updated_by:'Mandeep singh',created_at:'',updated_at:'',
    ...overrides,
  };
}
const candidates:ProfessionalLeadCandidate[]=[
  {id:'professional-1',phone:'8146428915',alternate_phone:null,status:'active'},
];
const noLinks:ProfessionalLeadLink[]=[];

describe('resolveProfessionalLinkedLeads',()=>{
  it('resolves junction links',()=>{
    const lead=makeLead('lead-1',{designation:'consultant',phone:'8146428915'});
    const links:ProfessionalLeadLink[]=[{
      lead_id:'lead-1',professional_id:'professional-1',is_primary_contact:true,contact_designation:'consultant',
    }];
    const result=resolveProfessionalLinkedLeads(makeProfessional(),[lead],candidates,links);
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('uses added_via_lead_id without a junction row',()=>{
    const result=resolveProfessionalLinkedLeads(
      makeProfessional({added_via_lead_id:'lead-origin'}),[makeLead('lead-origin')],candidates,noLinks,
    );
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Added via Lead');
  });

  it('deduplicates the same lead when junction and added_via both match',()=>{
    const lead=makeLead('lead-both',{designation:'consultant',phone:'8146428915'});
    const links:ProfessionalLeadLink[]=[{
      lead_id:'lead-both',professional_id:'professional-1',is_primary_contact:true,contact_designation:'consultant',
    }];
    const result=resolveProfessionalLinkedLeads(
      makeProfessional({added_via_lead_id:'lead-both'}),[lead],candidates,links,
    );
    expect(result).toHaveLength(1);
    expect(result[0].roles).toContain('Added via Lead');
    expect(result[0].roles).toContain('Site Consultant');
  });

  it('resolves referrals without matching unrelated homeowner phone numbers',()=>{
    const referred=makeLead('referral',{referred_by:{id:'professional-1',name:'Harmeet Ji'}});
    const homeowner=makeLead('homeowner',{phone:'8146428915',designation:'owner'});
    const result=resolveProfessionalLinkedLeads(makeProfessional(),[homeowner,referred],candidates,noLinks);
    expect(result.map(item=>item.lead.id)).toEqual(['referral']);
    expect(result[0].roles).toContain('Referrer');
  });

  it('filters deleted leads and leaves independent professionals unlinked',()=>{
    const result=resolveProfessionalLinkedLeads(
      makeProfessional({id:'independent',full_name:'Independent Designer',phone:'7000000000'}),
      [
        makeLead('deleted',{is_deleted:true,designation:'consultant',phone:'7000000000'}),
        makeLead('homeowner',{designation:'owner',phone:'7000000000'}),
      ],
      [{id:'independent',phone:'7000000000',status:'active'}],
      noLinks,
    );
    expect(result).toEqual([]);
  });
});
