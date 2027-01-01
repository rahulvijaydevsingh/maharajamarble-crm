/**
 * Mobile workspace — daily work screens.
 *
 * Ports the AI Studio prototype's `TodayPage`, `WorkPage`, `TaskDetailSheet` and
 * `CallOutcomeSheet` onto the live Supabase-backed CRM.
 *
 * Live data only:
 *  - tasks come from `useTasks()` and are mapped with `toMobileTask`,
 *  - active queues use the shared Desktop countable-task predicate; completed
 *    and suspended records are retained separately for history/profile views,
 *  - task types and configured completion outcomes come from the live Control Panel;
 *    completion outcomes fall back to the shared six-option constant while the
 *    configured field has no active values, and `KIT*` task types are excluded,
 *  - task reschedules use `useTasks().updateTask()`; the Postgres task trigger
 *    owns the task-scoped reminder lifecycle and updates only auto-synced rows.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Briefcase,
  Calendar,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  PhoneCall,
  Repeat,
  RotateCcw,
  User,
  X,
  XCircle,
  Share2,
} from 'lucide-react';

import { supabase } from '@/integrations/supabase/client';

import { useAuth } from '@/contexts/AuthContext';
import { useLogActivity } from '@/hooks/useActivityLog';
import { useMobileControlPanel } from '@/mobile/lib/controlPanelContext';
import { useWeakSignalOutbox } from '@/mobile/outbox/WeakSignalOutboxContext';
import { useToast } from '@/hooks/use-toast';
import { logToStaffActivity } from '@/lib/staffActivityLogger';
import { useCustomers } from '@/hooks/useCustomers';
import { useLeads } from '@/hooks/useLeads';
import { usePermissions } from '@/hooks/usePermissions';
import { useProfessionals } from '@/hooks/useProfessionals';
import type { Reminder } from '@/hooks/useReminders';
import {
  computeSnoozeUntil,
  getEffectiveReminderTriggerMs,
} from '@/lib/reminderBellState';
import { resolveReminderTarget } from '@/mobile/lib/mobileNotifications';
import { useSystemSettings } from '@/hooks/useSystemSettings';
import { useTasks } from '@/hooks/useTasks';
import { useWhatsAppSettings } from '@/hooks/useWhatsAppSettings';
import { useWhatsAppSession } from '@/hooks/useWhatsAppSession';
import { SendWhatsAppDialog } from '@/components/whatsapp/SendWhatsAppDialog';
import { MobilePhoneLink } from '@/mobile/components/MobilePhoneLink';
import { ShareCrmDialog } from '@/components/shared/ShareCrmDialog';
import { canActorGrantShareAccess } from '@/lib/crmShare';
import { SnoozeMenu } from '@/components/tasks/form/SnoozeMenu';
import { isTerminalTaskStatus } from '@/lib/taskTerminal';
import {
  buildNativeWhatsAppUrl,
  resolveMobileWhatsAppMode,
  resolveTaskDirectionsUrl,
  resolveTaskEntityReference,
} from '@/mobile/lib/taskQuickActions';
import { useActiveStaffOptions } from '@/hooks/useActiveStaff';

import { normalizePhone10 } from '@/lib/phone';
import { isEntityTypeMatch } from '@/lib/entityType';
import { isLeadEligibleForDealReady } from '@/lib/leadStatusOptions';
import {
  isProfessionalDesignation,
  resolveProfessionalForProfessionalLead,
  type ProfessionalLeadCandidate,
} from '@/lib/professionalResolver';
import {
  buildTaskSheetContacts,
  type TaskSheetAdditionalContactInput,
} from '@/mobile/lib/taskSheetContacts';
import { getRescheduleReasonSuggestions, OUTCOME_OPTIONS } from '@/constants/taskConstants';
import type { ActivityType } from '@/constants/activityLogConstants';

import { EntityBadge, StatusBadge } from '@/mobile/shell/MobileShell';
import {
  buildMapsUrl,
  buildTelUrl,
  buildWhatsAppUrl,
  combineDateAndTime,
  formatDateTimeInputDisplay,
  formatPhoneDisplay,
  formatShortDateTime,
  toLocalDateInputValue,
  toLocalTimeInputValue,
} from '@/mobile/lib/format';
import {
  toMobileCustomer,
  toMobileLead,
  toMobileProfessional,
  toMobileTask,
} from '@/mobile/lib/mappers';
import { isSafeStaffName, resolveSafeStaffName } from '@/mobile/lib/staffAttribution';
import {
  formatAttendanceHours,
  formatAttendanceTime,
  type AttendanceUiState,
} from '@/mobile/lib/clockMode';
import {
  canUseTaskScopeToggle,
  filterTasksByScope,
  getTaskUrgency,
  isTaskActiveAndNotOrphan,
  isTaskVisibleInHistory,
  isLostLeadRevisitTask,
  isTaskCancelledForBin,
  sortTasksByUrgency,
  taskTypeLabel,
  type TaskScope,
} from '@/mobile/lib/tasks';
import {
  buildMobileTaskLifecycleInput,
  buildFollowUpTaskPayload,
  cancelTaskWithCleanup,
  completeTaskWithRecurrence,
  createFollowUpTaskOnce,
  getDefaultFollowUpTaskTitle,
  getLeadCompletionLifecycleOptions,
  hasValidTaskReschedule,
  isLeadOnlyOpenNonRecurringTask,
  type TaskActionDeps,
} from '@/mobile/lib/taskActions';
import { logTaskActivity } from '@/mobile/lib/taskActivity';
import { createTaskMutationId } from '@/lib/taskLifecycleService';
import {
  findCallerOpenTasksForEntity,
  findExistingOpenTasksForEntity,
  resolveInitialCallOutcomeTaskId,
  formatFollowUpDueDateShort,
  isInvalidFollowUpValidation,
  toIstDateInputValue,
  toIstTimeInputValue,
  validateFutureFollowUpDateTime,
} from '@/lib/followUpGuards';

import type { Customer as LiveCustomer } from '@/hooks/useCustomers';
import type { Lead as LiveLead } from '@/hooks/useLeads';
import type { Professional as LiveProfessional } from '@/hooks/useProfessionals';
import type { TaskInsert } from '@/hooks/useTasks';
import type { Json } from '@/integrations/supabase/types';
import type {
  CallOutcomeAction,
  CallOutcomeValue,
  CrmTask,
  EntityKind,
  MobileRoute,
  PendingTaskCompletionHandoff,
  MobileCallTarget,
  WorkFilter,
} from '@/mobile/types/crmTypes';

/* -------------------------------------------------------------------------- */
/* Shared types                                                               */
/* -------------------------------------------------------------------------- */

/** Everything a task card needs to know about the person it belongs to. */
interface TaskEntityInfo {
  entityType: EntityKind;
  entityId: string;
  name: string;
  /** Raw phone exactly as stored. */
  phone: string;
  /** Normalised 10-digit mobile, or `null` when the number is not usable. */
  phone10: string | null;
  location: string | null;
  plusCode: string | null;
  /** The specific role shown on the entity badge ("Architect", "Homeowner"…). */
  role: string;
  whatsappOptOut: boolean;
  whatsappOptOutKnown: boolean;
}

type OptionLabelFn = (moduleName: string, fieldName: string, value: string) => string;

function getWhatsAppOptOutState(value: unknown): {
  whatsappOptOut: boolean;
  whatsappOptOutKnown: boolean;
} {
  if (!value || typeof value !== 'object') {
    return { whatsappOptOut: false, whatsappOptOutKnown: false };
  }
  const flag = (value as { whatsapp_opt_out?: unknown }).whatsapp_opt_out;
  return {
    whatsappOptOut: flag === true,
    whatsappOptOutKnown: typeof flag === 'boolean',
  };
}

const TASK_STATUS_COMPLETED = 'Completed';
const TASK_STATUS_CANCELLED = 'Cancelled';
const TASK_STATUS_PENDING = 'Pending';

const GRID_COLS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4'];

/**
 * How many rows a long list renders before the user asks for more.
 *
 * The mobile lists can run into the hundreds of rows — rendering all of them
 * at once is slow on a phone, so the list is windowed and the user reveals
 * the next chunk with "Show more".
 */
const LIST_WINDOW_CHUNK = 40;

/** A task that still needs work — neither completed nor cancelled. */
function isOpenTask(task: CrmTask): boolean {
  return task.status !== TASK_STATUS_COMPLETED && task.status !== TASK_STATUS_CANCELLED;
}

/** Local wall-clock ISO for a `YYYY-MM-DD` + `HH:MM` pair. */
function localIsoFromInputs(dateStr: string, timeStr: string): string {
  const parsed = new Date(`${dateStr}T${timeStr}:00`);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

/* -------------------------------------------------------------------------- */
/* Control Panel view (one hook instance per screen)                         */
/* -------------------------------------------------------------------------- */

interface ControlPanelView {
  /** Task types — Control Panel values, `KIT*` entries removed. */
  taskTypes: { value: string; label: string; isDefault: boolean }[];
  /** Call outcomes — the shared code-defined six-outcome vocabulary. */
  outcomes: { value: string; label: string }[];
  /** `value → label` map for the task types. */
  typeLabelMap: Record<string, string>;
  getOptionLabel: OptionLabelFn;
}

/**
 * Single entry point to the live Control Panel.
 *
 * `useMobileControlPanel()` keeps its own state, so it is called exactly once
 * per screen and everything the screen needs is derived from that one call.
 */
function useControlPanelView(): ControlPanelView {
  const { getFieldOptions, getOptionLabel } = useMobileControlPanel();

  const taskTypes = useMemo(() => {
    const controlPanel = getFieldOptions('tasks', 'type').filter(
      (option) => !option.value.startsWith('KIT'),
    );
    return controlPanel.map((option) => ({
      value: option.value,
      label: getOptionLabel('tasks', 'type', option.value) || option.label,
      isDefault: option.isDefault,
    }));
  }, [getFieldOptions, getOptionLabel]);

  const outcomes = useMemo(
    () => OUTCOME_OPTIONS.map((value) => ({ value, label: value })),
    [],
  );

  const typeLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    taskTypes.forEach((option) => {
      map[option.value] = option.label;
    });
    return map;
  }, [taskTypes]);

  return { taskTypes, outcomes, typeLabelMap, getOptionLabel };
}

/* -------------------------------------------------------------------------- */
/* Entity resolution                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Resolves the professional profile that a lead represents.
 *
 * The canonical resolver from `@/lib/professionalResolver` is used — it matches
 * on an exact normalised phone, requires a canonical professional designation
 * and only resolves when exactly one candidate matches. There is no
 * `.limit(50)` table scan and no per-row lookup.
 */
function resolveLeadProfessional(
  designation: string | null | undefined,
  phone: string | null | undefined,
  candidates: ProfessionalLeadCandidate[],
  professionals: Map<string, LiveProfessional>,
): LiveProfessional | null {
  if (!isProfessionalDesignation(designation)) return null;

  const professionalId = resolveProfessionalForProfessionalLead(designation, phone, candidates);
  if (!professionalId) return null;

  return professionals.get(professionalId) ?? null;
}

/**
 * Normalized name used to compare two people for a possible merge.
 */
