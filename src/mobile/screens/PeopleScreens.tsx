/**
 * People screens for the mobile workspace.
 *
 * Ported from the AI Studio prototype
 * (`studio/src/mobile/screens/PeopleScreens.tsx`) onto the live, RLS-scoped
 * Supabase data layer:
 *
 *  - `useLeads()`, `useCustomers()`, `useProfessionals()` power the directory
 *    (no extra queries are issued by the screens themselves),
 *  - `useTasks()` powers the task tab,
 *  - `useActivityLog()` powers the notes tab,
 *  - `useEntityAttachments()` powers the files tab,
 *  - `useCustomerSecureAttachments()` + `useCanManageCustomerAttachments()`
 *    power the encrypted Customer Vault (RPC gated — stricter than the
 *    `customers.manage_attachments` permission string).
 *
 * There is no mock adapter, no hardcoded staff name, no dark mode and no
 * quotation anywhere in this file.
 */

import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  Briefcase,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FolderOpen,
  Loader2,
  Lock,
  MapPin,
  MessageCircle,
  Navigation,
  Paperclip,
  Phone,
  Plus,
  Search,
  Shield,
  StickyNote,
  Trash2,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';

import { useLeads } from '@/hooks/useLeads';
import { useCustomers } from '@/hooks/useCustomers';
import { useProfessionals } from '@/hooks/useProfessionals';
import { useTasks } from '@/hooks/useTasks';
import { useReminders } from '@/hooks/useReminders';
import { useActivityLog } from '@/hooks/useActivityLog';
import { useMobileControlPanel } from '@/mobile/lib/controlPanelContext';
import { useEntityAttachments } from '@/hooks/useEntityAttachments';
import type { EntityAttachmentRow } from '@/hooks/useEntityAttachments';
import { useCustomerSecureAttachments } from '@/hooks/useCustomerSecureAttachments';
import { useCanManageCustomerAttachments } from '@/hooks/useCanManageCustomerAttachments';
import {
  CUSTOMER_VAULT_PRIVACY_NOTICE,
  canUploadAttachments,
  canViewAttachmentList,
  resolveCustomerVaultAccess,
} from '@/mobile/lib/vaultAccess';
import { useActiveStaff, useActiveStaffOptions } from '@/hooks/useActiveStaff';
import { useAuth } from '@/contexts/AuthContext';
import { useLeadCollaboration } from '@/hooks/useLeadCollaboration';
import { useToast } from '@/hooks/use-toast';
import { useWeakSignalOutbox } from '@/mobile/outbox/WeakSignalOutboxContext';
import { usePermissions } from '@/hooks/usePermissions';
import { ShareCrmDialog } from '@/components/shared/ShareCrmDialog';
import { canActorGrantShareAccess } from '@/lib/crmShare';
import { canManageLostLeadArchive } from '@/lib/lostLeadDeepLink';
import { fetchAllPages } from '@/lib/supabasePagination';
import { Share2 } from 'lucide-react';

import { SecureAttachmentUploader } from '@/components/customers/SecureAttachmentUploader';
import { EntityProfileTaskCard } from '@/mobile/components/EntityProfileTaskCard';
import { MobileEntityAttachmentUploader } from '@/mobile/components/MobileEntityAttachmentUploader';
import { isMobileLocationReviewRole } from '@/mobile/lib/mobileLocationCapture';
import { MobileAttachmentPreviewModal } from '@/mobile/components/MobileAttachmentPreviewModal';
import { MobileAddActivitySheet } from '@/mobile/components/MobileAddActivitySheet';
import { MobileLogVisitSheet } from '@/mobile/components/MobileLogVisitSheet';
import { MobilePhoneLink } from '@/mobile/components/MobilePhoneLink';
import { LeadCollaborationBanner } from '@/components/leads/LeadCollaborationBanner';
import { LeadCollaboratorsSection } from '@/components/leads/LeadCollaboratorsSection';
import { resolveEntityProfileTab } from '@/mobile/lib/entityProfileTaskRouting';

import { supabase } from '@/integrations/supabase/client';
import { normalizePhone10 } from '@/lib/phone';
import { isEntityTypeMatch } from '@/lib/entityType';
import { getLeadConversionAction, isLeadConverted } from '@/lib/leadConversionEligibility';
import type { LeadConversionState } from '@/lib/leadConversionEligibility';
import {
  mergeProfessionalLeadSources,
  resolveProfessionalLinkedLeads,
} from '@/mobile/lib/professionalLinkedLeads';
import {
  canMarkLeadLost,
  evaluateAttachmentDeleteAction,
  resolveAttachmentPreviewKind,
  resolveVerifiedPreviewPayload,
  type AttachmentPreviewKind,
} from '@/mobile/lib/mobileAttachmentActions';
import { fetchAndResolveProfessionalForLead, isProfessionalDesignation, resolveProfessionalForProfessionalLead } from '@/lib/professionalResolver';
import { getGoogleMapsUrlFromPlusCode } from '@/lib/plusCode';
import { SITE_VISIT_AUDIT_REASON_LABELS } from '@/lib/visitAudit';
import { hasVerifiedSiteVisitBadge } from '@/lib/manualActivityService';
import { formatLeadFollowUpDateIst, isSnoozedFollowUp } from '@/lib/leadFollowUpDisplay';

import { EntityBadge, StatusBadge, SubHeader } from '@/mobile/shell/MobileShell';
import { ConvertToCustomerSheet, MarkLostSheet } from '@/mobile/screens/LeadScreens';
import {
  parseAdditionalContacts,
  toCustomerInsert,
  toMobileCustomer,
  toMobileLead,
  toMobileProfessional,
  toMobileTask,
  toProfessionalInsert,
} from '@/mobile/lib/mappers';
import { isSafeStaffName, resolveSafeStaffName } from '@/mobile/lib/staffAttribution';
import {
  buildMapsUrl,
  buildTelUrl,
  buildWhatsAppUrl,
  formatFileSize,
  formatPhoneDisplay,
  formatShortDateTime,
} from '@/mobile/lib/format';
import {
  isTaskActiveAndNotOrphan,
  isTaskVisibleInHistory,
  sortTasksByUrgency,
} from '@/mobile/lib/tasks';
import { formatEntityFollowUpBadge } from '@/lib/taskLifecycleService';

import type {
  CrmTask,
  EntityKind,
  EntityProfileTab,
  Lead,
  MobileCallTarget,
  MobileRoute,
  PeopleFilter,
} from '@/mobile/types/crmTypes';

/* -------------------------------------------------------------------------- */
/* Local types + helpers                                                      */
/* -------------------------------------------------------------------------- */

type PendingDeleteAttachment =
  | { kind: 'entity'; id: string; fileName: string }
  | { kind: 'vault'; id: string; fileName: string };

/**
 * How many rows the people directory renders before the user asks for more.
 *
 * The directory can run into the hundreds of contacts — the list is windowed
 * so the phone stays responsive.
 */
const PEOPLE_LIST_WINDOW_CHUNK = 40;

/** The call-outcome target the shell hands to this screen. */
type CallOutcomeTargetPayload = MobileCallTarget;

interface UnifiedPersonItem {
  key: string;
  entityType: EntityKind;
  entityId: string;
  fullName: string;
  phone: string;
  alternatePhone: string;
  firmName: string;
  location: string;
  subtitle: string;
  /** The *specific* role shown on the badge ("Architect", "Homeowner", …). */
  roleLabel: string;
  statusTag?: string;
  updatedAt: string;
}

interface FormErrors {
  name?: string;
  phone?: string;
  address?: string;
  professionalType?: string;
}

interface ActiveAttachmentPreview {
  fileName: string;
  mimeType: string | null;
  kind: AttachmentPreviewKind;
  blobUrl: string | null;
  blob: Blob | null;
  loading: boolean;
  error: string | null;
  requestId: number;
}

