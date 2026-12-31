import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PhoneCall, Search, X } from 'lucide-react';

import { useLeads } from '@/hooks/useLeads';
import { useCustomers } from '@/hooks/useCustomers';
import { useProfessionals } from '@/hooks/useProfessionals';
import { useTasks } from '@/hooks/useTasks';
import type { Reminder } from '@/hooks/useReminders';
import { useNotificationClearSync } from '@/hooks/useNotificationClearSync';
import { useLogActivity } from '@/hooks/useActivityLog';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { completeTaskWithRecurrence } from '@/mobile/lib/taskActions';
import { logTaskActivity } from '@/mobile/lib/taskActivity';
import { requireSafeStaffName } from '@/mobile/lib/staffAttribution';
import { supabase } from '@/integrations/supabase/client';
import { flushQueuedLeadActionAttempts } from '@/lib/leadActionAttempts';

import { WeakSignalOutboxProvider } from '@/mobile/outbox/WeakSignalOutboxContext';
import { WorkspaceGate } from '@/mobile/routing/WorkspaceGate';
import {
  recordCallIntent,
  useCallIntentWatcher,
  type CallIntentTarget,
} from '@/mobile/hooks/useCallIntentWatcher';
import { buildMobilePath, parseMobilePath, writeWorkspacePreference } from '@/mobile/routing/workspacePreference';
import { resolveMobileSearchDestination } from '@/mobile/routing/mobileSearchRouting';
import { openFullCrmRoute } from '@/mobile/routing/handoffHelper';
import { buildEntityProfileTaskUrl, readEntityProfileTaskId } from '@/mobile/lib/entityProfileTaskRouting';
import { MobileGlobalSearchBar } from '@/mobile/components/MobileGlobalSearchBar';
import { useReminderFeed } from '@/hooks/useReminderFeed';
import { resolveReminderTarget } from '@/mobile/lib/mobileNotifications';
import { MobileControlPanelProvider, useMobileControlPanel } from '@/mobile/lib/controlPanelContext';
import {
  requestAndroidNotificationPermission,
  unlockNotificationAudio,
  useReminderAlertWatcher,
} from '@/mobile/lib/notificationAlerts';
import { toMobileCustomer, toMobileLead, toMobileProfessional } from '@/mobile/lib/mappers';
import { ClockInOutModal } from '@/components/hr/ClockInOutModal';
import { MobileClockInReminderBanner } from '@/mobile/components/MobileClockInReminderBanner';
import { formatPhoneDisplay } from '@/mobile/lib/format';
import {
  getAttendanceDateKey,
  resolveAttendanceStatus,
  type AttendanceTodayRecord,
  type AttendanceUiState,
} from '@/mobile/lib/clockMode';
import {
  CALL_LOG_PICKER_MAX_MATCHES,
  filterCallLogContacts,
  hasMoreCallLogMatches,
  type CallLogContact,
} from '@/mobile/lib/contactPicker';

import {
  BottomTabBar,
  MobileErrorBoundary,
  NotificationsDrawer,
  PendingOutboxDrawer,
  PersistentTopBar,
  QuickAddSheet,
  VersionCheckBanner,
  WeakSignalSyncStrip,
} from '@/mobile/shell/MobileShell';

import {
  CallOutcomeSheet,
  TaskDetailSheet,
  TodayPage,
  WorkPage,
} from '@/mobile/screens/DailyWorkScreens';
import { MobileLeadForm } from '@/mobile/screens/LeadScreens';
import {
  EntityProfilePage,
  MobileCustomerEditForm,
  MobileProfessionalEditForm,
  PeoplePage,
} from '@/mobile/screens/PeopleScreens';
import { FullCrmHandoffView, MessagesPage, MorePage } from '@/mobile/screens/CommsAndMoreScreens';

import type { ActivityType } from '@/constants/activityLogConstants';
import type { Json } from '@/integrations/supabase/types';
import type { EntityKind, MainTab, MobileRoute, PendingTaskCompletionHandoff } from '@/mobile/types/crmTypes';


/**
 * Completes the source task only after Convert / Mark Lost has saved.
 * The Postgres task trigger dismisses linked reminders with the task status write.
 */