function normalizedContactName(value: string | null | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

/**
 * True when both values resolve to the same normalized 10-digit phone.
 */
function isSamePhone(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const leftKey = normalizePhone10(left ?? '');
  const rightKey = normalizePhone10(right ?? '');
  if (!leftKey || !rightKey) return false;
  return leftKey === rightKey;
}

/**
 * The role shown on an entity badge. A lead that is not a professional is a
 * homeowner; a professional is labelled with their professional type.
 */
function roleForLead(
  designation: string | null | undefined,
  professional: LiveProfessional | null,
  getOptionLabel: OptionLabelFn,
): string {
  if (professional?.professional_type) {
    const label = getOptionLabel(
      'professionals',
      'professional_type',
      professional.professional_type,
    );
    return label || professional.professional_type;
  }

  const normalized = (designation ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return 'Homeowner';
  if (normalized === 'owner' || normalized === 'family_member' || normalized === 'other') {
    return 'Homeowner';
  }

  const label = getOptionLabel('leads', 'designation', designation ?? '');
  return label || (designation as string);
}

/**
 * Builds the task → person resolver. Live rows win over the joined task
 * snapshot so the site address, the designation and the phone are current.
 */
function resolveTaskEntity(
  task: CrmTask,
  leads: Map<string, LiveLead>,
  customers: Map<string, LiveCustomer>,
  professionals: Map<string, LiveProfessional>,
  professionalCandidates: ProfessionalLeadCandidate[],
  getOptionLabel: OptionLabelFn,
): TaskEntityInfo {
  const reference = resolveTaskEntityReference(task);
  if (!reference) {
    return {
      entityType: 'lead',
      entityId: '',
      name: 'Unassigned Task',
      phone: '',
      phone10: null,
      location: null,
      plusCode: null,
      role: 'Follow-up',
      whatsappOptOut: false,
      whatsappOptOutKnown: false,
    };
  }

  if (reference.entityType === 'customer') {
    const customer = customers.get(reference.entityId) ?? null;
    const phone = customer?.phone ?? task.customer?.phone ?? '';
    return {
      entityType: 'customer',
      entityId: reference.entityId,
      name: customer?.name || task.customer?.full_name || 'Customer',
      phone,
      phone10: normalizePhone10(phone),
      location: customer?.address ?? task.customer?.address ?? null,
      plusCode: customer?.site_plus_code ?? null,
      role: customer?.profession?.trim() || customer?.customer_type?.trim() || 'Customer',
      ...getWhatsAppOptOutState(customer),
    };
  }

  if (reference.entityType === 'lead') {
    const liveLead = leads.get(reference.entityId) ?? null;
    const designation = liveLead?.designation ?? task.lead?.designation ?? '';
    const phone = liveLead?.phone ?? task.lead?.phone ?? '';
    const professional = resolveLeadProfessional(
      designation,
      phone,
      professionalCandidates,
      professionals,
    );
    const linkedLeadSnapshot = task.lead as
      | (NonNullable<CrmTask['lead']> & { site_plus_code?: string | null })
      | null
      | undefined;
    return {
      entityType: 'lead',
      entityId: reference.entityId,
      name: liveLead?.name || task.lead?.full_name || 'Lead',
      phone,
      phone10: normalizePhone10(phone),
      location: liveLead?.site_location ?? linkedLeadSnapshot?.site_location ?? null,
      plusCode: liveLead?.site_plus_code ?? linkedLeadSnapshot?.site_plus_code ?? null,
      role: roleForLead(designation, professional, getOptionLabel),
      ...getWhatsAppOptOutState(liveLead ?? task.lead),
    };
  }

  const professional = professionals.get(reference.entityId) ?? null;
  const phone = professional?.phone ?? task.professional?.phone ?? '';
  const type = professional?.professional_type ?? task.professional?.professional_type ?? '';
  return {
    entityType: 'professional',
    entityId: reference.entityId,
    name: professional?.name || task.professional?.full_name || 'Professional',
    phone,
    phone10: normalizePhone10(phone),
    location: professional?.address ?? task.professional?.office_location ?? null,
    plusCode: professional?.site_plus_code ?? null,
    role: type
      ? getOptionLabel('professionals', 'professional_type', type) || type
      : 'Professional',
    ...getWhatsAppOptOutState(professional),
  };
}

/** Hook wrapper so every screen shares one resolver instance. */
function useTaskEntityResolver(getOptionLabel: OptionLabelFn): (task: CrmTask) => TaskEntityInfo {
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();

  // The lists are turned into Maps once: the resolver runs for every task in
  // the list, so an array `.find()` per task made the screen O(tasks × rows).
  const leadById = useMemo(() => {
    const map = new Map<string, LiveLead>();
    leads.forEach((lead) => map.set(lead.id, lead));
    return map;
  }, [leads]);

  const customerById = useMemo(() => {
    const map = new Map<string, LiveCustomer>();
    customers.forEach((customer) => map.set(customer.id, customer));
    return map;
  }, [customers]);

  const professionalById = useMemo(() => {
    const map = new Map<string, LiveProfessional>();
    professionals.forEach((professional) => map.set(professional.id, professional));
    return map;
  }, [professionals]);

  // The candidate list is built once — it used to be rebuilt for every task.
  const professionalCandidates = useMemo<ProfessionalLeadCandidate[]>(
    () =>
      professionals.map((professional) => ({
        id: professional.id,
        phone: professional.phone,
        alternate_phone: professional.alternate_phone,
        status: professional.status,
      })),
    [professionals],
  );

  return useMemo(
    () => (task: CrmTask) =>
      resolveTaskEntity(
        task,
        leadById,
        customerById,
        professionalById,
        professionalCandidates,
        getOptionLabel,
      ),
    [leadById, customerById, professionalById, professionalCandidates, getOptionLabel],
  );
}

/* -------------------------------------------------------------------------- */
/* Recent activity feed                                                        */
/* -------------------------------------------------------------------------- */

interface RecentActivityRow {
  id: string;
  title: string;
  user_name: string | null;
  activity_timestamp: string;
  lead_id: string | null;
  customer_id: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
}

/**
 * A short, live "recent activity" feed. The read is bounded to a handful of
 * rows and never throws — an empty feed simply renders an empty state.
 */
function useRecentActivity(limit: number): RecentActivityRow[] {
  const [rows, setRows] = useState<RecentActivityRow[]>([]);
  const { user, loading: authLoading } = useAuth();

  useEffect(() => {
    if (authLoading || !user) return undefined;

    let cancelled = false;

    const load = async () => {
      try {
        // supabase-js does not throw on a database error — the `{ error }` has
        // to be inspected explicitly.
        const { data, error } = await supabase
          .from('activity_log')
          .select(
            'id,title,user_name,activity_timestamp,lead_id,customer_id,related_entity_type,related_entity_id',
          )
          .order('activity_timestamp', { ascending: false })
          .limit(limit);
        if (cancelled) return;
        if (error) {
          console.warn('[mobile activity] The recent activity feed failed.', error);
          setRows([]);
          return;
        }
        if (Array.isArray(data)) {
          setRows(data as RecentActivityRow[]);
        }
      } catch {
        /* the activity feed is a nice-to-have — never block the screen */
      }
    };

    void load();

    // The feed is refreshed whenever the app comes back to the foreground.
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void load();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [authLoading, user, limit]);

  return rows;
}

/* -------------------------------------------------------------------------- */
/* Shared card action row                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The action row under every task card. Tiles are never truncated and every
 * tile is at least 48px tall.
 */
const CardActionRow: React.FC<{
  phone: string;
  phone10: string | null;
  location?: string | null;
  plusCode?: string | null;
  fourthLabel: 'Done' | 'Log';
  onCall: () => void;
  onFourthAction: () => void;
  /** Hidden for a role that may not write — a dead button is worse than none. */
  showFourthAction?: boolean;
}> = ({
  phone,
  phone10,
  location,
  plusCode,
  fourthLabel,
  onCall,
  onFourthAction,
  showFourthAction = true,
}) => {
  const hasPhone = Boolean(phone10);
  const hasLocation = Boolean(location && location.trim().length > 0);

  const tileCount =
    (hasPhone ? 2 : 0) + (hasLocation ? 1 : 0) + (showFourthAction ? 1 : 0);
  const gridClass = GRID_COLS[tileCount] ?? 'grid-cols-2';

  return (
    <div className={`grid gap-1.5 pt-2.5 border-t border-[#F1F5F9] ${gridClass}`}>
      {hasPhone ? (
        <a
          href={buildTelUrl(phone10 ?? phone)}
          onClick={onCall}
          className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5 hover:bg-[#E2E8F0] active:scale-[0.98] transition-transform"
        >
          <Phone className="w-4 h-4 shrink-0" />
          <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Call</span>
        </a>
      ) : (
        <div className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F3F4F6] text-[#8A8A94] flex flex-col items-center justify-center gap-0.5">
          <Phone className="w-4 h-4 shrink-0" />
          <span className="font-utility text-[11px] font-semibold whitespace-nowrap">
            No phone
          </span>
        </div>
      )}

      {hasPhone ? (
        <a
          href={buildWhatsAppUrl(phone10 ?? phone)}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#ECFDF5] text-[#059669] flex flex-col items-center justify-center gap-0.5 hover:bg-[#D1FAE5] active:scale-[0.98] transition-transform"
        >
          <MessageCircle className="w-4 h-4 shrink-0" />
          <span className="font-utility text-[11px] font-semibold whitespace-nowrap">WA</span>
        </a>
      ) : null}

      {hasLocation ? (
        <a
          href={buildMapsUrl(location, plusCode)}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5 hover:bg-[#EEF2F6] active:scale-[0.98] transition-transform"
        >
          <Navigation className="w-4 h-4 shrink-0" />
          <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Maps</span>
        </a>
      ) : null}

      {showFourthAction ? (
        <button
          type="button"
          onClick={onFourthAction}
          className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#1A1A2E] text-white flex flex-col items-center justify-center gap-0.5 hover:bg-[#2E3148] active:scale-[0.98] transition-transform"
        >
          {fourthLabel === 'Done' ? (
            <Check className="w-4 h-4 shrink-0 text-[#C9A84C]" />
          ) : (
            <PhoneCall className="w-4 h-4 shrink-0 text-[#C9A84C]" />
          )}
          <span className="font-utility text-[11px] font-semibold whitespace-nowrap">
            {fourthLabel}
          </span>
        </button>
      ) : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Shared task card                                                           */
/* -------------------------------------------------------------------------- */

const TaskCard: React.FC<{
  task: CrmTask;
  entity: TaskEntityInfo;
  typeLabel: string;
  onOpenProfile: () => void;
  onCall: () => void;
  onFourthAction: () => void;
  fourthLabel: 'Done' | 'Log';
  /** Long lists get `content-visibility:auto` so off-screen rows cost nothing. */
  virtualise?: boolean;
  /** Hidden for a role that may not write — a dead button is worse than none. */
  showFourthAction?: boolean;
}> = ({
  task,
  entity,
  typeLabel,
  onOpenProfile,
  onCall,
  onFourthAction,
  fourthLabel,
  virtualise = false,
  showFourthAction = true,
}) => {
  const urgency = getTaskUrgency(task);
  const badgeTone =
    urgency === 'overdue'
      ? 'overdue'
      : urgency === 'due_today'
        ? 'due_today'
        : urgency === 'completed'
          ? 'connected'
          : 'neutral';
  const badgeLabel =
    urgency === 'overdue'
      ? 'Overdue'
      : urgency === 'due_today'
        ? 'Due Today'
        : urgency === 'upcoming'
          ? 'Upcoming'
          : urgency === 'completed'
            ? 'Completed'
            : 'Cancelled';

  return (
    <article
      className={`bg-white border border-[#E2E8F0] rounded-[12px] p-4 shadow-[0_1px_3px_rgba(26,26,46,0.05)] space-y-3 ${
        virtualise ? '[content-visibility:auto] [contain-intrinsic-size:auto_180px]' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <StatusBadge tone={badgeTone} label={badgeLabel} />
          {isLostLeadRevisitTask({ ...task, type: task.task_type, due_date: task.due_at?.slice(0, 10) }) && (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-utility text-[11px] font-semibold text-amber-800 whitespace-nowrap">
              Lost Lead Revisit
            </span>
          )}
          {task.is_recurring && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-semibold whitespace-nowrap">
              <Repeat className="w-3 h-3 shrink-0" />
              <span>{task.recurrence_rule || 'Recurring'}</span>
            </span>
          )}
        </div>
        <span className="font-utility text-xs font-semibold text-[#47464C] whitespace-nowrap">
          {formatShortDateTime(task.due_at)}
        </span>
      </div>

      <button type="button" onClick={onOpenProfile} className="w-full text-left space-y-1.5 block">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[16px] font-bold text-[#1A1A2E] leading-snug">{entity.name}</span>
          <EntityBadge kind={entity.entityType} subLabel={entity.role} />
        </div>
        <p className="text-sm font-semibold text-[#191C1D] leading-snug">{task.title}</p>
        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-[#47464C]">
          <span>{typeLabel}</span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <User className="w-3 h-3 shrink-0" />
            <span>{task.assigned_to || 'Unassigned'}</span>
          </span>
        </div>
        {entity.location ? (
          <div className="flex items-start gap-1.5 text-xs text-[#47464C]">
            <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#47464C]" />
            <span>{entity.location}</span>
          </div>
        ) : null}
      </button>

      <CardActionRow
        phone={entity.phone}
        phone10={entity.phone10}
        location={entity.location}
        plusCode={entity.plusCode}
        fourthLabel={fourthLabel}
        onCall={onCall}
        onFourthAction={onFourthAction}
        showFourthAction={showFourthAction}
      />
    </article>
  );
};

/* -------------------------------------------------------------------------- */
/* Shared task scope toggle                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The compact "Mine | Team" segmented toggle.
 *
 * Only the roles that may look at the whole team queue ever see it — the
 * caller decides that with `canUseTaskScopeToggle(role)`.
 */
const TaskScopeToggle: React.FC<{
  scope: TaskScope;
  onChange: (scope: TaskScope) => void;
}> = ({ scope, onChange }) => (
  <div
    role="group"
    aria-label="Task scope"
    className="inline-flex items-center gap-0.5 p-0.5 rounded-[10px] bg-[#F1F5F9] border border-[#E2E8F0]"
  >
    {(['mine', 'team'] as const).map((option) => {
      const active = scope === option;
      return (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          aria-pressed={active}
          className={`min-h-[32px] px-2.5 rounded-[8px] font-utility text-[11px] font-bold uppercase tracking-wide transition-colors ${
            active ? 'bg-[#1A1A2E] text-white' : 'text-[#47464C]'
          }`}
        >
          {option === 'mine' ? 'Mine' : 'Team'}
        </button>
      );
    })}
  </div>
);

/* -------------------------------------------------------------------------- */
/* Screen 1 — TodayPage                                                       */
/* -------------------------------------------------------------------------- */

export const TodayPage: React.FC<{
  onNavigate: (route: MobileRoute) => void;
  onOpenClockModal: () => void;
  onOpenCallOutcome: (target: MobileCallTarget) => void;
  onOpenCompletionSheet: (target: MobileCallTarget) => void;
  /**
   * Called when the user taps the Call tile. It only records the intent to
   * call; the sheet then opens once the user comes back from the dialer.
   * `onOpenCallOutcome` is reserved for a manual "Log" tap.
   */
  onBeginCall?: (target: MobileCallTarget) => void;
  /** The shared personal reminder feed — the same rows the bell drawer shows. */
  reminders: Reminder[];
  dismissReminder: (id: string) => Promise<void> | void;
  snoozeReminder: (id: string, snoozeUntil: Date) => Promise<void> | void;
  pendingIds: ReadonlySet<string>;
  attendanceBanner?: React.ReactNode;
  attendanceState: AttendanceUiState;
  onRetryAttendance: () => void | Promise<void>;
}> = ({
  onNavigate,
  onOpenClockModal,
  onOpenCallOutcome,
  onOpenCompletionSheet,
  onBeginCall,
  reminders,
  dismissReminder,
  snoozeReminder,
  pendingIds,
  attendanceBanner,
  attendanceState,
  onRetryAttendance,
}) => {
  const { tasks } = useTasks();
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { toast } = useToast();
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();
  const { user, profile, role } = useAuth();
  const { hasPermission } = usePermissions();
  const control = useControlPanelView();
  const resolveEntity = useTaskEntityResolver(control.getOptionLabel);
  const recentActivity = useRecentActivity(6);

  const remindersSectionRef = useRef<HTMLElement | null>(null);

  /** The queue scope — a field agent only ever sees their own tasks. */
  const [scope, setScope] = useState<TaskScope>('mine');
  const scopeToggleVisible = canUseTaskScopeToggle(role);
  /** Writing a task needs `tasks.edit` — a read-only role gets no CTAs. */
  const canEditTasks = hasPermission('tasks.edit');

  const mobileTasks = useMemo(() => tasks.map(toMobileTask), [tasks]);

  const scopedTasks = useMemo(
    () => filterTasksByScope(mobileTasks, scope, {
      id: profile?.id ?? user?.id,
      user_id: user?.id,
      full_name: profile?.full_name,
      email: profile?.email || user?.email,
    }),
    [mobileTasks, scope, user?.id, user?.email, profile?.id, profile?.full_name, profile?.email],
  );

  const activeTasks = useMemo(
    () => scopedTasks.filter((task) => isTaskActiveAndNotOrphan(task) && isOpenTask(task)),
    [scopedTasks],
  );

  const overdueTasks = useMemo(
    () => activeTasks.filter((task) => getTaskUrgency(task) === 'overdue'),
    [activeTasks],
  );

  const dueTodayTasks = useMemo(
    () => activeTasks.filter((task) => getTaskUrgency(task) === 'due_today'),
    [activeTasks],
  );

  const priorityFollowUps = useMemo(
    () => sortTasksByUrgency([...overdueTasks, ...dueTodayTasks]),
    [overdueTasks, dueTodayTasks],
  );

  const activeReminders = useMemo(
    () => reminders.filter((reminder) => !reminder.is_dismissed),
    [reminders],
  );

  const reminderLookups = useMemo(
    () => ({
      leads: leads.map(toMobileLead),
      customers: customers.map(toMobileCustomer),
      professionals: professionals.map(toMobileProfessional),
      tasks,
      getOptionLabel: control.getOptionLabel,
      customersLive: customers,
      professionalsLive: professionals,
    }),
    [control.getOptionLabel, customers, leads, professionals, tasks],
  );

  // Locally-queued offline mutations, keyed per reminder+action so repeated
  // taps cannot enqueue duplicates and acted rows disable immediately.
  const [offlineQueuedIds, setOfflineQueuedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const markOfflineQueued = (key: string) => {
    setOfflineQueuedIds((previous) => {
      if (previous.has(key)) return previous;
      const next = new Set(previous);
      next.add(key);
      return next;
    });
  };

  /** Every Done tap enters the completion sheet, never a silent status update. */
  const handleCompleteTask = (task: CrmTask) => {
    const entity = resolveEntity(task);
    onOpenCompletionSheet({
      entityType: entity.entityType,
      entityId: entity.entityId,
      entityName: entity.name,
      phone: entity.phone,
      taskId: task.id,
    });
  };

  return (
    <div className="p-4 space-y-5">
      {attendanceBanner}

      {/* Mine | Team — only for the roles that may see the whole team queue. */}
      {scopeToggleVisible ? (
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-bold text-[#1A1A2E]">Today</h1>
          <TaskScopeToggle scope={scope} onChange={setScope} />
        </div>
      ) : null}

      {/* 3 Tappable Status Pills */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => onNavigate({ name: 'work', initialFilter: 'overdue' })}
          className="min-h-[48px] px-2.5 py-2 rounded-[12px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] flex flex-col items-start justify-center gap-0.5 text-left"
        >
          <div className="flex items-center gap-1 font-utility text-[11px] font-bold whitespace-nowrap">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>Overdue</span>
          </div>
          <span className="font-utility text-lg font-bold leading-none">{overdueTasks.length}</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate({ name: 'work', initialFilter: 'today' })}
          className="min-h-[48px] px-2.5 py-2 rounded-[12px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] flex flex-col items-start justify-center gap-0.5 text-left"
        >
          <div className="flex items-center gap-1 font-utility text-[11px] font-bold whitespace-nowrap">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>Due Today</span>
          </div>
          <span className="font-utility text-lg font-bold leading-none">{dueTodayTasks.length}</span>
        </button>

        <button
          type="button"
          onClick={() =>
            remindersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
          className="min-h-[48px] px-2.5 py-2 rounded-[12px] bg-[#EEF2F6] border border-[#E2E8F0] text-[#1A1A2E] flex flex-col items-start justify-center gap-0.5 text-left"
        >
          <div className="flex items-center gap-1 font-utility text-[11px] font-bold whitespace-nowrap">
            <Bell className="w-3.5 h-3.5 shrink-0" />
            <span>Reminders</span>
          </div>
          <span className="font-utility text-lg font-bold leading-none">
            {activeReminders.length}
          </span>
        </button>
      </div>

      <button
        type="button"
        disabled={attendanceState.status === 'loading' || attendanceState.status === 'clocked_out'}
        onClick={attendanceState.status === 'error' ? () => void onRetryAttendance() : onOpenClockModal}
        className={`w-full min-h-[56px] px-3 py-2 rounded-[12px] border border-[#E2E8F0] bg-white text-[#1A1A2E] text-sm font-semibold flex flex-col items-center justify-center gap-1 disabled:opacity-70 disabled:cursor-not-allowed ${attendanceState.status === 'clocked_in' || attendanceState.status === 'clocked_out' ? 'border-[#A7F3D0]' : ''}`}
      >
        <span className="flex items-center justify-center gap-2">
          <Clock className="w-4 h-4 shrink-0 text-[#1A1A2E]" />
          <span>
            {attendanceState.status === 'loading' ? 'Checking attendance…'
              : attendanceState.status === 'error' ? 'Attendance status unavailable'
                : attendanceState.status === 'clocked_in' ? 'Clock Out'
                  : attendanceState.status === 'clocked_out' ? 'Today Complete' : 'Clock In'}
          </span>
          <span className={`px-2 py-0.5 rounded-full font-utility text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${
            attendanceState.status === 'clocked_in' || attendanceState.status === 'clocked_out'
              ? 'bg-[#ECFDF5] text-[#059669]'
              : attendanceState.status === 'error'
                ? 'bg-rose-50 text-rose-700'
                : 'bg-[#EEF2F6] text-[#1A1A2E]'
          }`}>
            {attendanceState.status === 'loading' ? 'Loading'
              : attendanceState.status === 'error' ? 'Tap to retry'
                : attendanceState.status === 'clocked_in' ? 'On shift'
                  : attendanceState.status === 'clocked_out' ? 'Completed' : 'Not started'}
          </span>
        </span>
        {attendanceState.status === 'clocked_in' && attendanceState.record?.clock_in && (
          <span className="text-xs font-normal text-[#47464C]">
            In {formatAttendanceTime(attendanceState.record.clock_in)}
          </span>
        )}
        {attendanceState.status === 'clocked_out' && (
          <span className="text-xs font-normal text-[#47464C]">
            {formatAttendanceTime(attendanceState.record?.clock_in)} – {formatAttendanceTime(attendanceState.record?.clock_out)}
            {formatAttendanceHours(attendanceState.record?.total_hours) ? ` · ${formatAttendanceHours(attendanceState.record?.total_hours)}` : ''}
          </span>
        )}
      </button>

      {/* Overdue-first Follow-Up Cards */}
      <section aria-labelledby="today-followups-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="today-followups-heading" className="text-base font-bold text-[#1A1A2E]">
            Priority Follow-Ups
          </h2>
          <button
            type="button"
            onClick={() => onNavigate({ name: 'work', initialFilter: 'today' })}
            className="min-h-[44px] px-2 font-utility text-xs font-semibold text-[#1A1A2E] flex items-center gap-0.5 whitespace-nowrap"
          >
            <span>All Work</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {priorityFollowUps.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-5 text-center space-y-1.5">
            <CheckCircle2 className="w-7 h-7 text-[#059669] mx-auto" />
            <div className="text-sm font-semibold text-[#1A1A2E]">
              All today&apos;s follow-ups cleared
            </div>
            <p className="text-xs text-[#47464C]">Check Upcoming tasks in Work or tap + to add.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {priorityFollowUps.map((task) => {
              const entity = resolveEntity(task);
              return (
                <TaskCard
                  key={task.id}
                  task={task}
                  entity={entity}
                  typeLabel={taskTypeLabel(task.task_type, control.typeLabelMap)}
                  onOpenProfile={() =>
                    onNavigate({
                      name: 'entity_profile',
                      entityType: entity.entityType,
                      entityId: entity.entityId,
                      sourceTaskId: task.id,
                    })
                  }
                  onCall={() => {
                    const target = {
                      entityType: entity.entityType,
                      entityId: entity.entityId,
                      entityName: entity.name,
                      phone: entity.phone,
                      taskId: task.id,
                    };
                    // The Call tile is a `tel:` anchor: it must only record the
                    // intent to call. The outcome sheet opens when the user
                    // comes back, never before they leave for the dialer.
                    if (onBeginCall) onBeginCall(target);
                    else onOpenCallOutcome(target);
                  }}
                  onFourthAction={() => handleCompleteTask(task)}
                  fourthLabel="Done"
                  showFourthAction={canEditTasks}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Reminder Alarm Cards */}
      <section
        ref={remindersSectionRef}
        aria-labelledby="upcoming-reminders-heading"
        className="space-y-3"
      >
        <h2 id="upcoming-reminders-heading" className="text-base font-bold text-[#1A1A2E]">
          Reminder Alarms
        </h2>

        {activeReminders.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 text-center text-xs text-[#47464C]">
            No pending reminder alarms.
          </div>
        ) : (
          <div className="space-y-2.5">
            {activeReminders.map((reminder) => {
              const target = resolveReminderTarget(reminder, reminderLookups);
              // The effective trigger — the later of the schedule and any
              // snooze — is what actually fires the alarm.
              const triggerMs = getEffectiveReminderTriggerMs(reminder);
              const reminderTriggerAt =
                triggerMs === null ? reminder.reminder_datetime : new Date(triggerMs).toISOString();
              const snoozeQueued = offlineQueuedIds.has(`snooze:${reminder.id}`);
              const doneQueued = offlineQueuedIds.has(`done:${reminder.id}`);
              const actedPending = pendingIds.has(reminder.id);
              return (
                <div
                  key={reminder.id}
                  className="bg-white border border-[#E2E8F0] rounded-[12px] p-3.5 shadow-[0_1px_3px_rgba(26,26,46,0.05)] space-y-2.5"
                >
                  <button
                    type="button"
                    disabled={!target.route}
                    onClick={() => {
                      if (target.route) onNavigate(target.route);
                    }}
                    aria-label={`Open ${target.entityName} from reminder ${reminder.title}`}
                    className="w-full text-left space-y-1 rounded-[10px] cursor-pointer hover:bg-[#F8F9FA] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C9A84C] disabled:cursor-default"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-utility text-xs font-semibold text-[#D97706] flex items-center gap-1 whitespace-nowrap">
                        <Bell className="w-3.5 h-3.5 shrink-0" />
                        <span>{formatShortDateTime(reminderTriggerAt)}</span>
                      </span>
                      {target.entityKind ? (
                        <EntityBadge kind={target.entityKind} subLabel={target.entityRole} />
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-bold uppercase tracking-wide whitespace-nowrap shrink-0">
                          <span>{target.entityRole}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-[#1A1A2E] leading-snug">
                      {reminder.title}
                    </div>
                    <div className="text-xs font-medium text-[#47464C]">{target.entityName}</div>
                  </button>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#F1F5F9]">
                    <button
                      type="button"
                      disabled={actedPending || snoozeQueued}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (actedPending || snoozeQueued) return;
                        // Snooze +1 hr runs from the later of now and the
                        // reminder's trigger — a future reminder never fires early.
                        const snoozeUntil = computeSnoozeUntil(reminder);
                        if (!isOnline) {
                          const queued = enqueue({
                            kind: 'snooze_reminder',
                            clientMutationId: `snooze:${reminder.id}:${snoozeUntil.toISOString()}`,
                            label: `Snooze · ${reminder.title}`,
                            payload: {
                              reminderId: reminder.id,
                              snoozeUntil: snoozeUntil.toISOString(),
                            },
                          });
                          // A refused mutation was never stored — the outbox
                          // already showed the destructive "queue full" toast.
                          if (queued.status === 'full') return;
                          markOfflineQueued(`snooze:${reminder.id}`);
                          toast({
                            title: 'Saved offline',
                            description:
                              'This alarm is stored on the device and will sync automatically.',
                          });
                          return;
                        }
                        void snoozeReminder(reminder.id, snoozeUntil);
                      }}
                      className="min-h-[44px] rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-xs font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>{snoozeQueued ? 'Snooze queued' : 'Snooze +1 hr'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={actedPending || doneQueued}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (actedPending || doneQueued) return;
                        if (!isOnline) {
                          const queued = enqueue({
                            kind: 'done_reminder',
                            clientMutationId: `done:${reminder.id}`,
                            label: `Dismiss · ${reminder.title}`,
                            payload: { reminderId: reminder.id },
                          });
                          // A refused mutation was never stored — the outbox
                          // already showed the destructive "queue full" toast.
                          if (queued.status === 'full') return;
                          markOfflineQueued(`done:${reminder.id}`);
                          toast({
                            title: 'Saved offline',
                            description:
                              'This alarm is stored on the device and will sync automatically.',
                          });
                          return;
                        }
                        void dismissReminder(reminder.id);
                      }}
                      className="min-h-[44px] rounded-[10px] bg-[#ECFDF5] border border-[#A7F3D0] text-xs font-semibold text-[#047857] flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{doneQueued ? 'Done queued' : 'Done'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Activity timeline */}
      <section aria-labelledby="recent-activity-heading" className="space-y-3 pb-2">
        <h2 id="recent-activity-heading" className="text-base font-bold text-[#1A1A2E]">
          Recent Activity
        </h2>
        {recentActivity.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-4 text-center text-xs text-[#47464C]">
            No recent activity recorded.
          </div>
        ) : (
          <div className="bg-white border border-[#E2E8F0] rounded-[12px] divide-y divide-[#F1F5F9]">
            {recentActivity.map((activity) => {
              const kind: EntityKind | null =
                activity.related_entity_type === 'customer' ||
                activity.related_entity_type === 'professional' ||
                activity.related_entity_type === 'lead'
                  ? (activity.related_entity_type as EntityKind)
                  : activity.customer_id
                    ? 'customer'
                    : activity.lead_id
                      ? 'lead'
                      : null;
              const entityId =
                activity.related_entity_id ??
                (kind === 'customer' ? activity.customer_id : activity.lead_id) ??
                '';

              return (
                <button
                  key={activity.id}
                  type="button"
                  disabled={!kind || !entityId}
                  onClick={() => {
                    if (!kind || !entityId) return;
                    onNavigate({
                      name: 'entity_profile',
                      entityType: kind,
                      entityId,
                    });
                  }}
                  className="w-full text-left p-3.5 flex items-start justify-between gap-3 hover:bg-[#F8F9FA] disabled:hover:bg-transparent"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-medium text-[#191C1D] leading-snug line-clamp-2">
                      {activity.title}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs text-[#47464C]">
                      <span>{activity.user_name || 'Staff'}</span>
                    </div>
                  </div>
                  <span className="font-utility text-[11px] text-[#47464C] whitespace-nowrap shrink-0">
                    {formatShortDateTime(activity.activity_timestamp)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Screen 2 — WorkPage                                                        */
/* -------------------------------------------------------------------------- */

export const WorkPage: React.FC<{
  initialFilter?: WorkFilter;
  onNavigate: (route: MobileRoute) => void;
  onOpenCallOutcome: (target: MobileCallTarget) => void;
  onOpenCompletionSheet: (target: MobileCallTarget) => void;
  /** Records the intent to call; the sheet opens on return from the dialer. */
  onBeginCall?: (target: MobileCallTarget) => void;
  attendanceBanner?: React.ReactNode;
}> = ({ initialFilter = 'today', onNavigate, onOpenCallOutcome, onOpenCompletionSheet, onBeginCall, attendanceBanner }) => {
  const { tasks } = useTasks();
  const { user, profile, role } = useAuth();
  const { hasPermission } = usePermissions();
  const canEditTasks = hasPermission('tasks.edit');
  const control = useControlPanelView();
  const resolveEntity = useTaskEntityResolver(control.getOptionLabel);

  const [filter, setFilter] = useState<WorkFilter>(initialFilter);
  /** The queue scope — a field agent only ever sees their own tasks. */
  const [scope, setScope] = useState<TaskScope>('mine');
  const scopeToggleVisible = canUseTaskScopeToggle(role);
  /** The long list is windowed — the first chunk is rendered, the rest waits. */
  const [visibleCount, setVisibleCount] = useState(LIST_WINDOW_CHUNK);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    // A new queue starts from the top again.
    setVisibleCount(LIST_WINDOW_CHUNK);
  }, [filter, scope]);

  const mobileTasks = useMemo(() => tasks.map(toMobileTask), [tasks]);

  const scopedTasks = useMemo(
    () => filterTasksByScope(mobileTasks, scope, {
      id: profile?.id ?? user?.id,
      user_id: user?.id,
      full_name: profile?.full_name,
      email: profile?.email || user?.email,
    }),
    [mobileTasks, scope, user?.id, user?.email, profile?.id, profile?.full_name, profile?.email],
  );

  /** Active tasks plus separately retained completed/suspended history. */
  const visibleTasks = useMemo(
    () => scopedTasks.filter((task) =>
      isTaskActiveAndNotOrphan(task) || isTaskVisibleInHistory(task)
    ),
    [scopedTasks],
  );

  /**
   * Cancelled tasks are excluded from the orphan-safe universe on purpose, so
   * the "Cancelled" view derives from the raw universe instead — otherwise
   * the chip could never show a row.
   */
  const cancelledTasks = useMemo(
    () => scopedTasks.filter((task) => isTaskCancelledForBin(task)),
    [scopedTasks],
  );

  const counts = useMemo(
    () => ({
      today: visibleTasks.filter((task) => {
        const urgency = getTaskUrgency(task);
        return isOpenTask(task) && (urgency === 'overdue' || urgency === 'due_today');
      }).length,
      overdue: visibleTasks.filter(
        (task) => isOpenTask(task) && getTaskUrgency(task) === 'overdue',
      ).length,
      upcoming: visibleTasks.filter(
        (task) => isOpenTask(task) && getTaskUrgency(task) === 'upcoming',
      ).length,
      completed: visibleTasks.filter((task) => task.status === TASK_STATUS_COMPLETED).length,
      cancelled: cancelledTasks.length,
    }),
    [cancelledTasks, visibleTasks],
  );

  const filteredTasks = useMemo(() => {
    const list = visibleTasks.filter((task) => {
      const urgency = getTaskUrgency(task);
      if (filter === 'today') {
        return isOpenTask(task) && (urgency === 'overdue' || urgency === 'due_today');
      }
      if (filter === 'overdue') return isOpenTask(task) && urgency === 'overdue';
      if (filter === 'upcoming') return isOpenTask(task) && urgency === 'upcoming';
      if (filter === 'completed') return task.status === TASK_STATUS_COMPLETED;
      return false;
    });
    if (filter === 'cancelled') {
      return sortTasksByUrgency(cancelledTasks);
    }
    return sortTasksByUrgency(list);
  }, [cancelledTasks, visibleTasks, filter]);

  // NO "All" chip per specification
  const filterTabs: { id: WorkFilter; label: string; count: number }[] = [
    { id: 'today', label: 'Today', count: counts.today },
    { id: 'overdue', label: 'Overdue', count: counts.overdue },
    { id: 'upcoming', label: 'Upcoming', count: counts.upcoming },
    { id: 'completed', label: 'Completed', count: counts.completed },
    { id: 'cancelled', label: 'Cancelled', count: counts.cancelled },
  ];

  return (
    <div className="p-4 space-y-4">
      {attendanceBanner}

      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-[#1A1A2E]">Work Queue</h1>
        <div className="flex items-center gap-2">
          {scopeToggleVisible ? (
            <TaskScopeToggle scope={scope} onChange={setScope} />
          ) : null}
          <span className="font-utility text-xs font-semibold text-[#47464C] whitespace-nowrap">
            {filteredTasks.length} {filteredTasks.length === 1 ? 'task' : 'tasks'}
          </span>
        </div>
      </div>

      {/* Horizontally Scrollable Filter Chips (NO "All") */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {filterTabs.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`min-h-[44px] px-3.5 rounded-full font-utility text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 border transition-colors ${
                active
                  ? 'bg-[#1A1A2E] text-white border-[#1A1A2E]'
                  : 'bg-white text-[#1A1A2E] border-[#E2E8F0]'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[11px] ${
                  active ? 'bg-[#C9A84C] text-[#1A1A2E]' : 'bg-[#EEF2F6] text-[#1A1A2E]'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Task Cards */}
      {filteredTasks.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-[12px] p-6 text-center space-y-1.5">
          <CheckCircle2 className="w-8 h-8 text-[#059669] mx-auto" />
          <div className="text-sm font-bold text-[#1A1A2E]">No {filter} tasks</div>
          <p className="text-xs text-[#47464C]">Switch filter chips above or tap + to create one.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredTasks.slice(0, visibleCount).map((task) => {
            const entity = resolveEntity(task);
            return (
              <TaskCard
                key={task.id}
                task={task}
                entity={entity}
                typeLabel={taskTypeLabel(task.task_type, control.typeLabelMap)}
                virtualise
                // The task sheet is route-driven (`/m/work/:taskId`) — a local
                // modal could not be reached with the hardware Back button.
                onOpenProfile={() => onNavigate({ name: 'work', taskId: task.id })}
                onCall={() => {
                  const target = {
                    entityType: entity.entityType,
                    entityId: entity.entityId,
                    entityName: entity.name,
                    phone: entity.phone,
                    taskId: task.id,
                  };
                  // The Call tile is a `tel:` anchor: it must only record the
                  // intent to call. The outcome sheet opens when the user
                  // comes back, never before they leave for the dialer.
                  if (onBeginCall) onBeginCall(target);
                  else onOpenCallOutcome(target);
                }}
                onFourthAction={() =>
                  onOpenCompletionSheet({
                    entityType: entity.entityType,
                    entityId: entity.entityId,
                    entityName: entity.name,
                    phone: entity.phone,
                    taskId: task.id,
                  })
                }
                fourthLabel="Done"
                showFourthAction={
                  canEditTasks &&
                  task.status !== TASK_STATUS_COMPLETED &&
                  task.status !== TASK_STATUS_CANCELLED
                }
              />
            );
          })}
        </div>
      )}

      {/* The rest of the queue waits for the user to ask for it. */}
      {filteredTasks.length > visibleCount ? (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + LIST_WINDOW_CHUNK)}
          className="w-full min-h-[48px] rounded-[12px] border border-[#E2E8F0] bg-white text-[#1A1A2E] text-sm font-semibold"
        >
          Show more ({filteredTasks.length - visibleCount} left)
        </button>
      ) : null}

    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Task detail sheet (z-50)                                                   */
/* -------------------------------------------------------------------------- */

export const TaskDetailSheet: React.FC<{
  open: boolean;
  taskId: string | null;
  onClose: () => void;
  onNavigate: (route: MobileRoute) => void;
  onOpenCallOutcome: (target: MobileCallTarget) => void;
  onOpenCompletionSheet: (target: MobileCallTarget) => void;
  /** Records the intent to call; the sheet opens on return from the dialer. */
  onBeginCall?: (target: MobileCallTarget) => void;
  onTaskClosed?: (taskId: string) => void;
}> = ({ open, taskId, onClose, onNavigate, onOpenCallOutcome, onOpenCompletionSheet, onBeginCall, onTaskClosed }) => {
  const { tasks, updateTask, runTaskLifecycleAction, createNextRecurringInstance, snoozeTask } = useTasks();
  const {
    settings: whatsappSettings,
    slotStatus: whatsappSlotStatus,
    isGatewayOnline,
  } = useWhatsAppSettings();
  const { sessionsBySlot } = useWhatsAppSession();
  const { defaultRemindersEnabled } = useSystemSettings();
  const { profile, user, role } = useAuth();
  const { hasPermission } = usePermissions();
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { toast } = useToast();
  const control = useControlPanelView();
  const resolveEntity = useTaskEntityResolver(control.getOptionLabel);
  const { leads: taskSheetLeads } = useLeads();
  const { customers: taskSheetCustomers } = useCustomers();
  const { professionals: taskSheetProfessionals } = useProfessionals();

  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [busy, setBusy] = useState(false);
  /** The last failure of a sheet action — shown inline, the sheet stays open. */
  const [actionError, setActionError] = useState<string | null>(null);
  const [waDialogOpen, setWaDialogOpen] = useState(false);
  /**
   * `lead_professionals` rows for the lead the sheet is open on. A professional
   * linked to the lead is a contact of the task even when the lead row never
   * saved them as an additional contact.
   */
  const [leadProfessionalLinks, setLeadProfessionalLinks] = useState<
    Array<{ professional_id: string; is_primary_contact: boolean }>
  >([]);
  /** Writing a task needs `tasks.edit` — a read-only role gets no CTAs. */
  const canEditTasks = hasPermission('tasks.edit');

  const liveTask = useMemo(
    () => (taskId ? tasks.find((item) => item.id === taskId) ?? null : null),
    [tasks, taskId],
  );

  const task = useMemo(() => (liveTask ? toMobileTask(liveTask) : null), [liveTask]);

  const [dateStr, setDateStr] = useState(() => toLocalDateInputValue(task ? task.due_at : null));
  const [timeStr, setTimeStr] = useState(() => toLocalTimeInputValue(task ? task.due_at : null));
  const [reminderOn, setReminderOn] = useState<boolean>(defaultRemindersEnabled);

  useEffect(() => {
    if (!open || !task) return;
    setDateStr(toLocalDateInputValue(task.due_at));
    setTimeStr(toLocalTimeInputValue(task.due_at));
    // Existing task reschedules preserve that task's reminder setting.
    setReminderOn(task.reminder_enabled);
    setRescheduleReason('');
    setRescheduleOpen(false);
    setActionError(null);
  }, [open, task]);

  useEffect(() => {
    setWaDialogOpen(false);
  }, [open, taskId]);

  /**
   * The lead whose professional links the sheet needs. The same resolver the
   * sheet body uses decides it, so the junction query always targets the lead
   * whose contacts are on screen.
   */
  const taskSheetTargetLeadId = useMemo(() => {
    if (!open || !task) return null;
    const resolved = resolveEntity(task);
    if (resolved.entityType === 'lead' && resolved.entityId) return resolved.entityId;
    return liveTask?.lead_id ?? null;
  }, [open, task, resolveEntity, liveTask?.lead_id]);

  /**
   * Loads the `lead_professionals` junction rows for the open lead.
   *
   * The hook is unconditional — the sheet body returns early when it is
   * closed, so the query has to live above that guard.
   */
  useEffect(() => {
    if (!open || !taskSheetTargetLeadId) {
      setLeadProfessionalLinks([]);
      return;
    }

    // The links of the previously opened lead must not leak into the new one
    // while the query is still in flight.
    setLeadProfessionalLinks((current) => (current.length === 0 ? current : []));

    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from('lead_professionals')
        .select('professional_id, is_primary_contact')
        .eq('lead_id', taskSheetTargetLeadId);
      if (cancelled) return;
      if (error) {
        console.warn('[task sheet] failed to load lead professional links', error);
        setLeadProfessionalLinks([]);
        return;
      }
      const rows = (data ?? []) as Array<{
        professional_id?: string | null;
        is_primary_contact?: boolean | null;
      }>;
      setLeadProfessionalLinks(
        rows
          .filter((row) => Boolean(row.professional_id))
          .map((row) => ({
            professional_id: String(row.professional_id),
            is_primary_contact: row.is_primary_contact === true,
          })),
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [open, taskSheetTargetLeadId]);

  if (!open || !task) return null;

  const entity = resolveEntity(task);
  const taskSheetProfessionalById = new Map<string, LiveProfessional>(
    taskSheetProfessionals.map((professional) => [professional.id, professional]),
  );
  const taskSheetProfessionalCandidates: ProfessionalLeadCandidate[] =
    taskSheetProfessionals.map((professional) => ({
      id: professional.id,
      phone: professional.phone,
      alternate_phone: professional.alternate_phone,
      status: professional.status,
    }));
  const taskSheetAdditionalContacts: TaskSheetAdditionalContactInput[] = [];
  let primaryAlternatePhone: string | null = null;

  /**
   * The Control Panel label of a professional type — the raw column value is a
   * code, the badge has to show the human-readable role.
   */
  const formatProfRole = (raw?: string | null) =>
    raw ? control.getOptionLabel('professionals', 'professional_type', raw) || raw : 'Professional';

  /**
   * Adds a professional as a contact of the task. The professional record is
   * the canonical source for the name and the badge role.
   */
  const pushLinkedProfessional = (
    professional: LiveProfessional,
    options: { id?: string; isPrimaryContact?: boolean } = {},
  ) => {
    taskSheetAdditionalContacts.push({
      id: options.id ?? `linked-professional-${professional.id}`,
      name: professional.name,
      phone: professional.phone,
      alternate_phone: professional.alternate_phone,
      designation: formatProfRole(professional.professional_type),
      professional_id: professional.id,
      is_primary_contact: options.isPrimaryContact ?? false,
      linkedProfessional: {
        id: professional.id,
        name: professional.name,
        professional_type: formatProfRole(professional.professional_type),
        phone: professional.phone,
        alternate_phone: professional.alternate_phone,
      },
    });
  };

  if (entity.entityId && entity.entityType === 'lead') {
    const liveLead = taskSheetLeads.find((lead) => lead.id === entity.entityId) ?? null;
    const mobileLead = liveLead ? toMobileLead(liveLead) : null;
    primaryAlternatePhone = mobileLead?.alternate_phone ?? null;
    mobileLead?.additional_contacts.forEach((contact) => {
      const linkedProfessional = contact.professional_id
        ? taskSheetProfessionalById.get(contact.professional_id) ?? null
        : null;
      taskSheetAdditionalContacts.push({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        alternate_phone: contact.alternate_phone,
        relation: contact.relation,
        designation: contact.designation,
        professional_id: contact.professional_id,
        is_primary_contact: contact.is_primary_contact,
        is_professional: contact.is_professional,
        linkedProfessional: linkedProfessional
          ? {
              id: linkedProfessional.id,
              name: linkedProfessional.name,
              professional_type: formatProfRole(linkedProfessional.professional_type),
              phone: linkedProfessional.phone,
              alternate_phone: linkedProfessional.alternate_phone,
            }
          : null,
      });
    });

    const linkedLeadProfessional = resolveLeadProfessional(
      liveLead?.designation ?? task.lead?.designation,
      liveLead?.phone ?? task.lead?.phone,
      taskSheetProfessionalCandidates,
      taskSheetProfessionalById,
    );
    // The lead may be the professional. When both the lead row and the
    // professional row describe the same person, the primary row already shows
    // them — a second card with the same name and phone is a duplicate, not
    // another contact.
    const linkedLeadProfessionalIsPrimaryEntity =
      Boolean(linkedLeadProfessional) && linkedLeadProfessional!.id === entity.entityId;
    const linkedLeadProfessionalDuplicatesPrimary =
      Boolean(linkedLeadProfessional) &&
      normalizedContactName(linkedLeadProfessional!.name) ===
        normalizedContactName(entity.name) &&
      isSamePhone(linkedLeadProfessional!.phone, entity.phone);
    if (
      linkedLeadProfessional &&
      !linkedLeadProfessionalIsPrimaryEntity &&
      !linkedLeadProfessionalDuplicatesPrimary &&
      !taskSheetAdditionalContacts.some(
        (contact) => contact.professional_id === linkedLeadProfessional.id,
      )
    ) {
      pushLinkedProfessional(linkedLeadProfessional, {
        id: `linked-professional-${linkedLeadProfessional.id}`,
      });
    }
  } else if (entity.entityId && entity.entityType === 'customer') {
    const liveCustomer =
      taskSheetCustomers.find((customer) => customer.id === entity.entityId) ?? null;
    const mobileCustomer = liveCustomer ? toMobileCustomer(liveCustomer) : null;
    primaryAlternatePhone = mobileCustomer?.alternate_phone ?? null;
    mobileCustomer?.additional_contacts.forEach((contact) => {
      const linkedProfessional = contact.professional_id
        ? taskSheetProfessionalById.get(contact.professional_id) ?? null
        : null;
      taskSheetAdditionalContacts.push({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        alternate_phone: contact.alternate_phone,
        relation: contact.relation,
        designation: contact.designation,
        professional_id: contact.professional_id,
        is_primary_contact: contact.is_primary_contact,
        is_professional: contact.is_professional,
        linkedProfessional: linkedProfessional
          ? {
              id: linkedProfessional.id,
              name: linkedProfessional.name,
              professional_type: formatProfRole(linkedProfessional.professional_type),
              phone: linkedProfessional.phone,
              alternate_phone: linkedProfessional.alternate_phone,
            }
          : null,
      });
    });
  } else if (entity.entityId && entity.entityType === 'professional') {
    const liveProfessional = taskSheetProfessionalById.get(entity.entityId) ?? null;
    const mobileProfessional = liveProfessional ? toMobileProfessional(liveProfessional) : null;
    primaryAlternatePhone = mobileProfessional?.alternate_phone ?? null;
  }

  // A task can point at a professional directly. That professional is a contact
  // of the task even when the lead never saved them as an additional contact.
  if (
    isEntityTypeMatch(task.related_entity_type, 'professional') &&
    task.related_entity_id &&
    !(entity.entityType === 'professional' && entity.entityId === task.related_entity_id)
  ) {
    const dualLinkedProfessional = taskSheetProfessionalById.get(task.related_entity_id);
    if (dualLinkedProfessional) {
      pushLinkedProfessional(dualLinkedProfessional, {
        id: `task-professional-${dualLinkedProfessional.id}`,
      });
    }
  }

  // Every professional linked to the lead through `lead_professionals`. The
  // junction row is the link — the lead row does not have to repeat it as an
  // additional contact.
  leadProfessionalLinks.forEach((link) => {
    if (entity.entityType === 'professional' && entity.entityId === link.professional_id) return;
    if (
      taskSheetAdditionalContacts.some(
        (contact) => contact.professional_id === link.professional_id,
      )
    ) {
      return;
    }
    const professional = taskSheetProfessionalById.get(link.professional_id);
    if (!professional) return;
    pushLinkedProfessional(professional, {
      id: `lead-professional-${professional.id}`,
      isPrimaryContact: link.is_primary_contact === true,
    });
  });

  const taskSheetContacts = buildTaskSheetContacts({
    taskId: task.id,
    primaryEntity: {
      entityType: entity.entityType,
      entityId: entity.entityId,
      name: entity.name,
      role: entity.role,
      phone: entity.phone,
      alternatePhone: primaryAlternatePhone,
    },
    additionalContacts: taskSheetAdditionalContacts,
  });
  const directionsUrl = resolveTaskDirectionsUrl({
    primaryEntity: {
      site_plus_code: entity.plusCode,
      plus_code: entity.plusCode,
      site_location: entity.location,
      address: entity.location,
    },
    linkedLead: liveTask?.lead
      ? {
          site_plus_code: liveTask.lead.site_plus_code ?? null,
          site_location: liveTask.lead.site_location ?? null,
        }
      : null,
  });
  const mainSession = sessionsBySlot.main;
  const personalSession = sessionsBySlot.personal;
  const mainSlotCanSend = whatsappSlotStatus?.slots?.main?.can_send === true;
  const personalSlotCanSend = whatsappSlotStatus?.slots?.personal?.can_send === true;
  const canUseMainWhatsAppSlot = Boolean(
    mainSlotCanSend && mainSession?.status === 'connected' && mainSession.paused !== true,
  );
  const canUsePersonalWhatsAppSlot = Boolean(
    personalSlotCanSend && personalSession?.status === 'connected' && personalSession.paused !== true,
  );
  const hasUsableWhatsAppSlot = canUseMainWhatsAppSlot || canUsePersonalWhatsAppSlot;
  const isWhatsAppSafetyPaused =
    mainSession?.status === 'paused_safety' ||
    personalSession?.status === 'paused_safety' ||
    whatsappSlotStatus?.slots?.main?.status === 'paused_safety' ||
    whatsappSlotStatus?.slots?.personal?.status === 'paused_safety';
  const callTarget: MobileCallTarget = {
    entityType: entity.entityType,
    entityId: entity.entityId,
    entityName: entity.name,
    phone: entity.phone,
    taskId: task.id,
  };
  const handleMobileCall = () => {
    if (!entity.phone10) return;
    if (onBeginCall) {
      onBeginCall(callTarget);
    } else {
      onOpenCallOutcome(callTarget);
    }
  };
  const handleMobileWhatsApp = () => {
    if (!entity.phone10) return;
    const mode = resolveMobileWhatsAppMode({
      phone: entity.phone,
      optedOut: entity.whatsappOptOut,
      optedOutKnown: entity.whatsappOptOutKnown,
      moduleEnabled: whatsappSettings?.module_enabled === true,
      killSwitch: whatsappSettings?.kill_switch === true,
      isGatewayOnline,
      isSafetyPaused: isWhatsAppSafetyPaused,
      hasUsableConnectedSlot: hasUsableWhatsAppSlot,
    });

    if (mode === 'crm_dialog') {
      setWaDialogOpen(true);
      return;
    }
    if (mode === 'native_fallback') {
      const nativeUrl = buildNativeWhatsAppUrl(entity.phone);
      if (nativeUrl) {
        const opened = window.open(nativeUrl, '_blank', 'noopener,noreferrer');
        if (!opened) window.location.assign(nativeUrl);
      }
      return;
    }
    if (mode === 'opt_out_unknown') {
      toast({
        title: 'WhatsApp opt-out status cannot be verified',
        description: 'This contact cannot be messaged until its opt-out status is available.',
        variant: 'destructive',
      });
      return;
    }
    if (mode === 'opted_out') {
      toast({
        title: 'This contact has opted out of WhatsApp messages.',
        variant: 'destructive',
      });
    }
  };
  const urgency = getTaskUrgency(task);
  const typeLabel = taskTypeLabel(task.task_type, control.typeLabelMap);
  const staffName = resolveSafeStaffName(null, profile?.full_name ?? null);

  /** The write dependencies shared by every task action in this sheet. */
  const taskActionDeps: TaskActionDeps = {
    updateTask,
    createNextRecurringInstance,
    onError: (message: string) => setActionError(message),
  };

  const handleReschedule = async () => {
    if (!liveTask) return;
    // A reschedule without a date is not a reschedule — the old due date
    // would silently be cleared.
    if (!hasValidTaskReschedule(rescheduleReason, dateStr)) {
      setActionError(!rescheduleReason.trim() ? 'Enter a reschedule reason before saving.' : 'Pick a date before saving the reschedule.');
      return;
    }
    if (!staffName || ["system", "staff"].includes(staffName.toLowerCase())) {
      setActionError("Your staff profile must have a valid full name before rescheduling this task.");
      return;
    }
    setActionError(null);
    setBusy(true);
    try {
      const lifecycleInput = buildMobileTaskLifecycleInput({
        action: 'outcome_reschedule',
        taskId: task.id,
        newDueDate: dateStr,
        newDueTime: timeStr || null,
        rescheduleReason: rescheduleReason.trim(),
        rescheduleReminder: { reminder: reminderOn },
      });
      if (!isOnline) {
        // The device is offline — the write is parked and replayed later.
        const queued = enqueue({
          clientMutationId: createTaskMutationId('outbox-task'),
          kind: 'task_action',
          label: `Reschedule task · ${task.title}`,
          payload: { taskId: task.id, action: 'outcome_reschedule', lifecycleInput },
        });
        // A refused mutation was never stored — the update would be lost.
        if (queued.status === 'full') {
          setActionError('The offline queue is full. Reconnect and sync before adding more.');
          return;
        }
        toast({
          title: 'Saved offline',
          description: 'This update is stored on the device and will sync automatically.',
        });
        onClose();
        return;
      }

      await runTaskLifecycleAction({
        ...lifecycleInput,
        clientMutationId: createTaskMutationId('mobile-task'),
      });
      onClose();
    } catch (error) {
      // The sheet stays open so the user can retry.
      setActionError(
        error instanceof Error
          ? error.message
          : 'The task could not be rescheduled. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleStatus = async (status: string) => {
    if (!liveTask) return;
    setActionError(null);
    setBusy(true);
    const updates = status === TASK_STATUS_PENDING ? { status, completed_at: null } : { status };
    const lifecycleAction = status === TASK_STATUS_CANCELLED
      ? 'cancel'
      : status === TASK_STATUS_COMPLETED
        ? 'complete'
        : status === TASK_STATUS_PENDING && isTerminalTaskStatus(liveTask.status)
          ? 'reopen'
          : null;
    const lifecycleInput = lifecycleAction
      ? buildMobileTaskLifecycleInput({ action: lifecycleAction, taskId: task.id })
      : null;
    try {
      if (!isOnline) {
        const queued = enqueue({
          clientMutationId: createTaskMutationId('outbox-task'),
          kind: 'task_action',
          label: `Update task · ${task.title}`,
          payload: lifecycleInput
            ? { taskId: task.id, action: lifecycleAction, lifecycleInput }
            : { taskId: task.id, updates },
        });
        // A refused mutation was never stored — the update would be lost.
        if (queued.status === 'full') {
          setActionError('The offline queue is full. Reconnect and sync before adding more.');
          return;
        }
        toast({
          title: 'Saved offline',
          description: 'This update is stored on the device and will sync automatically.',
        });
        onClose();
        return;
      }

      if (lifecycleInput) {
        await runTaskLifecycleAction({
          ...lifecycleInput,
          clientMutationId: createTaskMutationId('mobile-task'),
        });
      } else {
        await updateTask(task.id, updates);
      }
      if (status === TASK_STATUS_COMPLETED || status === TASK_STATUS_CANCELLED) {
        if (onTaskClosed) onTaskClosed(task.id);
        else onClose();
      } else {
        onClose();
      }
    } catch (error) {
      // The sheet stays open so the user can retry.
      setActionError(
        error instanceof Error
          ? error.message
          : 'The task could not be updated. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Task Details"
        className="w-full bg-white rounded-t-[20px] max-h-[90dvh] overflow-y-auto p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4"
      >
        <div className="w-10 h-1 rounded-full bg-[#E2E8F0] mx-auto" />

        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge
                tone={
                  urgency === 'overdue'
                    ? 'overdue'
                    : urgency === 'due_today'
                      ? 'due_today'
                      : urgency === 'completed'
                        ? 'connected'
                        : 'neutral'
                }
                label={
                  urgency === 'overdue'
                    ? 'Overdue'
                    : urgency === 'due_today'
                      ? 'Due Today'
                      : urgency === 'upcoming'
                        ? 'Upcoming'
                        : urgency === 'completed'
                          ? 'Completed'
                          : 'Cancelled'
                }
              />
              {task.is_recurring && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-semibold whitespace-nowrap">
                  <Repeat className="w-3 h-3 shrink-0" />
                  <span>{task.recurrence_rule || 'Recurring'}</span>
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold text-[#1A1A2E] leading-snug pt-1">{task.title}</h2>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShareOpen(true)}
              aria-label="Share task"
              className="min-h-[44px] px-3 rounded-[10px] border border-border bg-background text-xs font-semibold text-foreground flex items-center gap-1.5"
            >
              <Share2 className="w-4 h-4 shrink-0" />
              Share
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close task details"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-muted-foreground"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {actionError ? (
          <div
            role="alert"
            className="p-3 rounded-[10px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs font-semibold"
          >
            {actionError}
          </div>
        ) : null}

        {task.description && (
          <p className="text-sm text-[#47464C] bg-[#F8F9FA] border border-[#E2E8F0] rounded-[12px] p-3">
            {task.description}
          </p>
        )}

        <div className="bg-[#F8F9FA] border border-[#E2E8F0] rounded-[12px] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[#47464C]">Task Type</span>
            <span className="font-semibold text-[#1A1A2E] text-right">{typeLabel}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[#47464C]">Scheduled For</span>
            <span className="font-utility font-semibold text-[#1A1A2E] whitespace-nowrap">
              {formatShortDateTime(task.due_at)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[#47464C]">Assigned To</span>
            <span className="font-semibold text-[#1A1A2E] text-right">
              {task.assigned_to || 'Unassigned'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-2" aria-label="Task quick actions">
          <a
            href={entity.phone10 ? buildTelUrl(entity.phone10) : undefined}
            aria-disabled={!entity.phone10}
            tabIndex={entity.phone10 ? 0 : -1}
            onClick={(event) => {
              if (!entity.phone10) {
                event.preventDefault();
                return;
              }
              handleMobileCall();
            }}
            className={entity.phone10
              ? "min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#EEF2F6] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5 hover:bg-[#E2E8F0] active:scale-[0.98] transition-transform"
              : "min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F3F4F6] text-[#8A8A94] flex flex-col items-center justify-center gap-0.5 cursor-not-allowed"}
          >
            <Phone className="w-4 h-4 shrink-0" />
            <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Call</span>
          </a>

          <button
            type="button"
            disabled={!entity.phone10}
            onClick={handleMobileWhatsApp}
            className="min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#ECFDF5] text-[#059669] flex flex-col items-center justify-center gap-0.5 hover:bg-[#D1FAE5] active:scale-[0.98] transition-transform disabled:opacity-45 disabled:cursor-not-allowed"
            aria-label="Open WhatsApp"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span className="font-utility text-[11px] font-semibold whitespace-nowrap">WA</span>
          </button>

          <a
            href={directionsUrl ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open Maps"
            aria-disabled={!directionsUrl}
            tabIndex={directionsUrl ? 0 : -1}
            onClick={(event) => {
              if (!directionsUrl) event.preventDefault();
            }}
            className={directionsUrl
              ? "min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] text-[#1A1A2E] flex flex-col items-center justify-center gap-0.5 hover:bg-[#EEF2F6] active:scale-[0.98] transition-transform"
              : "min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#F8F9FA] border border-[#E2E8F0] text-[#8A8A94] flex flex-col items-center justify-center gap-0.5 cursor-not-allowed"}
          >
            <Navigation className="w-4 h-4 shrink-0" />
            <span className="font-utility text-[11px] font-semibold whitespace-nowrap">Maps</span>
          </a>

          <SnoozeMenu
            variant="button"
            triggerLayout="stacked"
            triggerClassName="w-full min-h-[48px] px-1 py-1.5 rounded-[10px] bg-[#1A1A2E] text-white flex flex-col items-center justify-center gap-0.5 hover:bg-[#2E3148] active:scale-[0.98] transition-transform"
            contentClassName="z-[200]"
            disabled={!canEditTasks || busy || isTerminalTaskStatus(liveTask?.status)}
            onSnooze={async (hours, options) => {
              if (!liveTask) return;
              setBusy(true);
              setActionError(null);
              try {
                await snoozeTask(liveTask.id, hours, options);
                onClose();
              } catch (error) {
                setActionError(
                  error instanceof Error
                    ? error.message
                    : 'The task could not be snoozed. Please try again.',
                );
              } finally {
                setBusy(false);
              }
            }}
          />

        </div>

        {taskSheetContacts.length > 0 ? (
          <section className="w-full overflow-hidden rounded-[12px] border border-[#E2E8F0] bg-white">
            {taskSheetContacts.length > 1 ? (
              <div className="px-3.5 pt-3">
                <h3 className="font-utility text-xs font-bold uppercase tracking-wider text-[#47464C]">
                  Contacts ({taskSheetContacts.length})
                </h3>
              </div>
            ) : null}
            <div className="divide-y divide-[#F1F5F9]">
              {taskSheetContacts.map((person) => (
                <div key={person.key} className="px-3.5 py-3">
                  {person.profileTarget ? (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate({
                          name: 'entity_profile',
                          entityType: person.profileTarget!.entityType,
                          entityId: person.profileTarget!.entityId,
                        })
                      }
                      className="w-full min-w-0 min-h-[44px] flex items-center gap-2 text-left"
                    >
                      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
                        <span
                          className={
                            person.isPrimary
                              ? 'text-base font-bold text-[#1A1A2E] leading-snug break-words'
                              : 'text-[15px] font-bold text-[#1A1A2E] leading-snug break-words'
                          }
                        >
                          {person.name}
                        </span>
                        <EntityBadge kind={person.badgeKind} subLabel={person.role} />
                        {person.profileTarget.entityType === 'lead' ? (
                          <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800">
                            {person.isPrimary ? 'Primary Lead' : 'Lead'}
                          </span>
                        ) : person.profileTarget.entityType === 'customer' ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-800">
                            Customer
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-1 text-[10px] font-bold text-violet-800">
                            <Briefcase className="h-3 w-3" />
                            {person.isPrimary ? 'Primary Pro' : 'Linked Pro'}
                          </span>
                        )}
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#47464C] shrink-0" />
                    </button>
                  ) : (
                    <div className="w-full min-w-0 min-h-[44px] flex items-center gap-2">
                      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-bold text-[#1A1A2E] leading-snug break-words">
                          {person.name}
                        </span>
                        <EntityBadge kind={person.badgeKind} subLabel={person.role} />
                      </div>
                    </div>
                  )}
                  {person.phones.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                      {person.phones.map((phone) => (
                        <MobilePhoneLink
                          key={`${person.key}:phone:${phone}`}
                          phone={phone}
                          target={person.callTargetBase}
                          onBeginCall={onBeginCall}
                          onOpenCallOutcome={onOpenCallOutcome}
                          displayText={formatPhoneDisplay(phone)}
                          className="inline-flex min-h-[44px] items-center py-1 font-utility text-[13px] font-semibold text-[#1A1A2E] underline decoration-[#C9A84C] underline-offset-2 active:opacity-70"
                        />
                      ))}
                    </div>
                  ) : (
                    <span className="inline-flex min-h-[44px] items-center text-xs text-[#8A8A94]">
                      No phone number
                    </span>
                  )}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {rescheduleOpen && (
          <div className="p-3.5 rounded-[12px] bg-[#F8F9FA] border border-[#E2E8F0] space-y-3">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#1A1A2E]">Reschedule Reason *</div>
              <div className="flex flex-wrap gap-1.5">
                {getRescheduleReasonSuggestions('').map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => setRescheduleReason(suggestion)} className="min-h-[44px] px-2.5 rounded-full border border-[#E2E8F0] bg-white text-xs font-medium text-[#1A1A2E]">
                    {suggestion}
                  </button>
                ))}
              </div>
              <textarea rows={2} value={rescheduleReason} onChange={(event) => setRescheduleReason(event.target.value)} placeholder="Why is this task being rescheduled?" className="w-full min-h-[72px] p-3 rounded-[10px] border border-[#E2E8F0] bg-white text-base" />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-[#1A1A2E] mb-1">New Date</label>
                <input
                  type="date"
                  value={dateStr}
                  onChange={(event) => setDateStr(event.target.value)}
                  className="w-full min-h-[48px] px-3 rounded-[10px] border border-[#E2E8F0] bg-white text-base"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#1A1A2E] mb-1">New Time</label>
                <input
                  type="time"
                  value={timeStr}
                  onChange={(event) => setTimeStr(event.target.value)}
                  className="w-full min-h-[48px] px-3 rounded-[10px] border border-[#E2E8F0] bg-white text-base"
                />
              </div>
            </div>
            <label className="flex items-center justify-between min-h-[44px] px-3 rounded-[10px] bg-white border border-[#E2E8F0]">
              <span className="text-sm font-medium text-[#1A1A2E]">Set Reminder Alarm</span>
              <input
                type="checkbox"
                checked={reminderOn}
                onChange={(event) => setReminderOn(event.target.checked)}
                className="w-5 h-5 accent-[#1A1A2E]"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleReschedule()}
              className="w-full min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base disabled:opacity-60"
            >
              Confirm Reschedule
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={() =>
              onOpenCallOutcome({
                entityType: entity.entityType,
                entityId: entity.entityId,
                entityName: entity.name,
                phone: entity.phone,
                taskId: task.id,
              })
            }
            className="min-h-[48px] rounded-[12px] border-[1.5px] border-[#E2E8F0] bg-white text-sm font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5"
          >
            <PhoneCall className="w-4 h-4 shrink-0" />
            <span>Log Call</span>
          </button>

          {canEditTasks ? (
            <button
              type="button"
              onClick={() => setRescheduleOpen((value) => !value)}
              className="min-h-[48px] rounded-[12px] border-[1.5px] border-[#E2E8F0] bg-white text-sm font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5"
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span>Reschedule</span>
            </button>
          ) : (
            <span className="min-h-[48px] rounded-[12px] border-[1.5px] border-[#E2E8F0] bg-[#F8F9FA] text-sm font-semibold text-[#8A8A94] flex items-center justify-center gap-1.5">
              <Calendar className="w-4 h-4 shrink-0" />
              <span>Read only</span>
            </span>
          )}

          {canEditTasks ? (
            task.status === TASK_STATUS_COMPLETED ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStatus(TASK_STATUS_PENDING)}
                className="col-span-2 min-h-[48px] rounded-[12px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
                <span>Reopen Task</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStatus(TASK_STATUS_CANCELLED)}
                  className="min-h-[48px] rounded-[12px] bg-[#FEF2F2] border border-[#FECACA] text-sm font-semibold text-[#DC2626] flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  <XCircle className="w-4 h-4 shrink-0" />
                  <span>Cancel Task</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenCompletionSheet({ entityType: entity.entityType, entityId: entity.entityId, entityName: entity.name, phone: entity.phone, taskId: task.id })}
                  className="min-h-[48px] rounded-[12px] bg-[#C9A84C] text-sm font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Complete Task</span>
                </button>
              </>
            )
          ) : null}
        </div>
      </div>
    </div>
      {waDialogOpen && entity.whatsappOptOutKnown && !entity.whatsappOptOut ? (
        <SendWhatsAppDialog
          open={waDialogOpen}
          onOpenChange={setWaDialogOpen}
          recipientName={entity.name}
          recipientPhone={entity.phone}
          leadId={entity.entityType === 'lead' ? entity.entityId : undefined}
          customerId={entity.entityType === 'customer' ? entity.entityId : undefined}
          professionalId={entity.entityType === 'professional' ? entity.entityId : undefined}
          sitePlusCode={entity.plusCode ?? undefined}
          siteLocation={entity.location ?? undefined}
          firmName={whatsappSettings?.showroom_name ?? undefined}
          assignedTo={task.assigned_to}
          contentClassName="z-[200]"
          overlayClassName="z-[199]"
          relatedEntityType={entity.entityType}
          relatedEntityId={entity.entityId}
        />
      ) : null}
      {liveTask ? (
        <ShareCrmDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          entityType="task"
          items={[{ id: liveTask.id, label: liveTask.title || 'Task' }]}
          canGrantAccess={(() => {
            const linkedLeadId = liveTask.lead_id ?? (isEntityTypeMatch(liveTask.related_entity_type, 'lead') ? liveTask.related_entity_id : null);
            const linkedLead = linkedLeadId ? taskSheetLeads.find((item) => item.id === linkedLeadId) : null;
            const linkedLeadAssignedTo =
              (linkedLead as { assigned_to?: string | null } | null)?.assigned_to ??
              (liveTask as { lead?: { assigned_to?: string | null } | null }).lead?.assigned_to;
            const actorName = String(profile?.full_name ?? '').trim().toLowerCase();
            const actorEmail = String(profile?.email ?? '').trim().toLowerCase();
            const actorId = String(user?.id ?? '').trim().toLowerCase();
            const matchesActor = (value: string | null | undefined) => {
              const normalized = String(value ?? '').trim().toLowerCase();
              return normalized.length > 0 && (normalized === actorName || normalized === actorEmail || normalized === actorId);
            };
            return canActorGrantShareAccess({
              actor: {
                role,
                isActive: true,
                isLeadOwner: matchesActor(linkedLeadAssignedTo),
                isTaskAssignee: matchesActor(liveTask.assigned_to),
                isTaskCreator: matchesActor(liveTask.created_by),
              },
              entityType: 'task',
              isLeadLinkedTask: Boolean(linkedLeadId),
            });
          })()}
        />
      ) : null}
    </>
  );
};

/* -------------------------------------------------------------------------- */
/* Call outcome sheet (z-50)                                                  */
/* -------------------------------------------------------------------------- */

export const CallOutcomeSheet: React.FC<{
  open: boolean;
  mode?: 'call' | 'complete';
  openedAfterCall: boolean;
  target: MobileCallTarget | null;
  onDismiss: () => void;
  onBeginCall?: (target: MobileCallTarget) => void;
  onTaskClosed?: (taskId: string) => void;
  onLeadLifecycleAction?: (
    action: 'convert' | 'lost',
    leadId: string,
    handoff: PendingTaskCompletionHandoff,
  ) => void;
}> = ({ open, mode = 'call', openedAfterCall, target, onDismiss, onBeginCall, onTaskClosed, onLeadLifecycleAction }) => {
  const { toast } = useToast();
  const { leads } = useLeads();
  const { tasks, updateTask, runTaskLifecycleAction, createNextRecurringInstance, addTask } = useTasks();
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { options: activeStaffOptions } = useActiveStaffOptions();
  const { logActivity } = useLogActivity();
  const { defaultRemindersEnabled } = useSystemSettings();
  const { profile, user } = useAuth();
  const staffName = resolveSafeStaffName(null, profile?.full_name ?? null);
  const { hasPermission } = usePermissions();
  const control = useControlPanelView();

  /** Writing a task needs `tasks.edit` — a read-only role never writes one. */
  const canEditTasks = hasPermission('tasks.edit');

  /**
   * "Tomorrow 10 AM" — recomputed every time the sheet opens.
   *
   * It used to be computed once at mount, so a sheet opened after midnight
   * still pointed at yesterday.
   */
  const [defaultTomorrow, setDefaultTomorrow] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(10, 0, 0, 0);
    return date.toISOString();
  });

  const [outcome, setOutcome] = useState<CallOutcomeValue>('');
  const [note, setNote] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [createAdHocFollowUp, setCreateAdHocFollowUp] = useState(false);
  const [nextStep, setNextStep] = useState<'create' | 'none' | 'convert' | 'lost' | 'convert_to_deal'>('create');
  const [followUpTaskType, setFollowUpTaskType] = useState('');
  const [followUpAssignee, setFollowUpAssignee] = useState('');
  const [followUpTitle, setFollowUpTitle] = useState('');
  const followUpTitleTouchedRef = useRef(false);
  const taskTypeTouchedRef = useRef(false);
  const assigneeTouchedRef = useRef(false);
  const reminderTouchedRef = useRef(false);
  const followUpTaskIdRef = useRef<string | null>(null);
  // A call that is not attached to a task must never close the task by
  // accident — the default is "keep it open".
  const [taskAction, setTaskAction] = useState<CallOutcomeAction>('keep_open');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [snoozePreset, setSnoozePreset] = useState<'1h' | '4h' | 'tomorrow' | 'custom'>(
    'tomorrow',
  );
  const [dateStr, setDateStr] = useState(() => toIstDateInputValue(defaultTomorrow));
  const [timeStr, setTimeStr] = useState('10:00');
  const [reminderAlarm, setReminderAlarm] = useState<boolean>(defaultRemindersEnabled);
  const [busy, setBusy] = useState(false);
  const taskTypeOptions = control.taskTypes.filter((option) => !option.value.startsWith('KIT'));
  const defaultFollowUpOption = taskTypeOptions.find((option) => option.isDefault) ?? taskTypeOptions[0];
  const defaultFollowUpType = defaultFollowUpOption?.value ?? '';
  const defaultFollowUpLabel = defaultFollowUpOption?.label ?? '';
  const [selectedOpenTaskId, setSelectedOpenTaskId] = useState<string | null | undefined>(undefined);
  const existingOpenTasks = target && !target.taskId
    ? findExistingOpenTasksForEntity(tasks, target.entityType, target.entityId)
    : [];
  const callerOpenTasks = target && !target.taskId
    ? findCallerOpenTasksForEntity(tasks, target.entityType, target.entityId, {
        userId: user?.id,
        profileId: profile?.id,
        fullName: profile?.full_name,
        email: profile?.email,
      })
    : [];
  const autoSelectedTaskId = target
    ? resolveInitialCallOutcomeTaskId({
        targetTaskId: target.taskId,
        sourceTaskId: target.sourceTaskId,
        callerOpenTasks,
      })
    : null;
  const resolvedSelectedOpenTaskId =
    selectedOpenTaskId === undefined ? autoSelectedTaskId : selectedOpenTaskId;
  const effectiveTaskId = target?.taskId ?? resolvedSelectedOpenTaskId;
  const targetTask = effectiveTaskId
    ? tasks.find((item) => item.id === effectiveTaskId) ?? null
    : null;
  const targetTaskReminder = targetTask?.reminder;
  const hasTargetTask = Boolean(targetTask);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  /**
   * The sub-steps of a save that already succeeded.
   *
   * A retry after a failed `logActivity` must never run `updateTask` a second
   * time — the completed steps are remembered until the sheet is closed.
   */
  const completedStepsRef = useRef<Set<string>>(new Set());

  const openSessionKey =
    open && target
      ? `${mode}:${target.taskId ?? 'no-task'}:${target.sourceTaskId ?? ''}:${target.entityType}:${target.entityId}`
      : null;
  const latestInitRef = useRef({
    mode,
    target,
    targetTask,
    canEditTasks,
    defaultRemindersEnabled,
    staffName,
    defaultFollowUpType,
    defaultFollowUpLabel,
    userId: user?.id,
    profileId: profile?.id,
    profileName: profile?.full_name,
    profileEmail: profile?.email,
  });
  latestInitRef.current = {
    mode,
    target,
    targetTask,
    canEditTasks,
    defaultRemindersEnabled,
    staffName,
    defaultFollowUpType,
    defaultFollowUpLabel,
    userId: user?.id,
    profileId: profile?.id,
    profileName: profile?.full_name,
    profileEmail: profile?.email,
  };

  useEffect(() => {
    if (!openSessionKey) return;
    const init = latestInitRef.current;
    const initTarget = init.target;
    if (!initTarget) return;

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    const tomorrowIso = tomorrow.toISOString();
    setDefaultTomorrow(tomorrowIso);
    setNote('');
    setOutcome('');
    setSelectedOpenTaskId(undefined);
    const initCallerOpenTasks = initTarget && !initTarget.taskId
      ? findCallerOpenTasksForEntity(
          tasksRef.current,
          initTarget.entityType,
          initTarget.entityId,
          {
            userId: init.userId,
            profileId: init.profileId,
            fullName: init.profileName,
            email: init.profileEmail,
          },
        )
      : [];
    const initialResolvedTaskId = resolveInitialCallOutcomeTaskId({
      targetTaskId: initTarget.taskId,
      sourceTaskId: initTarget.sourceTaskId,
      callerOpenTasks: initCallerOpenTasks,
    });
    const initialTask = initialResolvedTaskId
      ? tasksRef.current.find((item) => item.id === initialResolvedTaskId) ?? null
      : null;
    setTaskAction(
      init.mode === 'complete'
        ? 'complete'
        : (initTarget.taskId || initialTask) && init.canEditTasks
          ? 'reschedule'
          : 'keep_open',
    );
    setRescheduleReason('');
    setCreateAdHocFollowUp(false);
    const initialLeadId = initTarget.entityType === 'lead'
      ? initTarget.entityId
      : initialTask?.lead_id ??
        (initialTask?.related_entity_type === 'lead' ? initialTask.related_entity_id : null);
    const requiresLeadNextStep = Boolean(
      initialTask &&
      initialLeadId &&
      isLeadOnlyOpenNonRecurringTask(initialTask, tasksRef.current, initialLeadId),
    );
    setNextStep(requiresLeadNextStep ? 'create' : 'none');
    setFollowUpTaskType(init.defaultFollowUpType);
    setFollowUpAssignee(init.staffName ?? "");
    setFollowUpTitle(
      init.defaultFollowUpLabel
        ? getDefaultFollowUpTaskTitle(init.defaultFollowUpLabel, initTarget.entityName)
        : '',
    );
    followUpTitleTouchedRef.current = false;
    taskTypeTouchedRef.current = false;
    assigneeTouchedRef.current = false;
    reminderTouchedRef.current = false;
    followUpTaskIdRef.current = null;
    setSnoozePreset('tomorrow');
    setDateStr(toIstDateInputValue(tomorrowIso));
    setTimeStr('10:00');
    setReminderAlarm(
      init.mode === 'call' && initialTask
        ? (initialTask.reminder ?? init.defaultRemindersEnabled)
        : init.defaultRemindersEnabled,
    );
    setSaveError(null);
    setBusy(false);
    completedStepsRef.current = new Set();
  }, [openSessionKey]);

  // Late Control Panel and profile values seed untouched controls only.
  useEffect(() => {
    if (!open || followUpTaskType || !defaultFollowUpType || taskTypeTouchedRef.current) return;
    setFollowUpTaskType(defaultFollowUpType);
    if (!followUpTitleTouchedRef.current && defaultFollowUpLabel) {
      setFollowUpTitle(getDefaultFollowUpTaskTitle(defaultFollowUpLabel, target?.entityName ?? ''));
    }
  }, [open, followUpTaskType, defaultFollowUpType, defaultFollowUpLabel, target?.entityName]);

  useEffect(() => {
    if (!open || assigneeTouchedRef.current || !staffName) return;
    setFollowUpAssignee((current) => (current === staffName ? current : staffName));
  }, [open, staffName]);

  useEffect(() => {
    if (!open || reminderTouchedRef.current) return;
    const nextReminder =
      taskAction === 'reschedule' && hasTargetTask
        ? (targetTaskReminder ?? defaultRemindersEnabled)
        : defaultRemindersEnabled;
    setReminderAlarm((current) => (current === nextReminder ? current : nextReminder));
  }, [open, taskAction, hasTargetTask, targetTaskReminder, defaultRemindersEnabled]);

  if (!open || !target) return null;

  const scheduledIso = combineDateAndTime(dateStr, timeStr);
  const earliestOpenDueLabel = existingOpenTasks.length > 0
    ? formatFollowUpDueDateShort(existingOpenTasks[0].due_date)
    : null;
  const outcomeLabel =
    control.outcomes.find((option) => option.value === outcome)?.label ?? outcome;
  const liveTask = targetTask;
  const safeStaffOptions = activeStaffOptions.filter((option) => isSafeStaffName(option.name));
  const assigneeOptions = staffName && safeStaffOptions.some((option) => option.name === staffName)
    ? safeStaffOptions
    : staffName
      ? [{ id: 'current-staff', name: staffName, label: staffName }, ...safeStaffOptions]
      : safeStaffOptions;
  const linkedLeadId = target.entityType === 'lead'
    ? target.entityId
    : liveTask?.lead_id ?? (liveTask?.related_entity_type === 'lead' ? liveTask.related_entity_id : null);
  const liveLead = linkedLeadId ? leads.find((lead) => lead.id === linkedLeadId) ?? null : null;
  const lifecycleOptions = getLeadCompletionLifecycleOptions(
    liveLead,
    hasPermission('leads.convert'),
  );
  // Convert to Deal is offered for every task completion that has a linked
  // lead. It completes the task through the shared lifecycle RPC, so it also
  // works offline through the task_action outbox queue.
  const canConvertToDealOption = Boolean(
    effectiveTaskId && canEditTasks && taskAction === 'complete' && linkedLeadId &&
    (!liveLead || isLeadEligibleForDealReady(liveLead)),
  );
  const convertToDealDisabled = Boolean(outcome) && outcome !== OUTCOME_OPTIONS[0];
  const leadNextStepOptions: Array<{ value: 'create' | 'convert' | 'lost' | 'convert_to_deal'; label: string }> = [
    { value: 'create', label: 'Create Next Task' },
    ...(lifecycleOptions.canConvertToCustomer
      ? [{ value: 'convert' as const, label: 'Convert to Customer' }]
      : []),
    ...(lifecycleOptions.canMarkLost
      ? [{ value: 'lost' as const, label: 'Mark as Lost' }]
      : []),
    ...(canConvertToDealOption
      ? [{ value: 'convert_to_deal' as const, label: 'Convert to Deal' }]
      : []),
  ];
  const leadOnlyOpenTask = Boolean(
    linkedLeadId && liveTask && isLeadOnlyOpenNonRecurringTask(liveTask, tasks, linkedLeadId),
  );
  const shouldCreateFollowUp = canEditTasks && (effectiveTaskId
    ? taskAction === 'complete' && nextStep === 'create'
    : createAdHocFollowUp);
  const shouldHandoffTaskCompletion = Boolean(
    effectiveTaskId && canEditTasks && taskAction === 'complete' &&
    (nextStep === 'convert' || nextStep === 'lost') && linkedLeadId,
  );

  const handleOpenTaskSelectChange = (value: string) => {
    const nextTaskId = value ? value : null;
    setSelectedOpenTaskId(nextTaskId);
    setSaveError(null);
    setTaskAction(nextTaskId && canEditTasks ? 'reschedule' : 'keep_open');
    const chosenTask = nextTaskId
      ? tasksRef.current.find((item) => item.id === nextTaskId) ?? null
      : null;
    if (!chosenTask) {
      setNextStep('none');
      setRescheduleReason('');
      setReminderAlarm(defaultRemindersEnabled);
      return;
    }
    const linkedLeadForTask = target.entityType === 'lead'
      ? target.entityId
      : chosenTask.lead_id ??
        (isEntityTypeMatch(chosenTask.related_entity_type, 'lead') ? chosenTask.related_entity_id : null);
    const requiresLeadNextStep = Boolean(
      linkedLeadForTask &&
      isLeadOnlyOpenNonRecurringTask(chosenTask, tasksRef.current, linkedLeadForTask),
    );
    setNextStep(requiresLeadNextStep ? 'create' : 'none');
    setReminderAlarm(chosenTask.reminder ?? defaultRemindersEnabled);
  };

  const taskActions: { value: CallOutcomeAction; label: string }[] = [
    ...(mode === 'call' ? [{ value: 'keep_open' as const, label: 'Keep Open' }] : []),
    { value: 'reschedule', label: 'Reschedule' },
    { value: 'complete', label: 'Complete' },
    { value: 'cancel', label: 'Cancel' },
  ];

  const applyPreset = (preset: '1h' | '4h' | 'tomorrow' | 'custom') => {
    setSnoozePreset(preset);
    if (preset === '1h') {
      const date = new Date(Date.now() + 60 * 60 * 1000);
      setDateStr(toIstDateInputValue(date));
      setTimeStr(toIstTimeInputValue(date));
      if (!shouldCreateFollowUp) setTaskAction('reschedule');
    } else if (preset === '4h') {
      const date = new Date(Date.now() + 4 * 60 * 60 * 1000);
      setDateStr(toIstDateInputValue(date));
      setTimeStr(toIstTimeInputValue(date));
      if (!shouldCreateFollowUp) setTaskAction('reschedule');
    } else if (preset === 'tomorrow') {
      setDateStr(toIstDateInputValue(defaultTomorrow));
      setTimeStr('10:00');
      if (!shouldCreateFollowUp) setTaskAction('reschedule');
    }
  };

  const handleSave = async () => {
    if (!target) return;
    if (!staffName || ["system", "staff"].includes(staffName.toLowerCase())) {
      setSaveError("Your staff profile must have a valid full name before saving this task action.");
      return;
    }
    // The outcome is never preselected — the user has to say what happened.
    if (!outcome) {
      setSaveError('Pick a call outcome before saving.');
      return;
    }
    if (effectiveTaskId && canEditTasks && taskAction === 'complete' && leadOnlyOpenTask && !['create', 'convert', 'lost', 'convert_to_deal'].includes(nextStep)) {
      setSaveError('Choose a required next step before completing this lead task.');
      return;
    }
    if (effectiveTaskId && canEditTasks && taskAction === 'complete' && nextStep === 'convert_to_deal') {
      if (convertToDealDisabled) {
        setSaveError('Convert to Deal needs a successful outcome.');
        return;
      }
      if (!linkedLeadId) {
        setSaveError('This task has no linked lead to convert.');
        return;
      }
    }
    if (shouldCreateFollowUp) {
      const followUpValidation = validateFutureFollowUpDateTime(dateStr, timeStr);
      if (isInvalidFollowUpValidation(followUpValidation)) { setSaveError(followUpValidation.message); return; }
      if (!followUpTaskType) { setSaveError('Choose a follow-up task type.'); return; }
      if (!isSafeStaffName(followUpAssignee)) { setSaveError('Choose an active staff member with a valid full name.'); return; }
      if (!followUpTitle.trim()) { setSaveError('Enter a follow-up task title.'); return; }
      if (!dateStr.trim()) { setSaveError('Choose a follow-up date.'); return; }
    }
    if (effectiveTaskId && canEditTasks && taskAction === 'reschedule') {
      const rescheduleValidation = validateFutureFollowUpDateTime(dateStr, timeStr);
      if (isInvalidFollowUpValidation(rescheduleValidation)) { setSaveError(rescheduleValidation.message); return; }
      if (!hasValidTaskReschedule(rescheduleReason, dateStr)) {
        setSaveError(!rescheduleReason.trim() ? 'Enter a reschedule reason before saving.' : 'Pick a date before saving the reschedule.');
        return;
      }
    }
    if (shouldHandoffTaskCompletion && !onLeadLifecycleAction) {
      setSaveError('The lead action could not be opened. Please try again.');
      return;
    }
    if (
      shouldHandoffTaskCompletion &&
      onLeadLifecycleAction &&
      effectiveTaskId &&
      linkedLeadId &&
      (nextStep === 'convert' || nextStep === 'lost')
    ) {
      const eligible = nextStep === 'convert'
        ? lifecycleOptions.canConvertToCustomer
        : lifecycleOptions.canMarkLost;
      if (!eligible) {
        setSaveError('This lead action is no longer available. Refresh and try again.');
        return;
      }
      const noteText = note.trim();
      const completionStatus = outcome === OUTCOME_OPTIONS[0] ? 'success' : 'unsuccessful';
      const attemptCount =
        ((liveTask as unknown as { attempt_count?: number } | null)?.attempt_count ?? 0) + 1;
      onDismiss();
      onLeadLifecycleAction(nextStep, linkedLeadId, {
        taskId: effectiveTaskId,
        taskTitle: liveTask?.title ?? target.entityName,
        isRecurring: liveTask?.is_recurring ?? false,
        leadId: linkedLeadId,
        lifecycleAction: nextStep,
        outcome,
        outcomeLabel,
        notes: noteText,
        completionStatus,
        attemptCount,
      });
      return;
    }
    setBusy(true);
    setSaveError(null);
    const steps = completedStepsRef.current;
    try {
      const noteText = note.trim();
      const nowIso = new Date().toISOString();
      const completionStatus = outcome === OUTCOME_OPTIONS[0] ? 'success' : 'unsuccessful';
      const attemptCount = ((liveTask as unknown as { attempt_count?: number } | null)?.attempt_count ?? 0) + 1;
      const convertToDeal = taskAction === 'complete' && nextStep === 'convert_to_deal' && Boolean(linkedLeadId);
      const nextActionType = taskAction === 'reschedule'
        ? 'reschedule'
        : shouldCreateFollowUp
          ? 'follow_up'
          : convertToDeal ? 'convert_to_deal' : null;
      const nextActionPayload = taskAction === 'reschedule'
        ? { due_date: dateStr, due_time: timeStr }
        : shouldCreateFollowUp
          ? { due_date: dateStr, due_time: timeStr, task_type: followUpTaskType, assigned_to: followUpAssignee }
          : convertToDeal ? { source: 'mobile_call_outcome' } : null;

      // The lifecycle RPC owns task state, outcome activity, entity activity
      // and optional child creation in one idempotent transaction.
      if (effectiveTaskId && canEditTasks && taskAction !== 'keep_open' && !shouldHandoffTaskCompletion) {
        const action = taskAction === 'reschedule' ? 'outcome_reschedule' : taskAction;
        const lifecycleInput = buildMobileTaskLifecycleInput({
          action,
          taskId: effectiveTaskId,
          completionStatus,
          completionOutcome: outcome,
          outcomeNotes: noteText,
          newDueDate: taskAction === 'reschedule' ? dateStr : null,
          newDueTime: taskAction === 'reschedule' ? timeStr : null,
          rescheduleReason: taskAction === 'reschedule' ? rescheduleReason.trim() : null,
          rescheduleReminder: taskAction === 'reschedule' ? { reminder: reminderAlarm } : null,
          nextActionType: convertToDeal ? 'convert_to_deal' : taskAction,
          nextActionPayload,
          dealReady: convertToDeal,
          followUp: shouldCreateFollowUp ? {
            title: followUpTitle.trim(),
            type: followUpTaskType,
            assignedTo: followUpAssignee,
            dueDate: dateStr,
            dueTime: timeStr,
            reminder: reminderAlarm,
          } : null,
          createNextRecurring: !convertToDeal,
        });
        if (!isOnline) {
          const queued = enqueue({
            clientMutationId: createTaskMutationId('outbox-task'),
            kind: 'task_action',
            label: `Save task outcome · ${liveTask?.title ?? target.entityName}`,
            payload: { taskId: effectiveTaskId, action, lifecycleInput },
          });
          if (queued.status === 'full') {
            setSaveError('The offline queue is full. Reconnect and sync before adding more.');
            return;
          }
          toast({
            title: 'Saved offline',
            description: 'The task outcome is stored on this device and will sync automatically.',
          });
          if (taskAction === 'complete' || taskAction === 'cancel') onTaskClosed?.(effectiveTaskId);
          onDismiss();
          return;
        }

        await runTaskLifecycleAction({
          ...lifecycleInput,
          clientMutationId: createTaskMutationId('mobile-task'),
        });
        if (taskAction === 'complete' || taskAction === 'cancel') onTaskClosed?.(effectiveTaskId);
        toast({
          title: taskAction === 'cancel' ? 'Task cancelled' : taskAction === 'reschedule' ? 'Task rescheduled' : 'Task completed',
          description: shouldCreateFollowUp ? 'Follow-up task created.' : undefined,
        });
        onDismiss();
        return;
      }

      // 1 — write the outcome onto the live task. A retry never repeats a
      //     step that already succeeded.
      if (effectiveTaskId && canEditTasks && !steps.has('task_update')) {
        const updates: Partial<TaskInsert> & { completed_at?: string | null; snoozed_until?: string | null } = {
          completion_outcome: outcome,
          completion_notes: noteText || null,
          completion_status: completionStatus,
          attempt_count: attemptCount,
          last_attempt_at: nowIso,
          next_action_type: nextActionType,
          next_action_payload: nextActionPayload,
        };
        if (taskAction === 'complete' && !shouldHandoffTaskCompletion) {
          updates.closed_at = nowIso;
          updates.closed_by = user?.id ?? null;
        }

        if (taskAction === 'reschedule') {
          // A reschedule without a date is not a reschedule.
          if (!dateStr.trim()) {
            setSaveError('Pick a date before saving the reschedule.');
            return;
          }
          updates.due_date = dateStr;
          updates.due_time = timeStr;
          updates.reminder = reminderAlarm;
          updates.custom_reminder_at = null;
          updates.snoozed_until = null;
          updates.reschedule_reason = rescheduleReason.trim();
          updates.reschedule_count = (liveTask?.reschedule_count ?? 0) + 1;
          if (liveTask?.status === TASK_STATUS_COMPLETED) {
            updates.status = TASK_STATUS_PENDING;
            updates.completed_at = null;
          }
        }

        await updateTask(effectiveTaskId, updates);
        steps.add('task_update');
      }

      // 2 — complete or cancel the task through the shared helper. The
      //     Postgres task trigger dismisses linked reminders transactionally.
      if (
        effectiveTaskId &&
        canEditTasks &&
        (taskAction === 'complete' || taskAction === 'cancel') &&
        !shouldHandoffTaskCompletion &&
        !steps.has('task_status')
      ) {
        const actionOutcome: { error: string | null } = { error: null };
        const actionDeps: TaskActionDeps = {
          updateTask,
          createNextRecurringInstance,
          onError: (message: string) => {
            actionOutcome.error = message;
          },
        };
        const taskTarget = {
          id: effectiveTaskId,
          is_recurring: liveTask?.is_recurring ?? false,
          status: liveTask?.status ?? null,
        };
        const result =
          taskAction === 'complete'
            ? await completeTaskWithRecurrence(taskTarget, actionDeps)
            : await cancelTaskWithCleanup(taskTarget, actionDeps);
        if (!result.ok) {
          setSaveError(
            result.error ?? actionOutcome.error ?? 'The task could not be updated.',
          );
          return;
        }
        steps.add('task_status');
      }

      // 2 — record the submitted outcome on the task trail using the
      // Desktop event name and metadata shape.
      if (effectiveTaskId && canEditTasks && !steps.has('outcome_activity')) {
        await logTaskActivity(effectiveTaskId, 'outcome_recorded', {
          outcome,
          completion_status: completionStatus,
          notes: noteText,
          attempt_count: attemptCount,
        } as Json, staffName, user?.id ?? null);
        steps.add('outcome_activity');
      }

      if (effectiveTaskId && canEditTasks && taskAction === 'complete' && !shouldHandoffTaskCompletion && !steps.has('closed_activity')) {
        await logTaskActivity(effectiveTaskId, 'closed', {
          closed_by: user?.id ?? null,
          closed_at: nowIso,
          outcome,
        } as Json, staffName, user?.id ?? null);
        steps.add('closed_activity');
      }

      if (effectiveTaskId && canEditTasks && taskAction === 'cancel' && !steps.has('cancelled_activity')) {
        await logTaskActivity(effectiveTaskId, 'cancelled', {
          cancelled_by: user?.id ?? null,
          cancelled_at: nowIso,
          outcome,
        } as Json, staffName, user?.id ?? null);
        steps.add('cancelled_activity');
      }

      // 3 — record the reschedule on the task trail.
      if (
        effectiveTaskId &&
        canEditTasks &&
        taskAction === 'reschedule' &&
        !steps.has('reschedule_activity')
      ) {
        await logTaskActivity(
          effectiveTaskId,
          'rescheduled',
          {
            old_value: {
              due_date: liveTask?.due_date ?? null,
              due_time: liveTask?.due_time ?? null,
            },
            new_value: { due_date: dateStr, due_time: timeStr },
            reason: rescheduleReason.trim(),
            reschedule_count: (liveTask?.reschedule_count ?? 0) + 1,
          },
          staffName,
          user?.id ?? null,
        );
        steps.add('reschedule_activity');
      }

      // 4 — create a follow-up only after the parent task status is saved.
      // addTask writes the canonical staff full_name and its tasks INSERT
      // enters the existing notify_automation_engine() database trigger path.
      if (shouldCreateFollowUp) {
        // The helper caches the inserted id in a ref. If task/activity logging
        // below fails, a retry resumes without inserting a duplicate task.
        const newTaskId = await createFollowUpTaskOnce(followUpTaskIdRef, () =>
          addTask({
            ...buildFollowUpTaskPayload({
              title: followUpTitle,
              type: followUpTaskType,
              assignedTo: followUpAssignee,
              createdBy: staffName,
              dueDate: dateStr,
              dueTime: timeStr,
              reminder: reminderAlarm,
              entityType: target.entityType,
              entityId: target.entityId,
            }),
            parent_task_id: effectiveTaskId ?? null,
          }),
        );
        steps.add('followup_task');

        if (!steps.has('followup_task_activity')) {
          await logTaskActivity(newTaskId, 'created', {
            source: 'mobile_task_completion',
            parent_task_id: effectiveTaskId ?? null,
            task_type: followUpTaskType,
            assigned_to: followUpAssignee,
            due_date: dateStr,
            due_time: timeStr,
            reminder: reminderAlarm,
            related_entity_type: target.entityType,
            related_entity_id: target.entityId,
          } as Json, staffName, user?.id ?? null);
          steps.add('followup_task_activity');
        }

        if (effectiveTaskId && !steps.has('followup_parent_activity')) {
          await logTaskActivity(effectiveTaskId, 'follow_up_created', {
            new_task_id: newTaskId,
            new_task_title: followUpTitle.trim(),
            due_date: dateStr,
          } as Json, staffName, user?.id ?? null);
          steps.add('followup_parent_activity');
        }
        // addTask already calls the shared syncTaskReminder(data) mirror,
        // which creates/deletes the task-scoped row. A second insert here
        // would race that upsert and could duplicate the bell alarm.
      }

      // 5 — log the call or the task completion on the entity timeline.
      if (!steps.has('log_activity')) {
        await logActivity({
          lead_id: linkedLeadId ?? (target.entityType === 'lead' ? target.entityId : undefined),
          customer_id: target.entityType === 'customer' ? target.entityId : undefined,
          activity_type: (effectiveTaskId && canEditTasks ? 'task_outcome_recorded' : 'phone_call') as ActivityType,
          activity_category: effectiveTaskId && canEditTasks ? 'task' : 'communication',
          title: effectiveTaskId && canEditTasks
            ? taskAction === 'reschedule'
              ? `Task Rescheduled: ${liveTask?.title ?? target.entityName} — ${rescheduleReason.trim()}`
              : `${taskAction === 'complete' ? 'Task Closed' : taskAction === 'cancel' ? 'Task Cancelled' : 'Task Outcome Recorded'}: ${liveTask?.title ?? target.entityName} — ${outcomeLabel}`
            : `Call logged — ${outcomeLabel}`,
          description: noteText || undefined,
          is_manual: false,
          metadata: {
            task_id: effectiveTaskId ?? null,
            follow_up_task_id: followUpTaskIdRef.current,
            outcome,
            task_action: taskAction,
            next_step: nextStep,
            completion_status: completionStatus,
            attempt_count: attemptCount,
            notes: noteText,
            reason: taskAction === 'reschedule' ? rescheduleReason.trim() : null,
            old_due_date: taskAction === 'reschedule' ? liveTask?.due_date ?? null : null,
            new_due_date: taskAction === 'reschedule' ? dateStr : null,
            scheduled_at: scheduledIso,
          },
          related_entity_type: effectiveTaskId && canEditTasks ? 'task' : target.entityType,
          related_entity_id: effectiveTaskId && canEditTasks ? effectiveTaskId : target.entityId,
        });
        try {
          if (user) {
            const isCallEvent = !(effectiveTaskId && canEditTasks);
            await logToStaffActivity(
              'log_call',
              user.email || '',
              user.id,
              isCallEvent
                ? `Call logged — ${outcomeLabel}`
                : `Task outcome recorded — ${outcomeLabel}`,
              effectiveTaskId && canEditTasks ? 'task' : target.entityType,
              effectiveTaskId && canEditTasks ? effectiveTaskId : target.entityId,
              {
                task_id: effectiveTaskId ?? null,
                lead_id: linkedLeadId ?? (target.entityType === 'lead' ? target.entityId : null),
                related_entity_type: effectiveTaskId && canEditTasks ? target.entityType : null,
                related_entity_id: effectiveTaskId && canEditTasks ? target.entityId : null,
                outcome,
                task_action: taskAction,
              },
            );
          }
        } catch (staffLogError) {
          console.warn('[mobile call outcome] Staff activity mirror failed.', staffLogError);
        }
        steps.add('log_activity');
      }

      if (
        effectiveTaskId &&
        canEditTasks &&
        (taskAction === 'complete' || taskAction === 'cancel')
      ) {
        onTaskClosed?.(effectiveTaskId);
      }
      onDismiss();
    } catch (error) {
      // The sheet stays open and the reason is shown inline — a silent
      // failure looked like a successful save. The steps that already
      // succeeded are remembered, so a retry does not repeat them.
      setSaveError(
        error instanceof Error
          ? error.message
          : 'The call could not be saved. Please try again in a moment.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'complete' ? 'Complete Task' : 'Log Call Outcome'}
        className="w-full bg-white rounded-t-[20px] max-h-[95dvh] flex flex-col"
      >
        {/* Sheet Header */}
        <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="font-utility text-[11px] font-bold uppercase tracking-wider text-[#059669]">
              {mode === 'complete' ? 'Task Completion' : openedAfterCall ? 'Opened after call' : 'Call Log'}
            </div>
            <h2 className="text-base font-bold text-[#1A1A2E] leading-tight truncate">
              {mode === 'complete' ? 'Complete Task' : 'Log Call Outcome'}
            </h2>
            <div className="font-utility text-xs text-[#47464C] truncate">{target.entityName}</div>
            <MobilePhoneLink
              phone={target.phone}
              target={{
                entityType: target.entityType,
                entityId: target.entityId,
                entityName: target.entityName,
                taskId: effectiveTaskId,
              }}
              onBeginCall={onBeginCall}
              className="font-utility text-xs text-[#47464C]"
            />
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="min-h-[44px] px-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-xs font-semibold text-[#47464C] whitespace-nowrap shrink-0"
          >
            Not now
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 py-2.5 space-y-2.5">
          {saveError ? (
            <div
              role="alert"
              className="p-3 rounded-[10px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs font-semibold"
            >
              {saveError}
            </div>
          ) : null}

          {!target.taskId && callerOpenTasks.length > 0 ? (
            <div className="space-y-1.5 rounded-[12px] border border-border bg-muted/40 p-3">
              <label htmlFor="call-outcome-task-select" className="block text-xs font-bold text-foreground">
                Which task is this call for?
              </label>
              <select
                id="call-outcome-task-select"
                aria-label="Select open task for this call"
                value={effectiveTaskId ?? ''}
                onChange={(event) => handleOpenTaskSelectChange(event.target.value)}
                className="min-h-[44px] w-full rounded-[10px] border border-border bg-background px-3 text-base text-foreground"
              >
                <option value="">Log call only</option>
                {callerOpenTasks.map((openTask) => {
                  const dueLabel = formatFollowUpDueDateShort(openTask.due_date);
                  return (
                    <option key={openTask.id} value={openTask.id}>
                      Update open task: {openTask.title || 'Untitled task'}
                      {dueLabel ? ` · ${dueLabel}` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          ) : null}

          {/* Outcome list — one per row so the full label is never truncated */}
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-[#1A1A2E]">Call Outcome</div>
            <div className="grid grid-cols-1 gap-1.5">
              {control.outcomes.map((option) => {
                const active = outcome === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => {
                      setOutcome(option.value);
                      if (option.value !== OUTCOME_OPTIONS[0] && nextStep === 'convert_to_deal') {
                        setNextStep(leadOnlyOpenTask ? 'create' : 'none');
                      }
                    }}
                    className={`min-h-[44px] px-2.5 rounded-[12px] border text-sm font-semibold flex items-center justify-between gap-2 text-left transition-colors ${
                      active
                        ? 'bg-[#1A1A2E] text-white border-[#1A1A2E]'
                        : 'bg-white text-[#1A1A2E] border-[#E2E8F0]'
                    }`}
                  >
                    <span className="break-words">{option.label}</span>
                    {active ? <Check className="w-4 h-4 shrink-0 text-[#C9A84C]" /> : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 16px Quick Note Textarea */}
          <div>
            <label htmlFor="call-quick-note" className="block text-xs font-bold text-[#1A1A2E] mb-1">
              Quick Note
            </label>
            <textarea
              id="call-quick-note"
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Discussed slab lot availability, client feedback..."
              className="w-full px-3 py-2 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D] focus:outline-none focus:border-[#1A1A2E]"
            />
          </div>

          {/* 4-way Task Action — hidden for a role that may not write tasks. */}
          {effectiveTaskId && canEditTasks ? (
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[#1A1A2E]">Task Action</div>
              <div className="grid grid-cols-2 gap-1.5">
                {taskActions.map((action) => {
                  const active = taskAction === action.value;
                  return (
                    <button
                      key={action.value}
                      type="button"
                      onClick={() => {
                        setTaskAction(action.value);
                        setReminderAlarm(
                          action.value === 'reschedule'
                            ? (liveTask?.reminder ?? defaultRemindersEnabled)
                            : defaultRemindersEnabled,
                        );
                      }}
                      className={`min-h-[44px] px-2 rounded-[10px] border text-xs font-semibold whitespace-nowrap ${
                        active
                          ? 'bg-[#1A1A2E] text-white border-[#1A1A2E]'
                          : 'bg-[#F8F9FA] text-[#1A1A2E] border-[#E2E8F0]'
                      }`}
                    >
                      {action.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : effectiveTaskId ? (
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[#1A1A2E]">Task Action</div>
              <p className="text-xs text-[#47464C]">
                Your role can log the call, but it cannot change the task.
              </p>
            </div>
          ) : null}

          {!effectiveTaskId && canEditTasks ? (
            <div className="space-y-2">
              <label className="flex min-h-[48px] items-center justify-between rounded-[10px] border border-[#E2E8F0] bg-white px-3">
                <span className="text-sm font-semibold text-[#1A1A2E]">Create a follow-up task?</span>
                <input type="checkbox" checked={createAdHocFollowUp} onChange={(event) => setCreateAdHocFollowUp(event.target.checked)} className="h-5 w-5 accent-[#1A1A2E]" />
              </label>
              {existingOpenTasks.length > 0 ? (
                <p role="note" className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                  This {target.entityType} already has {existingOpenTasks.length} open {existingOpenTasks.length === 1 ? 'task' : 'tasks'}{earliestOpenDueLabel ? (
                    <> (earliest due {earliestOpenDueLabel})</>
                  ) : null}. Update the existing task instead of creating a duplicate.
                </p>
              ) : null}
            </div>
          ) : null}

          {effectiveTaskId && taskAction === 'cancel' ? (
            <p className="rounded-[10px] border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-800">This will cancel the task and dismiss its task reminders. The selected outcome and note will be recorded.</p>
          ) : null}

          {effectiveTaskId && taskAction === 'complete' ? (
            <div className="space-y-2 rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FA] p-3">
              {liveTask?.is_recurring && nextStep !== 'convert_to_deal' ? (
                <p className="rounded-[10px] border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">Next recurring occurrence will be created automatically</p>
              ) : null}
              <div className="text-xs font-bold text-[#1A1A2E]">Next Step</div>
              {leadOnlyOpenTask ? (
                <div className="grid grid-cols-1 gap-1.5">
                  {leadNextStepOptions.map((option) => {
                    const disabled = option.value === 'convert_to_deal' && convertToDealDisabled;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        disabled={disabled}
                        onClick={() => { if (!disabled) setNextStep(option.value); }}
                        className={`min-h-[44px] rounded-[10px] border px-3 text-sm font-semibold disabled:opacity-50 ${nextStep === option.value ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground'}`}
                      >{option.label}</button>
                    );
                  })}
                  <p className="text-xs text-[#B45309]">This lead has no other open task. Select a next step to continue.</p>
                </div>
              ) : liveTask?.is_recurring ? (
                <div className="flex flex-wrap gap-1.5">
                  {([
                    { value: 'none', label: 'No Extra Task' },
                    { value: 'create', label: 'Create Extra Follow-up' },
                  ] as const).map((option) => (
                    <button key={option.value} type="button" onClick={() => setNextStep(option.value)} className={`min-h-[44px] rounded-[10px] border px-3 text-xs font-semibold ${nextStep === option.value ? 'border-[#1A1A2E] bg-[#1A1A2E] text-white' : 'border-[#E2E8F0] bg-white text-[#1A1A2E]'}`}>{option.label}</button>
                  ))}
                  {canConvertToDealOption ? (
                    <button type="button" disabled={convertToDealDisabled} onClick={() => { if (!convertToDealDisabled) setNextStep('convert_to_deal'); }} className={`min-h-[44px] rounded-[10px] border px-3 text-xs font-semibold disabled:opacity-50 ${nextStep === 'convert_to_deal' ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground'}`}>Convert to Deal</button>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {([
                    { value: 'none', label: 'No Next Task (Just Complete)' },
                    { value: 'create', label: 'Create Next Task' },
                  ] as const).map((option) => (
                    <button key={option.value} type="button" onClick={() => setNextStep(option.value)} className={`min-h-[44px] rounded-[10px] border px-3 text-xs font-semibold ${nextStep === option.value ? 'border-[#1A1A2E] bg-[#1A1A2E] text-white' : 'border-[#E2E8F0] bg-white text-[#1A1A2E]'}`}>{option.label}</button>
                  ))}
                  {canConvertToDealOption ? (
                    <button type="button" disabled={convertToDealDisabled} onClick={() => { if (!convertToDealDisabled) setNextStep('convert_to_deal'); }} className={`min-h-[44px] rounded-[10px] border px-3 text-xs font-semibold disabled:opacity-50 ${nextStep === 'convert_to_deal' ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground'}`}>Convert to Deal</button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {shouldCreateFollowUp && canEditTasks ? (
            <div className="space-y-2 rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FA] p-3">
              <div className="text-xs font-bold text-foreground">{effectiveTaskId ? 'Create Next Task' : 'Follow-up Task'}</div>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#1A1A2E]">Task Type</span>
                <select value={followUpTaskType} onChange={(event) => { taskTypeTouchedRef.current = true; setFollowUpTaskType(event.target.value); if (!followUpTitleTouchedRef.current) setFollowUpTitle(getDefaultFollowUpTaskTitle(taskTypeOptions.find((option) => option.value === event.target.value)?.label ?? event.target.value, target.entityName)); }} className="min-h-[48px] w-full rounded-[10px] border border-[#E2E8F0] bg-white px-3 text-base">
                  {taskTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#1A1A2E]">Assign To</span>
                <select value={followUpAssignee} onChange={(event) => { assigneeTouchedRef.current = true; setFollowUpAssignee(event.target.value); }} className="min-h-[48px] w-full rounded-[10px] border border-[#E2E8F0] bg-white px-3 text-base">
                  {assigneeOptions.map((option) => <option key={option.id} value={option.name}>{option.label}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#1A1A2E]">Title</span>
                <input value={followUpTitle} onChange={(event) => { followUpTitleTouchedRef.current = true; setFollowUpTitle(event.target.value); }} className="min-h-[48px] w-full rounded-[10px] border border-[#E2E8F0] bg-white px-3 text-base" />
              </label>
            </div>
          ) : null}

          {effectiveTaskId && taskAction === 'reschedule' ? (
            <div className="space-y-2">
              <div className="text-xs font-bold text-[#1A1A2E]">Reschedule Reason *</div>
              <div className="flex flex-wrap gap-1.5">
                {getRescheduleReasonSuggestions(outcome).map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => setRescheduleReason(suggestion)} className="min-h-[44px] px-2.5 rounded-full border border-[#E2E8F0] bg-white text-xs font-medium text-[#1A1A2E]">
                    {suggestion}
                  </button>
                ))}
              </div>
              <textarea rows={2} value={rescheduleReason} onChange={(event) => setRescheduleReason(event.target.value)} placeholder="Why is this task being rescheduled?" className="w-full min-h-[72px] p-3 rounded-[10px] border border-[#E2E8F0] bg-white text-base" />
            </div>
          ) : null}

          {/* Quick Follow-Up Preset */}
          {canEditTasks && ((effectiveTaskId && taskAction === 'reschedule') || shouldCreateFollowUp) && (
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[#1A1A2E]">Quick Follow-Up Preset</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: '1h', label: '+1 hr' },
                    { id: '4h', label: '+4 hrs' },
                    { id: 'tomorrow', label: 'Tomorrow 10 AM' },
                    { id: 'custom', label: 'Custom' },
                  ] as const
                ).map((preset) => {
                  const active = snoozePreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset.id)}
                      className={`min-h-[44px] px-3 rounded-[12px] border text-xs font-semibold whitespace-nowrap ${
                        active
                          ? 'bg-[#FFFBEB] text-[#D97706] border-[#D97706]'
                          : 'bg-white text-[#1A1A2E] border-[#E2E8F0]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Next Follow-Up date/time + Set Reminder Alarm toggle */}
          {canEditTasks && ((effectiveTaskId && taskAction === 'reschedule') || shouldCreateFollowUp) && (
            <div className="space-y-2 bg-[#F8F9FA] border border-[#E2E8F0] rounded-[12px] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#1A1A2E] flex items-center gap-1.5">
                  <Calendar className="w-4 h-4 text-[#1A1A2E] shrink-0" />
                  <span>Next Follow-Up</span>
                </span>
                <span className="font-utility text-xs font-semibold text-[#1A1A2E] whitespace-nowrap">
                  {formatDateTimeInputDisplay(scheduledIso)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  aria-label="Follow-up date"
                  type="date"
                  value={dateStr}
                  onChange={(event) => {
                    setDateStr(event.target.value);
                    setSnoozePreset('custom');
                  }}
                  className="w-full min-h-[44px] px-2.5 rounded-[10px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                />
                <input
                  aria-label="Follow-up time"
                  type="time"
                  value={timeStr}
                  onChange={(event) => {
                    setTimeStr(event.target.value);
                    setSnoozePreset('custom');
                  }}
                  className="w-full min-h-[44px] px-2.5 rounded-[10px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                />
              </div>

              <label className="flex items-center justify-between min-h-[44px] pt-1 border-t border-[#E2E8F0] cursor-pointer">
                <span className="text-sm font-semibold text-[#1A1A2E] flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#D97706] shrink-0" />
                  <span>Set Reminder Alarm</span>
                </span>
                <input
                  type="checkbox"
                  checked={reminderAlarm}
                  onChange={(event) => { reminderTouchedRef.current = true; setReminderAlarm(event.target.checked); }}
                  className="w-5 h-5 accent-[#1A1A2E]"
                />
              </label>
            </div>
          )}
        </div>

        {/* Sticky Bottom Gold CTA */}
        <div className="p-4 border-t border-[#E2E8F0] bg-white pb-[calc(1rem+env(safe-area-inset-bottom))] shrink-0">
          <button
            type="button"
            disabled={busy || !outcome}
            onClick={() => void handleSave()}
            className="w-full min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base shadow-[0_10px_20px_-3px_rgba(201,168,76,0.35)] disabled:opacity-60"
          >
            {mode === 'complete'
              ? taskAction === 'cancel'
                ? 'Cancel Task'
                : taskAction === 'reschedule'
                  ? 'Reschedule Task'
                  : 'Complete Task'
              : 'Save Call Log'}
          </button>
        </div>
      </div>
    </div>
  );
};
