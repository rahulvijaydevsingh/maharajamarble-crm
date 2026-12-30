import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  Briefcase,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  CloudOff,
  Home,
  MessageSquare,
  MoreHorizontal,
  PhoneCall,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

import { useMobileControlPanel } from '@/mobile/lib/controlPanelContext';
import { useSystemSettings } from '@/hooks/useSystemSettings';
import { useReminders, type Reminder } from '@/hooks/useReminders';
import {
  computeSnoozeUntil,
  getDueReminders,
  getEffectiveReminderTriggerMs,
  partitionRemindersForBell,
} from '@/lib/reminderBellState';
import { useUnreadCounts } from '@/hooks/useChat';
import {
  useDismissNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotificationCount,
} from '@/hooks/useNotifications';
import type { Notification } from '@/types/automation';
import { MobileAddActivitySheet } from '@/mobile/components/MobileAddActivitySheet';
import { MobileLogVisitSheet } from '@/mobile/components/MobileLogVisitSheet';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useToast } from '@/hooks/use-toast';
import { useNavigate } from 'react-router-dom';

import { useWeakSignalOutbox } from '@/mobile/outbox/WeakSignalOutboxContext';
import { useVersionCheck } from '@/mobile/hooks/useVersionCheck';
import {
  buildMobileNotifications,
  computeMobileBellBadgeCount,
  formatMobileBadgeCount,
  formatRelativeIstTimestamp,
  resolveAlertTargetRoute,
} from '@/mobile/lib/mobileNotifications';
import { isAndroidDevice, useNow } from '@/mobile/lib/notificationAlerts';
import { formatShortDateTime, toLocalDateInputValue, toLocalTimeInputValue } from '@/mobile/lib/format';
import {
  filterEntityChoices,
  resolveInitialEntityKey,
  resolveQuickAddEntityError,
  type QuickAddEntityChoice,
} from '@/mobile/lib/quickAddSelection';
import { toMobileCustomer, toMobileLead, toMobileProfessional, toMobileTask, toTaskInsert } from '@/mobile/lib/mappers';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';
import { openFullCrmRoute } from '@/mobile/routing/handoffHelper';
import { writeWorkspacePreference } from '@/mobile/routing/workspacePreference';
import { useLeads } from '@/hooks/useLeads';
import { useCustomers } from '@/hooks/useCustomers';
import { useProfessionals } from '@/hooks/useProfessionals';
import { useTasks } from '@/hooks/useTasks';
import { checkActiveLeadPhoneDuplicate, type LeadPhoneDuplicateResult } from '@/lib/leadDuplicateCheck';

import type { EntityKind, MainTab, MobileRoute } from '@/mobile/types/crmTypes';

/* -------------------------------------------------------------------------- */
/* Error boundary                                                             */
/* -------------------------------------------------------------------------- */

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Error boundary wrapping the mobile workspace so a runtime failure never
 * leaves the field user staring at a blank screen.
 */
