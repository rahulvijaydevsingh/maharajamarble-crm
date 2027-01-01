import React, { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Edit,
  Loader2,
  Phone,
  Mail,
  MapPin,
  Building2,
  User,
  Calendar,
  Target,
  Package,
  Clock,
  Star,
  ExternalLink,
} from 'lucide-react';
import { Lead, useLeads } from '@/hooks/useLeads';
import { useProfessionals } from '@/hooks/useProfessionals';
import type { Professional } from '@/hooks/useProfessionals';
import { useLogActivity } from '@/hooks/useActivityLog';
import { format, formatDistanceToNow } from 'date-fns';
import { useToast } from '@/hooks/use-toast';
import { PhoneLink } from '@/components/shared/PhoneLink';
import { PlusCodeLink } from '@/components/shared/PlusCodeLink';
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { realtimeRegistry } from '@/lib/realtimeRegistry';
import { isProfessionalDesignation } from '@/lib/professionalResolver';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useDesktopWindow } from '@/contexts/DesktopWindowContext';
import { openProfileWindowOrFallback } from '@/components/desktop-windows/profileWindowFallback';
import { useLeadCollaboration } from '@/hooks/useLeadCollaboration';
import { LeadCollaborationBanner } from '@/components/leads/LeadCollaborationBanner';
import { LeadCollaboratorsSection } from '@/components/leads/LeadCollaboratorsSection';
import {
  ProfessionalLeadLink,
  resolveLinkedProfessionalsForLead,
} from '@/lib/professionalLeadAssociations';
import { formatLeadAssigneeDisplay } from '@/lib/leadAssigneeGuard';
import {
  formatLeadFollowUpDateIst,
  isLeadFollowUpOverdueIst,
  isSnoozedFollowUp,
} from '@/lib/leadFollowUpDisplay';
import { getMissingProfessionalIds, shouldRefreshLeadProfessionalLinks } from '@/lib/leadProfessionalProfileState';
import { isManualLeadStatusSelectable, MANUAL_WON_BLOCKED_HINT } from '@/lib/leadStatusOptions';

type LeadProfessionalLinkRow = ProfessionalLeadLink & { id?: string };

interface LeadProfileTabProps {
  lead: Lead;
  onEdit: () => void;
  onViewActivityLog?: () => void;
  onMarkAsLost?: () => void;
}

const LEAD_STATUSES: Record<string, { label: string; className: string }> = {
  'new': { label: 'New', className: 'bg-blue-100 text-blue-700' },
  'in-progress': { label: 'In Progress', className: 'bg-yellow-100 text-yellow-700' },
  'quoted': { label: 'Quoted', className: 'bg-purple-100 text-purple-700' },
  'deal_ready': { label: 'Deal Ready', className: 'bg-teal-100 text-teal-700' },
  'won': { label: 'Won', className: 'bg-green-100 text-green-700' },
  'pending_lost': { label: 'Pending Approval', className: 'bg-violet-100 text-violet-700' },
  'lost': { label: 'Lost', className: 'bg-red-100 text-red-700' },
  'deleted': { label: 'Deleted', className: 'bg-gray-100 text-gray-500' },
};

const PRIORITY_LEVELS: Record<number, { label: string; color: string; bgColor: string }> = {
  1: { label: 'Very High', color: 'text-red-700', bgColor: 'bg-red-50' },
  2: { label: 'High', color: 'text-orange-700', bgColor: 'bg-orange-50' },
  3: { label: 'Medium', color: 'text-yellow-700', bgColor: 'bg-yellow-50' },
  4: { label: 'Low', color: 'text-blue-700', bgColor: 'bg-blue-50' },
  5: { label: 'Very Low', color: 'text-gray-700', bgColor: 'bg-gray-50' },
};