const PendingTaskCompletionRunner: React.FC<{
  handoff: PendingTaskCompletionHandoff;
  onFinished: () => void;
}> = ({ handoff, onFinished }) => {
  const { updateTask, createNextRecurringInstance } = useTasks();
  const { logActivity } = useLogActivity();
  const { profile, user } = useAuth();
  const { toast } = useToast();
  const startedTaskIdRef = React.useRef<string | null>(null);
  const staffName = requireSafeStaffName(profile?.full_name ?? null, profile?.full_name ?? null);

  useEffect(() => {
    if (startedTaskIdRef.current === handoff.taskId) return;
    startedTaskIdRef.current = handoff.taskId;
    void (async () => {
      try {
        const nowIso = new Date().toISOString();
        const result = await completeTaskWithRecurrence(
          { id: handoff.taskId, is_recurring: handoff.isRecurring },
          {
            updateTask: (taskId, updates) => updateTask(taskId, {
              ...updates,
              completion_outcome: handoff.outcome,
              completion_notes: handoff.notes || null,
              completion_status: handoff.completionStatus,
              attempt_count: handoff.attemptCount,
              last_attempt_at: nowIso,
              next_action_type: handoff.lifecycleAction === 'convert' ? 'convert_to_deal' : null,
              closed_at: nowIso,
              closed_by: user?.id ?? null,
              updated_by: staffName,
            }),
            createNextRecurringInstance,
          },
        );
        if (!result.ok) {
          toast({
            title: 'Lead action saved; task needs attention',
            description: result.error ?? 'The related task could not be completed.',
            variant: 'destructive',
          });
          return;
        }
        await logTaskActivity(
          handoff.taskId,
          'outcome_recorded',
          {
            outcome: handoff.outcome,
            completion_status: handoff.completionStatus,
            notes: handoff.notes,
            attempt_count: handoff.attemptCount,
          } as Json,
          staffName,
          user?.id ?? null,
        );
        await logTaskActivity(
          handoff.taskId,
          'closed',
          {
            closed_by: user?.id ?? null,
            closed_at: nowIso,
            outcome: handoff.outcome,
          } as Json,
          staffName,
          user?.id ?? null,
        );
        try {
          await logActivity({
            lead_id: handoff.leadId,
            activity_type: 'task_outcome_recorded' as ActivityType,
            activity_category: 'task',
            title: `Task Closed: ${handoff.taskTitle} — ${handoff.outcomeLabel}`,
            description: handoff.notes || undefined,
            is_manual: false,
            metadata: {
              source: 'mobile_lead_lifecycle',
              lead_id: handoff.leadId,
              lifecycle_action: handoff.lifecycleAction,
              task_id: handoff.taskId,
              outcome: handoff.outcome,
              outcome_label: handoff.outcomeLabel,
              completion_status: handoff.completionStatus,
              attempt_count: handoff.attemptCount,
              notes: handoff.notes,
            },
            related_entity_type: 'task',
            related_entity_id: handoff.taskId,
          });
        } catch (activityError) {
          console.warn('[mobile lifecycle] Task completion activity could not be logged.', activityError);
        }
        toast({ title: 'Task completed', description: 'The required lead action was saved.' });
      } catch (error) {
        toast({
          title: 'Lead action saved; task needs attention',
          description: error instanceof Error ? error.message : 'The related task could not be completed.',
          variant: 'destructive',
        });
      } finally {
        onFinished();
      }
    })();
  }, [
    handoff.taskId, handoff.taskTitle, handoff.isRecurring, handoff.leadId, handoff.lifecycleAction,
    handoff.outcome, handoff.outcomeLabel, handoff.notes, handoff.completionStatus, handoff.attemptCount,
    updateTask, createNextRecurringInstance,
    logActivity, user?.id, staffName, toast, onFinished,
  ]);
  return null;
};