export class MobileErrorBoundary extends Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): ErrorBoundaryState {
    return { hasError: true, message: err?.message || 'Unexpected workspace error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] bg-[#F8F9FA] flex items-center justify-center p-6">
          <div className="w-full max-w-sm bg-white border border-[#E2E8F0] rounded-[12px] p-5 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-full bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626]">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#1A1A2E]">Workspace Interrupted</h2>
              <p className="text-sm text-[#47464C] mt-1">{this.state.message}</p>
            </div>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="w-full min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base"
            >
              Reload Mobile Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/* -------------------------------------------------------------------------- */
/* Badges + headers                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Entity badge. `subLabel` carries the specific role (for example
 * "Architect" or "Contractor") instead of the generic entity name.
 */
export const EntityBadge: React.FC<{
  kind: EntityKind;
  subLabel?: string;
}> = ({ kind, subLabel }) => {
  const Icon = kind === 'lead' ? UserPlus : kind === 'customer' ? UserCheck : Briefcase;
  const label = subLabel || (kind === 'lead' ? 'Lead' : kind === 'customer' ? 'Customer' : 'Pro');
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EEF2F6] text-[#1A1A2E] font-utility text-[11px] font-bold uppercase tracking-wide whitespace-nowrap shrink-0">
      <Icon className="w-3 h-3 shrink-0" />
      <span>{label}</span>
    </span>
  );
};

export const StatusBadge: React.FC<{
  tone: 'overdue' | 'due_today' | 'connected' | 'neutral';
  label: string;
}> = ({ tone, label }) => {
  const styles =
    tone === 'overdue'
      ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
      : tone === 'due_today'
        ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
        : tone === 'connected'
          ? 'bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]'
          : 'bg-[#EEF2F6] text-[#1A1A2E] border-[#E2E8F0]';
  const Icon = tone === 'overdue' ? AlertCircle : tone === 'connected' ? CheckCircle2 : Clock;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border font-utility text-[11px] font-bold whitespace-nowrap shrink-0 ${styles}`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{label}</span>
    </span>
  );
};

export const SubHeader: React.FC<{
  title: string;
  subtitle?: string;
  onBack: () => void;
  rightAction?: React.ReactNode;
}> = ({ title, subtitle, onBack, rightAction }) => {
  return (
    <header className="sticky top-0 z-30 h-14 bg-[#1A1A2E] text-white px-3 flex items-center justify-between gap-2 shrink-0">
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-white hover:bg-white/10 active:bg-white/15 shrink-0"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <h1 className="text-base font-bold text-white leading-tight truncate whitespace-nowrap">
            {title}
          </h1>
          {subtitle && (
            <p className="text-[11px] font-utility text-[#C6C4DF] leading-tight truncate whitespace-nowrap">
              {subtitle}
            </p>
          )}
        </div>
      </div>
      {rightAction ? <div className="shrink-0 flex items-center">{rightAction}</div> : null}
    </header>
  );
};

/* -------------------------------------------------------------------------- */
/* Persistent top bar                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Persistent 56px `#1A1A2E` top bar.
 *
 * The message badge is wired to the live `useUnreadCounts()` hook and the bell
 * badge to the live reminder list — both are real data, never placeholders.
 */
export const PersistentTopBar: React.FC<{
  onOpenMessages: () => void;
  onOpenNotifications: () => void;
  reminders: Reminder[];
  clearedAt: string | null;
  showSearch?: boolean;
  searchExpanded?: boolean;
  onToggleSearch?: () => void;
}> = ({ onOpenMessages, onOpenNotifications, reminders, clearedAt, showSearch = false, searchExpanded = false, onToggleSearch }) => {
  const { data: unreadCounts } = useUnreadCounts();
  // The tick lives here in the leaf — re-rendering the whole /m tree every 30s
  // for one badge number was the old behaviour.
  const nowMs = useNow(30_000);
  // The alerts come from the same shared hook the Desktop dropdown uses, so
  // the Realtime channel is owned by the NotificationsProvider and never
  // duplicated here.
  const { user } = useAuth();
  const { data: unreadAlertsCount = 0 } = useUnreadNotificationCount(
    user?.id || "",
    user?.email || undefined,
  );

  const unreadMessagesCount = unreadCounts?.messages ?? 0;
  const unreadNotificationsCount = useMemo(
    () => partitionRemindersForBell(reminders, clearedAt, nowMs).newDue.length,
    [clearedAt, nowMs, reminders],
  );
  // The Desktop shows the reminders AND the alerts in one bell badge.
  const bellBadgeCount = computeMobileBellBadgeCount(
    unreadNotificationsCount,
    unreadAlertsCount,
  );
  const bellBadgeLabel = formatMobileBadgeCount(bellBadgeCount);

  return (
    <header className="sticky top-0 z-30 h-14 bg-[#1A1A2E] text-white px-4 flex items-center justify-between gap-3 shrink-0">
      <div className="min-w-0">
        <div className="truncate text-base font-bold tracking-tight text-white leading-tight whitespace-nowrap">
          Maharaja Marble
        </div>
        <div className="font-utility text-[10px] font-bold uppercase tracking-[0.12em] text-[#C9A84C] leading-tight whitespace-nowrap">
          FIELD CRM
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {showSearch && onToggleSearch ? (
          <button
            type="button"
            onClick={onToggleSearch}
            aria-label={searchExpanded ? "Close search" : "Open search"}
            aria-expanded={searchExpanded}
            aria-controls="mobile-global-search-panel"
            title={searchExpanded ? "Close search" : "Search"}
            className="h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-white hover:bg-white/10 active:bg-white/15"
          >
            {searchExpanded ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onOpenMessages}
          aria-label={`Messages${unreadMessagesCount > 0 ? `, ${unreadMessagesCount} unread` : ''}`}
          className="relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-white hover:bg-white/10 active:bg-white/15"
        >
          <MessageSquare className="w-5 h-5" />
          {unreadMessagesCount > 0 && (
            <span className="absolute top-1.5 right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#C9A84C] text-[#1A1A2E] font-utility text-[10px] font-bold flex items-center justify-center">
              {unreadMessagesCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenNotifications}
          aria-label={`Notifications${bellBadgeCount > 0 ? `, ${bellBadgeCount} unread` : ''}`}
          className="relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-white hover:bg-white/10 active:bg-white/15"
        >
          <Bell className="w-5 h-5" />
          {bellBadgeCount > 0 && (
            <span className="absolute top-1.5 right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#DC2626] text-white font-utility text-[10px] font-bold flex items-center justify-center">
              {bellBadgeLabel}
            </span>
          )}
        </button>
      </div>
    </header>
  );
};

/* -------------------------------------------------------------------------- */
/* Version banner                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Banner shown when the server is serving a newer build than the one loaded.
 *
 * It never reloads on its own — the field user taps "Update", and the update
 * is refused while a form holds unsaved input.
 */
export const VersionCheckBanner: React.FC<{ isDirty?: boolean }> = ({ isDirty = false }) => {
  const { updateAvailable, blockedByUnsavedChanges, dismiss, applyUpdate } =
    useVersionCheck({ isDirty });

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      className="bg-[#EEF2F6] border-b border-[#E2E8F0] px-4 py-2 flex items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2 min-w-0">
        <RefreshCw className="w-4 h-4 text-[#1A1A2E] shrink-0" />
        <span className="text-xs font-semibold text-[#1A1A2E] truncate">
          {blockedByUnsavedChanges
            ? 'New version available — save your changes first'
            : 'New CRM version available'}
        </span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={applyUpdate}
          disabled={blockedByUnsavedChanges}
          className="min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold whitespace-nowrap disabled:opacity-50"
        >
          Update
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss update banner"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#47464C]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Weak signal strip                                                          */
/* -------------------------------------------------------------------------- */

/** Conditional strip that surfaces offline state and queued mutations. */
export const WeakSignalSyncStrip: React.FC<{ onOpenOutbox: () => void }> = ({ onOpenOutbox }) => {
  const { isOnline, outbox, isSyncingOutbox } = useWeakSignalOutbox();
  const conflictCount = outbox.filter((mutation) => mutation.status === 'needs_review').length;
  const pendingCount = outbox.filter((mutation) => mutation.status !== 'needs_review').length;

  if (isOnline && !isSyncingOutbox && outbox.length === 0) return null;

  const isConflict = isOnline && !isSyncingOutbox && conflictCount > 0;
  const isOfflineMode = !isOnline;

  return (
    <div
      role="status"
      className={`px-4 py-1.5 border-b flex items-center justify-between gap-2 ${
        isOfflineMode
          ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#D97706]'
          : isConflict
            ? 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
            : 'bg-[#EEF2F6] border-[#E2E8F0] text-[#1A1A2E]'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {isOfflineMode ? (
          <CloudOff className="w-4 h-4 shrink-0" />
        ) : isSyncingOutbox ? (
          <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
        ) : (
          <AlertCircle className="w-4 h-4 shrink-0" />
        )}
        <span className="font-utility text-xs font-semibold truncate">
          {isOfflineMode
            ? `Offline · ${outbox.length} update${outbox.length === 1 ? '' : 's'} saved on device`
            : isSyncingOutbox
              ? 'Syncing…'
              : conflictCount > 0
                ? `${conflictCount} offline update${conflictCount === 1 ? '' : 's'} need review`
                : // Without a conflict the queue is simply waiting for its
                  // turn — saying "0 offline updates need review" was a
                  // permanent false banner.
                  `${pendingCount} offline update${pendingCount === 1 ? '' : 's'} pending sync`}
        </span>
      </div>
      <button
        type="button"
        onClick={onOpenOutbox}
        className="min-h-[44px] px-3 rounded-[10px] font-utility text-xs font-bold underline underline-offset-2 whitespace-nowrap shrink-0"
      >
        View
      </button>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Bottom navigation                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Fixed 5-slot bottom navigation.
 *
 * The centre action is an elevated gold FAB. The prototype used Tailwind v4's
 * `w-13 h-13`, which emits no CSS in this repository's Tailwind v3 build, so
 * the explicit `w-[52px] h-[52px]` is used instead.
 *
 * The FAB is the entry point of the quick-add sheet, which creates tasks,
 * notes and reminders. A role without `tasks.create` (a read-only
 * `sales_viewer`, for example) therefore never sees it.
 */
export const BottomTabBar: React.FC<{
  activeTab: MainTab;
  onSelectTab: (tab: MainTab) => void;
  onOpenQuickAdd: () => void;
}> = ({ activeTab, onSelectTab, onOpenQuickAdd }) => {
  const { hasPermission } = usePermissions();
  const canQuickAdd = hasPermission('tasks.create');

  const tabs: { id: MainTab; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'today', label: 'Today', Icon: Home },
    { id: 'work', label: 'Work', Icon: CheckCircle2 },
    { id: 'people', label: 'People', Icon: Users },
    { id: 'more', label: 'More', Icon: MoreHorizontal },
  ];

  const renderTab = ({ id, label, Icon }: (typeof tabs)[number]) => {
    const active = activeTab === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onSelectTab(id)}
        aria-current={active ? 'page' : undefined}
        className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-[10px] transition-colors ${
          active ? 'text-[#1A1A2E]' : 'text-[#47464C]'
        }`}
      >
        <span
          className={`w-8 h-1 rounded-full mb-0.5 ${
            active ? 'bg-[#C9A84C]' : 'bg-transparent'
          }`}
        />
        <Icon className="w-5 h-5" />
        <span
          className={`font-utility text-[11px] whitespace-nowrap ${
            active ? 'font-bold' : 'font-medium'
          }`}
        >
          {label}
        </span>
      </button>
    );
  };

  return (
    <nav
      aria-label="Primary Bottom Navigation"
      className="fixed bottom-0 left-0 right-0 w-full z-40 bg-white border-t border-[#E2E8F0] px-2 pt-1 pb-[calc(0.35rem+env(safe-area-inset-bottom))] grid grid-cols-5 items-center"
    >
      {tabs.slice(0, 2).map(renderTab)}

      <div className="flex items-center justify-center">
        {canQuickAdd ? (
          <button
            type="button"
            onClick={onOpenQuickAdd}
            aria-label="Quick Add"
            className="w-[52px] h-[52px] -mt-5 rounded-full bg-[#C9A84C] text-[#1A1A2E] flex items-center justify-center shadow-[0_10px_20px_-3px_rgba(201,168,76,0.35)] border-4 border-white active:scale-95 transition-transform"
          >
            <Plus className="w-6 h-6 stroke-[2.5]" />
          </button>
        ) : (
          // The slot is kept so the four tabs stay centred — a read-only role
          // simply gets no quick-add button.
          <div aria-hidden="true" className="w-[52px] h-[52px]" />
        )}
      </div>

      {tabs.slice(2).map(renderTab)}
    </nav>
  );
};

/* -------------------------------------------------------------------------- */
/* Quick add sheet                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Inline quick creation sheet: new task, add note, add reminder.
 *
 * Task types come from the shared live Control Panel (`tasks.type`), with
 * KIT-only entries excluded to match the Desktop task form.
 */
export const QuickAddSheet: React.FC<{
  open: boolean;
  initialMode?: 'menu' | 'task' | 'note' | 'reminder';
  preselectedEntity?: { entityType: EntityKind; entityId: string };
  onClose: () => void;
  onNavigate: (route: MobileRoute) => void;
  onOpenCallLogPicker: () => void;
}> = ({
  open,
  initialMode = 'menu',
  preselectedEntity,
  onClose,
  onNavigate,
  onOpenCallLogPicker,
}) => {
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();
  const { addTask } = useTasks();
  const { addReminder } = useReminders();
  const { getFieldOptions } = useMobileControlPanel();
  const { defaultRemindersEnabled } = useSystemSettings();
  const { profile } = useAuth();
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'menu' | 'task' | 'note' | 'reminder'>(initialMode);
  const [selectedEntityKey, setSelectedEntityKey] = useState<string>('');
  const [entityQuery, setEntityQuery] = useState('');
  const [title, setTitle] = useState('');
  const [taskType, setTaskType] = useState('');
  const [dateStr, setDateStr] = useState(() =>
    toLocalDateInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()),
  );
  const [timeStr, setTimeStr] = useState(() =>
    toLocalTimeInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()),
  );
  const [isRecurring, setIsRecurring] = useState(false);
  const [reminderEnabled, setReminderEnabled] = useState(defaultRemindersEnabled);
  const [noteContent, setNoteContent] = useState('');
  const [formError, setFormError] = useState('');
  const [activitySheetOpen, setActivitySheetOpen] = useState(false);
  const [logVisitOpen, setLogVisitOpen] = useState(false);
  /** True once the audited sheet actually logged the visit. */
  const logVisitLoggedRef = useRef(false);

  const { hasPermission } = usePermissions();
  const canCreateRecords = hasPermission('tasks.create');

  const taskTypeOptions = useMemo(
    () => getFieldOptions('tasks', 'type').filter((option) => !option.value.startsWith('KIT')),
    [getFieldOptions],
  );

  /**
   * Everyone the sheet may attach a task, a note or a reminder to.
   *
   * Lost leads are hidden — but a preselected lead that is lost must never be
   * swapped for somebody else, so the picker reports it as unresolved instead.
   */
  const entityChoices = useMemo<QuickAddEntityChoice[]>(
    () => [
      ...leads
        .filter((lead) => lead.status !== 'lost')
        .map((lead) => ({
          key: `lead:${lead.id}`,
          label: lead.name,
          sublabel: lead.phone ? `Lead · ${lead.phone}` : 'Lead',
          entityType: 'lead' as EntityKind,
          entityId: lead.id,
        })),
      ...customers.map((customer) => ({
        key: `customer:${customer.id}`,
        label: customer.name,
        sublabel: customer.phone ? `Customer · ${customer.phone}` : 'Customer',
        entityType: 'customer' as EntityKind,
        entityId: customer.id,
      })),
      ...professionals.map((professional) => ({
        key: `professional:${professional.id}`,
        label: professional.name,
        sublabel: professional.phone ? `Professional · ${professional.phone}` : 'Professional',
        entityType: 'professional' as EntityKind,
        entityId: professional.id,
      })),
    ],
    [leads, customers, professionals],
  );

  /** The preselected entity, when the sheet was opened for somebody. */
  const preselectedKey = preselectedEntity
    ? `${preselectedEntity.entityType}:${preselectedEntity.entityId}`
    : '';

  /**
   * The effective selection. There is NO fallback to the first choice — an
   * unresolved selection blocks the save instead of silently attaching the
   * record to the wrong person.
   */
  const effectiveEntityKey = selectedEntityKey || preselectedKey;
  const resolvedChoice =
    entityChoices.find((choice) => choice.key === effectiveEntityKey && !choice.disabled) ?? null;

  /**
   * The entity the audited Log Visit sheet may be opened for.
   *
   * A site visit is only auditable against a lead or a professional - a
   * customer row carries no site plus code - so the shortcut is offered for
   * those two entity kinds only. A customer falls back to the normal activity
   * sheet, which no longer offers `site_visit` at all.
   */
  const logVisitEntity = useMemo(() => {
    if (!resolvedChoice) return null;
    if (resolvedChoice.entityType === 'lead') {
      const lead = leads.find((item) => item.id === resolvedChoice.entityId);
      if (!lead) return null;
      return {
        entityType: 'lead' as const,
        entityId: lead.id,
        entityName: lead.name,
        existingPlusCode: lead.site_plus_code ?? null,
      };
    }
    if (resolvedChoice.entityType === 'professional') {
      const professional = professionals.find((item) => item.id === resolvedChoice.entityId);
      if (!professional) return null;
      return {
        entityType: 'professional' as const,
        entityId: professional.id,
        entityName: professional.name,
        existingPlusCode: professional.site_plus_code ?? null,
      };
    }
    return null;
  }, [resolvedChoice, leads, professionals]);
  const entityError = resolveQuickAddEntityError(entityChoices, effectiveEntityKey, preselectedEntity);

  const visibleEntityChoices = useMemo(
    () => filterEntityChoices(entityChoices, entityQuery),
    [entityChoices, entityQuery],
  );

  // The sheet must only reset when it *opens*. Background refetches of `leads`
  // / `taskTypeOptions` change those identities all the time, and resetting on
  // them wiped whatever the user had already typed.
  const wasOpenRef = useRef(false);
  const reminderTouchedRef = useRef(false);
  const entityChoicesRef = useRef(entityChoices);
  const taskTypeOptionsRef = useRef(taskTypeOptions);
  entityChoicesRef.current = entityChoices;
  taskTypeOptionsRef.current = taskTypeOptions;

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    reminderTouchedRef.current = false;

    // Every open starts from a clean sheet: the date, the time and the
    // recurring flag are never frozen at first mount and never leak from the
    // previous session.
    const freshDueAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    setMode(initialMode);
    setFormError('');
    setTitle('');
    setNoteContent('');
    setEntityQuery('');
    const configuredTaskType = taskTypeOptionsRef.current.find((option) => option.isDefault)?.value
      ?? taskTypeOptionsRef.current[0]?.value
      ?? '';
    setTaskType(configuredTaskType);
    setDateStr(toLocalDateInputValue(freshDueAt));
    setTimeStr(toLocalTimeInputValue(freshDueAt));
    setIsRecurring(false);
    // No fallback to the first lead: the user has to pick somebody, unless a
    // preselected entity was supplied and still exists.
    setSelectedEntityKey(resolveInitialEntityKey(entityChoicesRef.current, preselectedEntity) ?? '');
  }, [open, initialMode, preselectedEntity]);

  useEffect(() => {
    if (!open || reminderTouchedRef.current) return;
    setReminderEnabled(defaultRemindersEnabled);
  }, [open, defaultRemindersEnabled]);

  useEffect(() => {
    if (!open || taskType || taskTypeOptions.length === 0) return;
    setTaskType(
      taskTypeOptions.find((option) => option.isDefault)?.value ??
        taskTypeOptions[0]?.value ??
        '',
    );
  }, [open, taskType, taskTypeOptions]);

  // The weekly recurring toggle belongs to the task form only — it must never
  // leak into the reminder flow.
  useEffect(() => {
    if (mode !== 'task') setIsRecurring(false);
  }, [mode]);

  if (!open) return null;

  const staffName = resolveSafeStaffName(null, profile?.full_name ?? null);
  const actorFullName =
    staffName && !["system", "staff"].includes(staffName.toLowerCase())
      ? staffName
      : null;

  /**
   * Blocks a save while the record has no owner (or while the role may not
   * create records at all). Returns true when the save may continue.
   */
  /**
   * Returns the selected entity, or `null` after raising the blocking error.
   *
   * It returns the choice instead of a boolean so the caller gets a **narrowed**
   * value — the entity is never `null` in the code that follows.
   */
  const requireSelection = (): QuickAddEntityChoice | null => {
    if (!canCreateRecords) {
      setFormError('You do not have permission to create tasks, notes or reminders.');
      return null;
    }
    if (!resolvedChoice) {
      setFormError(entityError ?? 'Choose who this belongs to before saving.');
      return null;
    }
    return resolvedChoice;
  };

  const handleCreateTask = async () => {
    if (!title.trim()) {
      setFormError('Please enter a task title');
      return;
    }
    const choice = requireSelection();
    if (!choice) return;
    if (!actorFullName) {
      const message = "Your staff profile must have a valid full name before creating a task.";
      setFormError(message);
      toast({ title: "Cannot create task", description: message, variant: "destructive" });
      return;
    }
    if (!taskType) {
      setFormError('Please select a task type');
      return;
    }
    try {
      const dueAt = new Date(`${dateStr}T${timeStr}:00`);
      const insert = toTaskInsert(
        {
          title: title.trim(),
          task_type: taskType,
          due_at: dueAt.toISOString(),
          reminder_enabled: reminderEnabled,
          is_recurring: isRecurring,
          recurrence_frequency: isRecurring ? 'weekly' : null,
          lead_id: choice.entityType === 'lead' ? choice.entityId : null,
          related_entity_type:
            choice.entityType === 'lead' ? null : choice.entityType,
          related_entity_id:
            choice.entityType === 'lead' ? null : choice.entityId,
        },
        actorFullName,
      );

      if (!isOnline) {
        const queued = enqueue({
          kind: 'create_task',
          label: `New task · ${title.trim()}`,
          payload: { task: insert },
        });
        // A refused mutation was never stored. The outbox already showed the
        // destructive "queue full" toast, so the draft stays untouched.
        if (queued.status === 'full') {
          setFormError('The offline queue is full. Reconnect and sync before adding more.');
          return;
        }
        toast({
          title: 'Saved offline',
          description: 'This task is stored on the device and will sync automatically.',
        });
        onClose();
        return;
      }

      await addTask(insert);
      onClose();
    } catch {
      setFormError('Could not save the task. Please try again.');
    }
  };

  const handleAddNote = async () => {
    if (isOnline) {
      const choice = requireSelection();
      if (choice) setActivitySheetOpen(true);
      return;
    }
    if (!noteContent.trim()) {
      setFormError('Please enter note text');
      return;
    }
    const choice = requireSelection();
    if (!choice) return;
    const notePayload = {
      leadId: choice.entityType === 'lead' ? choice.entityId : undefined,
      customerId: choice.entityType === 'customer' ? choice.entityId : undefined,
      // Without the generic entity link a Professional note is orphaned — it
      // is not attached to any lead or customer.
      relatedEntityType: choice.entityType,
      relatedEntityId: choice.entityId,
      title: 'Note added from mobile',
      content: noteContent.trim(),
    };
    try {
      const queued = enqueue({
        kind: 'add_note',
        label: `Note · ${choice.label}`,
        payload: notePayload,
      });
      // A refused mutation was never stored — the note would be lost silently.
      if (queued.status === 'full') {
        setFormError('The offline queue is full. Reconnect and sync before adding more.');
        return;
      }
      toast({
        title: 'Saved offline',
        description: 'This note is stored on the device and will sync automatically.',
      });
      onClose();
    } catch {
      setFormError('Could not save the note. Please try again.');
    }
  };

  const handleAddReminder = async () => {
    if (!title.trim()) {
      setFormError('Please enter a reminder title');
      return;
    }
    const choice = requireSelection();
    if (!choice) return;
    if (!actorFullName) {
      const message = "Your staff profile must have a valid full name before creating a reminder.";
      setFormError(message);
      toast({ title: "Cannot create reminder", description: message, variant: "destructive" });
      return;
    }
    const dueAt = new Date(`${dateStr}T${timeStr}:00`);
    const reminderPayload = {
      title: title.trim(),
      reminder_datetime: dueAt.toISOString(),
      entity_type: choice.entityType,
      entity_id: choice.entityId,
      // A reminder alarm is always a one-off — the weekly toggle belongs to
      // the task form and must never leak into this flow.
      is_recurring: false,
      recurrence_pattern: null,
      assigned_to: actorFullName,
      created_by: actorFullName,
    };
    try {
      if (!isOnline) {
        const queued = enqueue({
          kind: 'add_reminder',
          label: `Reminder · ${title.trim()}`,
          payload: { reminder: reminderPayload },
        });
        // A refused mutation was never stored — the alarm would be lost silently.
        if (queued.status === 'full') {
          setFormError('The offline queue is full. Reconnect and sync before adding more.');
          return;
        }
        toast({
          title: 'Saved offline',
          description: 'This alarm is stored on the device and will sync automatically.',
        });
        onClose();
        return;
      }

      await addReminder(reminderPayload);
      onClose();
    } catch {
      setFormError('Could not save the reminder. Please try again.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Add"
        className="w-full bg-white rounded-t-[20px] p-5 space-y-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] max-h-[90dvh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#1A1A2E]">
            {mode === 'menu' ? 'Quick Add' : mode === 'task' ? 'New Task' : mode === 'note' ? (isOnline ? 'Log Activity' : 'Add Note') : 'New Reminder'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick add"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#47464C] hover:bg-[#F3F4F5]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {mode === 'menu' ? (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setMode('task')}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center gap-2.5 text-sm font-semibold text-[#1A1A2E]"
            >
              <CheckCircle2 className="w-4 h-4 text-[#1A1A2E]" />
              <span>New Task</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('note')}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center gap-2.5 text-sm font-semibold text-[#1A1A2E]"
            >
              <Search className="w-4 h-4 text-[#1A1A2E]" />
              <span>Add Note</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('reminder')}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center gap-2.5 text-sm font-semibold text-[#1A1A2E]"
            >
              <Clock className="w-4 h-4 text-[#1A1A2E]" />
              <span>Set Reminder Alarm</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenCallLogPicker();
              }}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center gap-2.5 text-sm font-semibold text-[#1A1A2E]"
            >
              <PhoneCall className="w-4 h-4 text-[#1A1A2E]" />
              <span>Log a Call</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate({ name: 'lead_form', mode: 'create' });
              }}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center gap-2.5 text-sm font-semibold text-[#1A1A2E]"
            >
              <UserPlus className="w-4 h-4 text-[#1A1A2E]" />
              <span>New Lead</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                // A "Full CRM" action must open the real desktop route — the
                // previous `entity_profile` with an empty id was a dead end.
                writeWorkspacePreference('desktop');
                openFullCrmRoute('customers/new', (path) => navigate(path));
              }}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center justify-between text-sm font-semibold text-[#1A1A2E]"
            >
              <span className="flex items-center gap-2.5">
                <UserCheck className="w-4 h-4 text-[#1A1A2E]" />
                <span>New Customer (Full CRM)</span>
              </span>
              <span className="font-utility text-xs text-[#47464C]">Desktop →</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                writeWorkspacePreference('desktop');
                openFullCrmRoute('professionals/new', (path) => navigate(path));
              }}
              className="w-full min-h-[52px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white flex items-center justify-between text-sm font-semibold text-[#1A1A2E]"
            >
              <span className="flex items-center gap-2.5">
                <Building2 className="w-4 h-4 text-[#1A1A2E]" />
                <span>New Professional (Full CRM)</span>
              </span>
              <span className="font-utility text-xs text-[#47464C]">Desktop →</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3.5">
            {formError && (
              <div className="p-3 rounded-[10px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="quick-entity-search"
                className="block text-xs font-semibold text-[#1A1A2E] mb-1"
              >
                Related Person *
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#47464C] pointer-events-none" />
                <input
                  id="quick-entity-search"
                  type="search"
                  value={entityQuery}
                  onChange={(event) => setEntityQuery(event.target.value)}
                  placeholder="Search by name, phone or type…"
                  autoComplete="off"
                  className="w-full min-h-[48px] pl-9 pr-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                />
              </div>

              {resolvedChoice && (
                <p className="mt-1.5 text-[11px] font-utility text-[#47464C] truncate">
                  Selected: {resolvedChoice.label}
                  {resolvedChoice.sublabel ? ` · ${resolvedChoice.sublabel}` : ''}
                </p>
              )}

              <div className="mt-2 max-h-[220px] overflow-y-auto rounded-[12px] border border-[#E2E8F0] divide-y divide-[#F1F5F9]">
                {visibleEntityChoices.length === 0 ? (
                  <div className="p-3 text-xs text-[#47464C]">
                    {entityQuery
                      ? 'No matches. Try another name or phone number.'
                      : 'No contacts available yet.'}
                  </div>
                ) : (
                  visibleEntityChoices.map((choice) => {
                    const isSelected = choice.key === effectiveEntityKey;
                    return (
                      <button
                        key={choice.key}
                        type="button"
                        disabled={choice.disabled}
                        onClick={() => {
                          setSelectedEntityKey(choice.key);
                          setFormError('');
                        }}
                        className={`w-full min-h-[48px] px-3 py-2 flex items-center justify-between gap-2 text-left ${
                          isSelected ? 'bg-[#F8F9FA]' : 'bg-white'
                        } disabled:opacity-50`}
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-[#1A1A2E] truncate">
                            {choice.label}
                          </span>
                          {choice.sublabel && (
                            <span className="block text-[11px] text-[#47464C] truncate">
                              {choice.sublabel}
                            </span>
                          )}
                        </span>
                        {isSelected && <Check className="w-4 h-4 text-[#1A1A2E] shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>

              {entityError && (
                <p role="alert" className="mt-2 text-xs font-semibold text-[#DC2626]">
                  {entityError}
                </p>
              )}
            </div>

            {mode === 'note' ? (
              isOnline ? (
                <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FA] p-3 space-y-2">
                  <p className="text-xs text-[#475569]">
                    Choose an activity type, add notes and attach files. The activity will be written to both activity logs.
                  </p>
                  <button
                    type="button"
                    disabled={!canCreateRecords || !resolvedChoice}
                    onClick={() => {
                      const choice = requireSelection();
                      if (choice) setActivitySheetOpen(true);
                    }}
                    className="w-full min-h-[48px] rounded-[10px] bg-[#1A1A2E] text-white text-sm font-semibold"
                  >
                    Log Activity
                  </button>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="quick-note-text"
                    className="block text-xs font-semibold text-[#1A1A2E] mb-1"
                  >
                    Offline Note *
                  </label>
                  <textarea
                    id="quick-note-text"
                    rows={4}
                    value={noteContent}
                    onChange={(event) => setNoteContent(event.target.value)}
                    placeholder="Enter site update, slab preference, or client feedback..."
                    className="w-full p-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                  />
                </div>
              )
            ) : (
              <>
                <div>
                  <label
                    htmlFor="quick-title"
                    className="block text-xs font-semibold text-[#1A1A2E] mb-1"
                  >
                    {mode === 'task' ? 'Task Title *' : 'Reminder Title *'}
                  </label>
                  <input
                    id="quick-title"
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={
                      mode === 'task'
                        ? 'e.g., Share Makrana quote breakdown'
                        : 'e.g., Call back before 5 PM'
                    }
                    className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                  />
                </div>

                {mode === 'task' && (
                  <div>
                    <label
                      htmlFor="quick-task-type"
                      className="block text-xs font-semibold text-[#1A1A2E] mb-1"
                    >
                      Task Type
                    </label>
                    <select
                      id="quick-task-type"
                      value={taskType}
                      onChange={(event) => setTaskType(event.target.value)}
                      className="w-full min-h-[48px] px-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                    >
                      {taskTypeOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="quick-date"
                      className="block text-xs font-semibold text-[#1A1A2E] mb-1"
                    >
                      Date
                    </label>
                    <input
                      id="quick-date"
                      type="date"
                      value={dateStr}
                      onChange={(event) => setDateStr(event.target.value)}
                      className="w-full min-h-[48px] px-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="quick-time"
                      className="block text-xs font-semibold text-[#1A1A2E] mb-1"
                    >
                      Time
                    </label>
                    <input
                      id="quick-time"
                      type="time"
                      value={timeStr}
                      onChange={(event) => setTimeStr(event.target.value)}
                      className="w-full min-h-[48px] px-3 rounded-[12px] border border-[#E2E8F0] bg-white text-base text-[#191C1D]"
                    />
                  </div>
                </div>

                {mode === 'task' && (
                  <div className="space-y-2">
                    <label className="flex items-center justify-between min-h-[44px] px-3 rounded-[12px] bg-[#F8F9FA] border border-[#E2E8F0]">
                      <span className="text-sm font-medium text-[#1A1A2E]">Set Reminder Alarm</span>
                      <input
                        type="checkbox"
                        checked={reminderEnabled}
                        onChange={(event) => {
                          reminderTouchedRef.current = true;
                          setReminderEnabled(event.target.checked);
                        }}
                        className="w-5 h-5 accent-[#1A1A2E]"
                      />
                    </label>
                    <label className="flex items-center justify-between min-h-[44px] px-3 rounded-[12px] bg-[#F8F9FA] border border-[#E2E8F0]">
                      <span className="text-sm font-medium text-[#1A1A2E]">Weekly Recurring Task</span>
                      <input
                        type="checkbox"
                        checked={isRecurring}
                        onChange={(event) => setIsRecurring(event.target.checked)}
                        className="w-5 h-5 accent-[#1A1A2E]"
                      />
                    </label>
                  </div>
                )}
              </>
            )}

            {!(mode === 'note' && isOnline) ? (
              <button
                type="button"
                disabled={!canCreateRecords || !resolvedChoice}
                onClick={
                  mode === 'task'
                    ? handleCreateTask
                    : mode === 'note'
                      ? handleAddNote
                      : handleAddReminder
                }
                className="w-full min-h-[48px] rounded-[12px] bg-[#C9A84C] text-[#1A1A2E] font-semibold text-base disabled:opacity-50"
              >
                {mode === 'task'
                  ? 'Save Task'
                  : mode === 'note'
                    ? 'Save Offline Note'
                    : 'Set Reminder Alarm'}
              </button>
            ) : null}
          </div>
        )}
      </div>
      {activitySheetOpen && resolvedChoice ? (
        <MobileAddActivitySheet
          open={activitySheetOpen}
          entityType={resolvedChoice.entityType}
          entityId={resolvedChoice.entityId}
          entityName={resolvedChoice.label}
          onOpenChange={setActivitySheetOpen}
          onSwitchToLogVisit={
            logVisitEntity
              ? () => {
                  // The audited sheet replaces the plain activity sheet: it
                  // captures the live GPS fix and the watermarked photo.
                  logVisitLoggedRef.current = false;
                  setActivitySheetOpen(false);
                  setLogVisitOpen(true);
                }
              : undefined
          }
          onLogged={() => {
            setActivitySheetOpen(false);
            onClose();
          }}
        />
      ) : null}
      {logVisitEntity ? (
        <MobileLogVisitSheet
          open={logVisitOpen}
          entityType={logVisitEntity.entityType}
          entityId={logVisitEntity.entityId}
          entityName={logVisitEntity.entityName}
          existingPlusCode={logVisitEntity.existingPlusCode}
          entrySource="mobile_quick_add"
          onOpenChange={(open) => {
            setLogVisitOpen(open);
            // Dismissing the audited sheet without logging returns to the
            // activity sheet the user came from.
            if (open === false && logVisitLoggedRef.current === false) {
              setActivitySheetOpen(true);
            }
          }}
          onLogged={() => {
            logVisitLoggedRef.current = true;
            setLogVisitOpen(false);
            onClose();
          }}
        />
      ) : null}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Notifications drawer                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Notification drawer, backed by the live reminder list.
 *
 * Reminders are the only mobile-safe notification source; there is no
 * hallucinated content.
 */
export const NotificationsDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
  onNavigate: (route: MobileRoute) => void;
  reminders: Reminder[];
  clearedAt: string | null;
  clearAllNotifications: () => Promise<{ synced: boolean }>;
  isClearing: boolean;
  muted: boolean;
  androidPermission: NotificationPermission | 'unsupported';
  onToggleSound: () => void;
  onEnableAndroidAlerts: () => void;
  dismissReminder: (id: string) => Promise<void> | void;
  snoozeReminder: (id: string, snoozeUntil: Date) => Promise<void> | void;
  pendingIds: ReadonlySet<string>;
}> = ({
  open,
  onClose,
  onNavigate,
  reminders,
  clearedAt,
  clearAllNotifications,
  isClearing,
  muted,
  androidPermission,
  onToggleSound,
  onEnableAndroidAlerts,
  dismissReminder,
  snoozeReminder,
  pendingIds,
}) => {
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();
  const { tasks } = useTasks();
  const { getOptionLabel } = useMobileControlPanel();
  const { isOnline, enqueue } = useWeakSignalOutbox();
  const { toast } = useToast();
  // The alerts are the same stream the Desktop dropdown shows: the shared
  // hook reads the `notifications` table for the signed-in user (UUID AND
  // email) and the Realtime channel stays with the NotificationsProvider, so
  // no second channel is ever opened here.
  const { user } = useAuth();
  const {
    data: alerts = [],
    hasMore: hasMoreAlerts,
    loadingMore: loadingMoreAlerts,
    loadMoreNotifications: loadMoreAlerts,
  } = useNotifications(
    user?.id || "",
    false,
    user?.email || undefined,
  );
  const { data: unreadAlertsCount = 0 } = useUnreadNotificationCount(
    user?.id || "",
    user?.email || undefined,
  );
  const markAlertAsRead = useMarkNotificationRead();
  const markAllAlertsAsRead = useMarkAllNotificationsRead();
  const dismissAlert = useDismissNotification();
  // The tick lives here in the leaf, and it stays OUT of the entity-mapping
  // memo below — entity names/roles only change with the data, not the clock.
  const nowMs = useNow(30_000);
  const dueReminders = useMemo(() => getDueReminders(reminders, nowMs), [nowMs, reminders]);

  const notifications = useMemo(
    () =>
      buildMobileNotifications(dueReminders, {
        leads: leads.map(toMobileLead),
        customers: customers.map(toMobileCustomer),
        professionals: professionals.map(toMobileProfessional),
        tasks,
        getOptionLabel,
        customersLive: customers,
        professionalsLive: professionals,
      }),
    [customers, dueReminders, getOptionLabel, leads, professionals, tasks],
  );
  const partition = useMemo(
    () => partitionRemindersForBell(dueReminders, clearedAt, nowMs),
    [clearedAt, dueReminders, nowMs],
  );
  const newItems = useMemo(() => {
    const notificationByReminderId = new Map(
      notifications.map((notification) => [notification.reminder_id, notification]),
    );
    return partition.newDue.flatMap((reminder) => {
      const notification = notificationByReminderId.get(reminder.id);
      return notification ? [notification] : [];
    });
  }, [notifications, partition.newDue]);
  const activeItems = notifications;
  // The tab is only chosen on mount; it never auto-switches afterwards, so
  // reading Active Reminders can't yank the user back to New mid-tap.
  const [activeTab, setActiveTab] = useState<'new' | 'active'>(() =>
    newItems.length > 0 ? 'new' : 'active',
  );
  // The drawer carries two sections: the reminders (unchanged) and the alerts.
  const [section, setSection] = useState<'reminders' | 'alerts'>(() =>
    dueReminders.length === 0 && unreadAlertsCount > 0 ? 'alerts' : 'reminders',
  );
  const visibleItems = activeTab === 'new' ? newItems : activeItems;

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

  const handleSnooze = (reminder: Reminder, event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (pendingIds.has(reminder.id) || offlineQueuedIds.has(`snooze:${reminder.id}`)) return;
    // The snooze target runs from the later of now and the reminder's trigger,
    // so snoozing a still-future reminder never fires it early.
    const snoozeUntil = computeSnoozeUntil(reminder);
    if (!isOnline) {
      const queued = enqueue({
        kind: 'snooze_reminder',
        clientMutationId: `snooze:${reminder.id}:${snoozeUntil.toISOString()}`,
        label: `Snooze · ${reminder.title}`,
        payload: { reminderId: reminder.id, snoozeUntil: snoozeUntil.toISOString() },
      });
      // A refused mutation was never stored — the outbox already showed the
      // destructive "queue full" toast.
      if (queued.status === 'full') return;
      markOfflineQueued(`snooze:${reminder.id}`);
      toast({
        title: 'Saved offline',
        description: 'This alarm is stored on the device and will sync automatically.',
      });
      return;
    }
    void snoozeReminder(reminder.id, snoozeUntil);
  };

  const handleDone = (reminder: Reminder, event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (pendingIds.has(reminder.id) || offlineQueuedIds.has(`done:${reminder.id}`)) return;
    if (!isOnline) {
      const queued = enqueue({
        kind: 'done_reminder',
        clientMutationId: `done:${reminder.id}`,
        label: `Done · ${reminder.title}`,
        payload: { reminderId: reminder.id },
      });
      // A refused mutation was never stored — the outbox already showed the
      // destructive "queue full" toast.
      if (queued.status === 'full') return;
      markOfflineQueued(`done:${reminder.id}`);
      toast({
        title: 'Saved offline',
        description: 'This alarm is stored on the device and will sync automatically.',
      });
      return;
    }
    void dismissReminder(reminder.id);
  };

  const handleMarkAllAlertsRead = () => {
    markAllAlertsAsRead.mutate({ userId: user?.id, userEmail: user?.email });
  };

  /**
   * A tapped alert is marked as read and — when it points at a record — the
   * drawer navigates to that record. A system-level alert simply closes the
   * drawer.
   */
  const handleAlertClick = (alert: Notification) => {
    if (!alert.is_read) markAlertAsRead.mutate(alert.id);
    const route = resolveAlertTargetRoute(alert);
    onClose();
    if (route) onNavigate(route);
  };

  const handleAlertDismiss = (
    alert: Notification,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.stopPropagation();
    dismissAlert.mutate(alert.id);
  };

  const handleClearAll = () => {
    void clearAllNotifications().then((result) => {
      if (result && result.synced === false) {
        toast({ title: 'Cleared on this device — will sync when online' });
      }
    });
  };

  if (!open) return null;

  const showAndroidEnableButton = isAndroidDevice() && androidPermission === 'default';
  const androidPermissionLabel = !isAndroidDevice()
    ? null
    : typeof Notification === 'undefined'
      ? 'Android notifications unavailable'
      : androidPermission === 'unsupported'
        ? Notification.permission === 'default'
          ? 'Android alerts not set up'
          : Notification.permission === 'granted'
            ? 'Android alerts enabled'
            : 'Android alerts blocked'
        : androidPermission === 'granted'
          ? 'Android alerts enabled'
          : androidPermission === 'denied'
            ? 'Android alerts blocked'
            : 'Android alerts not set up';

  // The subtitle shows BOTH the Android alert state AND the local mute state —
  // the old label hid the mute toggle behind the permission text.
  const soundStateLabel = muted ? 'Sound muted' : 'Sound on';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
        className="w-full bg-white rounded-t-[20px] max-h-[85dvh] flex flex-col pb-[env(safe-area-inset-bottom)]"
      >
        <div className="p-4 border-b border-[#E2E8F0] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[#1A1A2E]">Notifications</h2>
            <p className="text-xs text-[#47464C]">Reminders &amp; follow-ups</p>
            <p className="text-xs text-[#64748B] mt-0.5">
              {androidPermissionLabel ? `${androidPermissionLabel} · ` : ''}
              {soundStateLabel}
            </p>
            {showAndroidEnableButton ? (
              <button
                type="button"
                onClick={onEnableAndroidAlerts}
                className="mt-1.5 min-h-[44px] px-3 rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold flex items-center justify-center"
              >
                Enable alerts
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleSound}
              aria-label={muted ? 'Unmute sound alerts' : 'Mute sound alerts'}
              title={muted ? 'Unmute sound alerts' : 'Mute sound alerts'}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#47464C] hover:bg-[#F8F9FA]"
            >
              {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#47464C]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div role="tablist" aria-label="Notification sections" className="grid grid-cols-2 gap-2 p-3 border-b border-[#E2E8F0]">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'reminders'}
            onClick={() => setSection('reminders')}
            className={`min-h-[44px] rounded-[10px] text-sm font-semibold flex items-center justify-center gap-2 ${section === 'reminders' ? 'bg-[#1A1A2E] text-white' : 'bg-[#F8F9FA] text-[#47464C]'}`}
          >
            <Clock className="w-4 h-4 shrink-0" />
            Reminders
            {dueReminders.length > 0 && (
              <span className="min-w-[20px] h-5 px-1 rounded-full bg-[#C9A84C] text-[#1A1A2E] font-utility text-[11px] font-bold flex items-center justify-center">
                {dueReminders.length}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'alerts'}
            onClick={() => setSection('alerts')}
            className={`min-h-[44px] rounded-[10px] text-sm font-semibold flex items-center justify-center gap-2 ${section === 'alerts' ? 'bg-[#1A1A2E] text-white' : 'bg-[#F8F9FA] text-[#47464C]'}`}
          >
            <Bell className="w-4 h-4 shrink-0" />
            Alerts
            {unreadAlertsCount > 0 && (
              <span className="min-w-[20px] h-5 px-1 rounded-full bg-[#DC2626] text-white font-utility text-[11px] font-bold flex items-center justify-center">
                {unreadAlertsCount}
              </span>
            )}
          </button>
        </div>

        {section === 'reminders' ? (
          <>
        <div role="tablist" aria-label="Reminder notifications" className="grid grid-cols-2 gap-2 p-3 border-b border-[#E2E8F0]">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'new'}
            onClick={() => setActiveTab('new')}
            className={`min-h-[44px] rounded-[10px] text-sm font-semibold ${activeTab === 'new' ? 'bg-[#1A1A2E] text-white' : 'bg-[#F8F9FA] text-[#47464C]'}`}
          >
            New ({newItems.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'active'}
            onClick={() => setActiveTab('active')}
            className={`min-h-[44px] rounded-[10px] text-sm font-semibold ${activeTab === 'active' ? 'bg-[#1A1A2E] text-white' : 'bg-[#F8F9FA] text-[#47464C]'}`}
          >
            Active Reminders ({activeItems.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
          {visibleItems.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#47464C]">
              {activeTab === 'new' ? 'No new reminders. Your bell is clear.' : 'No active reminders.'}
            </div>
          ) : (
            visibleItems.map((notification) => {
              const snoozeQueued = offlineQueuedIds.has(`snooze:${notification.reminder_id}`);
              const doneQueued = offlineQueuedIds.has(`done:${notification.reminder_id}`);
              const actedPending = pendingIds.has(notification.reminder_id);
              // Live due state: the drawer's own 30s clock re-evaluates the
              // effective trigger, so a reminder that crosses its due time
              // while the drawer is open highlights without a refetch.
              const triggerMs = getEffectiveReminderTriggerMs(notification.reminder);
              const isDueNow = triggerMs !== null && triggerMs <= nowMs;
              return (
                <div
                  key={notification.id}
                  className={`p-3.5 transition-colors ${isDueNow && !notification.read ? 'bg-[#FFFBEB]/60' : 'bg-white'}`}
                >
                  <button
                    type="button"
                    disabled={!notification.target_route}
                    onClick={() => {
                      if (notification.target_route) {
                        onClose();
                        onNavigate(notification.target_route);
                      }
                    }}
                    className="w-full text-left flex items-start gap-3 rounded-[10px] hover:bg-[#F8F9FA] disabled:cursor-default"
                  >
                    <div className="w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0 bg-[#FFFBEB] text-[#D97706]">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-semibold text-[#1A1A2E]">
                          {notification.title}
                        </span>
                        <span className="font-utility text-[11px] text-[#47464C] whitespace-nowrap shrink-0">
                          {notification.time_label}
                        </span>
                      </div>
                      <p className="text-xs text-[#47464C] mt-0.5 leading-relaxed">
                        {notification.entity_name}
                        {notification.entity_role && notification.entity_role !== 'Customer'
                          ? ` · ${notification.entity_role}`
                          : ''}
                      </p>
                      {notification.reminder.description ? (
                        <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">
                          {notification.reminder.description}
                        </p>
                      ) : null}
                    </div>
                  </button>
                  <div className="flex items-center justify-end gap-2 mt-2 pl-12">
                    <button
                      type="button"
                      disabled={actedPending || snoozeQueued}
                      onClick={(event) => handleSnooze(notification.reminder, event)}
                      className="min-h-[44px] px-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-xs font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      {snoozeQueued ? 'Snooze queued' : 'Snooze +1 hr'}
                    </button>
                    <button
                      type="button"
                      disabled={actedPending || doneQueued}
                      onClick={(event) => handleDone(notification.reminder, event)}
                      className="min-h-[44px] px-3 rounded-[10px] bg-[#ECFDF5] border border-[#A7F3D0] text-xs font-semibold text-[#047857] flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      {doneQueued ? 'Done queued' : 'Done'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="p-4 border-t border-[#E2E8F0]">
          <button
            type="button"
            disabled={newItems.length === 0 || isClearing}
            onClick={handleClearAll}
            className="w-full min-h-[48px] rounded-[12px] border border-[#E2E8F0] bg-white text-[#1A1A2E] font-semibold text-base disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isClearing ? 'Clearing…' : 'Clear all notifications'}
          </button>
          {newItems.length === 0 ? (
            <p className="text-xs text-center text-[#64748B] mt-2">
              Bell cleared — active reminders remain in Today &amp; Active Reminders.
            </p>
          ) : null}
        </div>
          </>
        ) : (
          <>
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#E2E8F0]">
            <span className="text-xs text-[#47464C]">
              {alerts.length} alert{alerts.length === 1 ? '' : 's'}
            </span>
            {unreadAlertsCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllAlertsRead}
                className="min-h-[44px] px-3 rounded-[10px] text-xs font-semibold text-[#1A1A2E] border border-[#E2E8F0] bg-[#F8F9FA] whitespace-nowrap"
              >
                Clear all
              </button>
            )}
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
            {alerts.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#47464C]">
                No alerts right now. New assignments and approvals show up here.
              </div>
            ) : (
              alerts.map((alert) => (
                <div
                  key={alert.id}
                  className={`p-3.5 ${alert.priority === 'urgent' ? 'bg-destructive/5 border-l-4 border-l-destructive' : alert.is_read ? 'bg-card' : 'bg-accent/10'}`}
                >
                  <button
                    type="button"
                    onClick={() => handleAlertClick(alert)}
                    className="w-full text-left flex items-start gap-3 rounded-[10px] hover:bg-[#F8F9FA]"
                  >
                    <div className="w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0 bg-[#EEF2F6] text-[#1A1A2E]">
                      <Bell className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-semibold text-[#1A1A2E] flex items-center gap-1.5">
                          {!alert.is_read && (
                            <span
                              className="w-2 h-2 rounded-full bg-[#DC2626] shrink-0"
                              aria-label="Unread"
                            />
                          )}
                          {alert.title}
                        </span>
                        <span className="font-utility text-[11px] text-[#47464C] whitespace-nowrap shrink-0">
                          {formatRelativeIstTimestamp(alert.created_at)}
                        </span>
                      </div>
                      {alert.priority === 'urgent' ? (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-destructive px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-destructive-foreground">
                          <AlertCircle className="h-3 w-3 shrink-0" />
                          Special Attention
                        </span>
                      ) : null}
                      {alert.message && (
                        <p className="text-xs text-[#47464C] mt-0.5 leading-relaxed">
                          {alert.message}
                        </p>
                      )}
                    </div>
                  </button>
                  <div className="flex items-center justify-end gap-2 mt-2 pl-12">
                    <button
                      type="button"
                      onClick={(event) => handleAlertDismiss(alert, event)}
                      aria-label={`Dismiss ${alert.title}`}
                      className="min-h-[44px] px-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] text-xs font-semibold text-[#1A1A2E] flex items-center justify-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5 shrink-0" />
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            )}
            {hasMoreAlerts && (
              <div className="border-t border-[#E2E8F0] p-3">
                <button
                  type="button"
                  onClick={loadMoreAlerts}
                  disabled={loadingMoreAlerts}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#E2E8F0] bg-white text-sm font-semibold text-[#1A1A2E] disabled:opacity-50"
                >
                  {loadingMoreAlerts ? 'Loading…' : 'Load more alerts'}
                </button>
              </div>
            )}
          </div>
          </>
        )}
      </div>
    </div>
  );
};
/* -------------------------------------------------------------------------- */
/* Pending outbox drawer                                                      */
/* -------------------------------------------------------------------------- */

/** Drawer listing the durable mutation queue and its conflicts. */
export const PendingOutboxDrawer: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const { outbox, isOnline, isSyncingOutbox, syncOutboxNow, resolveOutboxConflict, recoverDuplicateLeadAsActivity, recoveringIds, recoveryErrors: contextRecoveryErrors } =
    useWeakSignalOutbox();
  const { leads } = useLeads();
  const [recoveryLeadIds, setRecoveryLeadIds] = useState<Record<string, string>>({});
  const [recoveryCollab, setRecoveryCollab] = useState<Record<string, boolean>>({});

  const [duplicateChecks, setDuplicateChecks] = useState<Record<string, { status: 'loading' | 'done' | 'error'; result: LeadPhoneDuplicateResult | null; error: string | null }>>({});

  const wasOnlineRef = useRef(isOnline);

  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (isOnline && !wasOnline) {
      setDuplicateChecks((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => value.status !== 'error')));
    }
  }, [isOnline]);

  useEffect(() => {
    if (!open || !isOnline) return;
    const queuedDuplicates = outbox.filter((item) => item.status === 'needs_review' && item.kind === 'create_lead' && item.conflictReason === 'duplicate_db');
    let cancelled = false;
    for (const item of queuedDuplicates) {
      if (duplicateChecks[item.id]) continue;
      const queuedLead = item.payload.lead as Record<string, unknown> | undefined;
      const phoneDigits = String(queuedLead?.phone ?? '').replace(/\D/g, '').slice(-10);
      if (phoneDigits.length !== 10) {
        setDuplicateChecks((current) => ({ ...current, [item.id]: { status: 'error', result: null, error: 'A valid 10-digit phone number was not found in this queued lead.' } }));
        continue;
      }
      setDuplicateChecks((current) => ({ ...current, [item.id]: { status: 'loading', result: null, error: null } }));
      void checkActiveLeadPhoneDuplicate(phoneDigits).then((outcome) => {
        if (cancelled) return;
        if (outcome.ok === false) {
          setDuplicateChecks((current) => ({ ...current, [item.id]: { status: 'error', result: null, error: outcome.error } }));
          return;
        }
        setDuplicateChecks((current) => ({ ...current, [item.id]: { status: 'done', result: outcome.result, error: null } }));
        if (outcome.result.matchedLeadId) {
          setRecoveryLeadIds((current) => ({ ...current, [item.id]: outcome.result.matchedLeadId! }));
        }
      }).catch((error: unknown) => {
        if (cancelled) return;
        setDuplicateChecks((current) => ({ ...current, [item.id]: { status: 'error', result: null, error: error instanceof Error ? error.message : 'Duplicate lookup failed.' } }));
      });
    }
    return () => { cancelled = true; };
  }, [open, isOnline, outbox, duplicateChecks]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pending Sync Outbox"
        className="w-full bg-white rounded-t-[20px] max-h-[85dvh] flex flex-col pb-[env(safe-area-inset-bottom)]"
      >
        <div className="p-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#1A1A2E]">Pending Sync Outbox</h2>
            <p className="font-utility text-xs text-[#47464C]">
              FIFO queue ({outbox.length}/50 device limit)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close outbox drawer"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#47464C]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {outbox.length === 0 ? (
            <div className="py-8 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-[#059669] mx-auto" />
              <div className="text-sm font-semibold text-[#1A1A2E]">All updates synced</div>
              <p className="text-xs text-[#47464C]">No pending mutations on this device.</p>
            </div>
          ) : (
            outbox.map((item) => (
              <div
                key={item.id}
                className={`p-3.5 rounded-[12px] border space-y-2 ${
                  item.status === 'needs_review'
                    ? 'bg-[#FEF2F2] border-[#FECACA]'
                    : 'bg-[#F8F9FA] border-[#E2E8F0]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#1A1A2E]">{item.label}</div>
                    <div className="font-utility text-[11px] text-[#47464C] mt-0.5">
                      Queued {formatShortDateTime(item.createdAt)}
                      {item.attempts > 0 ? ` · attempt ${item.attempts}` : ''}
                    </div>
                  </div>
                  <StatusBadge
                    tone={item.status === 'needs_review' ? 'overdue' : 'due_today'}
                    label={item.status === 'needs_review' ? 'Needs Review' : 'Queued'}
                  />
                </div>
                {item.conflictMessage && (
                  <p className="text-xs font-medium text-[#DC2626]">{item.conflictMessage}</p>
                )}
                {item.status === 'needs_review' && (
                  // duplicate_db and terminal_db are both AUTHORITATIVE
                  // database rejections: a forced "Keep Anyway" would hit the
                  // same wall on the next write, so they offer discard only.
                  <div className={"grid gap-2 pt-1 " + (item.conflictReason === 'duplicate_db' || item.conflictReason === 'terminal_db' ? 'grid-cols-1' : 'grid-cols-2')}>
                    <button
                      type="button"
                      onClick={() => void resolveOutboxConflict(item.id, 'merge_discard')}
                      className="min-h-[44px] rounded-[10px] border border-[#E2E8F0] bg-white text-xs font-semibold text-[#1A1A2E]"
                    >
                      {item.conflictReason === 'duplicate_db'
                        ? 'Discard (blocked by the database)'
                        : item.conflictReason === 'terminal_db'
                          ? 'Discard (rejected by the database)'
                          : item.conflictReason === 'retry_exhausted' || item.conflictReason === 'staff_profile'
                            ? 'Discard update'
                            : 'Discard Duplicate'}
                    </button>
                    {item.conflictReason === 'duplicate_db' || item.conflictReason === 'terminal_db' ? null :
                      item.conflictReason === 'retry_exhausted' || item.conflictReason === 'staff_profile' ? (
                      <button
                        type="button"
                        onClick={() => void resolveOutboxConflict(item.id, 'retry')}
                        className="min-h-[44px] rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold"
                      >
                        {item.conflictReason === 'staff_profile' ? 'Retry after profile fix' : 'Retry sync'}
                      </button>
                    ) : (
                      // A database block can never be forced through: the unique
                      // index rejects the write, so "keep anyway" would fail.
                      <button
                        type="button"
                        onClick={() => void resolveOutboxConflict(item.id, 'force_create')}
                        className="min-h-[44px] rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold"
                      >
                        Keep Anyway
                      </button>
                    )}
                  </div>
                )}
                {item.status === 'needs_review' && item.kind === 'create_lead' && item.conflictReason === 'duplicate_db' && (() => {
                  const queuedLead = item.payload.lead as Record<string, unknown> | undefined;
                  const phoneDigits = String(queuedLead?.phone ?? '').replace(/\D/g, '').slice(-10);
                  const candidates = leads.filter((lead) => phoneDigits.length === 10 && String(lead.phone ?? '').replace(/\D/g, '').slice(-10) === phoneDigits);
                  const duplicateCheck = duplicateChecks[item.id];
                  const matchedLeadId = duplicateCheck?.result?.matchedLeadId;
                  const matchedLead = matchedLeadId ? leads.find((lead) => lead.id === matchedLeadId) : null;
                  const assignedTo = duplicateCheck?.result?.assignedTo || matchedLead?.assigned_to || 'Unassigned';
                  return (
                    <div className="space-y-2 pt-2 border-t border-[#FECACA]">
                      {duplicateCheck?.result?.matchedLeadId ? (
                        <div className="rounded-[10px] border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                          <p className="font-semibold">Exists — Assigned to {assignedTo}</p>
                          <p className="mt-1">{[duplicateCheck.result.matchScope, duplicateCheck.result.status, duplicateCheck.result.matchedOn].filter(Boolean).join(' · ')}</p>
                        </div>
                      ) : null}
                      {duplicateCheck?.status === 'error' ? (
                        <div className="space-y-2"><p role="alert" className="text-xs text-[#DC2626]">{duplicateCheck.error}</p><button type="button" className="w-full min-h-[44px] rounded-[10px] border border-[#E2E8F0] bg-white text-xs font-semibold" onClick={() => setDuplicateChecks((current) => { const next = { ...current }; delete next[item.id]; return next; })}>Retry lookup</button></div>
                      ) : null}
                      {!matchedLeadId ? <>
                        <label className="block text-xs font-semibold text-[#1A1A2E]" htmlFor={`recovery-lead-${item.id}`}>Existing lead for recovery (local fallback)</label>
                        <select id={`recovery-lead-${item.id}`} value={recoveryLeadIds[item.id] ?? ''} onChange={(event) => setRecoveryLeadIds((current) => ({ ...current, [item.id]: event.target.value }))} className="w-full min-h-[44px] rounded-[10px] border border-[#E2E8F0] bg-white px-3 text-sm">
                          <option value="">Select a matching lead</option>
                          {candidates.map((lead) => <option key={lead.id} value={lead.id}>{lead.name} · {lead.assigned_to || 'Unassigned'}</option>)}
                        </select>
                        {candidates.length === 0 && duplicateCheck?.status !== 'loading' && <p className="text-xs text-[#47464C]">No matching lead is available in this list. Refresh lead data or discard the queued entry.</p>}
                      </> : null}
                      <label className="flex min-h-[44px] items-center gap-2 text-xs text-[#1A1A2E]"><input type="checkbox" checked={recoveryCollab[item.id] ?? false} onChange={(event) => setRecoveryCollab((current) => ({ ...current, [item.id]: event.target.checked }))} />Also request collaboration</label>
                      {contextRecoveryErrors[item.id] ? <p role="alert" className="text-xs text-[#DC2626]">{contextRecoveryErrors[item.id]}</p> : null}
                      <button type="button" disabled={!isOnline || !recoveryLeadIds[item.id] || recoveringIds[item.id] === true} onClick={() => { void recoverDuplicateLeadAsActivity(item.id, recoveryLeadIds[item.id], recoveryCollab[item.id] ?? false).then(() => { setRecoveryLeadIds((current) => { const next = { ...current }; delete next[item.id]; return next; }); }).catch(() => undefined); }} className="w-full min-h-[44px] rounded-[10px] bg-[#1A1A2E] text-white text-xs font-semibold disabled:opacity-50">{recoveringIds[item.id] === true ? 'Saving activity…' : 'Save as Activity on Existing Lead'}</button>
                    </div>
                  );
                })()}
              </div>
            ))
          )}
        </div>

        <div className="p-4 border-t border-[#E2E8F0]">
          <button
            type="button"
            disabled={!isOnline || outbox.length === 0 || isSyncingOutbox}
            onClick={() => void syncOutboxNow()}
            className="w-full min-h-[48px] rounded-[12px] bg-[#C9A84C] disabled:opacity-50 text-[#1A1A2E] font-semibold text-base flex items-center justify-center gap-2"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncingOutbox ? 'animate-spin' : ''}`} />
            <span>
              {!isOnline
                ? 'Offline — Waiting for Network'
                : isSyncingOutbox
                  ? 'Syncing Queue…'
                  : 'Sync Outbox Now'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