export function LeadProfileTab({ lead, onEdit, onViewActivityLog, onMarkAsLost }: LeadProfileTabProps) {
  const { openProfileWindow } = useDesktopWindow();
  const { getOptionLabel } = useControlPanelSettings();
  const { updateLead, refetch: refetchLeads } = useLeads();
  const { professionals } = useProfessionals();
  const { toast } = useToast();
  const { logActivity } = useLogActivity();
  const { profile, user } = useAuth();
  const { role, hasPermission } = usePermissions();
  const assignedOwner = String(lead.assigned_to ?? '').trim().toLocaleLowerCase();
  const assignedToDisplay = formatLeadAssigneeDisplay(lead.assigned_to);
  const canManageOwnerFields = role === 'admin' || role === 'super_admin' || Boolean(assignedOwner && [profile?.full_name, profile?.email].some((value) => String(value ?? '').trim().toLocaleLowerCase() === assignedOwner));
  const canManageLeadFields = canManageOwnerFields || (role === 'manager' && hasPermission('leads.manage_shared'));
  // REVIEW FIX: an APPROVED collaborator may enrich the lead through the
  // collaboration RPCs — append material interests and fill a BLANK site
  // Plus Code — even though every other owner-field edit stays locked
  // behind `canManageOwnerFields`.
  const { collaborators, appendMaterials, fillPlusCode, isMutating: isMutatingCollab } = useLeadCollaboration(lead.id);
  const isApprovedCollaborator = Boolean(
    !canManageOwnerFields && user?.id && collaborators.some((collaborator) => collaborator.user_id === user.id),
  );
  const [collabMaterialInput, setCollabMaterialInput] = useState('');
  const [collabPlusCodeInput, setCollabPlusCodeInput] = useState('');
  useEffect(() => { setCollabMaterialInput(''); setCollabPlusCodeInput(''); }, [lead.id]);

  const handleCollabAppendMaterial = async () => {
    const trimmed = collabMaterialInput.trim();
    if (!trimmed) return;
    try {
      await appendMaterials({ id: lead.id, materials: [trimmed] });
      await refetchLeads();
      setCollabMaterialInput('');
      toast({ title: 'Material interest added' });
    } catch (error) {
      toast({ title: 'Could not add material', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
    }
  };

  const handleCollabSavePlusCode = async () => {
    const trimmed = collabPlusCodeInput.trim();
    if (!trimmed) return;
    try {
      const result = await fillPlusCode({ id: lead.id, plusCode: trimmed });
      if (result.updated) {
        await refetchLeads();
        setCollabPlusCodeInput('');
        toast({ title: 'Site Plus Code saved' });
      } else {
        toast({ title: 'Plus Code not saved', description: 'A Site Plus Code is already saved for this lead.' });
      }
    } catch (error) {
      toast({ title: 'Could not save Plus Code', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
    }
  };
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [latestActivity, setLatestActivity] = useState<{
    activity_type: string;
    title: string;
    user_name: string;
    created_at: string;
  } | null>(null);
  const [professionalLinks, setProfessionalLinks] = useState<LeadProfessionalLinkRow[]>([]);
  const [professionalLinksLoading, setProfessionalLinksLoading] = useState(true);
  const [professionalLinksError, setProfessionalLinksError] = useState<string | null>(null);
  const [hydrationWarning, setHydrationWarning] = useState<string | null>(null);
  const [hydratedProfessionals, setHydratedProfessionals] = useState<Professional[]>([]);
  const realtimeChannelId = useId();
  const linksRequestIdRef = useRef(0);
  const loadedLeadIdRef = useRef<string | null>(null);
  const loadedLinkIdsRef = useRef<Set<string>>(new Set());
  const unresolvedIdsRef = useRef<Set<string>>(new Set());

  const refreshProfessionalLinks = useCallback(async (
    options: { silent?: boolean; resetUnresolved?: boolean } = {},
  ) => {
    const requestId = ++linksRequestIdRef.current;
    const requestedLeadId = lead.id;
    const silent = options.silent === true;

    if (options.resetUnresolved) {
      unresolvedIdsRef.current = new Set();
      setHydrationWarning(null);
    }
    if (!silent) {
      setProfessionalLinksLoading(true);
      setProfessionalLinksError(null);
    }

    try {
      const { data, error } = await supabase
        .from('lead_professionals')
        .select('id, lead_id, professional_id, is_primary_contact, contact_designation')
        .eq('lead_id', requestedLeadId);

      if (requestId !== linksRequestIdRef.current) return;
      if (error) {
        console.warn('[lead profile] failed to load professional links', error);
        if (!silent) setProfessionalLinks([]);
        setProfessionalLinksError(error.message || 'The linked professionals could not be loaded.');
      } else {
        const rows = (data || []) as LeadProfessionalLinkRow[];
        setProfessionalLinks(rows);
        loadedLinkIdsRef.current = new Set(
          rows.map((row) => row.id).filter((id): id is string => Boolean(id)),
        );
        setProfessionalLinksError(null);
        loadedLeadIdRef.current = requestedLeadId;
      }
    } catch (error) {
      if (requestId !== linksRequestIdRef.current) return;
      const message = error instanceof Error ? error.message : 'The linked professionals could not be loaded.';
      if (!silent) setProfessionalLinks([]);
      setProfessionalLinksError(message);
    } finally {
      if (requestId === linksRequestIdRef.current) {
        setProfessionalLinksLoading(false);
      }
    }
  }, [lead.id]);

  // Reset per-lead state independently from refreshes so same-lead updates stay silent.
  useEffect(() => {
    linksRequestIdRef.current += 1;
    loadedLeadIdRef.current = null;
    loadedLinkIdsRef.current = new Set();
    unresolvedIdsRef.current = new Set();
    setProfessionalLinks([]);
    setHydratedProfessionals([]);
    setProfessionalLinksError(null);
    setHydrationWarning(null);
    setProfessionalLinksLoading(true);
  }, [lead.id]);

  useEffect(() => {
    void refreshProfessionalLinks({ silent: loadedLeadIdRef.current === lead.id });
  }, [refreshProfessionalLinks, lead.id, lead.updated_at]);

  useEffect(() => {
    const channel = supabase
      .channel(`lead-professionals-${lead.id}-${realtimeChannelId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'lead_professionals', filter: `lead_id=eq.${lead.id}` },
        (payload) => {
          const row = payload.new as { lead_id?: string } | null;
          if (shouldRefreshLeadProfessionalLinks(lead.id, 'INSERT', row, null)) {
            void refreshProfessionalLinks({ silent: true, resetUnresolved: true });
          }
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'lead_professionals', filter: `lead_id=eq.${lead.id}` },
        (payload) => {
          const row = payload.new as { lead_id?: string } | null;
          const oldRow = payload.old as { id?: string; lead_id?: string } | null;
          if (shouldRefreshLeadProfessionalLinks(lead.id, 'UPDATE', row, oldRow)) {
            void refreshProfessionalLinks({ silent: true, resetUnresolved: true });
          }
        },
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'lead_professionals' },
        (payload) => {
          const oldRow = payload.old as { id?: string; lead_id?: string } | null;
          if (shouldRefreshLeadProfessionalLinks(
            lead.id, 'DELETE', null, oldRow, loadedLinkIdsRef.current,
          )) {
            void refreshProfessionalLinks({ silent: true, resetUnresolved: true });
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [lead.id, realtimeChannelId, refreshProfessionalLinks]);

  // The shared professionals context can briefly lag behind a successful
  // junction-table upsert. Fetch referenced ids once, remembering unresolved ids
  // until an explicit retry or realtime refresh resets the set.
  useEffect(() => {
    const availableIds = [...professionals, ...hydratedProfessionals].map((professional) => professional.id);
    const missingIds = getMissingProfessionalIds(professionalLinks, availableIds)
      .filter((id) => !unresolvedIdsRef.current.has(id));
    if (missingIds.length === 0) return;

    let cancelled = false;
    void supabase
      .from('professionals')
      .select('*')
      .in('id', missingIds)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          missingIds.forEach((id) => unresolvedIdsRef.current.add(id));
          setHydrationWarning(`A linked professional could not be loaded: ${error.message}`);
          return;
        }

        const rows = (data || []) as Professional[];
        const fetchedIds = new Set(rows.map((professional) => professional.id));
        const unresolvedIds = missingIds.filter((id) => !fetchedIds.has(id));
        unresolvedIds.forEach((id) => unresolvedIdsRef.current.add(id));
        if (unresolvedIdsRef.current.size > 0) {
          setHydrationWarning('One or more linked professional records are no longer available. Retry to refresh.');
        } else {
          setHydrationWarning(null);
        }

        // Keep this guard: an empty/inaccessible result must not retrigger forever.
        if (rows.length > 0) {
          setHydratedProfessionals((previous) => {
            const byId = new Map(previous.map((professional) => [professional.id, professional]));
            rows.forEach((professional) => byId.set(professional.id, professional));
            return Array.from(byId.values());
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [lead.id, professionalLinks, professionals, hydratedProfessionals]);

  const professionalDirectory = useMemo(() => {
    const byId = new Map<string, Professional>();
    [...hydratedProfessionals, ...professionals].forEach((professional) => byId.set(professional.id, professional));
    return Array.from(byId.values());
  }, [professionals, hydratedProfessionals]);

  const linkedProfessionals = resolveLinkedProfessionalsForLead(
    lead,
    professionalLinks,
    professionalDirectory,
    (professionalType) => getOptionLabel('professionals', 'professional_type', professionalType),
  );
  const professionalLinksWarning = professionalLinksError || hydrationWarning;

  useEffect(() => {
    setLatestActivity(null);
    if (!lead?.id) return;

    const load = () => {
      supabase
        .from('activity_log')
        .select('activity_type, title, user_name, created_at')
        .eq('lead_id', lead.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data }) => {
          setLatestActivity((data as any) || null);
        });
    };
    load();

    const unsubscribe = realtimeRegistry.subscribe(
      `lead_activity_${lead.id}`,
      {
        event: '*',
        schema: 'public',
        table: 'activity_log',
        filter: `lead_id=eq.${lead.id}`,
      },
      () => load()
    );

    return () => {
      unsubscribe();
    };
  }, [lead.id]);

  const fetchLatestActivity = async () => {
    if (!lead?.id) return;
    const { data } = await supabase
      .from('activity_log')
      .select('activity_type, title, user_name, created_at')
      .eq('lead_id', lead.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (data) {
      setLatestActivity(data as any);
    } else {
      setLatestActivity(null);
    }
  };

  const statusConfig = LEAD_STATUSES[lead.status] || { label: lead.status, className: 'bg-gray-100 text-gray-700' };
  const priorityConfig = PRIORITY_LEVELS[lead.priority] || { label: 'Medium', color: 'text-yellow-700', bgColor: 'bg-yellow-50' };

  const handleStatusChange = async (newStatus: string) => {
    if (!canManageLeadFields) return;
    if (newStatus === 'lost' || newStatus === 'pending_lost') {
      onMarkAsLost?.();
      return;
    }
    setUpdatingStatus(true);
    try {
      const oldStatus = lead.status;
      await updateLead(lead.id, { status: newStatus });
      if (oldStatus !== newStatus) {
        await logActivity({
          lead_id: lead.id,
          activity_type: 'status_change',
          activity_category: 'status_change',
          title: 'Status Updated',
          description: `Lead status changed from ${LEAD_STATUSES[oldStatus]?.label || oldStatus} to ${LEAD_STATUSES[newStatus]?.label || newStatus}`,
          metadata: {
            old_value: oldStatus,
            new_value: newStatus,
            field_name: 'status',
          },
        });
        await fetchLatestActivity();
      }
      toast({
        title: "Status Updated",
        description: `Lead status changed to ${LEAD_STATUSES[newStatus]?.label || newStatus}`,
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to update status",
        variant: "destructive",
      });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const formatDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return '-';
    try {
      return format(new Date(dateStr), 'dd MMM yyyy');
    } catch {
      return dateStr;
    }
  };

  const getRelativeTime = (dateStr: string | null | undefined) => {
    if (!dateStr) return '';
    try {
      return formatDistanceToNow(new Date(dateStr), { addSuffix: true });
    } catch {
      return '';
    }
  };

  const locationSourceBadge = lead.location_source ? (
    <Badge variant="outline" className="ml-2 text-[10px] font-normal">
      {({
        live_gps_button: 'Live GPS',
        live_gps_photo_pick: 'Photo GPS',
        manual_plus_code: 'Manual Plus Code',
        manual_address: 'Manual Address',
        professional_address_prefill: 'Pro Prefill',
        unknown_legacy: 'Legacy Location',
      } as Record<string, string>)[lead.location_source] ?? 'Location Source'}
    </Badge>
  ) : null;

  return (
    <div className="space-y-6">
      <LeadCollaborationBanner leadId={lead.id} assignedTo={lead.assigned_to} />
      {/* Header with Edit Button */}
      <div className="flex justify-between items-start">
        <div className="flex items-center gap-4">
          <Avatar className="h-16 w-16 border-2 border-primary/20">
            <AvatarFallback className="text-lg bg-primary/10 text-primary font-semibold">
              {lead.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div>
            <h2 className="text-2xl font-bold">{lead.name}</h2>
            <p className="text-muted-foreground capitalize">{lead.designation}</p>
          </div>
        </div>
        {canManageLeadFields && <Button variant="outline" onClick={onEdit}>
          <Edit className="h-4 w-4 mr-2" />
          Edit Lead
        </Button>}
      </div>

      {/* Status & Priority Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="border-0 shadow-sm bg-muted/30">
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wider mb-2">Status</div>
            <Select
              value={lead.status}
              onValueChange={handleStatusChange}
              disabled={updatingStatus || !canManageLeadFields}
            >
              <SelectTrigger className="w-full h-auto p-0 border-0 bg-transparent">
                <SelectValue>
                  <Badge variant="secondary" className={`${statusConfig.className} px-3 py-1`}>
                    {updatingStatus && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                    {statusConfig.label}
                  </Badge>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Object.entries(LEAD_STATUSES)
                  .filter(([value]) => !['lost', 'pending_lost', 'deleted'].includes(value))
                  .filter(([value]) => isManualLeadStatusSelectable(value, lead.status))
                  .map(([value, config]) => (
                    <SelectItem key={value} value={value}>
                      <Badge variant="secondary" className={config.className}>
                        {config.label}
                      </Badge>
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {lead.status !== 'won' && (
              <p className="mt-2 text-xs text-muted-foreground">{MANUAL_WON_BLOCKED_HINT}</p>
            )}
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-muted/30">
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wider mb-2">Priority</div>
            <Badge variant="secondary" className={`${priorityConfig.bgColor} ${priorityConfig.color} px-3 py-1`}>
              <Star className="h-3 w-3 mr-1" />
              {priorityConfig.label}
            </Badge>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-muted/30">
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wider mb-2">Source</div>
            <div className="font-medium">{getOptionLabel('leads', 'source', lead.source)}</div>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-muted/30">
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wider mb-2">Assigned To</div>
            <div className="flex items-center gap-2">
              <Avatar className="h-6 w-6">
                <AvatarFallback className="text-xs text-muted-foreground">
                  {assignedToDisplay.initials}
                </AvatarFallback>
              </Avatar>
              <span className={`font-medium text-sm${assignedToDisplay.isAssigned ? '' : ' text-muted-foreground'}`}>
                {assignedToDisplay.label}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Contact Information Card */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-2">
              <User className="h-4 w-4" />
              Contact Information
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-full bg-blue-50 flex items-center justify-center">
                <Phone className="h-4 w-4 text-blue-600" />
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Phone</div>
                <PhoneLink
                  phone={lead.phone}
                  className="font-medium"
                  log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                />
                {lead.alternate_phone && (
                  <span className="text-muted-foreground text-sm ml-2">
                    / <PhoneLink
                      phone={lead.alternate_phone}
                      className="text-sm"
                      log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                    />
                  </span>
                )}
              </div>
            </div>

            {lead.email && (
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-green-50 flex items-center justify-center">
                  <Mail className="h-4 w-4 text-green-600" />
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Email</div>
                  <a href={`mailto:${lead.email}`} className="text-primary hover:underline font-medium">
                    {lead.email}
                  </a>
                </div>
              </div>
            )}

            {lead.firm_name && (
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-purple-50 flex items-center justify-center">
                  <Building2 className="h-4 w-4 text-purple-600" />
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Company / Firm</div>
                  <div className="font-medium">{lead.firm_name}</div>
                </div>
              </div>
            )}

            {(lead.site_location || lead.address) && (
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-orange-50 flex items-center justify-center">
                  <MapPin className="h-4 w-4 text-orange-600" />
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">
                    Address / Site Location
                    {locationSourceBadge}
                  </div>
                  <div className="font-medium">{lead.site_location || lead.address}</div>
                </div>
              </div>
            )}

            {lead.site_plus_code && (
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-muted flex items-center justify-center">
                  <MapPin className="h-4 w-4 text-muted-foreground" />
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">
                    Plus Code
                    {!(lead.site_location || lead.address) && locationSourceBadge}
                  </div>
                  <div className="font-medium">
                    <PlusCodeLink
                      plusCode={lead.site_plus_code}
                      className="font-medium"
                      log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* REVIEW FIX: a blank site Plus Code can be filled by an approved
                collaborator through the collaboration RPC (blank-only — a
                concurrent value is never overwritten). */}
            {!lead.site_plus_code?.trim() && isApprovedCollaborator && (
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-muted flex items-center justify-center">
                  <MapPin className="h-4 w-4 text-muted-foreground" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted-foreground">Site Plus Code</div>
                  <div className="mt-1 flex gap-2">
                    <input
                      type="text"
                      value={collabPlusCodeInput}
                      onChange={(event) => setCollabPlusCodeInput(event.target.value)}
                      placeholder="e.g. 7J4V5+2X Jaipur"
                      aria-label="Add Site Plus Code"
                      className="h-8 min-w-0 flex-1 rounded-md border px-2 text-sm"
                    />
                    <Button type="button" size="sm" variant="outline" disabled={!collabPlusCodeInput.trim() || isMutatingCollab} onClick={() => void handleCollabSavePlusCode()}>
                      Save
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Project Details Card */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-2">
              <Target className="h-4 w-4" />
              Project Details
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
              <div className="space-y-3">
                {lead.construction_stage && (
                  <div className="flex items-center gap-3">
                    <div className="h-9 w-9 rounded-full bg-amber-50 flex items-center justify-center">
                      <Building2 className="h-4 w-4 text-amber-600" />
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Construction Stage</div>
                      <div className="font-medium capitalize">{lead.construction_stage.replace(/_/g, ' ')}</div>
                    </div>
                  </div>
                )}

                {lead.estimated_quantity && (
                  <div className="flex items-center gap-3">
                    <div className="h-9 w-9 rounded-full bg-cyan-50 flex items-center justify-center">
                      <Package className="h-4 w-4 text-cyan-600" />
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Estimated Quantity</div>
                      <div className="font-medium">{lead.estimated_quantity.toLocaleString()} sq.ft.</div>
                    </div>
                  </div>
                )}

                {lead.material_interests && (lead.material_interests as string[]).length > 0 && (
                  <div>
                    <div className="text-xs text-muted-foreground mb-2">Material Interests</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(lead.material_interests as string[]).map((material, idx) => (
                        <Badge key={idx} variant="outline" className="capitalize text-xs">
                          {material.replace(/_/g, ' ')}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* REVIEW FIX: an approved collaborator can append material
                    interests without owning the lead. */}
                {isApprovedCollaborator && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={collabMaterialInput}
                      onChange={(event) => setCollabMaterialInput(event.target.value)}
                      placeholder="Add material interest"
                      aria-label="Add material interest"
                      className="h-8 min-w-0 flex-1 rounded-md border px-2 text-sm"
                    />
                    <Button type="button" size="sm" variant="outline" disabled={!collabMaterialInput.trim() || isMutatingCollab} onClick={() => void handleCollabAppendMaterial()}>
                      Add
                    </Button>
                  </div>
                )}
              </div>

              <div className="space-y-2 md:border-l md:pl-4">
                <div className="text-xs text-muted-foreground uppercase tracking-wider">Linked Professionals</div>
                {professionalLinksLoading ? (
                  <div className="text-sm text-muted-foreground">Loading professionals…</div>
                ) : linkedProfessionals.length === 0 ? (
                  professionalLinksWarning ? (
                    <div className="space-y-2 text-sm" role="alert">
                      <p className="text-destructive">Unable to load linked professionals: {professionalLinksWarning}</p>
                      <Button type="button" size="sm" variant="outline" onClick={() => void refreshProfessionalLinks({ resetUnresolved: true })}>
                        Retry
                      </Button>
                    </div>
                  ) : (
                    <div className="text-sm text-muted-foreground">No professionals linked</div>
                  )
                ) : (
                  <>
                    <div className="space-y-2.5 divide-y">
                      {linkedProfessionals.map((professional) => (
                        <div key={professional.id} className="space-y-1 pb-2.5 last:pb-0 text-sm">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                openProfileWindowOrFallback(
                                  openProfileWindow,
                                  {
                                    entityType: 'professional',
                                    entityId: professional.id,
                                    title: professional.name || undefined,
                                  },
                                  `/professionals?view=${professional.id}`,
                                )
                              }
                              className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-primary hover:underline"
                            >
                              <span className="truncate">{professional.name}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </button>
                            {professional.phone ? (
                              <a href={`tel:${professional.phone}`} className="shrink-0 font-medium text-primary hover:underline">
                                {professional.phone}
                              </a>
                            ) : (
                              <span className="shrink-0 text-muted-foreground">—</span>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {professional.designationDisplay || 'Professional'}
                          </div>
                        </div>
                      ))}
                    </div>
                    {professionalLinksWarning && (
                      <div className="mt-2 space-y-2 text-sm" role="alert">
                        <p className="text-destructive">Some linked professionals could not be fully loaded: {professionalLinksWarning}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => void refreshProfessionalLinks({ resetUnresolved: true })}>
                          Retry
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            <LeadCollaboratorsSection leadId={lead.id} assignedTo={lead.assigned_to} />

            {/* Follow-up Dates */}
            <Separator />

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Clock className="h-3 w-3" />
                  Last Follow-up
                </div>
                <div className="font-medium text-sm flex flex-wrap items-center gap-2">
                  <span>{formatLeadFollowUpDateIst(lead.last_follow_up)}</span>
                  {Boolean(lead.last_follow_up) && isSnoozedFollowUp(lead.last_follow_up_type) && (
                    <Badge variant="secondary" className="text-xs font-medium">Snoozed</Badge>
                  )}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Calendar className="h-3 w-3" />
                  Next Follow-up
                </div>
                {(() => {
                  if (!lead.next_follow_up) return <div className="font-medium text-sm">-</div>;
                  const isOverdue = isLeadFollowUpOverdueIst(lead.next_follow_up);
                  return (
                    <div className={`font-medium text-sm ${isOverdue ? 'text-red-600 font-semibold' : ''}`}>
                      {formatLeadFollowUpDateIst(lead.next_follow_up)}
                      {isOverdue && <span className="ml-1 text-xs">(Overdue)</span>}
                    </div>
                  );
                })()}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Additional Contacts */}
      {Array.isArray(lead.additional_contacts) && (lead.additional_contacts as any[]).length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-2">
              <User className="h-4 w-4" />
              Additional Contacts ({(lead.additional_contacts as any[]).length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {(lead.additional_contacts as any[]).map((c, idx) => {
              const isProfContact = c.professional_id || isProfessionalDesignation(c.designation);
              return (
                <div key={idx} className="p-3 border rounded-lg space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="font-medium flex items-center gap-2">
                      <span>{c.name || "—"}</span>
                      {isProfContact && (
                        <Badge variant="secondary" className="bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 text-xs">
                          Linked Professional
                        </Badge>
                      )}
                    </div>
                    {c.designation && (
                      <Badge variant="outline" className="capitalize text-xs">
                        {String(c.designation).replace(/_/g, " ")}
                      </Badge>
                    )}
                  </div>
                  {(c.firmName || c.firm_name) && (
                    <div className="text-xs text-muted-foreground flex items-center gap-1">
                      <Building2 className="h-3 w-3" /> {c.firmName || c.firm_name}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-4 text-sm">
                    {c.phone && (
                      <div className="flex items-center gap-1">
                        <Phone className="h-3 w-3 text-muted-foreground" />
                        <PhoneLink
                          phone={c.phone}
                          log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                        />
                        {c.alternatePhone && (
                          <span className="text-muted-foreground">
                            {' / '}
                            <PhoneLink
                              phone={c.alternatePhone}
                              log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                            />
                          </span>
                        )}
                      </div>
                    )}
                    {c.email && (
                      <a href={`mailto:${c.email}`} className="text-primary hover:underline flex items-center gap-1">
                        <Mail className="h-3 w-3" /> {c.email}
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Notes Section */}
      {lead.notes && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider">
              Notes
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm whitespace-pre-wrap">{lead.notes}</p>
          </CardContent>
        </Card>
      )}

      <Separator />

      {/* Latest Activity Section */}
      <Card className="border-0 bg-muted/20">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider">
            Latest Activity
          </CardTitle>
        </CardHeader>
        <CardContent>
          {(() => {
            const displayActivity = latestActivity ?? {
              activity_type: 'created',
              title: 'Lead created',
              user_name: lead.assigned_to,
              created_at: lead.created_at,
            };

            return (
              <div className="flex items-start gap-3">
                <Avatar className="h-10 w-10">
                  <AvatarFallback className="text-xs bg-primary/10 text-primary">
                    {displayActivity.user_name?.split(' ')
                      .map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <div>
                    <span className="font-medium">
                      {displayActivity.user_name}
                    </span>
                    <span className="text-muted-foreground">
                      {' '} - {displayActivity.title}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {formatDate(displayActivity.created_at)}{' '}
                    ({getRelativeTime(displayActivity.created_at)})
                  </div>
                </div>
              </div>
            );
          })()}

          {onViewActivityLog && (
            <Button
              variant="link"
              className="px-0 text-sm mt-4"
              onClick={onViewActivityLog}
            >
              View Full Activity Log →
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