const MobileWorkspaceController: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { user } = useAuth();
  const { getOptionLabel } = useMobileControlPanel();

  useEffect(() => {
    if (!user?.id || typeof window === "undefined") return;
    const flushQueue = () => {
      if (typeof navigator === "undefined" || navigator.onLine) {
        void flushQueuedLeadActionAttempts(user.id);
      }
    };
    flushQueue();
    window.addEventListener("online", flushQueue);
    return () => window.removeEventListener("online", flushQueue);
  }, [user?.id]);

  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();
  const { tasks, loading: tasksLoading } = useTasks();
  const {
    reminders: mobileReminders,
    ready: mobileRemindersReady,
    dismissReminder: feedDismissReminder,
    snoozeReminder: feedSnoozeReminder,
    pendingIds: feedPendingIds,
  } = useReminderFeed();
  const { clearedAt, clearAllNotifications, isClearing } = useNotificationClearSync();

  /** Reads the stored mute preference without touching it — never throws. */
  const readMutedPreference = useCallback((id?: string): boolean => {
    if (!id || typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(`mm_notification_muted_v1:${id}`) === 'true';
    } catch {
      return false;
    }
  }, []);

  // Lazy init: the mute icon matches storage on the very first paint instead of
  // flashing "unmuted" until an effect runs.
  const [muted, setMuted] = useState<boolean>(() => readMutedPreference(user?.id));
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  useEffect(() => {
    setMuted(readMutedPreference(user?.id));
  }, [readMutedPreference, user?.id]);

  // One-time app-level audio unlock: the AudioContext is only unlocked by a
  // real user gesture (a later chime can never unlock it itself).
  useEffect(() => {
    const unlock = () => unlockNotificationAudio();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true, capture: true });
    window.addEventListener('keydown', unlock, { once: true, passive: true, capture: true });
    const onVisible = () => {
      if (document.visibilityState === 'visible') unlockNotificationAudio();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const mobileReminderLookups = useMemo(
    () => ({
      leads: leads.map(toMobileLead),
      customers: customers.map(toMobileCustomer),
      professionals: professionals.map(toMobileProfessional),
      tasks,
      getOptionLabel,
      customersLive: customers,
      professionalsLive: professionals,
    }),
    [customers, getOptionLabel, leads, professionals, tasks],
  );
  // resolveReminderTarget directly — building a whole notification entry per
  // reminder per tick allocated far more than the watcher needed.
  const resolveReminderBody = useCallback(
    (reminder: Reminder) => resolveReminderTarget(reminder, mobileReminderLookups).entityName,
    [mobileReminderLookups],
  );
  const resolveReminderUrl = useCallback(
    (reminder: Reminder) => {
      const targetRoute = resolveReminderTarget(reminder, mobileReminderLookups).route;
      return targetRoute ? buildMobilePath(targetRoute) : buildMobilePath({ name: 'today' });
    },
    [mobileReminderLookups],
  );
  // Returns void on purpose: leaf components own their own useNow() clock, so
  // the whole /m tree no longer re-renders every 30 seconds.
  useReminderAlertWatcher({
    reminders: mobileReminders,
    clearedAt,
    userId: user?.id,
    muted,
    ready: mobileRemindersReady,
    resolveBody: resolveReminderBody,
    resolveUrl: resolveReminderUrl,
  });

  // SPA navigation requested by the notification service worker: a tap on a
  // system notification focuses the app and routes in place, never a full
  // reload that would wipe unsaved forms.
  const handleServiceWorkerRoute = useCallback(
    (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== 'mm:open-route') return;
      const route = parseMobilePath(data.url ?? '');
      navigate(buildMobilePath(route ?? { name: 'today' }));
    },
    [navigate],
  );
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', handleServiceWorkerRoute);
    return () => navigator.serviceWorker.removeEventListener('message', handleServiceWorkerRoute);
  }, [handleServiceWorkerRoute]);

  // Reactively mirrors the Android notification permission, so the drawer's
  // "Enable alerts" affordance disappears the moment it is granted elsewhere.
  const [androidPermission, setAndroidPermission] = useState<NotificationPermission | 'unsupported'>(
    () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission),
  );
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof Notification === 'undefined') return;
    const permissions = navigator.permissions;
    if (!permissions?.query) return;
    let status: PermissionStatus | null = null;
    const onChange = () => setAndroidPermission(Notification.permission);
    void permissions
      .query({ name: 'notifications' as PermissionName })
      .then((permissionStatus) => {
        status = permissionStatus;
        status.onchange = onChange;
        setAndroidPermission(Notification.permission);
      })
      .catch(() => undefined);
    return () => {
      if (status) status.onchange = null;
    };
  }, []);

  // Toggle ONLY mutes and persists — requesting the Android permission is a
  // separate affordance, so the first tap on the sound icon can never silence
  // chimes as a side effect of a permission prompt.
  const handleToggleReminderSound = useCallback(() => {
    unlockNotificationAudio();
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (user?.id) {
      try {
        window.localStorage.setItem(`mm_notification_muted_v1:${user.id}`, String(next));
      } catch {
        // The in-memory mute state still applies when local storage is unavailable.
      }
    }
  }, [user?.id]);

  const handleEnableAndroidAlerts = useCallback(() => {
    void requestAndroidNotificationPermission().then((permission) => {
      if (permission === 'unsupported') return;
      setAndroidPermission(permission);
      if (permission === 'denied') {
        toast({
          title: 'Android notifications blocked',
          description: 'Allow notifications for this site in Android or Chrome settings.',
        });
      }
    });
  }, [toast]);

  const [clockModalOpen, setClockModalOpen] = useState(false);
  const [attendanceState, setAttendanceState] = useState<AttendanceUiState>({ status: 'loading', record: null });
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [outboxOpen, setOutboxOpen] = useState(false);
  const [quickAddState, setQuickAddState] = useState<{
    open: boolean;
    mode: 'menu' | 'task' | 'note' | 'reminder';
    preselected?: { entityType: EntityKind; entityId: string };
  }>({ open: false, mode: 'menu' });
  const [callLogPickerOpen, setCallLogPickerOpen] = useState(false);
  const [callLogQuery, setCallLogQuery] = useState('');
  const [callOutcomeMode, setCallOutcomeMode] = useState<'call' | 'complete'>('call');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [pendingLeadLifecycle, setPendingLeadLifecycle] = useState<{ leadId: string; action: 'convert' | 'lost' } | null>(null);
  const [pendingTaskCompletion, setPendingTaskCompletion] = useState<{ handoff: PendingTaskCompletionHandoff; ready: boolean } | null>(null);

  const { callOutcomeTarget, openCallOutcome, dismissCallOutcome } =
    useCallIntentWatcher();

  const parsedRoute = useMemo(() => parseMobilePath(location.pathname), [location.pathname]);

  // An unknown `/m/...` URL is redirected to the Today screen instead of being
  // left in the address bar as an invalid deep link.
  useEffect(() => {
    if (parsedRoute === null) {
      navigate(buildMobilePath({ name: 'today' }), { replace: true });
    }
  }, [parsedRoute, navigate]);

  const route = useMemo<MobileRoute>(
    () => parsedRoute ?? ({ name: 'today' as const }),
    [parsedRoute],
  );

  const currentRouteKey = buildMobilePath(route);
  const prevRouteKeyRef = React.useRef(currentRouteKey);
  useEffect(() => {
    if (prevRouteKeyRef.current === currentRouteKey) return;
    prevRouteKeyRef.current = currentRouteKey;
    if (
      pendingLeadLifecycle &&
      (route.name !== 'entity_profile' ||
        route.entityType !== 'lead' ||
        route.entityId !== pendingLeadLifecycle.leadId)
    ) {
      setPendingLeadLifecycle(null);
    }
    if (
      pendingTaskCompletion &&
      !pendingTaskCompletion.ready &&
      (route.name !== 'entity_profile' ||
        route.entityType !== 'lead' ||
        route.entityId !== pendingTaskCompletion.handoff.leadId)
    ) {
      setPendingTaskCompletion(null);
    }
  }, [currentRouteKey, route, pendingLeadLifecycle, pendingTaskCompletion]);

  const onNavigate = useCallback(
    (next: MobileRoute) => {
      navigate(buildMobilePath(next));
    },
    [navigate],
  );

  const goBack = useCallback(() => {
    navigate(-1);
  }, [navigate]);

  const selectMainTab = useCallback(
    (tab: MainTab) => {
      navigate(buildMobilePath({ name: tab } as MobileRoute));
    },
    [navigate],
  );

  const isMainTab =
    route.name === 'today' ||
    route.name === 'work' ||
    route.name === 'people' ||
    route.name === 'more';

  const activeTab: MainTab = isMainTab ? (route.name as MainTab) : 'today';

  const workTaskId = route.name === 'work' ? route.taskId ?? null : null;
  const profileTaskId = route.name === 'entity_profile' ? readEntityProfileTaskId(location.search) : null;
  const profileSourceTaskId =
    route.name === 'entity_profile'
      ? (route.sourceTaskId ?? new URLSearchParams(location.search).get('sourceTaskId'))
      : null;

  const openEntityProfileTask = useCallback((taskId: string) => {
    navigate(buildEntityProfileTaskUrl(location.pathname, location.search, taskId), { state: { taskOverlay: true } });
  }, [location.pathname, location.search, navigate]);

  const closeEntityProfileTask = useCallback(() => {
    const taskOverlay = (location.state as { taskOverlay?: boolean } | null)?.taskOverlay;
    if (taskOverlay) navigate(-1);
    else navigate(buildEntityProfileTaskUrl(location.pathname, location.search, null), { replace: true });
  }, [location.pathname, location.search, location.state, navigate]);

  // Search exists only on Today and Work; any route transition collapses it.
  useEffect(() => {
    setMobileSearchOpen(false);
  }, [location.pathname]);

  /**
   * Authoritative read of today's attendance row. The UTC date key must match
   * the desktop screen and both clock Edge Functions.
   */
  const refreshAttendance = useCallback(async () => {
    if (!user?.id) {
      setAttendanceState({ status: 'not_clocked_in', record: null });
      return;
    }
    try {
      const today = getAttendanceDateKey();
      const { data, error } = await supabase
        .from('attendance_records')
        .select('clock_in, clock_out, total_hours')
        .eq('staff_id', user.id)
        .eq('date', today)
        .maybeSingle();

      if (error) {
        console.warn('[mobile attendance]', error);
        setAttendanceState((prev) => ({
          status: 'error',
          record: prev.record,
          errorMessage: 'Could not verify attendance status',
        }));
        return;
      }

      const record = (data ?? null) as AttendanceTodayRecord | null;
      setAttendanceState({
        status: resolveAttendanceStatus(record),
        record,
        errorMessage: null,
      });
    } catch (error) {
      console.warn('[mobile attendance]', error);
      setAttendanceState((prev) => ({
        status: 'error',
        record: prev.record,
        errorMessage: 'Could not verify attendance status',
      }));
    }
  }, [user?.id]);

  useEffect(() => {
    void refreshAttendance();
  }, [refreshAttendance]);

  // Re-check when the app returns to the foreground or the user revisits
  // either attendance surface.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refreshAttendance();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [refreshAttendance]);

  useEffect(() => {
    if (route.name === 'today' || route.name === 'more') {
      void refreshAttendance();
    }
  }, [route.name, refreshAttendance]);

  const handleOpenClockModal = useCallback(() => {
    if (attendanceState.status === 'error') {
      void refreshAttendance();
      return;
    }
    if (attendanceState.status === 'loading' || attendanceState.status === 'clocked_out') return;
    setClockModalOpen(true);
  }, [attendanceState.status, refreshAttendance]);

  /**
   * A deep link to a task that no longer exists must not leave the user on an
   * empty sheet — bounce back to the work list.
   */
  useEffect(() => {
    const missingWorkTask = Boolean(workTaskId) && !tasksLoading && !tasks.some((task) => task.id === workTaskId);
    const missingProfileTask = Boolean(profileTaskId) && !tasksLoading && !tasks.some((task) => task.id === profileTaskId);
    if (!missingWorkTask && !missingProfileTask) return;
    toast({ title: 'Task not found', description: 'This task is no longer available.', variant: 'destructive' });
    if (missingProfileTask) closeEntityProfileTask();
    else navigate(buildMobilePath({ name: 'work' }), { replace: true });
  }, [closeEntityProfileTask, navigate, profileTaskId, tasks, tasksLoading, toast, workTaskId]);

  const allContactsForCallLog = useMemo<CallLogContact[]>(
    () => [
      ...leads
        .filter((lead) => lead.status !== 'lost')
        .map((lead) => ({
          entityType: 'lead' as EntityKind,
          entityId: lead.id,
          name: lead.name,
          phone: lead.phone,
          sub: lead.id.slice(0, 8),
        })),
      ...customers.map((customer) => ({
        entityType: 'customer' as EntityKind,
        entityId: customer.id,
        name: customer.name,
        phone: customer.phone,
        sub: customer.id.slice(0, 8),
      })),
      ...professionals.map((professional) => ({
        entityType: 'professional' as EntityKind,
        entityId: professional.id,
        name: professional.name,
        phone: professional.phone,
        sub: professional.firm_name ?? professional.id.slice(0, 8),
      })),
    ],
    [leads, customers, professionals],
  );

  const visibleCallLogContacts = useMemo(
    () => filterCallLogContacts(allContactsForCallLog, callLogQuery, CALL_LOG_PICKER_MAX_MATCHES),
    [allContactsForCallLog, callLogQuery],
  );

  const callLogMatchesTruncated = useMemo(
    () => hasMoreCallLogMatches(allContactsForCallLog, callLogQuery, CALL_LOG_PICKER_MAX_MATCHES),
    [allContactsForCallLog, callLogQuery],
  );

  const handleOpenCallOutcome = useCallback(
    (target: CallIntentTarget) => {
      setCallOutcomeMode('call');
      openCallOutcome(target);
    },
    [openCallOutcome],
  );

  const handleOpenCompletionSheet = useCallback(
    (target: CallIntentTarget) => {
      setCallOutcomeMode('complete');
      openCallOutcome(target);
    },
    [openCallOutcome],
  );

  const handleTaskClosed = useCallback((closedTaskId: string) => {
    if (route.name === 'work' && route.taskId === closedTaskId) {
      navigate(buildMobilePath({ name: 'work' }));
      return;
    }
    if (route.name === 'entity_profile' && profileTaskId === closedTaskId) {
      closeEntityProfileTask();
    }
  }, [route, profileTaskId, closeEntityProfileTask, navigate]);

  /**
   * Handles a tap on a `tel:` link.
   *
   * It only records the intent to call — the outcome sheet opens once the
   * user comes back from the dialer, never before they leave. A manual "Log"
   * tap goes through `handleOpenCallOutcome` and opens the sheet directly.
   */
  const handleBeginCall = useCallback((target: CallIntentTarget) => {
    recordCallIntent(target);
  }, []);

  const handleLeadLifecycleAction = useCallback((action: 'convert' | 'lost', leadId: string, handoff?: PendingTaskCompletionHandoff) => {
    setPendingLeadLifecycle({ leadId, action });
    setPendingTaskCompletion(handoff ? { handoff, ready: false } : null);
    if (route.name === 'entity_profile' && route.entityType === 'lead' && route.entityId === leadId && profileTaskId) {
      closeEntityProfileTask();
      return;
    }
    navigate(buildMobilePath({ name: 'entity_profile', entityType: 'lead', entityId: leadId, initialTab: 'overview' }));
  }, [closeEntityProfileTask, navigate, profileTaskId, route]);

  const handleLeadActionHandled = useCallback(() => {
    setPendingLeadLifecycle(null);
  }, []);

  const handleLeadLifecycleSaved = useCallback(() => {
    setPendingTaskCompletion((current) => current ? { ...current, ready: true } : null);
  }, []);

  const handleLeadLifecycleCancelled = useCallback(() => setPendingTaskCompletion(null), []);
  const handlePendingTaskCompletionFinished = useCallback(() => setPendingTaskCompletion(null), []);

  return (
    <div className="min-h-[100dvh] bg-[#F8F9FA]">
      <div
        className={`w-full bg-[#F8F9FA] flex flex-col relative pb-[env(safe-area-inset-bottom)] ${
          route.name === 'messages' ? 'h-[100dvh] overflow-hidden' : 'min-h-[100dvh]'
        }`}
      >
        {isMainTab && (
          <>
            <PersistentTopBar
              onOpenMessages={() => onNavigate({ name: 'messages' })}
              onOpenNotifications={() => setNotificationsOpen(true)}
              reminders={mobileReminders}
              clearedAt={clearedAt}
              showSearch={route.name === 'today' || route.name === 'work'}
              searchExpanded={mobileSearchOpen}
              onToggleSearch={() => setMobileSearchOpen((open) => !open)}
            />
            {mobileSearchOpen && (route.name === 'today' || route.name === 'work') ? (
              <MobileGlobalSearchBar
                onClose={() => setMobileSearchOpen(false)}
                onSelect={(result) => {
                  setMobileSearchOpen(false);
                  const destination = resolveMobileSearchDestination(result.url);
                  if (destination.kind === 'desktop_handoff') {
                    writeWorkspacePreference('desktop');
                    openFullCrmRoute(destination.targetCode, navigate);
                  } else {
                    navigate(destination.path);
                  }
                }}
              />
            ) : null}
            <VersionCheckBanner />
            <WeakSignalSyncStrip onOpenOutbox={() => setOutboxOpen(true)} />
          </>
        )}

        <main
          className={`flex-1 ${isMainTab ? 'pb-24' : ''} ${
            route.name === 'messages' ? 'min-h-0 flex flex-col' : ''
          }`}
        >
          {route.name === 'today' && (
            <TodayPage
              onNavigate={onNavigate}
              onOpenClockModal={handleOpenClockModal}
              attendanceState={attendanceState}
              onRetryAttendance={refreshAttendance}
              onOpenCallOutcome={handleOpenCallOutcome}
              onOpenCompletionSheet={handleOpenCompletionSheet}
              onBeginCall={handleBeginCall}
              reminders={mobileReminders}
              dismissReminder={feedDismissReminder}
              snoozeReminder={feedSnoozeReminder}
              pendingIds={feedPendingIds}
              attendanceBanner={(
                <MobileClockInReminderBanner
                  attendanceStatus={attendanceState.status}
                  onClockSuccess={refreshAttendance}
                />
              )}
            />
          )}

          {route.name === 'work' && (
            <WorkPage
              initialFilter={route.initialFilter}
              onNavigate={onNavigate}
              onOpenCallOutcome={handleOpenCallOutcome}
              onOpenCompletionSheet={handleOpenCompletionSheet}
              onBeginCall={handleBeginCall}
            />
          )}

          {route.name === 'people' && (
            <PeoplePage
              initialFilter={route.initialFilter}
              onNavigate={onNavigate}
              onOpenCallOutcome={handleOpenCallOutcome}
              onBeginCall={handleBeginCall}
            />
          )}

          {route.name === 'more' && (
            <MorePage
              onNavigate={onNavigate}
              onOpenClockModal={handleOpenClockModal}
              attendanceState={attendanceState}
              onRetryAttendance={refreshAttendance}
              onOpenNotifications={() => setNotificationsOpen(true)}
              onOpenOutbox={() => setOutboxOpen(true)}
            />
          )}

          {route.name === 'messages' && (
            <MessagesPage initialThreadId={route.threadId} onBackToShell={goBack} onNavigate={onNavigate} />
          )}

          {route.name === 'lead_form' && (
            <MobileLeadForm
              key={`lead-form-${route.mode}-${route.leadId ?? 'new'}`}
              mode={route.mode}
              leadId={route.leadId}
              onCancel={goBack}
              onNavigate={onNavigate}
              onBeginCall={handleBeginCall}
              onOpenQuickAddMode={(mode, leadId) =>
                setQuickAddState({
                  open: true,
                  mode,
                  preselected: { entityType: 'lead', entityId: leadId },
                })
              }
            />
          )}

          {route.name === 'entity_profile' && (
            <EntityProfilePage
              key={`entity-${route.entityType}-${route.entityId}`}
              entityType={route.entityType}
              entityId={route.entityId}
              initialTab={route.initialTab}
              sourceTaskId={profileSourceTaskId}
              openTaskId={profileTaskId}
              onOpenTask={openEntityProfileTask}
              excludeTaskId={
                route.entityType === 'lead' && pendingTaskCompletion?.handoff.leadId === route.entityId
                  ? pendingTaskCompletion.handoff.taskId
                  : null
              }
              onBack={goBack}
              onNavigate={onNavigate}
              onOpenCallOutcome={handleOpenCallOutcome}
              onOpenCompletionSheet={handleOpenCompletionSheet}
              initialLeadAction={pendingLeadLifecycle?.leadId === route.entityId ? pendingLeadLifecycle.action : null}
              onLeadActionHandled={handleLeadActionHandled}
              onLeadLifecycleSaved={handleLeadLifecycleSaved}
              onLeadLifecycleCancelled={handleLeadLifecycleCancelled}
              onBeginCall={handleBeginCall}
              onOpenQuickTask={(entityType, entityId) =>
                setQuickAddState({
                  open: true,
                  mode: 'task',
                  preselected: { entityType, entityId },
                })
              }
            />
          )}

          {route.name === 'customer_edit' && (
            <MobileCustomerEditForm
              key={`customer-edit-${route.customerId}`}
              customerId={route.customerId}
              onCancel={goBack}
              onSaved={goBack}
            />
          )}

          {route.name === 'professional_edit' && (
            <MobileProfessionalEditForm
              key={`professional-edit-${route.professionalId}`}
              professionalId={route.professionalId}
              onCancel={goBack}
              onSaved={goBack}
            />
          )}

          {route.name === 'full_crm_handoff' && (
            <FullCrmHandoffView
              targetLabel={route.targetLabel}
              targetCode={route.targetCode}
              onReturnToMobile={goBack}
            />
          )}
        </main>

        {isMainTab && (
          <BottomTabBar
            activeTab={activeTab}
            onSelectTab={selectMainTab}
            onOpenQuickAdd={() => setQuickAddState({ open: true, mode: 'menu' })}
          />
        )}

        {/* The drawers and sheets are only mounted while they are open — a
            closed modal must not keep its subscriptions alive. */}
        {notificationsOpen ? (
          <NotificationsDrawer
            open={notificationsOpen}
            onClose={() => setNotificationsOpen(false)}
            onNavigate={onNavigate}
            reminders={mobileReminders}
            clearedAt={clearedAt}
            clearAllNotifications={clearAllNotifications}
            isClearing={isClearing}
            muted={muted}
            androidPermission={androidPermission}
            onToggleSound={handleToggleReminderSound}
            onEnableAndroidAlerts={handleEnableAndroidAlerts}
            dismissReminder={feedDismissReminder}
            snoozeReminder={feedSnoozeReminder}
            pendingIds={feedPendingIds}
          />
        ) : null}

        {outboxOpen ? (
          <PendingOutboxDrawer open={outboxOpen} onClose={() => setOutboxOpen(false)} />
        ) : null}

        {quickAddState.open ? (
          <QuickAddSheet
            open={quickAddState.open}
            initialMode={quickAddState.mode}
            preselectedEntity={quickAddState.preselected}
            onClose={() => setQuickAddState((previous) => ({ ...previous, open: false }))}
            onNavigate={onNavigate}
            onOpenCallLogPicker={() => setCallLogPickerOpen(true)}
          />
        ) : null}

        {/* Contact picker used by the "Log a Call" quick action. */}
        {callLogPickerOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Select Contact to Log Call"
              className="w-full bg-white rounded-t-[20px] max-h-[80dvh] flex flex-col pb-[env(safe-area-inset-bottom)]"
            >
              <div className="p-4 border-b border-[#E2E8F0] flex items-center justify-between">
                <h2 className="text-base font-bold text-[#1A1A2E]">Select Contact for Call Log</h2>
                <button
                  type="button"
                  onClick={() => setCallLogPickerOpen(false)}
                  aria-label="Close contact picker"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#47464C]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-3 border-b border-[#E2E8F0]">
                <div className="flex items-center gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FA] px-3">
                  <Search className="w-4 h-4 text-[#47464C] shrink-0" />
                  <input
                    type="search"
                    value={callLogQuery}
                    onChange={(event) => setCallLogQuery(event.target.value)}
                    placeholder="Search name, phone or firm"
                    aria-label="Search contacts for call log"
                    className="flex-1 bg-transparent py-3 text-[#1A1A2E] outline-none placeholder:text-[#8A8A93] text-base"
                  />
                </div>
                {callLogMatchesTruncated && (
                  <p className="mt-2 text-xs text-[#47464C]">
                    Showing the first {CALL_LOG_PICKER_MAX_MATCHES} matches — refine your search to see more.
                  </p>
                )}
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
                {visibleCallLogContacts.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-[#47464C]">
                    No contacts match “{callLogQuery}”.
                  </p>
                ) : (
                  visibleCallLogContacts.map((contact) => (
                    <button
                      key={`${contact.entityType}:${contact.entityId}`}
                      type="button"
                      onClick={() => {
                        setCallLogPickerOpen(false);
                        setCallLogQuery('');
                        openCallOutcome({
                          entityType: contact.entityType,
                          entityId: contact.entityId,
                          entityName: contact.name,
                          phone: contact.phone,
                        });
                      }}
                      className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between text-left hover:bg-[#F8F9FA]"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[#1A1A2E] truncate">{contact.name}</div>
                        <div className="font-utility text-xs text-[#47464C] truncate">
                          {contact.sub} · {formatPhoneDisplay(contact.phone)}
                        </div>
                      </div>
                      <PhoneCall className="w-4 h-4 text-[#059669] shrink-0" />
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* The task detail sheet is mounted BEFORE the call outcome sheet, so
            "Log Call" opened from `/m/work/:taskId` always stacks ON TOP of
            the task sheet instead of opening behind it. */}
        {(route.name === 'work' && workTaskId) || (route.name === 'entity_profile' && profileTaskId) ? (
          <TaskDetailSheet
            open
            taskId={route.name === 'work' ? workTaskId : profileTaskId}
            onClose={route.name === 'entity_profile'
              ? closeEntityProfileTask
              : () => navigate(buildMobilePath({ name: 'work' }))}
            onNavigate={onNavigate}
            onOpenCallOutcome={handleOpenCallOutcome}
            onOpenCompletionSheet={handleOpenCompletionSheet}
            onBeginCall={handleBeginCall}
            onTaskClosed={handleTaskClosed}
          />
        ) : null}

        {pendingTaskCompletion?.ready ? (
          <PendingTaskCompletionRunner handoff={pendingTaskCompletion.handoff} onFinished={handlePendingTaskCompletionFinished} />
        ) : null}

        {callOutcomeTarget ? (
          <CallOutcomeSheet
            open={Boolean(callOutcomeTarget)}
            mode={callOutcomeMode}
            onLeadLifecycleAction={handleLeadLifecycleAction}
            onTaskClosed={handleTaskClosed}
            openedAfterCall={Boolean(callOutcomeTarget?.openedAfterCall)}
            target={callOutcomeTarget}
            onBeginCall={handleBeginCall}
            onDismiss={() => {
              setCallOutcomeMode('call');
              dismissCallOutcome();
            }}
          />
        ) : null}

        {/* The attendance clock — the live desktop modal, mounted in the
            mobile workspace so the field user can clock in AND clock out. */}
        <ClockInOutModal
          open={clockModalOpen}
          onOpenChange={setClockModalOpen}
          mode={attendanceState.status === 'clocked_in' ? 'clock-out' : 'clock-in'}
          onSuccess={() => {
            setClockModalOpen(false);
            void refreshAttendance();
          }}
        />
      </div>
    </div>
  );
};

/**
 * The `/m` mobile workspace entry point.
 *
 * It is loaded lazily so the desktop bundle is never bloated by the mobile
 * screens (the repository had no code splitting before this release).
 */
export const MobileApp: React.FC = () => {
  return (
    <MobileErrorBoundary>
      <WeakSignalOutboxProvider>
        {/* The Control Panel settings are fetched once for the whole tree. */}
        <MobileControlPanelProvider>
          <WorkspaceGate>
            <MobileWorkspaceController />
          </WorkspaceGate>
        </MobileControlPanelProvider>
      </WeakSignalOutboxProvider>
    </MobileErrorBoundary>
  );
};

export default MobileApp;