/** `site_supervisor` → `Site Supervisor`. */
function humanizeToken(value?: string | null): string {
  if (!value) return '';
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/**
 * The badge label for a lead. It is always a *role* ("Architect",
 * "Homeowner", "Site Contact"), never the generic word "Lead".
 */
function leadRoleLabel(designation: string | null | undefined, label: string): string {
  const raw = (designation || '').trim();
  if (!raw) return 'Site Contact';
  if (raw.toLowerCase() === 'owner') return 'Homeowner';
  return label || humanizeToken(raw) || 'Site Contact';
}

/** The badge label for a professional — always its type, never "Pro". */
function professionalRoleLabel(professionalType: string | null | undefined, label: string): string {
  const raw = (professionalType || '').trim();
  if (!raw) return 'Site Professional';
  return label || humanizeToken(raw) || 'Site Professional';
}

/** A read-only key/value row used across the overview panels. */
const DetailRow: React.FC<{ label: string; value?: React.ReactNode }> = ({ label, value }) => (
  <div className="flex items-start justify-between gap-3 py-2 border-b last:border-b-0 border-border">
    <span className="text-xs font-semibold text-[#47464C] shrink-0">{label}</span>
    <span className="text-sm text-[#1A1A2E] text-right min-w-0 break-words">{value ?? '—'}</span>
  </div>
);

/** A visible inline validation message. Never rendered as a silent no-op. */
const InlineError: React.FC<{ id?: string; message: string }> = ({ id, message }) => (
  <p id={id} role="alert" className="mt-1.5 text-xs font-semibold text-[#DC2626] flex items-start gap-1">
    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
    <span>{message}</span>
  </p>
);

/** A soft "nothing here yet" panel. */
const EmptyPanel: React.FC<{ title: string; hint?: string }> = ({ title, hint }) => (
  <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-5 text-center space-y-1">
    <p className="text-sm font-bold text-[#1A1A2E]">{title}</p>
    {hint ? <p className="text-xs text-[#47464C]">{hint}</p> : null}
  </div>
);

/* -------------------------------------------------------------------------- */
/* Screen 8 — PeoplePage                                                      */
/* -------------------------------------------------------------------------- */

export const PeoplePage: React.FC<{
  initialFilter?: PeopleFilter;
  onNavigate: (route: MobileRoute) => void;
  onOpenCallOutcome: (target: CallOutcomeTargetPayload) => void;
  /**
   * Called when the user taps a Call link. It only records the intent to
   * call; the outcome sheet opens once the user comes back from the dialer.
   */
  onBeginCall?: (target: CallOutcomeTargetPayload) => void;
}> = ({ initialFilter = 'recent', onNavigate, onOpenCallOutcome, onBeginCall }) => {
  const { leads, loading: leadsLoading } = useLeads();
  const { customers, loading: customersLoading } = useCustomers();
  const { professionals, loading: professionalsLoading } = useProfessionals();
  const { getOptionLabel } = useMobileControlPanel();

  const [filter, setFilter] = useState<PeopleFilter>(initialFilter);
  const [lostLeads, setLostLeads] = useState<ReturnType<typeof toMobileLead>[]>([]);
  const [lostLoading, setLostLoading] = useState(false);
  const [lostLoaded, setLostLoaded] = useState(false);
  const [lostError, setLostError] = useState<string | null>(null);
  const [lostReloadSeq, setLostReloadSeq] = useState(0);
  const [rawSearch, setRawSearch] = useState('');

  // The Lost pill is loaded on demand and RLS-scoped to the caller's leads.
  useEffect(() => {
    if (filter !== 'lost') return undefined;
    let cancelled = false;
    setLostLoading(true);
    setLostError(null);
    type MobileLeadSourceRow = Parameters<typeof toMobileLead>[0];
    void fetchAllPages<MobileLeadSourceRow>(async (from, to) => {
      const result = await supabase
        .from('leads')
        .select('*')
        .eq('status', 'lost')
        .is('deleted_at', null)
        .order('updated_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: result.data as MobileLeadSourceRow[] | null, error: result.error };
    }).then(({ data, error }) => {
      if (cancelled) return;
      if (error) {
        console.error('[mobile people] failed to load lost leads', error);
        setLostLeads([]);
        setLostLoaded(false);
        setLostError('Could not load lost leads. Please try again.');
      } else {
        setLostLeads(data.map((row) => toMobileLead(row)));
        setLostLoaded(true);
        setLostError(null);
      }
      setLostLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [filter, lostReloadSeq]);

  /** The long directory is windowed — the first chunk is rendered. */
  const [visibleCount, setVisibleCount] = useState(PEOPLE_LIST_WINDOW_CHUNK);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  // Deferred value keeps typing responsive on long directories.
  const deferredSearch = useDeferredValue(rawSearch);
  const searchTerm = useMemo(() => deferredSearch.trim().toLowerCase(), [deferredSearch]);

  const allPeople = useMemo<UnifiedPersonItem[]>(() => {
    const leadItems: UnifiedPersonItem[] = leads
      .map((row) => toMobileLead(row))
      .filter((lead) => !lead.is_deleted)
      .map((lead) => {
        const designationLabel =
          getOptionLabel('leads', 'designation', lead.designation) || humanizeToken(lead.designation);
        return {
          key: `lead:${lead.id}`,
          entityType: 'lead' as EntityKind,
          entityId: lead.id,
          fullName: lead.full_name,
          phone: lead.phone ?? '',
          alternatePhone: lead.alternate_phone ?? '',
          firmName: lead.firm_name ?? '',
          location: lead.site_location ?? '',
          subtitle: [designationLabel, lead.firm_name].filter(Boolean).join(' · '),
          roleLabel: leadRoleLabel(lead.designation, designationLabel),
          statusTag:
            lead.status === 'lost'
              ? 'Lost'
              : // The desktop writes `status: 'won'` for a converted lead, so
                // the conversion has to be read from the conversion columns.
                isLeadConverted(lead)
                ? 'Converted'
                : lead.status === 'deal_ready'
                  ? 'Deal Ready'
                  : undefined,
          updatedAt: lead.updated_at ?? '',
        };
      });

    const customerItems: UnifiedPersonItem[] = customers.map((row) => {
      const customer = toMobileCustomer(row);
      const statusLabel =
        getOptionLabel('customers', 'customer_status', customer.customer_status) ||
        humanizeToken(customer.customer_status);
      const materials = customer.material_interests
        .map((value) => getOptionLabel('materials', 'materials', value) || humanizeToken(value))
        .filter(Boolean);
      return {
        key: `customer:${customer.id}`,
        entityType: 'customer' as EntityKind,
        entityId: customer.id,
        fullName: customer.full_name,
        phone: customer.phone ?? '',
        alternatePhone: customer.alternate_phone ?? '',
        firmName: customer.firm_name ?? '',
        location: customer.address ?? '',
        subtitle: [statusLabel, customer.firm_name, materials.slice(0, 2).join(', ')]
          .filter(Boolean)
          .join(' · '),
        roleLabel: 'Homeowner',
        updatedAt: customer.updated_at ?? '',
      };
    });

    const professionalItems: UnifiedPersonItem[] = professionals.map((row) => {
      const professional = toMobileProfessional(row);
      const typeLabel =
        getOptionLabel('professionals', 'professional_type', professional.professional_type) ||
        humanizeToken(professional.professional_type);
      return {
        key: `professional:${professional.id}`,
        entityType: 'professional' as EntityKind,
        entityId: professional.id,
        fullName: professional.full_name,
        phone: professional.phone ?? '',
        alternatePhone: professional.alternate_phone ?? '',
        firmName: professional.firm_name ?? '',
        location: professional.office_location ?? '',
        subtitle: [typeLabel, professional.firm_name].filter(Boolean).join(' · '),
        roleLabel: professionalRoleLabel(professional.professional_type, typeLabel),
        updatedAt: professional.updated_at ?? '',
      };
    });

    return [...leadItems, ...customerItems, ...professionalItems].sort((a, b) => {
      const left = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const right = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return right - left;
    });
  }, [leads, customers, professionals, getOptionLabel]);

  const lostItems = useMemo<UnifiedPersonItem[]>(() => {
    return lostLeads.map((lead) => {
      const designationLabel =
        getOptionLabel('leads', 'designation', lead.designation) || humanizeToken(lead.designation);
      return {
        key: `lost-lead:${lead.id}`,
        entityType: 'lead' as EntityKind,
        entityId: lead.id,
        fullName: lead.full_name,
        phone: lead.phone ?? '',
        alternatePhone: lead.alternate_phone ?? '',
        firmName: lead.firm_name ?? '',
        location: lead.site_location ?? '',
        subtitle: [designationLabel, lead.firm_name, 'Lost'].filter(Boolean).join(' · '),
        roleLabel: leadRoleLabel(lead.designation, designationLabel),
        statusTag: 'Lost',
        updatedAt: lead.updated_at ?? '',
      };
    });
  }, [lostLeads, getOptionLabel]);

  const filtered = useMemo(() => {
    const source = filter === 'lost' ? lostItems : allPeople;
    return source.filter((item) => {
      if (filter === 'leads' && item.entityType !== 'lead') return false;
      if (filter === 'customers' && item.entityType !== 'customer') return false;
      if (filter === 'professionals' && item.entityType !== 'professional') return false;

      if (!searchTerm) return true;
      const haystack = [
        item.fullName,
        item.phone,
        item.alternatePhone,
        item.firmName,
        item.location,
        item.subtitle,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(searchTerm);
    });
  }, [allPeople, lostItems, filter, searchTerm]);

  const filterPills: { id: PeopleFilter; label: string; count?: number }[] = [
    { id: 'recent', label: 'Recent', count: allPeople.length },
    {
      id: 'leads',
      label: 'Leads',
      count: allPeople.filter((person) => person.entityType === 'lead').length,
    },
    {
      id: 'customers',
      label: 'Customers',
      count: allPeople.filter((person) => person.entityType === 'customer').length,
    },
    {
      id: 'professionals',
      label: 'Professionals',
      count: allPeople.filter((person) => person.entityType === 'professional').length,
    },
    { id: 'lost', label: 'Lost', count: lostLoaded ? lostLeads.length : undefined },
  ];

  // A new filter or a new search starts from the top of the list again.
  useEffect(() => {
    setVisibleCount(PEOPLE_LIST_WINDOW_CHUNK);
  }, [filter, searchTerm]);

  const isLoading = leadsLoading || customersLoading || professionalsLoading || (filter === 'lost' && lostLoading);

  return (
    <div className="flex-1 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-[#1A1A2E]">People Directory</h1>
        <button
          type="button"
          onClick={() => onNavigate({ name: 'lead_form', mode: 'create' })}
          className="min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
        >
          <UserPlus className="w-4 h-4 text-[#C9A84C]" />
          <span>New Lead</span>
        </button>
      </div>

      {/* Search — always 16px so the on-screen keyboard behaves. */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#47464C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          aria-label="Search people"
          value={rawSearch}
          onChange={(event) => setRawSearch(event.target.value)}
          placeholder="Search name, phone, firm, or site..."
          className="w-full min-h-[48px] pl-10 pr-10 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
        />
        {rawSearch ? (
          <button
            type="button"
            onClick={() => setRawSearch('')}
            aria-label="Clear search"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center absolute right-0.5 top-1/2 -translate-y-1/2 text-[#47464C]"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {/* Filter pills — no "All" pill. */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {filterPills.map((pill) => {
          const active = filter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              onClick={() => setFilter(pill.id)}
              className={`min-h-[44px] px-3.5 rounded-full font-utility text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 border ${
                active
                  ? 'bg-[#1A1A2E] text-white border-[#1A1A2E]'
                  : 'bg-white text-[#1A1A2E] border-[#E2E8F0]'
              }`}
            >
              <span>{pill.label}</span>
              {typeof pill.count === 'number' ? (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[11px] ${
                    active ? 'bg-accent text-primary' : 'bg-muted text-primary'
                  }`}
                >
                  {pill.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {filter === 'lost' && lostError ? (
        <div role="alert" className="bg-white border border-destructive/30 rounded-[12px] p-4 space-y-3">
          <p className="text-sm font-semibold text-destructive">{lostError}</p>
          <button
            type="button"
            onClick={() => {
              setLostLoaded(false);
              setLostError(null);
              setLostReloadSeq((value) => value + 1);
            }}
            className="min-h-[44px] rounded-[10px] bg-primary px-4 text-sm font-semibold text-primary-foreground"
          >
            Retry
          </button>
        </div>
      ) : isLoading ? (
        <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-6 text-center">
          <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
          <p className="mt-2 text-sm font-bold text-[#1A1A2E]">Loading people…</p>
        </div>
      ) : filtered.length === 0 ? (
        <EmptyPanel title="No matching contacts" hint="Try another name, phone, or filter pill." />
      ) : (
        <div className="space-y-2.5">
          {filtered.slice(0, visibleCount).map((person) => (
            <article
              key={person.key}
              style={{ contentVisibility: 'auto' }}
              className="[content-visibility:auto] [contain-intrinsic-size:auto_180px] bg-white border border-[#E2E8F0] rounded-[12px] p-4 shadow-[0_1px_3px_rgba(26,26,46,0.05)] space-y-3"
            >
              <button
                type="button"
                onClick={() =>
                  onNavigate({
                    name: 'entity_profile',
                    entityType: person.entityType,
                    entityId: person.entityId,
                  })
                }
                className="w-full min-h-[44px] text-left flex items-start justify-between gap-2"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[16px] font-bold text-[#1A1A2E] leading-snug">
                      {person.fullName}
                    </span>
                    <EntityBadge kind={person.entityType} subLabel={person.roleLabel} />
                    {person.statusTag ? (
                      <StatusBadge
                        tone={person.statusTag === 'Lost' ? 'overdue' : 'connected'}
                        label={person.statusTag}
                      />
                    ) : null}
                  </div>
                  {person.subtitle ? (
                    <p className="text-xs font-medium text-[#47464C] leading-snug">{person.subtitle}</p>
                  ) : null}
                  {person.location ? (
                    <div className="flex items-start gap-1 text-xs text-[#47464C]">
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{person.location}</span>
                    </div>
                  ) : null}
                </div>
                <ChevronRight className="w-5 h-5 text-[#47464C] shrink-0 mt-1" />
              </button>

              <MobilePhoneLink
                phone={person.phone}
                target={{
                  entityType: person.entityType,
                  entityId: person.entityId,
                  entityName: person.fullName,
                }}
                onBeginCall={onBeginCall}
                onOpenCallOutcome={onOpenCallOutcome}
                displayText={formatPhoneDisplay(person.phone)}
                className="inline-flex min-h-[24px] items-center font-utility text-xs font-semibold text-[#1A1A2E] underline decoration-[#C9A84C] underline-offset-2 active:opacity-70"
              />

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#F1F5F9]">
                {normalizePhone10(person.phone) ? (
                  <a
                    href={buildTelUrl(person.phone)}
                    onClick={() => {
                      const target = {
                        entityType: person.entityType,
                        entityId: person.entityId,
                        entityName: person.fullName,
                        phone: person.phone,
                      };
                      // This is a `tel:` link: it must only record the intent to
                      // call. The outcome sheet opens when the user comes back.
                      if (onBeginCall) onBeginCall(target);
                      else onOpenCallOutcome(target);
                    }}
                    className="min-h-[44px] rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Phone className="w-4 h-4" />
                    <span>Call</span>
                  </a>
                ) : (
                  <span className="min-h-[44px] rounded-[10px] bg-[#F3F4F5] text-[#47464C] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap">
                    <Phone className="w-4 h-4" />
                    <span>No number</span>
                  </span>
                )}
                {normalizePhone10(person.phone) ? (
                  <a
                    href={buildWhatsAppUrl(person.phone)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] rounded-[10px] bg-[#ECFDF5] text-[#059669] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>WhatsApp</span>
                  </a>
                ) : (
                  <span className="min-h-[44px] rounded-[10px] bg-[#F3F4F5] text-[#47464C] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap">
                    <MessageCircle className="w-4 h-4" />
                    <span>No number</span>
                  </span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* The rest of the directory waits for the user to ask for it. */}
      {filtered.length > visibleCount ? (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + PEOPLE_LIST_WINDOW_CHUNK)}
          className="w-full min-h-[48px] rounded-[12px] border border-[#E2E8F0] bg-white text-[#1A1A2E] text-sm font-semibold"
        >
          Show more ({filtered.length - visibleCount} left)
        </button>
      ) : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Screen 9 — EntityProfilePage                                               */
/* -------------------------------------------------------------------------- */

export const EntityProfilePage: React.FC<{
  entityType: EntityKind;
  entityId: string;
  initialTab?: EntityProfileTab;
  sourceTaskId?: string | null;
  openTaskId?: string | null;
  onOpenTask: (taskId: string) => void;
  onBack: () => void;
  onNavigate: (route: MobileRoute) => void;
  onOpenCallOutcome: (target: CallOutcomeTargetPayload) => void;
  onOpenCompletionSheet: (target: CallOutcomeTargetPayload) => void;
  initialLeadAction?: 'convert' | 'lost' | null;
  excludeTaskId?: string | null;
  onLeadActionHandled?: () => void;
  onLeadLifecycleSaved?: () => void;
  onLeadLifecycleCancelled?: () => void;
  /** Records the intent to call; the sheet opens on return from the dialer. */
  onBeginCall?: (target: CallOutcomeTargetPayload) => void;
  onOpenQuickTask: (entityType: EntityKind, entityId: string) => void;
}> = ({
  entityType,
  entityId,
  initialTab = 'overview',
  sourceTaskId = null,
  openTaskId = null,
  onOpenTask,
  onBack,
  onNavigate,
  onOpenCallOutcome,
  onOpenCompletionSheet,
  initialLeadAction,
  excludeTaskId,
  onLeadActionHandled,
  onLeadLifecycleSaved,
  onLeadLifecycleCancelled,
  onBeginCall,
  onOpenQuickTask,
}) => {
  const { leads, loading: leadsLoading, refetch: refetchLeads } = useLeads();
  const { customers, loading: customersLoading } = useCustomers();
  const { professionals, loading: professionalsLoading } = useProfessionals();
  const { tasks } = useTasks();
  const { getOptionLabel } = useMobileControlPanel();
  const { canManage, isLoading: vaultPermissionLoading } = useCanManageCustomerAttachments();
  // The vault access state is derived by the shared, unit-tested helper so
  // every surface applies exactly the same rule.
  const vaultAccess = resolveCustomerVaultAccess({
    canManage,
    isLoading: vaultPermissionLoading,
  });

  const { hasPermission } = usePermissions();
  const { user, isAdmin: checkIsAdmin, role, profile } = useAuth();
  const { staffMembers } = useActiveStaff();
  const canReviewLocationUpdate = isMobileLocationReviewRole(role);
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { toast } = useToast();
  /**
   * The Leads tab only exists on a professional profile.
   *
   * A deep link that asks for it on a lead or a customer is clamped to the
   * overview, so the profile never opens on a tab the record does not have.
   */
  const safeInitialTab: EntityProfileTab =
    initialTab === 'leads' && entityType !== 'professional' ? 'overview' : initialTab;
  const [activeTab, setActiveTab] = useState<EntityProfileTab>(safeInitialTab);
  /** The scrollable tab row, used to keep the active tab in view. */
  const tabListRef = useRef<HTMLDivElement>(null);
  const [noteText, setNoteText] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [attachmentPreview, setAttachmentPreview] = useState<ActiveAttachmentPreview | null>(null);
  const [addActivityOpen, setAddActivityOpen] = useState(false);
  const [leadShareOpen, setLeadShareOpen] = useState(false);
  const [logVisitOpen, setLogVisitOpen] = useState(false);
  const [downloadingEntityFileId, setDownloadingEntityFileId] = useState<string | null>(null);
  const [deletingEntityFileId, setDeletingEntityFileId] = useState<string | null>(null);
  const [deletingVaultFileId, setDeletingVaultFileId] = useState<string | null>(null);
  const previewRequestIdRef = useRef(0);
  /** The file awaiting an explicit in-app delete confirmation. */
  const [pendingDeleteAttachment, setPendingDeleteAttachment] = useState<PendingDeleteAttachment | null>(null);

  /** The blob URL of the preview that is currently open. */
  const previewBlobUrlRef = useRef<string | null>(null);

  /**
   * Revokes a preview blob URL.
   *
   * Only a `blob:` URL is revoked — the preview may still hold a remote URL
   * that the browser owns.
   */
  const revokePreviewBlobUrl = useCallback((url: string | null | undefined) => {
    if (!url || !url.startsWith('blob:')) return;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // The URL was already revoked.
    }
  }, []);

  const handleCloseAttachmentPreview = useCallback(() => {
    previewRequestIdRef.current += 1;
    revokePreviewBlobUrl(previewBlobUrlRef.current);
    previewBlobUrlRef.current = null;
    setAttachmentPreview(null);
  }, [revokePreviewBlobUrl]);

  // Unmounting the profile invalidates every in-flight preview request, so a
  // late blob response never opens a sheet over an unmounted screen.
  useEffect(() => {
    return () => {
      previewRequestIdRef.current += 1;
      revokePreviewBlobUrl(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    };
  }, [revokePreviewBlobUrl]);
  /** The lead lifecycle sheets — both are mounted for a lead profile. */
  const [markLostOpen, setMarkLostOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  /** The `lead_professionals` junction rows of this professional. */
  const [professionalLeadLinks, setProfessionalLeadLinks] = useState<
    Array<{
      lead_id: string;
      professional_id: string;
      is_primary_contact: boolean;
      contact_designation: string | null;
    }>
  >([]);
  const [primaryProfessionalId, setPrimaryProfessionalId] = useState<string | null>(null);
  /**
   * The leads of this professional that the mobile lead list never loads.
   *
   * `useLeads()` only returns the active leads, so a converted or a lost
   * lead disappeared from the professional's project history. The desktop
   * keeps those rows, so they are read directly here.
   */
  const [supplementaryLinkedLeads, setSupplementaryLinkedLeads] = useState<Lead[]>([]);
  /** Set when the junction rows could not be read, so the screen can say so. */
  const [professionalLeadLinksError, setProfessionalLeadLinksError] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(safeInitialTab);
    // Switching records closes any open preview and clears a pending delete.
    handleCloseAttachmentPreview();
    setPendingDeleteAttachment(null);
  }, [safeInitialTab, entityType, entityId, handleCloseAttachmentPreview]);

  // The five tab row scrolls horizontally, so the active tab is scrolled back
  // into view. Only the horizontal offset is touched: the page never jumps.
  useEffect(() => {
    const container = tabListRef.current;
    const button = document.getElementById(`entity-profile-tab-${activeTab}`);
    if (!container || !button) return;
    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (buttonRect.left < containerRect.left) {
      container.scrollLeft -= containerRect.left - buttonRect.left;
    } else if (buttonRect.right > containerRect.right) {
      container.scrollLeft += buttonRect.right - containerRect.right;
    }
  }, [activeTab]);

  // A task deep link presents its sheet over the Tasks tab. Removing the query
  // leaves this tab selected so close and browser Back return to the same view.
  useEffect(() => {
    setActiveTab((currentTab) => resolveEntityProfileTab(currentTab, openTaskId));
  }, [openTaskId]);

  /* --- live data ------------------------------------------------------- */

  const activityLeadId = entityType === 'lead' ? entityId : undefined;
  const activityCustomerId = entityType === 'customer' ? entityId : undefined;
  const activityProfessionalId = entityType === 'professional' ? entityId : undefined;

  const {
    activities,
    loading: notesLoading,
    createActivity,
    refetch: refetchActivities,
  } = useActivityLog(activityLeadId, activityCustomerId, activityProfessionalId);

  const { reminders } = useReminders(entityType, entityId);
  /**
   * The task scoped alarms live in the same table but under a different
   * entity, so the bell list is read unscoped. Only the rows that belong to
   * the task are ever dismissed.
   */

  /** Writing a task needs `tasks.edit` — a read-only role gets no CTAs. */
  const canEditTasks = hasPermission('tasks.edit');
  /** Scheduling a task needs `tasks.create`. */
  const canCreateTasks = hasPermission('tasks.create');

  // A customer may only be listed by staff whose vault permission is granted.
  const entityFileOptions = useMemo(
    () => ({ skipFetch: entityType === 'customer' && !canViewAttachmentList(vaultAccess) }),
    [entityType, vaultAccess],
  );
  const {
    attachments: entityFiles,
    loading: filesLoading,
    downloadFileBlob,
    refetch: refetchEntityFiles,
    removeAttachment,
  } = useEntityAttachments(entityType, entityId, entityFileOptions);

  const vaultOptions = useMemo(
    () => ({ enabled: entityType === 'customer' && canViewAttachmentList(vaultAccess) }),
    [entityType, vaultAccess],
  );
  const {
    attachments: vaultFiles,
    isLoading: vaultLoading,
    refetch: refetchVault,
    downloadFile: downloadVaultFile,
    deleteMutation: deleteVaultMutation,
  } = useCustomerSecureAttachments(entityType === 'customer' ? entityId : '', vaultOptions);

  // Object URLs created for a vault download are revoked when the screen unmounts.
  const downloadUrlsRef = useRef<string[]>([]);
  useEffect(() => {
    const urls = downloadUrlsRef.current;
    return () => {
      urls.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      });
      urls.length = 0;
    };
  }, []);

  useEffect(() => {
    const activeUrl = attachmentPreview?.blobUrl ?? null;
    return () => {
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [attachmentPreview?.blobUrl]);

  /* --- the record ------------------------------------------------------ */

  /**
   * A lost or a converted lead is filtered out of `useLeads()`, so opening it
   * straight from a professional's Leads tab used to end on "Record Not Found".
   * The row is read directly instead, and only when the list does not hold it.
   */
  const [directLead, setDirectLead] = useState<Lead | null>(null);
  const [directLeadLoading, setDirectLeadLoading] = useState(false);
  /** The lead id that was already read directly, so it is never read twice. */
  const directLeadRequestRef = useRef<string | null>(null);
  const hasActiveLead = entityType === 'lead' && leads.some((item) => item.id === entityId);

  // Switching record clears the row that belongs to the previous one and
  // releases its loading state, so a cancelled read never leaves the profile
  // stuck on "Loading record…".
  useEffect(() => {
    setDirectLead(null);
    setDirectLeadLoading(false);
  }, [entityType, entityId]);

  useEffect(() => {
    if (entityType !== 'lead' || !entityId) {
      directLeadRequestRef.current = null;
      setDirectLead(null);
      setDirectLeadLoading(false);
      return undefined;
    }
    // The main list decides whether a direct read is needed at all, so the
    // read waits for it instead of racing it.
    if (leadsLoading) return undefined;
    if (hasActiveLead) {
      directLeadRequestRef.current = null;
      setDirectLead(null);
      setDirectLeadLoading(false);
      return undefined;
    }
    if (directLeadRequestRef.current === entityId) return undefined;
    directLeadRequestRef.current = entityId;

    let cancelled = false;
    let settled = false;
    setDirectLeadLoading(true);
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('leads')
          .select('*')
          .eq('id', entityId)
          .is('deleted_at', null)
          .neq('status', 'deleted')
          .maybeSingle();
        if (cancelled) return;
        if (error) {
          console.error('[mobile lead profile] failed to load the lead', error);
          return;
        }
        setDirectLead(data ? toMobileLead(data) : null);
      } catch (error) {
        console.error('[mobile lead profile] failed to load the lead', error);
      } finally {
        settled = true;
        if (!cancelled) setDirectLeadLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (!settled) {
        if (directLeadRequestRef.current === entityId) {
          directLeadRequestRef.current = null;
        }
        setDirectLeadLoading(false);
      }
    };
  }, [entityType, entityId, hasActiveLead, leadsLoading]);

  const lead = useMemo(() => {
    if (entityType !== 'lead') return null;
    const row = leads.find((item) => item.id === entityId);
    if (row) return toMobileLead(row);
    return directLead;
  }, [entityType, entityId, leads, directLead]);
  const isLostLead = Boolean(lead && String(lead.status ?? '').trim().toLowerCase() === 'lost');
  const canManageArchivedLead = canManageLostLeadArchive(role, checkIsAdmin());

  const refreshLeadLocation = useCallback(async () => {
    if (entityType !== 'lead') return;
    await refetchLeads();
    const { data, error } = await supabase
      .from('leads')
      .select('*')
      .eq('id', entityId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) {
      console.error('[mobile lead profile] failed to refresh site location', error);
      return;
    }
    setDirectLead(data ? toMobileLead(data) : null);
  }, [entityId, entityType, refetchLeads]);

  const customer = useMemo(() => {
    if (entityType !== 'customer') return null;
    const row = customers.find((item) => item.id === entityId);
    return row ? toMobileCustomer(row) : null;
  }, [entityType, entityId, customers]);

  const professional = useMemo(() => {
    if (entityType !== 'professional') return null;
    const row = professionals.find((item) => item.id === entityId);
    return row ? toMobileProfessional(row) : null;
  }, [entityType, entityId, professionals]);

  const entity = lead || customer || professional;
  const isLoading =
    entityType === 'lead'
      ? leadsLoading || directLeadLoading
      : entityType === 'customer'
        ? customersLoading
        : professionalsLoading;

  const entityName = entity?.full_name || 'Profile';
  const entityPhone = entity?.phone || '';
  const {
    collaborators,
    manageCollaborators,
    appendMaterials,
    fillPlusCode,
    isMutating: isCollabMutating,
  } = useLeadCollaboration(entityType === 'lead' ? entityId : null);
  const leadAssignedOwnerName = String(lead?.assigned_to ?? '').trim().toLowerCase();
  const leadOwnerProfileId = staffMembers.find((staff) =>
    Boolean(leadAssignedOwnerName && [staff.name, staff.email].some((value) => String(value ?? '').trim().toLowerCase() === leadAssignedOwnerName)),
  )?.id ?? null;
  const canManageOwnerFields = role === 'admin' || role === 'super_admin' ||
    Boolean(leadAssignedOwnerName && [profile?.full_name, profile?.email].some((value) => String(value ?? '').trim().toLowerCase() === leadAssignedOwnerName));
  const canManageLeadFields = canManageOwnerFields || (role === 'manager' && hasPermission('leads.manage_shared'));
  const isApprovedCollaborator = Boolean(lead && !canManageOwnerFields && collaborators.some((collaborator) => collaborator.user_id === user?.id));
  const canGrantCollaborationForActivity = (activity: (typeof activities)[number]) => {
    const metadata = activity.metadata || {};
    return entityType === 'lead' && canManageOwnerFields && metadata.cross_owner_drop === true &&
      Boolean(activity.user_id) && activity.user_id !== user?.id && activity.user_id !== leadOwnerProfileId &&
      String(activity.user_name ?? '').trim().toLowerCase() !== leadAssignedOwnerName && !collaborators.some((collaborator) => collaborator.user_id === activity.user_id);
  };
  const [materialAddition, setMaterialAddition] = useState('');
  const [plusCodeAddition, setPlusCodeAddition] = useState('');
  const [collabAdditionFeedback, setCollabAdditionFeedback] = useState<string | null>(null);
  useEffect(() => {
    setMaterialAddition('');
    setPlusCodeAddition('');
    setCollabAdditionFeedback(null);
  }, [lead?.id]);

  // The lifecycle deep links stay bound to the active lead list: a lost or
  // a converted lead is never offered "Mark Lost" or "Convert to Customer".
  const hasMatchingLead = hasActiveLead;
  useEffect(() => {
    if (!hasMatchingLead || !initialLeadAction) return;
    if (initialLeadAction === 'convert') setConvertOpen(true);
    else setMarkLostOpen(true);
    onLeadActionHandled?.();
  }, [hasMatchingLead, initialLeadAction, onLeadActionHandled]);
  const entityLocation = lead?.site_location || customer?.address || professional?.office_location || '';
  const entityPlusCode = lead?.plus_code || customer?.plus_code || professional?.plus_code || null;
  const canLogVisit = entityType === 'lead' || entityType === 'professional';
  const roleLabel = lead
    ? leadRoleLabel(
        lead.designation,
        getOptionLabel('leads', 'designation', lead.designation) || humanizeToken(lead.designation),
      )
    : customer
      ? 'Homeowner'
      : professionalRoleLabel(
          professional?.professional_type,
          getOptionLabel('professionals', 'professional_type', professional?.professional_type ?? '') ||
            humanizeToken(professional?.professional_type),
        );

  /* --- lead task identity guard ----------------------------------------- */

  useEffect(() => {
    let cancelled = false;
    setPrimaryProfessionalId(null);

    if (entityType !== 'lead' || !lead?.id) return undefined;

    // Mirror the desktop rule (AGENTS.md): only a lead that itself carries a
    // professional designation may share professional tasks. The previous
    // implementation also fell back to a client-side scan of the
    // `professionals` list and to its first row, which linked an arbitrary
    // professional to a lead and leaked that professional's tasks into the
    // lead's tab.
    if (!isProfessionalDesignation(lead.designation)) return undefined;

    void fetchAndResolveProfessionalForLead({
      id: lead.id,
      designation: lead.designation,
      phone: lead.phone,
    })
      .then((resolved) => {
        if (!cancelled) setPrimaryProfessionalId(resolved?.id ?? null);
      })
      .catch((error) => {
        console.warn('[mobile lead tasks] failed to resolve linked professional', error);
        if (!cancelled) setPrimaryProfessionalId(null);
      });

    return () => {
      cancelled = true;
    };
  }, [entityType, lead?.id, lead?.designation, lead?.phone]);

  /* --- the lead <-> professional junction ------------------------------- */

  useEffect(() => {
    let cancelled = false;
    // Switching professional must never leave the previous professional's
    // links or supplementary leads on screen.
    setProfessionalLeadLinks([]);
    setSupplementaryLinkedLeads([]);
    setProfessionalLeadLinksError(null);

    if (entityType !== 'professional') return undefined;

    void supabase
      .from('lead_professionals')
      .select('lead_id, professional_id, is_primary_contact, contact_designation')
      .eq('professional_id', entityId)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error('[mobile professional leads] failed to load lead associations', error);
          setProfessionalLeadLinksError(
            'Some lead associations could not be loaded. Please try again.',
          );
          return;
        }
        setProfessionalLeadLinks(
          (data ?? []) as Array<{
            lead_id: string;
            professional_id: string;
            is_primary_contact: boolean;
            contact_designation: string | null;
          }>,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [entityType, entityId]);

  /**
   * The linked leads the mobile lead list does not carry.
   *
   * Every candidate id comes from the junction rows or from the lead the
   * professional was created from. The ids the active list already holds are
   * skipped, so only the missing rows are read.
   */
  useEffect(() => {
    if (entityType !== 'professional') return undefined;

    const candidateIds = new Set<string>();
    professionalLeadLinks.forEach((link) => {
      if (link.lead_id) candidateIds.add(link.lead_id);
    });
    if (professional?.added_via_lead_id) candidateIds.add(professional.added_via_lead_id);

    const knownLeadIds = new Set(leads.map((row) => row.id));
    const missingIds = Array.from(candidateIds).filter((id) => !knownLeadIds.has(id));

    if (missingIds.length === 0) {
      setSupplementaryLinkedLeads([]);
      return undefined;
    }

    let cancelled = false;
    void supabase
      .from('leads')
      .select('*')
      .in('id', missingIds)
      .is('deleted_at', null)
      .neq('status', 'deleted')
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error('[mobile professional leads] failed to load the linked leads', error);
          return;
        }
        setSupplementaryLinkedLeads((data ?? []).map((row) => toMobileLead(row)));
      });

    return () => {
      cancelled = true;
    };
  }, [entityType, professional?.added_via_lead_id, professionalLeadLinks, leads]);

  /* --- linked records --------------------------------------------------- */

  const professionalCandidates = useMemo(
    () =>
      professionals.map((row) => ({
        id: row.id,
        phone: row.phone,
        alternate_phone: row.alternate_phone,
        status: row.status,
      })),
    [professionals],
  );

  const linkedProfessionalForLead = useMemo(() => {
    if (!lead) return null;
    const fromContact = lead.additional_contacts.find((contact) => contact.professional_id)
      ?.professional_id;
    const resolved =
      fromContact ||
      resolveProfessionalForProfessionalLead(
        lead.designation,
        lead.phone,
        professionalCandidates,
      );
    if (!resolved) return null;
    const row = professionals.find((item) => item.id === resolved);
    return row ? toMobileProfessional(row) : null;
  }, [lead, professionalCandidates, professionals]);

  const linkedLeadsForProfessional = useMemo(() => {
    if (!professional) return [];
    return resolveProfessionalLinkedLeads(
      professional,
      mergeProfessionalLeadSources(
        leads.map((row) => toMobileLead(row)),
        supplementaryLinkedLeads,
      ),
      professionalCandidates,
      professionalLeadLinks,
    );
  }, [
    professional,
    leads,
    supplementaryLinkedLeads,
    professionalCandidates,
    professionalLeadLinks,
  ]);

  const additionalContacts = lead?.additional_contacts ?? customer?.additional_contacts ?? [];

  /* --- tasks ------------------------------------------------------------ */

  const entityTasks = useMemo(() => {
    const mapped = tasks.map((task) => toMobileTask(task)).filter((task) =>
      isTaskActiveAndNotOrphan(task) || isTaskVisibleInHistory(task)
    );
    const filteredTasks = mapped.filter((task) => {
      if (entityType === 'lead') {
        const leadTask =
          task.lead_id === entityId ||
          (isEntityTypeMatch(task.related_entity_type, 'lead') && task.related_entity_id === entityId);
        const primaryProfessionalTask =
          !!primaryProfessionalId &&
          isEntityTypeMatch(task.related_entity_type, 'professional') &&
          task.related_entity_id === primaryProfessionalId;
        return leadTask || primaryProfessionalTask;
      }
      if (entityType === 'customer') {
        return isEntityTypeMatch(task.related_entity_type, 'customer') && task.related_entity_id === entityId;
      }
      return isEntityTypeMatch(task.related_entity_type, 'professional') && task.related_entity_id === entityId;
    });

    const tasksById = new Map<string, CrmTask>();
    filteredTasks.forEach((task) => tasksById.set(task.id, task));
    return sortTasksByUrgency(Array.from(tasksById.values()));
  }, [tasks, entityType, entityId, primaryProfessionalId]);

  /* --- handlers --------------------------------------------------------- */

  const handleEdit = useCallback(() => {
    if (isLostLead && !canManageArchivedLead) return;
    if (lead) {
      onNavigate({ name: 'lead_form', mode: 'edit', leadId: lead.id });
      return;
    }
    if (customer) {
      onNavigate({ name: 'customer_edit', customerId: customer.id });
      return;
    }
    if (professional) {
      onNavigate({ name: 'professional_edit', professionalId: professional.id });
    }
  }, [lead, customer, professional, onNavigate, isLostLead, canManageArchivedLead]);

  const handleSaveNote = useCallback(async () => {
    const text = noteText.trim();
    if (!text) {
      // Never a silent no-op — the reason is always shown under the composer.
      setNoteError('Write a note before saving it.');
      return;
    }
    setNoteError(null);
    setSavingNote(true);
    try {
      await createActivity({
        activity_type: 'custom_note',
        activity_category: 'note',
        title: 'Field note',
        description: text,
        lead_id: entityType === 'lead' ? entityId : undefined,
        customer_id: entityType === 'customer' ? entityId : undefined,
        related_entity_type: entityType,
        related_entity_id: entityId,
      });
      setNoteText('');
    } catch {
      setNoteError('The note could not be saved. Check your connection and try again.');
    } finally {
      setSavingNote(false);
    }
  }, [noteText, createActivity, entityType, entityId]);

  /** Every Mark Complete tap now requires an explicit outcome in the shared sheet. */
  const handleCompleteTask = (task: CrmTask) => {
    onOpenCompletionSheet({
      entityType,
      entityId,
      entityName,
      phone: entityPhone,
      taskId: task.id,
    });
  };

  const triggerBlobDownload = useCallback((blob: Blob, fileName: string) => {
    // Downloaded bytes are always re-wrapped as a generic binary payload so a
    // mobile WebView never renders a downloaded HTML file as an active page.
    const safeBlob = new Blob([blob], { type: 'application/octet-stream' });
    const objectUrl = URL.createObjectURL(safeBlob);
    // The object URL is tracked so it is revoked on unmount, not 1.5s later.
    downloadUrlsRef.current.push(objectUrl);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
      downloadUrlsRef.current = downloadUrlsRef.current.filter((item) => item !== objectUrl);
    }, 60_000);
  }, []);

  const showAttachmentPreview = useCallback(async (
    fileName: string,
    mimeType: string | null,
    blob: Blob,
    requestId: number,
  ) => {
    // The stored bytes are verified before they are ever rendered: the MIME
    // type must be allowlisted and a PDF must carry a strict "%PDF-" header.
    const verified = await resolveVerifiedPreviewPayload(fileName, mimeType, blob);
    if (previewRequestIdRef.current !== requestId) return;
    const blobUrl = URL.createObjectURL(verified.blob);
    previewBlobUrlRef.current = blobUrl;
    setAttachmentPreview({
      fileName,
      mimeType: verified.mimeType,
      kind: verified.kind,
      blobUrl,
      blob: verified.blob,
      loading: false,
      error: null,
      requestId,
    });
  }, []);

  const handleOpenEntityFile = useCallback(async (file: EntityAttachmentRow) => {
    const requestId = ++previewRequestIdRef.current;
    setFileError(null);
    setAttachmentPreview({
      fileName: file.file_name,
      mimeType: file.mime_type,
      kind: resolveAttachmentPreviewKind(file.mime_type, file.file_name),
      blobUrl: null,
      blob: null,
      loading: Boolean(file.file_path),
      error: file.file_path ? null : 'This file is unavailable because it is not stored in the CRM.',
      requestId,
    });
    if (!file.file_path) return;

    try {
      const blob = await downloadFileBlob(file.file_path);
      await showAttachmentPreview(file.file_name, file.mime_type, blob, requestId);
    } catch {
      if (previewRequestIdRef.current !== requestId) return;
      setAttachmentPreview((current) => current?.requestId === requestId
        ? { ...current, loading: false, error: 'This file could not be opened. It may have been removed from storage.' }
        : current);
    }
  }, [downloadFileBlob, showAttachmentPreview]);

  const handleOpenActivityAttachment = useCallback(async (attachment: Record<string, unknown>) => {
    const filePath = typeof attachment.file_path === 'string' ? attachment.file_path : '';
    const fileName = typeof attachment.file_name === 'string' ? attachment.file_name : 'Activity attachment';
    const mimeType = typeof attachment.mime_type === 'string' ? attachment.mime_type : null;
    const requestId = ++previewRequestIdRef.current;
    setAttachmentPreview({
      fileName,
      mimeType,
      kind: resolveAttachmentPreviewKind(mimeType, fileName),
      blobUrl: null,
      blob: null,
      loading: Boolean(filePath),
      error: filePath ? null : 'This activity attachment has no stored CRM file path.',
      requestId,
    });
    if (!filePath) return;

    try {
      const { data, error } = await supabase.storage.from('crm-attachments').download(filePath);
      if (error || !data) throw error || new Error('No file data returned from secure storage.');
      await showAttachmentPreview(fileName, mimeType, data, requestId);
    } catch {
      if (previewRequestIdRef.current !== requestId) return;
      setAttachmentPreview((current) => current?.requestId === requestId
        ? { ...current, loading: false, error: 'This attachment could not be downloaded from secure storage.' }
        : current);
    }
  }, [showAttachmentPreview]);

  const handleDownloadEntityFile = useCallback(async (file: EntityAttachmentRow) => {
    if (!file.file_path) {
      toast({
        title: 'Download failed',
        description: 'This file is not stored in the CRM.',
        variant: 'destructive',
      });
      return;
    }
    if (downloadingEntityFileId) {
      toast({
        title: 'Download in progress',
        description: 'Please wait for the current download to finish.',
      });
      return;
    }
    setDownloadingEntityFileId(file.id);
    try {
      const blob = await downloadFileBlob(file.file_path);
      triggerBlobDownload(blob, file.file_name);
      toast({ title: 'Download started', description: file.file_name });
    } catch {
      toast({
        title: 'Download failed',
        description: 'This file could not be downloaded. Please try again.',
        variant: 'destructive',
      });
    } finally {
      setDownloadingEntityFileId(null);
    }
  }, [downloadFileBlob, downloadingEntityFileId, toast, triggerBlobDownload]);

  const canDeleteEntityFiles = checkIsAdmin();
  // The Edge Function's delete gate is can_manage_customer_attachments:
  // public.is_admin() OR the explicit customers.manage_attachments role permission.
  // Keep the mobile action admin-only and require the same backend RPC to be true.
  const canDeleteVaultFiles = checkIsAdmin() && canManage;
  const isDeletingAttachment = Boolean(deletingEntityFileId || deletingVaultFileId);

  const handleDeleteEntityFile = useCallback((file: EntityAttachmentRow) => {
    if (!canDeleteEntityFiles || isDeletingAttachment) return;
    setPendingDeleteAttachment({ kind: 'entity', id: file.id, fileName: file.file_name });
  }, [canDeleteEntityFiles, isDeletingAttachment]);

  const handleDeleteVaultFile = useCallback((file: { id: string; file_name: string }) => {
    if (!canDeleteVaultFiles || isDeletingAttachment) return;
    setPendingDeleteAttachment({ kind: 'vault', id: file.id, fileName: file.file_name });
  }, [canDeleteVaultFiles, isDeletingAttachment]);

  const confirmDeleteAttachment = useCallback(async () => {
    const target = pendingDeleteAttachment;
    if (!target) return;

    const decision = evaluateAttachmentDeleteAction({
      kind: target.kind,
      attachmentId: target.id,
      isDeleting: isDeletingAttachment,
      canDeleteEntityFiles,
      canDeleteVaultFiles,
      existingEntityIds: entityFiles.map((file) => file.id),
      existingVaultIds: vaultFiles.map((file) => file.id),
    });
    if (decision.action === 'busy') return;
    if (decision.action === 'permission_unavailable' || decision.action === 'not_found') {
      setPendingDeleteAttachment(null);
      toast({
        title: decision.title,
        description: decision.description,
        variant: 'destructive',
      });
      return;
    }

    if (target.kind === 'entity') {
      setDeletingEntityFileId(target.id);
      try {
        // removeAttachment already reports the success or failure to the user.
        const deleted = await removeAttachment(target.id);
        if (deleted) {
          setPendingDeleteAttachment(null);
          await refetchEntityFiles();
        }
      } finally {
        setDeletingEntityFileId(null);
      }
      return;
    }

    if (!canDeleteVaultFiles) return;
    setDeletingVaultFileId(target.id);
    try {
      // The hook owns the success/error toasts and invalidates the vault query.
      await deleteVaultMutation.mutateAsync(target.id);
      setPendingDeleteAttachment(null);
      await refetchVault();
    } catch {
      // The mutation's onError handler already shows the single destructive toast.
    } finally {
      setDeletingVaultFileId(null);
    }
  }, [
    pendingDeleteAttachment,
    isDeletingAttachment,
    removeAttachment,
    refetchEntityFiles,
    canDeleteEntityFiles,
    canDeleteVaultFiles,
    entityFiles,
    vaultFiles,
    deleteVaultMutation,
    refetchVault,
    toast,
  ]);

  // The shared confirmation can be dismissed with Escape, but never mid-delete.
  useEffect(() => {
    if (!pendingDeleteAttachment || isDeletingAttachment) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPendingDeleteAttachment(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDeletingAttachment, pendingDeleteAttachment]);

  const handleOpenVaultFile = useCallback(async (
    attachmentId: string,
    fileName: string,
    mimeType: string | null,
  ) => {
    const requestId = ++previewRequestIdRef.current;
    setFileError(null);
    setAttachmentPreview({
      fileName,
      mimeType,
      kind: resolveAttachmentPreviewKind(mimeType, fileName),
      blobUrl: null,
      blob: null,
      loading: true,
      error: null,
      requestId,
    });
    try {
      const blob = await downloadVaultFile(attachmentId);
      await showAttachmentPreview(fileName, mimeType ?? blob.type ?? null, blob, requestId);
    } catch {
      if (previewRequestIdRef.current !== requestId) return;
      setAttachmentPreview((current) => current?.requestId === requestId
        ? { ...current, loading: false, error: 'This encrypted file could not be opened. Please try again.' }
        : current);
    }
  }, [downloadVaultFile, showAttachmentPreview]);


  const handleVaultDownload = useCallback(
    async (attachmentId: string, fileName: string) => {
      setFileError(null);
      try {
        const blob = await downloadVaultFile(attachmentId);
        const url = URL.createObjectURL(blob);
        downloadUrlsRef.current.push(url);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
          downloadUrlsRef.current = downloadUrlsRef.current.filter((item) => item !== url);
        }, 60_000);
      } catch {
        setFileError('This file could not be downloaded. Try again in a moment.');
      }
    },
    [downloadVaultFile],
  );

  /* --- not found / loading ---------------------------------------------- */

  if (isLoading) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Profile" onBack={onBack} />
        <div className="p-6 text-center">
          <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
          <p className="mt-2 text-sm font-bold text-[#1A1A2E]">Loading record…</p>
        </div>
      </div>
    );
  }

  if (!entity) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Record Not Found" onBack={onBack} />
        <div className="p-6 text-center space-y-3">
          <p className="text-sm text-[#47464C]">This record may have been archived or removed.</p>
          <button
            type="button"
            onClick={onBack}
            className="min-h-[48px] px-5 rounded-[12px] bg-[#1A1A2E] text-white font-semibold text-sm"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const leadConversionState: LeadConversionState | null = lead
    ? {
        status: lead.status,
        is_converted: lead.is_converted,
        converted_to_customer_id: lead.converted_to_customer_id,
      }
    : null;

  const statusTag = lead
    ? lead.status === 'lost'
      ? { tone: 'overdue' as const, label: 'Lost' }
      : // The desktop writes `status: 'won'` for a converted lead — the
        // conversion lives in `is_converted` / `converted_to_customer_id`.
        leadConversionState && isLeadConverted(leadConversionState)
        ? { tone: 'connected' as const, label: 'Converted' }
        : lead.status === 'deal_ready'
          ? { tone: 'connected' as const, label: 'Deal Ready' }
          : null
    : null;

  /**
   * The lead lifecycle actions.
   *
   * The shared desktop helper decides what is offered: a converted lead shows
   * a disabled "Converted to Customer" button, a lead that is already lost or
   * pending a decision cannot be marked lost again, and a staff member without
   * the `leads.convert` permission never sees the conversion at all.
   */
  const conversionAction = leadConversionState
    ? getLeadConversionAction(leadConversionState, hasPermission('leads.convert'), true)
    : 'hidden';
  const canMarkLost = canMarkLeadLost(leadConversionState, conversionAction);

  const tabs: { id: EntityProfileTab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    ...(professional
      ? [{ id: 'leads' as const, label: `Leads (${linkedLeadsForProfessional.length})` }]
      : []),
    { id: 'tasks', label: `Tasks (${entityTasks.length})` },
    // The tab lists every logged activity, not only notes.
    { id: 'notes', label: `Activity (${activities.length})` },
    { id: 'files', label: 'Files' },
  ];

  return (
    <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col pb-[env(safe-area-inset-bottom)]">
      <SubHeader
        title={entityName}
        subtitle={
          lead
            ? `${lead.designation ? humanizeToken(lead.designation) : 'Lead'}${lead.firm_name ? ` · ${lead.firm_name}` : ''}`
            : customer
              ? `${customer.customer_status ? humanizeToken(customer.customer_status) : 'Customer'}${customer.firm_name ? ` · ${customer.firm_name}` : ''}`
              : `${professional?.professional_type ? humanizeToken(professional.professional_type) : 'Professional'}${professional?.firm_name ? ` · ${professional.firm_name}` : ''}`
        }
        onBack={onBack}
      />

      <div className="flex-1 p-4 pb-8 space-y-4">
        {/* Summary card */}
        <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 shadow-[0_1px_3px_rgba(26,26,46,0.05)] space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <EntityBadge kind={entityType} subLabel={roleLabel} />
                {statusTag ? <StatusBadge tone={statusTag.tone} label={statusTag.label} /> : null}
              </div>
              <div className="font-utility text-sm font-bold text-[#1A1A2E] pt-1">
                {formatPhoneDisplay(entityPhone)}
              </div>
              {entityLocation ? (
                <div className="flex items-start gap-1.5 text-xs text-[#47464C]">
                  <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {entityLocation}
                    {entityPlusCode ? ` (${entityPlusCode})` : ''}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={`grid gap-1.5 pt-2.5 border-t border-[#F1F5F9] ${
              canLogVisit
                ? entityLocation ? 'grid-cols-5' : 'grid-cols-4'
                : entityLocation ? 'grid-cols-4' : 'grid-cols-3'
            }`}
          >
            {normalizePhone10(entityPhone) ? (
              <a
                href={buildTelUrl(entityPhone)}
                onClick={() => {
                  const target = {
                    entityType,
                    entityId,
                    entityName,
                    phone: entityPhone,
                    sourceTaskId,
                  };
                  // This is a `tel:` link: it must only record the intent to
                  // call. The outcome sheet opens when the user comes back.
                  if (onBeginCall) onBeginCall(target);
                  else onOpenCallOutcome(target);
                }}
                className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5"
              >
                <Phone className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Call</span>
              </a>
            ) : (
              <span className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F3F4F5] text-[#47464C] flex flex-col items-center justify-center gap-0.5">
                <Phone className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Call</span>
              </span>
            )}

            {normalizePhone10(entityPhone) ? (
              <a
                href={buildWhatsAppUrl(entityPhone)}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#ECFDF5] text-[#059669] flex flex-col items-center justify-center gap-0.5"
              >
                <MessageCircle className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">WA</span>
              </a>
            ) : (
              <span className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F3F4F5] text-[#47464C] flex flex-col items-center justify-center gap-0.5">
                <MessageCircle className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">WA</span>
              </span>
            )}

            {entityLocation ? (
              <a
                href={buildMapsUrl(entityLocation, entityPlusCode)}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5"
              >
                <Navigation className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Maps</span>
              </a>
            ) : null}

            {canLogVisit ? (
              <button
                type="button"
                onClick={() => setLogVisitOpen(true)}
                className="min-h-[48px] px-1 py-1.5 rounded-[10px] border border-[#C9A84C] bg-[#FFF9E8] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5"
              >
                <MapPin className="w-4 h-4 shrink-0" />
                <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Log Visit</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleEdit}
              disabled={entityType === 'lead' && (!canManageLeadFields || (isLostLead && !canManageArchivedLead))}
              className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#1A1A2E] text-white flex flex-col items-center justify-center gap-0.5 disabled:opacity-50"
            >
              <Edit3 className="w-4 h-4 shrink-0 text-[#C9A84C]" />
              <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Edit</span>
            </button>
          </div>
          {lead ? (
            <button
              type="button"
              onClick={() => setLeadShareOpen(true)}
              className="w-full min-h-[44px] rounded-[10px] border border-border bg-background text-xs font-semibold text-foreground flex items-center justify-center gap-1.5"
            >
              <Share2 className="w-4 h-4 shrink-0" />
              Share Lead
            </button>
          ) : null}
        </section>

        {lead ? (
          <ShareCrmDialog
            open={leadShareOpen}
            onOpenChange={setLeadShareOpen}
            entityType="lead"
            items={[{ id: lead.id, label: lead.full_name }]}
            canGrantAccess={(() => {
              const assigned = String((lead as { assigned_to?: string | null }).assigned_to ?? '').trim().toLowerCase();
              const actorName = String(profile?.full_name ?? '').trim().toLowerCase();
              const actorEmail = String(profile?.email ?? '').trim().toLowerCase();
              const actorId = String(user?.id ?? '').trim().toLowerCase();
              return canActorGrantShareAccess({
                actor: {
                  role,
                  isActive: true,
                  isLeadOwner: Boolean(assigned) && (assigned === actorName || assigned === actorEmail || assigned === actorId),
                },
                entityType: 'lead',
              });
            })()}
          />
        ) : null}

        {/* Lead lifecycle — only for a lead record. */}
        {lead && canManageLeadFields && (!isLostLead || canManageArchivedLead) && (conversionAction !== 'hidden' || canMarkLost) ? (
          <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-2.5">
            <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
              Lead Lifecycle
            </h2>
            <div className="flex flex-wrap gap-2">
              {conversionAction === 'converted' ? (
                <button
                  type="button"
                  disabled
                  className="min-h-[44px] px-3 rounded-[10px] bg-[#F3F4F5] text-[#47464C] text-sm font-semibold flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Converted to Customer</span>
                </button>
              ) : conversionAction === 'parent' || conversionAction === 'fallback' ? (
                <button
                  type="button"
                  onClick={() => setConvertOpen(true)}
                  className="min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 text-[#C9A84C]" />
                  <span>Convert to Customer</span>
                </button>
              ) : null}

              {canMarkLost ? (
                <button
                  type="button"
                  onClick={() => setMarkLostOpen(true)}
                  className="min-h-[44px] px-3 rounded-[10px] border border-[#FECACA] text-[#DC2626] text-sm font-semibold flex items-center gap-2"
                >
                  <XCircle className="w-4 h-4" />
                  <span>Mark Lost</span>
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* Tabs — a professional profile has five of them, which never fit a
            four column grid on a phone, so that row scrolls horizontally
            instead of wrapping the last tab onto an orphaned second line. */}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label="Profile sections"
          className={
            tabs.length > 4
              ? 'flex items-center gap-1 p-1 rounded-[12px] bg-[#EEF2F6] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
              : 'grid grid-cols-4 gap-1 p-1 rounded-[12px] bg-[#EEF2F6]'
          }
          onKeyDown={(event) => {
            const currentIndex = tabs.findIndex((tab) => tab.id === activeTab);
            if (currentIndex < 0) return;
            let nextIndex: number | null = null;
            if (event.key === 'ArrowRight') {
              nextIndex = (currentIndex + 1) % tabs.length;
            } else if (event.key === 'ArrowLeft') {
              nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
            } else if (event.key === 'Home') {
              nextIndex = 0;
            } else if (event.key === 'End') {
              nextIndex = tabs.length - 1;
            }
            if (nextIndex === null) return;
            event.preventDefault();
            const nextTab = tabs[nextIndex];
            setActiveTab(nextTab.id);
            // The focus follows the selection, so the next arrow press
            // continues from the tab that was just activated.
            document.getElementById(`entity-profile-tab-${nextTab.id}`)?.focus();
          }}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`entity-profile-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`entity-profile-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[44px] rounded-[10px] font-utility text-xs font-bold whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A1A2E] ${
                  tabs.length > 4 ? 'shrink-0 px-2.5' : 'flex-1 px-1'
                } ${
                  active ? 'bg-white text-[#1A1A2E] shadow-sm' : 'text-[#47464C]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* ---------------------------------------------------------- Overview */}
        {activeTab === 'overview' ? (
          <div
            id="entity-profile-panel-overview"
            role="tabpanel"
            aria-labelledby="entity-profile-tab-overview"
            className="space-y-3"
          >
            <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4">
              <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C] mb-1">
                Details
              </h2>
              {lead ? (
                <>
                  <DetailRow label="Designation" value={humanizeToken(lead.designation) || '—'} />
                  <DetailRow label="Firm" value={lead.firm_name || '—'} />
                  <DetailRow
                    label="Phone"
                    value={<MobilePhoneLink phone={lead.phone} target={{ entityType: 'lead', entityId: lead.id, entityName: lead.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow
                    label="Alternate phone"
                    value={<MobilePhoneLink phone={lead.alternate_phone} target={{ entityType: 'lead', entityId: lead.id, entityName: lead.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow label="Email" value={lead.email || '—'} />
                  <DetailRow label="Site location" value={lead.site_location || '—'} />
                  <DetailRow label="Address" value={lead.address || '—'} />
                  <DetailRow label="Plus code" value={lead.plus_code || '—'} />
                  <DetailRow
                    label="Construction stage"
                    value={humanizeToken(lead.construction_stage) || '—'}
                  />
                  <DetailRow label="Source" value={humanizeToken(lead.lead_source) || '—'} />
                  <DetailRow
                    label="Materials"
                    value={
                      lead.material_interests.length > 0
                        ? lead.material_interests
                            .map(
                              (value) =>
                                getOptionLabel('materials', 'materials', value) ||
                                humanizeToken(value),
                            )
                            .join(', ')
                        : '—'
                    }
                  />
                  <DetailRow
                    label="Last follow-up"
                    value={
                      <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {formatLeadFollowUpDateIst(lead.last_follow_up)}
                        {Boolean(lead.last_follow_up) && isSnoozedFollowUp(lead.last_follow_up_type) ? (
                          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                            Snoozed
                          </span>
                        ) : null}
                      </span>
                    }
                  />
                  <DetailRow
                    label="Next follow-up"
                    value={lead.next_action_at ? formatLeadFollowUpDateIst(lead.next_action_at) : '—'}
                  />
                  <DetailRow label="Assigned to" value={lead.assigned_to || '—'} />
                  <DetailRow
                    label="Last updated"
                    value={lead.updated_at ? formatShortDateTime(lead.updated_at) : '—'}
                  />
                  <DetailRow label="Notes" value={lead.notes || '—'} />
                </>
              ) : customer ? (
                <>
                  <DetailRow label="Status" value={humanizeToken(customer.customer_status) || '—'} />
                  <DetailRow label="Firm" value={customer.firm_name || '—'} />
                  <DetailRow
                    label="Phone"
                    value={<MobilePhoneLink phone={customer.phone} target={{ entityType: 'customer', entityId: customer.id, entityName: customer.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow
                    label="Alternate phone"
                    value={<MobilePhoneLink phone={customer.alternate_phone} target={{ entityType: 'customer', entityId: customer.id, entityName: customer.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow label="Email" value={customer.email || '—'} />
                  <DetailRow label="Address" value={customer.address || '—'} />
                  <DetailRow label="City" value={customer.city || '—'} />
                  <DetailRow label="Plus code" value={customer.plus_code || '—'} />
                  <DetailRow
                    label="Materials"
                    value={
                      customer.material_interests.length > 0
                        ? customer.material_interests
                            .map(
                              (value) =>
                                getOptionLabel('materials', 'materials', value) ||
                                humanizeToken(value),
                            )
                            .join(', ')
                        : '—'
                    }
                  />
                  <DetailRow
                    label="Last follow-up"
                    value={
                      <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {formatLeadFollowUpDateIst(customer.last_follow_up)}
                        {formatEntityFollowUpBadge(customer.last_follow_up_type) ? (
                          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                            {formatEntityFollowUpBadge(customer.last_follow_up_type)}
                          </span>
                        ) : null}
                      </span>
                    }
                  />
                  <DetailRow label="Assigned to" value={customer.assigned_to || '—'} />
                  <DetailRow
                    label="Last updated"
                    value={customer.updated_at ? formatShortDateTime(customer.updated_at) : '—'}
                  />
                  <DetailRow label="Notes" value={customer.notes || '—'} />
                </>
              ) : professional ? (
                <>
                  <DetailRow label="Professional type" value={humanizeToken(professional.professional_type) || '—'} />
                  <DetailRow label="Firm" value={professional.firm_name || '—'} />
                  <DetailRow
                    label="Phone"
                    value={<MobilePhoneLink phone={professional.phone} target={{ entityType: 'professional', entityId: professional.id, entityName: professional.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow
                    label="Alternate phone"
                    value={<MobilePhoneLink phone={professional.alternate_phone} target={{ entityType: 'professional', entityId: professional.id, entityName: professional.full_name, sourceTaskId }} onBeginCall={onBeginCall} onOpenCallOutcome={onOpenCallOutcome} />}
                  />
                  <DetailRow label="Email" value={professional.email || '—'} />
                  <DetailRow label="Office location" value={professional.office_location || '—'} />
                  <DetailRow label="City" value={professional.city || '—'} />
                  <DetailRow label="Plus code" value={professional.plus_code || '—'} />
                  <DetailRow
                    label="Status"
                    value={humanizeToken(professional.professional_status) || '—'}
                  />
                  <DetailRow
                    label="Last follow-up"
                    value={
                      <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {formatLeadFollowUpDateIst(professional.last_follow_up)}
                        {formatEntityFollowUpBadge(professional.last_follow_up_type) ? (
                          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                            {formatEntityFollowUpBadge(professional.last_follow_up_type)}
                          </span>
                        ) : null}
                      </span>
                    }
                  />
                  <DetailRow label="Assigned to" value={professional.assigned_to || '—'} />
                  <DetailRow
                    label="Last updated"
                    value={professional.updated_at ? formatShortDateTime(professional.updated_at) : '—'}
                  />
                  <DetailRow label="Notes" value={professional.notes || '—'} />
                </>
              ) : null}
            </section>

            {lead ? (
              <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-4" aria-label="Project Details collaboration">
                <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                  Project Details
                </h2>
                <LeadCollaborationBanner leadId={lead.id} assignedTo={lead.assigned_to} />
                <LeadCollaboratorsSection leadId={lead.id} assignedTo={lead.assigned_to} />
                {isApprovedCollaborator ? (
                  <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                    <h3 className="text-xs font-semibold text-[#1A1A2E]">Collaborator additions</h3>
                    <div className="flex gap-2">
                      <input aria-label="Add material interests" value={materialAddition} onChange={(event) => setMaterialAddition(event.target.value)} placeholder="Material interests" className="min-w-0 flex-1 min-h-[44px] rounded-[10px] border border-[#E2E8F0] px-3 text-sm" />
                      <button type="button" disabled={isCollabMutating || !materialAddition.trim()} className="min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold disabled:opacity-50" onClick={() => { const value = materialAddition.trim(); void appendMaterials({ id: lead.id, materials: [value] }).then(async () => { await refetchLeads(); setMaterialAddition(''); setCollabAdditionFeedback('Material interest added.'); toast({ title: 'Material interest added' }); }).catch((error: unknown) => { const message = error instanceof Error ? error.message : 'Could not add material interest.'; setCollabAdditionFeedback(message); toast({ title: 'Could not add material interest', description: message, variant: 'destructive' }); }); }}>Add</button>
                    </div>
                    {!lead.plus_code?.trim() ? <div className="flex gap-2">
                      <input aria-label="Add site Plus Code" value={plusCodeAddition} onChange={(event) => setPlusCodeAddition(event.target.value)} placeholder="Site Plus Code" className="min-w-0 flex-1 min-h-[44px] rounded-[10px] border border-[#E2E8F0] px-3 text-sm" />
                      <button type="button" disabled={isCollabMutating || !plusCodeAddition.trim()} className="min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold disabled:opacity-50" onClick={() => { const value = plusCodeAddition.trim(); void fillPlusCode({ id: lead.id, plusCode: value }).then(async () => { await refetchLeads(); setPlusCodeAddition(''); setCollabAdditionFeedback('Site Plus Code saved.'); toast({ title: 'Site Plus Code saved' }); }).catch((error: unknown) => { const message = error instanceof Error ? error.message : 'Could not save site Plus Code.'; setCollabAdditionFeedback(message); toast({ title: 'Could not save site Plus Code', description: message, variant: 'destructive' }); }); }}>Save</button>
                    </div> : null}
                    {collabAdditionFeedback ? <p role="status" className="text-xs text-[#47464C]">{collabAdditionFeedback}</p> : null}
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Reminders */}
            <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-2">
              <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                Reminders ({reminders.length})
              </h2>
              {reminders.length === 0 ? (
                <p className="text-xs text-[#47464C]">No reminders scheduled for this record.</p>
              ) : (
                <div className="space-y-2">
                  {reminders.map((reminder) => (
                    <div
                      key={reminder.id}
                      className="p-3 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] flex items-start gap-2.5"
                    >
                      <CalendarClock className="w-4 h-4 text-[#1A1A2E] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[#1A1A2E]">{reminder.title}</div>
                        <div className="font-utility text-[11px] text-[#47464C]">
                          {formatShortDateTime(reminder.reminder_datetime)}
                          {reminder.assigned_to ? ` · ${reminder.assigned_to}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Additional contacts (lead + customer) */}
            {additionalContacts.length > 0 ? (
              <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-2.5">
                <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                  Additional Contacts ({additionalContacts.length})
                </h2>
                {additionalContacts.map((contact) => (
                  <div
                    key={contact.id}
                    className="flex items-center justify-between gap-2 py-1.5 border-b last:border-b-0 border-[#F1F5F9]"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#1A1A2E] truncate">
                        {contact.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-xs text-[#47464C]">
                        <span>{contact.relation || contact.designation || 'Site Contact'}</span>
                        <span aria-hidden="true">·</span>
                        <MobilePhoneLink
                          phone={contact.phone}
                          target={{ entityType, entityId, entityName: contact.name, sourceTaskId }}
                          onBeginCall={onBeginCall}
                          onOpenCallOutcome={onOpenCallOutcome}
                          displayText={formatPhoneDisplay(contact.phone)}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {/* Linked professional (lead) */}
            {lead ? (
              <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-2.5">
                <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                  Linked Professional
                </h2>
                {linkedProfessionalForLead ? (
                  <div className="w-full min-h-[44px] p-3 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate({
                          name: 'entity_profile',
                          entityType: 'professional',
                          entityId: linkedProfessionalForLead.id,
                        })
                      }
                      className="min-w-0 flex-1 text-left flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-bold text-[#1A1A2E] truncate">
                          {linkedProfessionalForLead.full_name}
                        </div>
                        <div className="text-xs text-[#47464C] truncate">
                          {humanizeToken(linkedProfessionalForLead.professional_type)}
                          {linkedProfessionalForLead.firm_name
                            ? ` · ${linkedProfessionalForLead.firm_name}`
                            : ''}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#47464C] shrink-0" />
                    </button>
                    <MobilePhoneLink
                      phone={linkedProfessionalForLead.phone}
                      target={{
                        entityType: 'professional',
                        entityId: linkedProfessionalForLead.id,
                        entityName: linkedProfessionalForLead.full_name,
                      }}
                      onBeginCall={onBeginCall}
                      onOpenCallOutcome={onOpenCallOutcome}
                      displayText={formatPhoneDisplay(linkedProfessionalForLead.phone)}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-[#47464C]">
                    No professional is linked to this lead yet.
                  </p>
                )}
              </section>
            ) : null}

          </div>
        ) : null}

        {professional && activeTab === 'leads' ? (
          <div
            id="entity-profile-panel-leads"
            role="tabpanel"
            aria-labelledby="entity-profile-tab-leads"
            className="space-y-3"
          >
            <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3">
              <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                Leads ({linkedLeadsForProfessional.length})
              </h2>
              {professionalLeadLinksError ? (
                <InlineError id="professional-leads-error" message={professionalLeadLinksError} />
              ) : null}
              {linkedLeadsForProfessional.length === 0 ? (
                <p className="text-xs text-[#47464C]">No linked leads for this professional.</p>
              ) : (
                <div className="space-y-2.5">
                  {linkedLeadsForProfessional.map(({ lead: linkedLead, roles }) => (
                    <button key={linkedLead.id} type="button"
                      onClick={() => onNavigate({name:'entity_profile',entityType:'lead',entityId:linkedLead.id})}
                      className="w-full min-h-[44px] p-3 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] text-left flex items-center justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="text-sm font-bold text-[#1A1A2E] truncate">{linkedLead.full_name}</div>
                        <div className="text-xs text-[#47464C] truncate">{linkedLead.site_location || '—'}</div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-bold whitespace-nowrap">
                            {humanizeToken(linkedLead.status)}
                          </span>
                          {roles.map(role => (
                            <span key={role} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-bold whitespace-nowrap">
                              <Briefcase className="w-3 h-3" /><span>{role}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#47464C] shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : null}

        {/* ------------------------------------------------------------ Tasks */}
        {activeTab === 'tasks' ? (
          <div
            id="entity-profile-panel-tasks"
            role="tabpanel"
            aria-labelledby="entity-profile-tab-tasks"
            className="space-y-3"
          >
            {canCreateTasks ? (
              <button
                type="button"
                onClick={() => onOpenQuickTask(entityType, entityId)}
                className="w-full min-h-[48px] rounded-[12px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 text-[#C9A84C]" />
                <span>Schedule Task for {entityName}</span>
              </button>
            ) : null}

            {entityTasks.length === 0 ? (
              <EmptyPanel
                title="No tasks scheduled for this record"
                hint="Tap the button above to schedule one."
              />
            ) : (
              entityTasks.map((task) => (
                <EntityProfileTaskCard
                  key={task.id}
                  task={task}
                  canComplete={canEditTasks}
                  onOpen={() => {
                    setActiveTab('tasks');
                    onOpenTask(task.id);
                  }}
                  onComplete={() => handleCompleteTask(task)}
                />
              ))
            )}
          </div>
        ) : null}

        {/* ------------------------------------------------------------ Notes */}
        {activeTab === 'notes' ? (
          <div
            id="entity-profile-panel-notes"
            role="tabpanel"
            aria-labelledby="entity-profile-tab-notes"
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAddActivityOpen(true)}
                className="min-h-[48px] rounded-[10px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 text-[#C9A84C]" />
                Log Activity
              </button>
              {canLogVisit ? (
                <button
                  type="button"
                  onClick={() => setLogVisitOpen(true)}
                  className="min-h-[48px] rounded-[10px] border border-[#C9A84C] bg-[#FFF9E8] text-[#1A1A2E] text-sm font-semibold flex items-center justify-center gap-2"
                >
                  <MapPin className="w-4 h-4" />
                  Log Visit
                </button>
              ) : (
                <div className="min-h-[48px] rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-[#64748B] text-[11px] flex items-center justify-center">
                  Quick field note below
                </div>
              )}
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-3.5 space-y-2.5">
              <label
                htmlFor="entity-note"
                className="block font-utility text-[11px] font-bold uppercase tracking-wider text-[#47464C]"
              >
                Add a field note
              </label>
              <textarea
                id="entity-note"
                rows={3}
                value={noteText}
                onChange={(event) => setNoteText(event.target.value)}
                placeholder="Add a field note or measurement update..."
                className="w-full p-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
              />
              {noteError ? <InlineError id="entity-note-error" message={noteError} /> : null}
              <button
                type="button"
                onClick={() => {
                  void handleSaveNote();
                }}
                disabled={savingNote}
                className="w-full min-h-[44px] rounded-[10px] bg-[#C9A84C] text-[#1A1A2E] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {savingNote ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <StickyNote className="w-4 h-4" />
                )}
                <span>{savingNote ? 'Saving…' : 'Save Note'}</span>
              </button>
            </div>

            {notesLoading ? (
              <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-5 text-center">
                <Loader2 className="w-4 h-4 mx-auto text-[#47464C] animate-spin" />
                <p className="mt-1.5 text-xs text-[#47464C]">Loading notes…</p>
              </div>
            ) : activities.length === 0 ? (
              <EmptyPanel title="No notes recorded yet" />
            ) : (
              <div className="bg-white border border-[#E2E8F0] rounded-[12px] divide-y divide-[#F1F5F9]">
                {activities.map((activity) => {
                  const metadata = (activity.metadata || {}) as Record<string, any>;
                  const locationAudit = (metadata.location_audit || {}) as Record<string, any>;
                  const isSiteVisit = activity.activity_type === 'site_visit';
                  const auditFlagged = locationAudit.audit_flagged === true;
                  // "Verified on site" is only earned by a real audited mobile
                  // visit whose watermark actually burned in AND whose photo
                  // proof is attached. The strict badge rule lives in
                  // manualActivityService so the sheet and the timeline can
                  // never drift apart.
                  const badgeAttachments = (Array.isArray(activity.attachments) ? activity.attachments as unknown as Array<Record<string, unknown>> : [])
                    .map((attachment, index) => ({
                      name: typeof attachment.file_name === 'string' ? attachment.file_name : 'Attachment ' + (index + 1),
                      type: typeof attachment.mime_type === 'string' ? attachment.mime_type : '',
                      size: typeof attachment.file_size === 'number' ? attachment.file_size : Number(attachment.file_size ?? 0),
                    }));
                  const isVerifiedOnSite = hasVerifiedSiteVisitBadge(metadata, badgeAttachments);
                  const plusCode = typeof locationAudit.plus_code === 'string'
                    ? locationAudit.plus_code
                    : typeof metadata.plus_code === 'string' ? metadata.plus_code : '';
                  const auditReasons = Array.isArray(locationAudit.audit_reasons)
                    ? locationAudit.audit_reasons.map((reason: unknown) =>
                        SITE_VISIT_AUDIT_REASON_LABELS[String(reason)] || String(reason))
                    : [];
                  const attachments = Array.isArray(activity.attachments)
                    ? activity.attachments as unknown as Array<Record<string, unknown>>
                    : [];
                  const mapsUrl = plusCode ? getGoogleMapsUrlFromPlusCode(plusCode) : null;

                  return (
                    <div key={activity.id} className="p-3.5 space-y-2">
                      <div className="flex items-start gap-2">
                        <StickyNote className="w-3.5 h-3.5 text-[#47464C] shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-[#1A1A2E]">{activity.title}</p>
                          {activity.description ? (
                            <p className="text-sm text-[#191C1D] leading-relaxed whitespace-pre-line">
                              {activity.description}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="font-utility text-[11px] text-[#47464C] pl-6">
                        {activity.user_name || 'System'} ·{' '}
                        {formatShortDateTime(activity.activity_timestamp)}
                      </div>
                      {canGrantCollaborationForActivity(activity) ? (
                        <button type="button" className="ml-6 min-h-[44px] rounded-[10px] border border-[#E2E8F0] px-3 text-xs font-semibold text-[#1A1A2E]" disabled={isCollabMutating} onClick={() => { if (!activity.user_id) return; void manageCollaborators({ leadIds: [entityId], userIds: [activity.user_id], action: 'add' }).then(() => toast({ title: 'Collaboration granted' })).catch((error: unknown) => toast({ title: 'Could not grant collaboration', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' })); }}>Grant Collaboration</button>
                      ) : null}

                      {isSiteVisit && plusCode ? (
                        <div className="pl-6 flex flex-wrap items-center gap-2">
                          {mapsUrl ? (
                            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="min-h-[30px] rounded-full border border-[#C9A84C] bg-[#FFF9E8] px-3 text-[11px] font-semibold text-[#1A1A2E] inline-flex items-center gap-1.5">
                              <MapPin className="h-3.5 w-3.5" /> {plusCode}
                            </a>
                          ) : (
                            <span className="rounded-full bg-[#F3F4F5] px-3 py-1 text-[11px] font-semibold">{plusCode}</span>
                          )}
                          {typeof locationAudit.distance_from_site_m === 'number' ? (
                            <span className="text-[11px] text-[#475569]">
                              {Math.round(locationAudit.distance_from_site_m)}m from saved site
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {isSiteVisit && auditFlagged ? (
                        <div className={"ml-6 rounded-[10px] border p-2.5 " + (locationAudit.audit_severity === 'red'
                          ? "border-red-200 bg-red-50 text-red-800"
                          : "border-amber-300 bg-amber-50 text-amber-900")}>
                          <p className="text-[11px] font-bold">
                            {locationAudit.audit_severity === 'red' ? 'Location audit · Red' : 'Location audit · Amber'}
                          </p>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {(auditReasons.length ? auditReasons : ['Audit flagged']).map((reason: string, index: number) => (
                              <span key={reason + index} className="rounded-full bg-white/80 px-2 py-1 text-[10px] font-semibold">
                                {reason}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : isSiteVisit && isVerifiedOnSite ? (
                        <span className="ml-6 inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                          Verified on site
                        </span>
                      ) : null}

                      {attachments.length ? (
                        <div className="pl-6 flex flex-wrap gap-2">
                          {attachments.map((attachment, index) => {
                            const fileName = typeof attachment.file_name === 'string'
                              ? attachment.file_name
                              : 'Attachment ' + (index + 1);
                            return (
                              <button
                                key={String(attachment.id || attachment.file_path || index)}
                                type="button"
                                onClick={() => void handleOpenActivityAttachment(attachment)}
                                className="min-h-[44px] max-w-full rounded-full border border-[#CBD5E1] bg-white px-3 text-[11px] font-semibold text-[#1A1A2E] inline-flex items-center gap-1.5"
                              >
                                <Paperclip className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                                <span className="max-w-[190px] truncate">{fileName}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {/* ------------------------------------------------------------ Files */}
        {activeTab === 'files' ? (
          <div
            id="entity-profile-panel-files"
            role="tabpanel"
            aria-labelledby="entity-profile-tab-files"
            className="space-y-3"
          >
            {fileError ? <InlineError id="files-error" message={fileError} /> : null}

            {entityType === 'customer' && vaultAccess === 'loading' ? (
              /* The permission RPC is still in flight. A neutral spinner — never
                 the restriction notice, which flashed at admins on every load. */
              <div className="py-8 text-center">
                <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
                <p className="mt-2 text-xs text-[#47464C]">Checking vault access…</p>
              </div>
            ) : entityType === 'customer' && vaultAccess === 'privacy_notice' ? (
              /* Strict Customer Vault privacy: staff without vault permission see
                 the notice and may upload a file blind, but they never get the
                 list, a preview or a download. */
              <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[#1A1A2E]" />
                  <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#1A1A2E]">
                    Encrypted Customer Vault
                  </h2>
                </div>
                <div className="p-3.5 rounded-[12px] bg-[#EEF2F6] border border-[#E2E8F0] flex items-start gap-2.5">
                  <Shield className="w-4 h-4 text-[#1A1A2E] shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-[#1A1A2E] leading-relaxed">
                    {CUSTOMER_VAULT_PRIVACY_NOTICE}
                  </p>
                </div>
                {customer ? (
                  <SecureAttachmentUploader
                    mode="immediate"
                    customerId={customer.id}
                    onUploaded={() => undefined}
                  />
                ) : null}
              </section>
            ) : (
              <>
                {/* Working files for the record */}
                <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                      Files ({entityFiles.length})
                    </h2>
                    <FolderOpen className="w-4 h-4 text-[#47464C]" />
                  </div>
                  {entityType === 'lead' && Boolean(lead) && hasPermission('leads.edit') ? (
                    <MobileEntityAttachmentUploader
                      entityType="lead"
                      entityId={entityId}
                      currentSitePlusCode={lead?.plus_code ?? null}
                      canReviewLocationUpdate={canReviewLocationUpdate}
                      staffFullName={profile?.full_name ?? null}
                      onLocationUpdated={refreshLeadLocation}
                      onUploaded={() => { void refetchEntityFiles(); }}
                    />
                  ) : null}
                  {/* A field agent may attach a file to a professional without
                      editing the professional master record, which is the same
                      split the desktop and the Storage policy use. */}
                  {entityType === 'professional' &&
                  Boolean(professional) &&
                  (hasPermission('professionals.edit') || hasPermission('leads.edit')) ? (
                    <MobileEntityAttachmentUploader entityType="professional" entityId={entityId}
                      onUploaded={() => { void refetchEntityFiles(); }} />
                  ) : null}
                  {filesLoading ? (
                    <div className="py-3 text-center">
                      <Loader2 className="w-4 h-4 mx-auto text-[#47464C] animate-spin" />
                      <p className="mt-1.5 text-xs text-[#47464C]">Loading files…</p>
                    </div>
                  ) : entityFiles.length === 0 ? (
                    <p className="text-xs text-[#47464C]">No files attached to this record.</p>
                  ) : (
                    <div className="space-y-2">
                      {entityFiles.map((file) => (
                        <div
                          key={file.id}
                          className="p-3 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] flex items-center gap-3"
                        >
                          <Paperclip className="w-4 h-4 text-[#1A1A2E] shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-[#1A1A2E] truncate">
                              {file.file_name}
                            </div>
                            <div className="font-utility text-[11px] text-[#47464C] truncate">
                              {formatFileSize(file.file_size)} · {file.uploaded_by} ·{' '}
                              {formatShortDateTime(file.created_at)}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                void handleOpenEntityFile(file);
                              }}
                              aria-label={'View ' + file.file_name}
                              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E]"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void handleDownloadEntityFile(file);
                              }}
                              disabled={downloadingEntityFileId === file.id}
                              aria-label={'Download ' + file.file_name}
                              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] disabled:opacity-40"
                            >
                              {downloadingEntityFileId === file.id
                                ? <Loader2 className="h-4 w-4 animate-spin" />
                                : <Download className="h-4 w-4" />}
                            </button>
                            {canDeleteEntityFiles ? (
                              <button
                                type="button"
                                onClick={() => {
                                  handleDeleteEntityFile(file);
                                }}
                                disabled={deletingEntityFileId === file.id}
                                aria-label={'Delete ' + file.file_name}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-red-50 text-red-700 disabled:opacity-40"
                              >
                                {deletingEntityFileId === file.id
                                  ? <Loader2 className="h-4 w-4 animate-spin" />
                                  : <Trash2 className="h-4 w-4" />}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Encrypted Customer Vault — privileged staff only */}
                {entityType === 'customer' && customer ? (
                  <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3.5">
                    <div className="flex items-center gap-2">
                      <Lock className="w-4 h-4 text-[#1A1A2E]" />
                      <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#1A1A2E]">
                        Encrypted Customer Vault
                      </h2>
                    </div>

                    <div className="p-3.5 rounded-[12px] bg-[#EEF2F6] border border-[#E2E8F0] flex items-start gap-2.5">
                      <Shield className="w-4 h-4 text-[#1A1A2E] shrink-0 mt-0.5" />
                      <p className="text-xs font-medium text-[#1A1A2E] leading-relaxed">
                        These documents are encrypted at rest. You have vault permission, so you can
                        upload and open them.
                      </p>
                    </div>

                    <SecureAttachmentUploader
                      mode="immediate"
                      customerId={customer.id}
                      onUploaded={() => {
                        void refetchVault();
                      }}
                    />

                    <div className="pt-2 border-t border-[#F1F5F9] space-y-2">
                      <div className="font-utility text-[11px] font-bold uppercase text-[#47464C]">
                        Secured files ({vaultFiles.length})
                      </div>
                      {vaultLoading ? (
                        <div className="py-3 text-center">
                          <Loader2 className="w-4 h-4 mx-auto text-[#47464C] animate-spin" />
                          <p className="mt-1.5 text-xs text-[#47464C]">Loading vault…</p>
                        </div>
                      ) : vaultFiles.length === 0 ? (
                        <p className="text-xs text-[#47464C]">The vault is currently empty.</p>
                      ) : (
                        vaultFiles.map((file) => (
                          <div
                            key={file.id}
                            className="p-2.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Lock className="w-4 h-4 text-[#059669] shrink-0" />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-[#1A1A2E] truncate">
                                  {file.file_name}
                                </div>
                                <div className="font-utility text-[11px] text-[#47464C] truncate">
                                  {formatFileSize(file.file_size)} ·{' '}
                                  {file.uploaded_by_name || 'Staff'} ·{' '}
                                  {formatShortDateTime(file.created_at)}
                                </div>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  void handleOpenVaultFile(file.id, file.file_name, file.mime_type ?? null);
                                }}
                                aria-label={'View ' + file.file_name}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E]"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleVaultDownload(file.id, file.file_name);
                                }}
                                aria-label={'Download ' + file.file_name}
                                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E]"
                              >
                                <Download className="w-4 h-4" />
                              </button>
                              {canDeleteVaultFiles ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteVaultFile(file)}
                                  disabled={isDeletingAttachment}
                                  aria-label={'Delete ' + file.file_name}
                                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-red-50 text-red-700 disabled:opacity-40"
                                >
                                  {deletingVaultFileId === file.id
                                    ? <Loader2 className="h-4 w-4 animate-spin" />
                                    : <Trash2 className="h-4 w-4" />}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>

      <MobileAddActivitySheet
        open={addActivityOpen}
        entityType={entityType}
        entityId={entityId}
        entityName={entityName}
        onOpenChange={setAddActivityOpen}
        blindDrop={false}
        entrySource="lead_profile"
        onSwitchToLogVisit={() => { setAddActivityOpen(false); setLogVisitOpen(true); }}
        onLogged={() => { void refetchActivities(); }}
      />
      {canLogVisit ? (
        <MobileLogVisitSheet
          open={logVisitOpen}
          entityType={entityType}
          entityId={entityId}
          entityName={entityName}
          existingPlusCode={entityPlusCode}
          blindDrop={false}
          onOpenChange={setLogVisitOpen}
          onLogged={() => { void refetchActivities(); }}
        />
      ) : null}
      <MobileAttachmentPreviewModal
        open={Boolean(attachmentPreview)}
        fileName={attachmentPreview?.fileName ?? ''}
        mimeType={attachmentPreview?.mimeType ?? null}
        blobUrl={attachmentPreview?.blobUrl ?? null}
        loading={attachmentPreview?.loading ?? false}
        error={attachmentPreview?.error ?? null}
        previewKind={attachmentPreview?.kind}
        onDownload={() => {
          if (attachmentPreview?.blob) {
            triggerBlobDownload(attachmentPreview.blob, attachmentPreview.fileName);
          }
        }}
        onClose={handleCloseAttachmentPreview}
      />

      {/* The delete confirmation lives inside the app: a native confirm()
          cannot be styled or focused reliably on a mobile WebView. */}
      {pendingDeleteAttachment ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-delete-file-title"
        >
          <div className="w-full max-w-sm rounded-[16px] bg-[#1A1A2E] p-4 text-white">
            <h2 id="mobile-delete-file-title" className="break-words text-sm font-bold leading-snug">
              Delete {pendingDeleteAttachment.fileName} permanently?
            </h2>
            <p className="mt-2 text-xs text-white/70">This cannot be undone.</p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteAttachment(null)}
                disabled={isDeletingAttachment}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-[12px] border border-white/25 bg-white/10 px-3 text-sm font-semibold text-white disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void confirmDeleteAttachment();
                }}
                disabled={isDeletingAttachment}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[12px] bg-red-600 px-3 text-sm font-bold text-white disabled:opacity-60"
              >
                {(pendingDeleteAttachment.kind === 'entity'
                  ? deletingEntityFileId === pendingDeleteAttachment.id
                  : deletingVaultFileId === pendingDeleteAttachment.id) ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* The lead lifecycle sheets — both are mounted for a lead profile so
          the actions above are never a dead end. */}
      {entityType === 'lead' && lead ? (
        <>
          <MarkLostSheet
            open={markLostOpen}
            lead={lead}
            excludeTaskId={excludeTaskId}
            onClose={() => {
              setMarkLostOpen(false);
              onLeadLifecycleCancelled?.();
            }}
            onSaved={() => {
              setMarkLostOpen(false);
              onLeadLifecycleSaved?.();
            }}
          />
          <ConvertToCustomerSheet
            open={convertOpen}
            lead={lead}
            excludeTaskId={excludeTaskId}
            onClose={() => {
              setConvertOpen(false);
              onLeadLifecycleCancelled?.();
            }}
            onSaved={() => {
              setConvertOpen(false);
              onLeadLifecycleSaved?.();
            }}
          />
        </>
      ) : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Screen 10a — MobileCustomerEditForm                                         */
/* -------------------------------------------------------------------------- */

export const MobileCustomerEditForm: React.FC<{
  customerId: string;
  onCancel: () => void;
  onSaved: () => void;
}> = ({ customerId, onCancel, onSaved }) => {
  const { customers, loading, updateCustomer } = useCustomers();
  const { getFieldOptions } = useMobileControlPanel();
  const { canManage, isLoading: vaultPermissionLoading } = useCanManageCustomerAttachments();
  const vaultAccess = resolveCustomerVaultAccess({
    canManage,
    isLoading: vaultPermissionLoading,
  });
  const { profile } = useAuth();
  const { options: staffOptions } = useActiveStaffOptions();
  const {
    attachments: vaultFiles,
    isLoading: vaultLoading,
    refetch: refetchVault,
    downloadFile: downloadVaultFile,
  } = useCustomerSecureAttachments(customerId, {
    enabled: canViewAttachmentList(vaultAccess),
  });

  const customer = useMemo(
    () => customers.find((item) => item.id === customerId) ?? null,
    [customers, customerId],
  );

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [alternatePhone, setAlternatePhone] = useState('');
  const [email, setEmail] = useState('');
  const [firmName, setFirmName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [plusCode, setPlusCode] = useState('');
  const [notes, setNotes] = useState('');
  const [materialInterests, setMaterialInterests] = useState<string[]>([]);

  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const initializedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!customer) return;
    if (initializedIdRef.current === customer.id) return;
    initializedIdRef.current = customer.id;
    setFullName(customer.name ?? '');
    setPhone(customer.phone ?? '');
    setAlternatePhone(customer.alternate_phone ?? '');
    setEmail(customer.email ?? '');
    setFirmName(customer.company_name ?? '');
    setAddress(customer.address ?? '');
    setCity(customer.city ?? '');
    setPlusCode(customer.site_plus_code ?? '');
    setNotes(customer.notes ?? '');
    setMaterialInterests(Array.isArray(customer.materials_purchased) ? customer.materials_purchased : []);
  }, [customer]);

  const materialOptions = useMemo(
    () => getFieldOptions('materials', 'materials'),
    [getFieldOptions],
  );

  const staffCandidate = useMemo(() => {
    const match = staffOptions.find((option) => option.id === profile?.id);
    return match?.name ?? null;
  }, [staffOptions, profile?.id]);

  const downloadUrlsRef = useRef<string[]>([]);
  useEffect(() => {
    const urls = downloadUrlsRef.current;
    return () => {
      urls.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      });
      urls.length = 0;
    };
  }, []);

  const handleVaultDownload = useCallback(
    async (attachmentId: string, fileName: string) => {
      setFileError(null);
      try {
        const blob = await downloadVaultFile(attachmentId);
        const url = URL.createObjectURL(blob);
        downloadUrlsRef.current.push(url);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
          downloadUrlsRef.current = downloadUrlsRef.current.filter((item) => item !== url);
        }, 60_000);
      } catch {
        setFileError('This file could not be downloaded. Try again in a moment.');
      }
    },
    [downloadVaultFile],
  );

  const handleSave = useCallback(async () => {
    const nextErrors: FormErrors = {};
    if (!fullName.trim()) {
      nextErrors.name = 'Name is required.';
    }
    const phone10 = normalizePhone10(phone);
    if (!phone10) {
      nextErrors.phone = 'Enter a valid 10-digit phone number (it must start with 6, 7, 8 or 9).';
    }
    if (!address.trim()) {
      nextErrors.address = 'Address is required.';
    }
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      // The reason is always visible inline — never a silent no-op.
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const staffName = resolveSafeStaffName(staffCandidate, profile?.full_name) ?? 'System';
      const assignedTo = isSafeStaffName(customer?.assigned_to)
        ? (customer?.assigned_to as string)
        : staffName;
      const alternate10 = normalizePhone10(alternatePhone);

      const payload = toCustomerInsert(
        {
          full_name: fullName,
          phone: phone10 ?? phone,
          alternate_phone: alternate10,
          email: email.trim() || null,
          firm_name: firmName.trim() || null,
          address: address.trim(),
          city: city.trim() || null,
          plus_code: plusCode.trim() || null,
          notes: notes.trim() || null,
          additional_contacts: parseAdditionalContacts(customer?.additional_contacts),
        },
        staffName,
      );

      await updateCustomer(customerId, {
        ...payload,
        // An edit must never rewrite the original creator or the assignee.
        created_by: undefined,
        assigned_to: assignedTo,
        materials_purchased: materialInterests,
      });
      onSaved();
    } catch {
      setSaveError('The customer could not be saved. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  }, [
    fullName,
    phone,
    alternatePhone,
    email,
    firmName,
    address,
    city,
    plusCode,
    notes,
    materialInterests,
    customer,
    customerId,
    staffCandidate,
    profile?.full_name,
    updateCustomer,
    onSaved,
  ]);

  if (loading && !customer) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Edit Customer" onBack={onCancel} />
        <div className="p-6 text-center">
          <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
          <p className="mt-2 text-sm font-bold text-[#1A1A2E]">Loading customer…</p>
        </div>
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Customer Not Found" onBack={onCancel} />
        <div className="p-6 text-center space-y-3">
          <p className="text-sm text-[#47464C]">
            This customer may have been removed. Go back and pick another record.
          </p>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[48px] px-5 rounded-[12px] bg-[#1A1A2E] text-white font-semibold text-sm"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const hasErrors = Object.keys(errors).length > 0;

  return (
    <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col pb-[env(safe-area-inset-bottom)]">
      <SubHeader
        title="Edit Customer"
        subtitle={customer.name || 'Customer'}
        onBack={onCancel}
      />

      <div className="flex-1 p-4 pb-28 space-y-4">
        {hasErrors ? (
          <div
            role="alert"
            className="p-3 rounded-[12px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs font-semibold flex items-start gap-1.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
            <span>Some details are missing. Please fix the highlighted fields below.</span>
          </div>
        ) : null}

        {saveError ? <InlineError id="customer-save-error" message={saveError} /> : null}

        <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3.5">
          <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
            Customer Details
          </h2>

          <div>
            <label
              htmlFor="cust-name"
              className="block text-xs font-semibold text-[#1A1A2E] mb-1"
            >
              Full Name *
            </label>
            <input
              id="cust-name"
              type="text"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'cust-name-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base text-[#191C1D] focus:outline-none ${
                errors.name ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.name ? <InlineError id="cust-name-error" message={errors.name} /> : null}
          </div>

          <div>
            <label
              htmlFor="cust-phone"
              className="block text-xs font-semibold text-[#1A1A2E] mb-1"
            >
              Primary Phone *
            </label>
            <input
              id="cust-phone"
              type="tel"
              inputMode="numeric"
              value={phone}
              onChange={(event) => setPhone(event.target.value.replace(/[^\d\s+()-]/g, ''))}
              aria-invalid={Boolean(errors.phone)}
              aria-describedby={errors.phone ? 'cust-phone-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base font-utility text-[#191C1D] focus:outline-none ${
                errors.phone ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.phone ? <InlineError id="cust-phone-error" message={errors.phone} /> : null}
          </div>

          <div>
            <label htmlFor="cust-alt" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Alternate Phone
            </label>
            <input
              id="cust-alt"
              type="tel"
              inputMode="numeric"
              value={alternatePhone}
              onChange={(event) => setAlternatePhone(event.target.value.replace(/[^\d\s+()-]/g, ''))}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base font-utility text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="cust-email" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Email
            </label>
            <input
              id="cust-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="cust-firm" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Firm / Company
            </label>
            <input
              id="cust-firm"
              type="text"
              value={firmName}
              onChange={(event) => setFirmName(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label
              htmlFor="cust-address"
              className="block text-xs font-semibold text-[#1A1A2E] mb-1"
            >
              Site / Delivery Address *
            </label>
            <input
              id="cust-address"
              type="text"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              aria-invalid={Boolean(errors.address)}
              aria-describedby={errors.address ? 'cust-address-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base text-[#191C1D] focus:outline-none ${
                errors.address ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.address ? (
              <InlineError id="cust-address-error" message={errors.address} />
            ) : null}
          </div>

          <div>
            <label htmlFor="cust-city" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              City
            </label>
            <input
              id="cust-city"
              type="text"
              value={city}
              onChange={(event) => setCity(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="cust-plus" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Plus Code
            </label>
            <input
              id="cust-plus"
              type="text"
              value={plusCode}
              onChange={(event) => setPlusCode(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="cust-notes" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Notes
            </label>
            <textarea
              id="cust-notes"
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="w-full p-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <div className="text-xs font-semibold text-[#1A1A2E] mb-2">Material Interests</div>
            <div className="flex flex-wrap gap-2">
              {materialOptions.map((option) => {
                const selected = materialInterests.includes(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() =>
                      setMaterialInterests((previous) =>
                        previous.includes(option.value)
                          ? previous.filter((value) => value !== option.value)
                          : [...previous, option.value],
                      )
                    }
                    className={`min-h-[44px] px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap ${
                      selected
                        ? 'bg-[#1A1A2E] text-white border-[#1A1A2E]'
                        : 'bg-white text-[#1A1A2E] border-[#E2E8F0]'
                    }`}
                  >
                    {selected ? <Check className="w-3.5 h-3.5 text-[#C9A84C]" /> : null}
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Encrypted Customer Vault — strictly gated on the RPC permission. */}
        <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3.5">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#1A1A2E]" />
            <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#1A1A2E]">
              Encrypted Customer Vault
            </h2>
          </div>

          {vaultAccess === 'loading' ? (
            /* Never flash the restriction notice at an admin while the
               permission RPC is still resolving. */
            <div className="py-6 text-center">
              <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
              <p className="mt-2 text-xs text-[#47464C]">Checking vault access…</p>
            </div>
          ) : canUploadAttachments(vaultAccess) ? (
            <>
              <div className="p-3.5 rounded-[12px] bg-[#EEF2F6] border border-[#E2E8F0] flex items-start gap-2.5">
                <Shield className="w-4 h-4 text-[#1A1A2E] shrink-0 mt-0.5" />
                <p className="text-xs font-medium text-[#1A1A2E] leading-relaxed">
                  {vaultAccess === 'manage'
                    ? 'These documents are encrypted at rest. You have vault permission, so you can upload, preview and download them.'
                    : 'These documents are encrypted at rest. You can upload a file, but only an administrator can list, preview or download the customer’s documents.'}
                </p>
              </div>

              {fileError ? <InlineError id="cust-vault-error" message={fileError} /> : null}

              <SecureAttachmentUploader
                mode="immediate"
                customerId={customer.id}
                onUploaded={() => {
                  void refetchVault();
                }}
              />

              {vaultAccess === 'manage' ? (
              <div className="pt-2 border-t border-[#F1F5F9] space-y-2">
                <div className="font-utility text-[11px] font-bold uppercase text-[#47464C]">
                  Secured files ({vaultFiles.length})
                </div>
                {vaultLoading ? (
                  <div className="py-3 text-center">
                    <Loader2 className="w-4 h-4 mx-auto text-[#47464C] animate-spin" />
                    <p className="mt-1.5 text-xs text-[#47464C]">Loading vault…</p>
                  </div>
                ) : vaultFiles.length === 0 ? (
                  <p className="text-xs text-[#47464C]">The vault is currently empty.</p>
                ) : (
                  vaultFiles.map((file) => (
                    <div
                      key={file.id}
                      className="p-2.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Lock className="w-4 h-4 text-[#059669] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#1A1A2E] truncate">
                            {file.file_name}
                          </div>
                          <div className="font-utility text-[11px] text-[#47464C] truncate">
                            {formatFileSize(file.file_size)} · {file.uploaded_by_name || 'Staff'} ·{' '}
                            {formatShortDateTime(file.created_at)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void handleVaultDownload(file.id, file.file_name);
                        }}
                        aria-label={`Download ${file.file_name}`}
                        className="min-h-[44px] min-w-[44px] rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] flex items-center justify-center shrink-0"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>
              ) : null}
            </>
          ) : null}
        </section>
      </div>

      {/* Sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 w-full z-50 bg-white border-t border-[#E2E8F0] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[48px] rounded-[12px] border-[1.5px] border-[#E2E8F0] bg-white text-[#1A1A2E] font-semibold text-base"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            void handleSave();
          }}
          disabled={saving}
          className="min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base shadow-[0_10px_20px_-3px_rgba(201,168,76,0.35)] disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          <span>{saving ? 'Saving…' : 'Save Changes'}</span>
        </button>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Screen 10b — MobileProfessionalEditForm                                     */
/* -------------------------------------------------------------------------- */

export const MobileProfessionalEditForm: React.FC<{
  professionalId: string;
  onCancel: () => void;
  onSaved: () => void;
}> = ({ professionalId, onCancel, onSaved }) => {
  const { professionals, loading, updateProfessional } = useProfessionals();
  const { getFieldOptions } = useMobileControlPanel();
  const { profile } = useAuth();
  const { options: staffOptions } = useActiveStaffOptions();

  const professional = useMemo(
    () => professionals.find((item) => item.id === professionalId) ?? null,
    [professionals, professionalId],
  );

  const [fullName, setFullName] = useState('');
  const [professionalType, setProfessionalType] = useState('');
  const [firmName, setFirmName] = useState('');
  const [phone, setPhone] = useState('');
  const [alternatePhone, setAlternatePhone] = useState('');
  const [email, setEmail] = useState('');
  const [officeLocation, setOfficeLocation] = useState('');
  const [city, setCity] = useState('');
  const [plusCode, setPlusCode] = useState('');
  const [notes, setNotes] = useState('');

  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const initializedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!professional) return;
    if (initializedIdRef.current === professional.id) return;
    initializedIdRef.current = professional.id;
    setFullName(professional.name ?? '');
    setProfessionalType(professional.professional_type ?? '');
    setFirmName(professional.firm_name ?? '');
    setPhone(professional.phone ?? '');
    setAlternatePhone(professional.alternate_phone ?? '');
    setEmail(professional.email ?? '');
    setOfficeLocation(professional.address ?? '');
    setCity(professional.city ?? '');
    setPlusCode(professional.site_plus_code ?? '');
    setNotes(professional.notes ?? '');
  }, [professional]);

  const typeOptions = useMemo(
    () => getFieldOptions('professionals', 'professional_type'),
    [getFieldOptions],
  );

  const staffCandidate = useMemo(() => {
    const match = staffOptions.find((option) => option.id === profile?.id);
    return match?.name ?? null;
  }, [staffOptions, profile?.id]);

  const handleSave = useCallback(async () => {
    const nextErrors: FormErrors = {};
    if (!fullName.trim()) {
      nextErrors.name = 'Name is required.';
    }
    const phone10 = normalizePhone10(phone);
    if (!phone10) {
      nextErrors.phone = 'Enter a valid 10-digit phone number (it must start with 6, 7, 8 or 9).';
    }
    if (!officeLocation.trim()) {
      nextErrors.address = 'Office / business address is required.';
    }
    // The professional type drives every downstream filter, so it is
    // required — the error is shown inline instead of being ignored.
    if (!professionalType.trim()) {
      nextErrors.professionalType = 'Select a professional type.';
    }
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      // The reason is always visible inline — never a silent no-op.
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const staffName = resolveSafeStaffName(staffCandidate, profile?.full_name) ?? 'System';
      const assignedTo = isSafeStaffName(professional?.assigned_to)
        ? (professional?.assigned_to as string)
        : staffName;
      const alternate10 = normalizePhone10(alternatePhone);

      const payload = toProfessionalInsert(
        {
          full_name: fullName,
          phone: phone10 ?? phone,
          alternate_phone: alternate10,
          email: email.trim() || null,
          professional_type: professionalType,
          firm_name: firmName.trim() || null,
          office_location: officeLocation.trim(),
          city: city.trim() || null,
          plus_code: plusCode.trim() || null,
          notes: notes.trim() || null,
        },
        staffName,
        // INVARIANT-04 — `created_by` / `updated_by` record the signed-in
        // actor, `assigned_to` the assignee.
        resolveSafeStaffName(profile?.full_name ?? null, profile?.full_name ?? null) ?? 'System',
      );

      await updateProfessional(professionalId, {
        ...payload,
        // An edit must never rewrite the original creator or the assignee.
        created_by: undefined,
        assigned_to: assignedTo,
      });
      onSaved();
    } catch {
      setSaveError('The professional could not be saved. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  }, [
    fullName,
    phone,
    alternatePhone,
    email,
    professionalType,
    firmName,
    officeLocation,
    city,
    plusCode,
    notes,
    professional,
    professionalId,
    staffCandidate,
    profile?.full_name,
    updateProfessional,
    onSaved,
  ]);

  if (loading && !professional) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Edit Professional" onBack={onCancel} />
        <div className="p-6 text-center">
          <Loader2 className="w-5 h-5 mx-auto text-[#47464C] animate-spin" />
          <p className="mt-2 text-sm font-bold text-[#1A1A2E]">Loading professional…</p>
        </div>
      </div>
    );
  }

  if (!professional) {
    return (
      <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col">
        <SubHeader title="Professional Not Found" onBack={onCancel} />
        <div className="p-6 text-center space-y-3">
          <p className="text-sm text-[#47464C]">
            This professional may have been removed. Go back and pick another record.
          </p>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[48px] px-5 rounded-[12px] bg-[#1A1A2E] text-white font-semibold text-sm"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const hasErrors = Object.keys(errors).length > 0;

  return (
    <div className="min-h-[100dvh] bg-[#F8F9FA] flex flex-col pb-[env(safe-area-inset-bottom)]">
      <SubHeader
        title="Edit Professional"
        subtitle={professional.firm_name || professional.name || 'Professional'}
        onBack={onCancel}
      />

      <div className="flex-1 p-4 pb-28 space-y-4">
        {hasErrors ? (
          <div
            role="alert"
            className="p-3 rounded-[12px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs font-semibold flex items-start gap-1.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
            <span>Some details are missing. Please fix the highlighted fields below.</span>
          </div>
        ) : null}

        {saveError ? <InlineError id="professional-save-error" message={saveError} /> : null}

        <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-3.5">
          <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
            Professional Details
          </h2>

          <div>
            <label htmlFor="pro-name" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Full Name *
            </label>
            <input
              id="pro-name"
              type="text"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'pro-name-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base text-[#191C1D] focus:outline-none ${
                errors.name ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.name ? <InlineError id="pro-name-error" message={errors.name} /> : null}
          </div>

          <div>
            <label htmlFor="pro-type" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Professional Type *
            </label>
            <select
              id="pro-type"
              value={professionalType}
              onChange={(event) => setProfessionalType(event.target.value)}
              aria-invalid={Boolean(errors.professionalType)}
              aria-describedby={errors.professionalType ? 'pro-type-error' : undefined}
              className={`w-full min-h-[48px] px-3 rounded-[12px] border bg-white text-base text-[#191C1D] focus:outline-none ${
                errors.professionalType
                  ? 'border-[#DC2626]'
                  : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            >
              <option value="">Select a type</option>
              {typeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {errors.professionalType ? (
              <InlineError id="pro-type-error" message={errors.professionalType} />
            ) : null}
          </div>

          <div>
            <label htmlFor="pro-firm" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Firm / Practice Name
            </label>
            <input
              id="pro-firm"
              type="text"
              value={firmName}
              onChange={(event) => setFirmName(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="pro-phone" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Primary Phone *
            </label>
            <input
              id="pro-phone"
              type="tel"
              inputMode="numeric"
              value={phone}
              onChange={(event) => setPhone(event.target.value.replace(/[^\d\s+()-]/g, ''))}
              aria-invalid={Boolean(errors.phone)}
              aria-describedby={errors.phone ? 'pro-phone-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base font-utility text-[#191C1D] focus:outline-none ${
                errors.phone ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.phone ? <InlineError id="pro-phone-error" message={errors.phone} /> : null}
          </div>

          <div>
            <label htmlFor="pro-alt" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Alternate Phone
            </label>
            <input
              id="pro-alt"
              type="tel"
              inputMode="numeric"
              value={alternatePhone}
              onChange={(event) => setAlternatePhone(event.target.value.replace(/[^\d\s+()-]/g, ''))}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base font-utility text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="pro-email" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Email
            </label>
            <input
              id="pro-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label
              htmlFor="pro-office"
              className="block text-xs font-semibold text-[#1A1A2E] mb-1"
            >
              Office / Business Address *
            </label>
            <input
              id="pro-office"
              type="text"
              value={officeLocation}
              onChange={(event) => setOfficeLocation(event.target.value)}
              aria-invalid={Boolean(errors.address)}
              aria-describedby={errors.address ? 'pro-office-error' : undefined}
              className={`w-full min-h-[48px] px-3.5 rounded-[12px] border bg-white text-base text-[#191C1D] focus:outline-none ${
                errors.address ? 'border-[#DC2626]' : 'border-[#E2E8F0] focus:border-[#1A1A2E]'
              }`}
            />
            {errors.address ? (
              <InlineError id="pro-office-error" message={errors.address} />
            ) : null}
          </div>

          <div>
            <label htmlFor="pro-city" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              City
            </label>
            <input
              id="pro-city"
              type="text"
              value={city}
              onChange={(event) => setCity(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="pro-plus" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Plus Code
            </label>
            <input
              id="pro-plus"
              type="text"
              value={plusCode}
              onChange={(event) => setPlusCode(event.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          <div>
            <label htmlFor="pro-notes" className="block text-xs font-semibold text-[#1A1A2E] mb-1">
              Notes
            </label>
            <textarea
              id="pro-notes"
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="w-full p-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>
        </section>

        <section className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 space-y-2">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#1A1A2E]" />
            <h2 className="font-utility text-xs font-bold uppercase tracking-wider text-[#1A1A2E]">
              Professional Profile
            </h2>
          </div>
          <DetailRow label="Status" value={humanizeToken(professional.status) || '—'} />
          <DetailRow label="Assigned to" value={professional.assigned_to || '—'} />
          <DetailRow
            label="Last updated"
            value={professional.updated_at ? formatShortDateTime(professional.updated_at) : '—'}
          />
          <p className="pt-1 text-xs text-[#47464C] leading-relaxed">
            Project drawings and site photos live on the linked Lead and Customer records.
          </p>
        </section>
      </div>

      {/* Sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 w-full z-50 bg-white border-t border-[#E2E8F0] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[48px] rounded-[12px] border-[1.5px] border-[#E2E8F0] bg-white text-[#1A1A2E] font-semibold text-base"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            void handleSave();
          }}
          disabled={saving}
          className="min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base shadow-[0_10px_20px_-3px_rgba(201,168,76,0.35)] disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          <span>{saving ? 'Saving…' : 'Save Changes'}</span>
        </button>
      </div>
    </div>
  );
};
