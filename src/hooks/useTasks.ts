import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { calculateTaskStatus, TaskStatus } from "@/lib/taskStatusService";
import { useLogActivity } from "@/hooks/useActivityLog";
import { useAuth } from "@/contexts/AuthContext";
import { useLeads } from "@/hooks/useLeads";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { TablesInsert } from "@/integrations/supabase/types";
import type { Database } from "@/integrations/supabase/types";
import {
  buildBulkReschedulePlanItem,
  partitionBulkRescheduleTasks,
  runBulkRescheduleBatch,
  validateBulkRescheduleInput,
  type BulkRescheduleInput,
} from "@/lib/bulkReschedule";
import { isEntityTypeMatch } from "@/lib/entityType";
import {
  fetchAndResolveProfessionalForLead,
  isProfessionalDesignation,
  normalizePhone,
} from "@/lib/professionalResolver";
import { fetchAllPages } from "@/lib/supabasePagination";
import { resolveSafeStaffName } from "@/lib/staffAttribution";
import { formatIstDateAndTime, getIstTodayDateString } from "@/lib/dateRange";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { buildNextRecurringTaskPayload } from "@/lib/taskRecurrence";
import { runSnoozeReminderFallback } from "@/lib/taskSnooze";
import { notifyTaskReassignmentBatch } from "@/lib/leadCollaboration";
import {
  executeTaskLifecycleAction,
  snoozeTaskViaLifecycle as executeSnoozeTaskViaLifecycle,
  type TaskLifecycleInput,
} from "@/lib/taskLifecycleService";

const recurringInstanceInFlight = new Set<string>();

interface TaskCompletionUpdates {
  completion_outcome?: string;
  completion_notes?: string;
  [key: string]: unknown;
}

export interface Task {
  id: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  title: string;
  description: string | null;
  type: string;
  priority: string;
  status: string;
  assigned_to: string;
  due_date: string;
  due_time: string | null;
  lead_id: string | null;
  reminder: boolean;
  reminder_time: string | null;
  completed_at: string | null;
  // Completion workflow fields
  completion_status?: string | null;
  completion_outcome?: string | null;
  completion_notes?: string | null;
  completion_key_points?: any | null;
  next_action_type?: string | null;
  next_action_payload?: any | null;
  // Attempt tracking / deal conversion
  attempt_count?: number | null;
  last_attempt_at?: string | null;
  max_attempts?: number | null;
  deal_ready?: boolean | null;
  deal_ready_at?: string | null;
  // New enhanced fields
  is_starred: boolean;
  related_entity_type: string | null;
  related_entity_id: string | null;
  is_recurring: boolean;
  recurrence_frequency: string | null;
  recurrence_interval: number;
  recurrence_days_of_week: string[] | null;
  recurrence_day_of_month: number | null;
  recurrence_month: number | null;
  recurrence_reset_from_completion: boolean;
  recurrence_end_type: string;
  recurrence_end_date: string | null;
  recurrence_occurrences_limit: number | null;
  recurrence_occurrences_count: number;
  parent_task_id: string | null;
  snoozed_until: string | null;
  original_due_date: string | null;
  // Closure & scheduling fields
  closed_at?: string | null;
  closed_by?: string | null;
  reschedule_count?: number;
  reschedule_reason?: string | null;
  reminder_offset_hours?: number | null;
  custom_reminder_at?: string | null;
  // Soft-delete / Recycle Bin fields
  is_deleted?: boolean;
  deleted_at?: string | null;
  deleted_by?: string | null;
  // Joined lead data
  lead?: {
    id: string;
    name: string;
    phone: string;
    site_plus_code?: string | null;
    site_location?: string | null;
    status?: string | null;
    deleted_at?: string | null;
  } | null;
  // Computed fields
  subtasks_count?: number;
  subtasks_completed?: number;
  // Calculated status (computed, not stored)
  calculatedStatus?: TaskStatus;
  updated_by?: string | null;
}

export interface TaskInsert {
  title: string;
  description?: string | null;
  type?: string;
  priority?: string;
  status?: string;
  assigned_to: string;
  due_date: string;
  due_time?: string | null;
  lead_id?: string | null;
  reminder?: boolean;
  reminder_time?: string | null;
  created_by?: string;
  // Completion workflow fields (optional)
  completion_status?: string | null;
  completion_outcome?: string | null;
  completion_notes?: string | null;
  completion_key_points?: any | null;
  next_action_type?: string | null;
  next_action_payload?: any | null;
  attempt_count?: number | null;
  last_attempt_at?: string | null;
  max_attempts?: number | null;
  deal_ready?: boolean | null;
  deal_ready_at?: string | null;
  // New enhanced fields
  is_starred?: boolean;
  related_entity_type?: string | null;
  related_entity_id?: string | null;
  is_recurring?: boolean;
  recurrence_frequency?: string | null;
  recurrence_interval?: number;
  recurrence_days_of_week?: string[] | null;
  recurrence_day_of_month?: number | null;
  recurrence_month?: number | null;
  recurrence_reset_from_completion?: boolean;
  recurrence_end_type?: string;
  recurrence_end_date?: string | null;
  recurrence_occurrences_limit?: number | null;
  recurrence_occurrences_count?: number;
  parent_task_id?: string | null;
  original_due_date?: string | null;
  // Closure & scheduling fields
  closed_at?: string | null;
  closed_by?: string | null;
  reschedule_count?: number;
  reschedule_reason?: string | null;
  reminder_offset_hours?: number | null;
  custom_reminder_at?: string | null;
  updated_by?: string | null;
}

type TasksContextValue = ReturnType<typeof useTasksStore>;

const TasksContext = createContext<TasksContextValue | undefined>(undefined);

// Matches the SQL lifecycle engine weekday vocabulary (ISO 1=Monday ... 7=Sunday).
const RECURRENCE_WEEKDAY_TO_ISO: Record<string, number> = {
  monday: 1, mon: 1, "1": 1,
  tuesday: 2, tue: 2, tues: 2, "2": 2,
  wednesday: 3, wed: 3, "3": 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, "4": 4,
  friday: 5, fri: 5, "5": 5,
  saturday: 6, sat: 6, "6": 6,
  sunday: 7, sun: 7, "0": 7, "7": 7,
};

function parseDateOnlyUtc(dateStr: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((dateStr ?? "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatUtcDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isoWeekdayUtc(date: Date): number {
  const day = date.getUTCDay();
  return day === 0 ? 7 : day;
}

// Helper function to calculate next due date based on recurrence settings.
// Weekly selection and monthly month-end clamping mirror execute_task_lifecycle_action.
function calculateNextDueDate(
  baseDateStr: string,
  frequency: string,
  interval: number,
  daysOfWeek?: string[] | null,
  dayOfMonth?: number | null
): string {
  const baseDate = parseDateOnlyUtc(baseDateStr);
  if (!baseDate) return baseDateStr;
  const safeInterval = Math.max(Math.trunc(Number(interval) || 1), 1);
  const DAY_MS = 86_400_000;

  switch (frequency) {
    case "daily":
      return formatUtcDateOnly(new Date(baseDate.getTime() + safeInterval * DAY_MS));
    case "weekly": {
      const selectedWeekdays = (daysOfWeek ?? [])
        .map((day) => RECURRENCE_WEEKDAY_TO_ISO[String(day ?? "").trim().toLowerCase()])
        .filter((day): day is number => typeof day === "number");
      const baseWeekday = isoWeekdayUtc(baseDate);
      const nextWeekday = selectedWeekdays
        .filter((day) => day > baseWeekday)
        .sort((left, right) => left - right)[0];
      if (nextWeekday !== undefined) {
        return formatUtcDateOnly(new Date(baseDate.getTime() + (nextWeekday - baseWeekday) * DAY_MS));
      }
      if (selectedWeekdays.length > 0) {
        const firstWeekday = Math.min(...selectedWeekdays);
        const mondayOfBaseWeek = new Date(baseDate.getTime() - (baseWeekday - 1) * DAY_MS);
        return formatUtcDateOnly(new Date(
          mondayOfBaseWeek.getTime() + (safeInterval * 7 + (firstWeekday - 1)) * DAY_MS,
        ));
      }
      return formatUtcDateOnly(new Date(baseDate.getTime() + safeInterval * 7 * DAY_MS));
    }
    case "monthly": {
      const targetMonthStart = new Date(
        Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + safeInterval, 1),
      );
      const daysInTargetMonth = new Date(
        Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth() + 1, 0),
      ).getUTCDate();
      const requestedDay = dayOfMonth != null && Number.isFinite(Number(dayOfMonth))
        ? Math.trunc(Number(dayOfMonth))
        : baseDate.getUTCDate();
      const clampedDay = Math.min(Math.max(requestedDay, 1), daysInTargetMonth);
      return formatUtcDateOnly(new Date(
        Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth(), clampedDay),
      ));
    }
    case "yearly": {
      const targetYear = baseDate.getUTCFullYear() + safeInterval;
      const targetMonth = baseDate.getUTCMonth();
      const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
      const clampedDay = Math.min(baseDate.getUTCDate(), daysInTargetMonth);
      return formatUtcDateOnly(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
    }
    default:
      return baseDateStr;
  }
}


/**
 * Compute the fire timestamp for a task reminder from its fields.
 * Returns ISO string, or null if not computable.
 * fire_at = (due_date + (due_time or 09:00 local)) - reminder_time minutes
 */
const computeTaskReminderFireAt = (task: {
  due_date?: string | null;
  due_time?: string | null;
  reminder_time?: string | null;
}): string | null => {
  if (!task.due_date) return null;
  const offsetMinutes = parseInt(task.reminder_time || '0', 10);
  if (Number.isNaN(offsetMinutes)) return null;
  const time = (task.due_time && /^\d{1,2}:\d{2}/.test(task.due_time)) ? task.due_time : '09:00';
  // Construct as local time
  const dueDateOnly = task.due_date.includes('T') ? task.due_date.slice(0, 10) : task.due_date;
  const localDue = new Date(`${dueDateOnly}T${time.length === 5 ? time : time.slice(0, 5)}:00`);
  if (Number.isNaN(localDue.getTime())) return null;
  const fireAt = new Date(localDue.getTime() - offsetMinutes * 60_000);
  return fireAt.toISOString();
};

/**
 * Resolve a staff identity (email/UUID/name) to canonical full_name string.
 * Cached at module level. Identity rule: assigned_to MUST be full_name; we
 * normalize legacy email/UUID values so bell filter (profile.full_name) matches.
 */
const profileNameCache = new Map<string, string>();
export const resolveToFullName = async (value: string | null | undefined): Promise<string> => {
  const v = (value || '').trim();
  if (!v || v === 'System' || v === 'system') return v || 'System';
  if (!v.includes('@') && v.includes(' ')) return v;
  if (profileNameCache.has(v)) return profileNameCache.get(v)!;
  try {
    const isEmail = v.includes('@');
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    let q = supabase.from('profiles').select('full_name').limit(1);
    if (isEmail) q = q.eq('email', v);
    else if (isUuid) q = q.eq('id', v);
    else q = q.eq('full_name', v);
    const { data } = await q.maybeSingle();
    const name = data?.full_name || v;
    profileNameCache.set(v, name);
    return name;
  } catch {
    return v;
  }
};



function useTasksStore() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const bulkRescheduleInProgressRef = React.useRef(false);
  const missedRealtimeDuringBatchRef = React.useRef(false);
  const { toast } = useToast();
  const { logActivity } = useLogActivity();
  const { user, profile, loading: authLoading } = useAuth();
  const { refreshLeadsByIds } = useLeads();

  const getActivityContext = (task: Partial<TaskInsert> & { lead_id?: string | null; related_entity_type?: string | null; related_entity_id?: string | null }) => {
    const leadId = task.lead_id || null;
    const customerId = task.related_entity_type === "customer" ? (task.related_entity_id || null) : null;
    return { leadId, customerId };
  };

  const fetchTasks = async () => {
    try {
      setLoading(true);
      // B5: the old unbounded select silently truncated once `tasks` grew past
      // PostgREST's implicit 1,000-row ceiling. Page through the entire table
      // with a deterministic ordering (due_date ASC, id ASC — `main`'s default
      // task sort order) so no row is ever dropped and pagination stays
      // stable, while keeping the lead join and the return shape intact.
      const { data, error } = await fetchAllPages<Task>(async (from, to) => {
        const result = await supabase
          .from("tasks")
          .select(`
          *,
          lead:leads(id, name, phone, site_plus_code, site_location, status, deleted_at)
        `)
          .order("due_date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
        return { data: result.data, error: result.error };
      });

      if (error) throw error;

      // Add calculated status to each task
      const tasksWithCalculatedStatus = (data || []).map(task => ({
        ...task,
        calculatedStatus: calculateTaskStatus(task),
      }));

      setTasks(tasksWithCalculatedStatus);
    } catch (error: any) {
      toast({
        title: "Error fetching tasks",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const addTask = async (task: TaskInsert) => {
    try {
      // A professional task may inherit lead_id only when the originating lead
      // itself represents that professional. added_via_lead_id can also point to
      // a homeowner lead that merely introduced an additional site contact.
      let linkedLeadId = task.lead_id ?? null;
      if (!linkedLeadId && task.related_entity_type === "professional" && task.related_entity_id) {
        try {
          const { data: linkedProfessional, error: professionalError } = await supabase
            .from("professionals")
            .select("added_via_lead_id, phone")
            .eq("id", task.related_entity_id)
            .maybeSingle();

          if (professionalError) throw professionalError;

          if (linkedProfessional?.added_via_lead_id) {
            const { data: originatingLead, error: leadError } = await supabase
              .from("leads")
              .select("id, designation, phone")
              .eq("id", linkedProfessional.added_via_lead_id)
              .maybeSingle();

            if (leadError) throw leadError;

            if (originatingLead && isProfessionalDesignation(originatingLead.designation)) {
              const leadPhone = normalizePhone(originatingLead.phone);
              const professionalPhone = normalizePhone(linkedProfessional.phone);
              let identityConfirmed =
                leadPhone !== "" &&
                professionalPhone !== "" &&
                leadPhone === professionalPhone;

              if (!identityConfirmed) {
                const { data: primaryLink, error: linkError } = await supabase
                  .from("lead_professionals")
                  .select("professional_id")
                  .eq("lead_id", originatingLead.id)
                  .eq("professional_id", task.related_entity_id)
                  .eq("is_primary_contact", true)
                  .limit(1)
                  .maybeSingle();

                if (linkError) throw linkError;
                identityConfirmed = !!primaryLink;
              }

              if (identityConfirmed) linkedLeadId = originatingLead.id;
            }
          }
        } catch (linkResolutionError) {
          // The professional-to-lead lookup is supplemental; it must not block
          // creating the task when the relationship cannot be verified.
          console.warn("[useTasks] Unable to verify professional origin lead; keeping lead_id unchanged.", linkResolutionError);
        }
      }

      let relatedEntityType = task.related_entity_type ?? null;
      let relatedEntityId = task.related_entity_id ?? null;

      // Lead tasks for a lead who is themselves a professional should preserve
      // the lead context and also carry the proven professional profile link.
      if (
        linkedLeadId &&
        (relatedEntityType === null || relatedEntityType === "lead")
      ) {
        try {
          const { data: lead, error: leadError } = await supabase
            .from("leads")
            .select("id,designation,phone")
            .eq("id", linkedLeadId)
            .maybeSingle();
          if (leadError) throw leadError;

          if (lead) {
            const professional = await fetchAndResolveProfessionalForLead(lead);
            if (professional) {
              relatedEntityType = "professional";
              relatedEntityId = professional.id;
            }
          }
        } catch (linkResolutionError) {
          console.warn("[useTasks] Unable to resolve a professional profile for lead task.", linkResolutionError);
        }
      }

      // INVARIANT-04: staff tracking columns store full_name strings, never emails or UUIDs.
      const isIdentifier = (value: string) =>
        value.includes("@") ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

      const lookupProfileFullName = async (value: string): Promise<string | null> => {
        const candidate = value.trim();
        if (!candidate) return null;

        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate);
        const escapedCandidate = candidate.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const filter = isUuid
          ? `id.eq.${candidate}`
          : candidate.includes("@")
            ? `email.eq."${escapedCandidate}"`
            : `full_name.eq."${escapedCandidate}"`;

        try {
          const { data, error } = await supabase
            .from("profiles")
            .select("full_name")
            .or(filter)
            .limit(1)
            .maybeSingle();

          if (error) {
            console.warn("[useTasks] Direct staff profile name lookup failed.", error);
            return null;
          }
          return data?.full_name?.trim() || null;
        } catch (lookupError) {
          console.warn("[useTasks] Direct staff profile name lookup failed.", lookupError);
          return null;
        }
      };

      const resolveStaffFullName = async (value: string, fallback: string, field: string): Promise<string> => {
        if (!value.trim()) {
          console.warn(`[useTasks] No staff identifier supplied for ${field}; using a safe fallback.`);
          return fallback;
        }

        let resolved = "";
        try {
          resolved = (await resolveToFullName(value)).trim();
        } catch (resolveError) {
          console.warn(`[useTasks] Staff name resolver failed for ${field}.`, resolveError);
        }

        if (!resolved || isIdentifier(resolved)) {
          const profileFullName = await lookupProfileFullName(value);
          if (profileFullName && !isIdentifier(profileFullName)) resolved = profileFullName;
        }

        if (!resolved || isIdentifier(resolved)) {
          console.warn(`[useTasks] Could not resolve ${field} to a staff full name; using a safe fallback.`);
          return fallback;
        }

        return resolved;
      };

      const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null);
      if (!actorFullName || ["system", "staff"].includes(actorFullName.toLowerCase())) {
        throw new Error("Your staff profile must have a valid full name before creating a task.");
      }
      // New tasks are authored by the signed-in staff member, never by a
      // copied email, UUID, or legacy creator value from another row.
      const canonicalCreatedBy = actorFullName;

      const requestedAssignee = task.assigned_to?.trim() || "";
      const safeAssigneeFallback =
        requestedAssignee && !isIdentifier(requestedAssignee)
          ? requestedAssignee
          : actorFullName || "Unassigned";
      const resolvedAssignee = await resolveStaffFullName(
        requestedAssignee,
        safeAssigneeFallback,
        "assigned_to"
      );
      const canonicalAssignee =
        resolvedAssignee.toLowerCase() === "unassigned"
          ? "Unassigned"
          : !resolvedAssignee ||
              isIdentifier(resolvedAssignee) ||
              ["system", "staff"].includes(resolvedAssignee.toLowerCase())
            ? actorFullName
            : resolvedAssignee.trim();

      const taskData = {
        ...task,
        lead_id: linkedLeadId,
        related_entity_type: relatedEntityType,
        related_entity_id: relatedEntityId,
        assigned_to: canonicalAssignee,
        created_by: canonicalCreatedBy,
        updated_by: actorFullName,
        original_due_date: task.original_due_date || task.due_date,
      };

      const { data, error } = await supabase
        .from("tasks")
        .insert([taskData])
        .select(`
          *,
          lead:leads(id, name, phone, site_plus_code, status)
        `)
        .single();

      if (error) throw error;
      setTasks((prev) => [...prev, { ...data, calculatedStatus: calculateTaskStatus(data) }]);

      // Always log creation (this fixes missing logs after remix and ensures consistency)
      try {
        const { leadId, customerId } = getActivityContext(taskData);
        await logActivity({
          lead_id: leadId || undefined,
          customer_id: customerId || undefined,
          activity_type: "task_created",
          activity_category: "task",
          title: `Task Created: ${data.title}`,
          description: data.description || undefined,
          metadata: {
            task_id: data.id,
            assigned_to: data.assigned_to,
            due_date: data.due_date,
            due_time: data.due_time,
            priority: data.priority,
            status: data.status,
            related_entity_type: data.related_entity_type,
            related_entity_id: data.related_entity_id,
            lead_id: data.lead_id,
          },
          related_entity_type: data.related_entity_type || undefined,
          related_entity_id: data.related_entity_id || undefined,
        });
      } catch (e) {
        console.warn("Failed to log task_created activity", e);
      }

      // Log to staff_activity_log
      try {
        if (user) {
          await logToStaffActivity("create_task", user.email || "", user.id, `Created task: ${data.title}`, "task", data.id);
        }
      } catch (_) {
        // Staff activity log is non-critical — failure is acceptable
      }

      // Sync follow-up dates for linked lead
      if (data.lead_id) void refreshLeadsByIds([data.lead_id]);
      if (data.related_entity_type === 'lead' && data.related_entity_id && data.related_entity_id !== data.lead_id) {
        void refreshLeadsByIds([data.related_entity_id]);
      }
      // The Postgres task trigger is the sole writer for task reminders.

      return data;
    } catch (error: any) {
      // The database partial unique index is the final idempotency gate for
      // concurrently-created recurring occurrences; callers handle 23505 as
      // a successful no-op without an error toast.
      if (error?.code !== "23505") {
        toast({
          title: "Error adding task",
          description: error.message,
          variant: "destructive",
        });
      }
      throw error;
    }
  };

  // Helper: silently advance linked lead from 'new' -> 'in_progress' on meaningful interaction
  const maybeAdvanceLeadToInProgress = async (
    task: Partial<Task> | any,
    updates: Partial<TaskInsert> & { snoozed_until?: string | null }
  ) => {
    try {
      const qualifies =
        updates.status === "Completed" ||
        !!updates.snoozed_until ||
        (!!updates.due_date && updates.status !== "Completed");
      if (!qualifies) return;

      const leadId =
        task?.related_entity_type === "lead"
          ? task?.related_entity_id
          : task?.lead_id || null;
      if (!leadId) return;

      const { data: leadRow } = await supabase
        .from("leads")
        .select("status")
        .eq("id", leadId)
        .maybeSingle();

      if (leadRow?.status === "new") {
        await supabase.from("leads").update({ status: "in-progress" }).eq("id", leadId);
      }
    } catch (_) {
      // Silent — never block the parent task operation
    }
  };

  /**
   * Mirrors a completed task onto its linked KIT touch.
   * KIT sync is non-critical — a failure never blocks the task write.
   */
  const syncCompletedKitTouch = async (
    taskId: string,
    actorFullName: string,
    completion?: { outcome?: string | null; notes?: string | null },
  ) => {
    void actorFullName;
    try {
      const { data: linkedTouch } = await supabase
        .from('kit_touches')
        .select('id')
        .eq('linked_task_id', taskId)
        .maybeSingle();

      if (linkedTouch) {
        await supabase
          .from('kit_touches')
          .update({
            status: 'completed',
            outcome: completion?.outcome || 'completed_via_task',
            outcome_notes: completion?.notes || null,
            completed_at: new Date().toISOString(),
          })
          .eq('id', linkedTouch.id);
      }
    } catch (_kitErr) {
      // KIT sync is non-critical — do not throw
    }
  };

  const updateTask = async (id: string, updates: Partial<TaskInsert> & { completed_at?: string | null; snoozed_until?: string | null }, options?: { skipReassignNotification?: boolean }) => {
    try {
      const prevTask = tasks.find((t) => t.id === id) || null;

      // Identity rule: never persist an email, UUID, empty value or generic
      // placeholder in assigned_to. Preserve the explicitly supported
      // Unassigned value, including when callers send an empty selection.
      if (Object.prototype.hasOwnProperty.call(updates, "assigned_to")) {
        const rawAssignee = (updates.assigned_to ?? "").trim();
        const resolvedAssignee = rawAssignee
          ? rawAssignee.toLowerCase() === "unassigned"
            ? "Unassigned"
            : await resolveToFullName(rawAssignee)
          : "Unassigned";
        const safeAssignee = resolveSafeStaffName(resolvedAssignee, null);
        if (!safeAssignee || ["system", "staff"].includes(safeAssignee.toLowerCase())) {
          throw new Error("Choose an active staff member with a valid full name before assigning this task.");
        }
        updates = { ...updates, assigned_to: safeAssignee };
      }

      // Keep completion metadata consistent across Desktop and Mobile reopen paths.
      if (updates.status === "Completed") {
        updates = { ...updates, completed_at: new Date().toISOString() };
      } else if (
        updates.status &&
        ["Pending", "In Progress", "Overdue"].includes(updates.status) &&
        updates.completed_at === undefined
      ) {
        updates = { ...updates, completed_at: null };
      }

      const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null);
      if (!actorFullName || ["system", "staff"].includes(actorFullName.toLowerCase())) {
        throw new Error("Your staff profile must have a valid full name before updating a task.");
      }

      const { data, error } = await supabase
        .from("tasks")
        .update({ ...updates, updated_by: actorFullName })
        .eq("id", id)
        .select(`
          *,
          lead:leads(id, name, phone, site_plus_code, status, deleted_at)
        `)
        .single();

      if (error) throw error;
      setTasks((prev) => prev.map((task) => (task.id === id ? data : task)));

      const previousAssignee = (prevTask?.assigned_to ?? "").trim();
      const resolvedAssigneeName = typeof data.assigned_to === "string" ? data.assigned_to.trim() : "";
      if (
        Object.prototype.hasOwnProperty.call(updates, "assigned_to") &&
        previousAssignee !== resolvedAssigneeName &&
        resolvedAssigneeName.length > 0 &&
        resolvedAssigneeName.toLowerCase() !== "unassigned" &&
        resolvedAssigneeName !== "__unassigned__" &&
        !options?.skipReassignNotification
      ) {
        void notifyTaskReassignmentBatch([id], resolvedAssigneeName);
      }

      // Silently advance linked lead status from 'new' -> 'in-progress' on meaningful interactions
      void maybeAdvanceLeadToInProgress(data, updates);

      try {
        const activityType =
          updates.status === "Completed" ? "task_completed" :
          updates.snoozed_until ? "task_snoozed" :
          "task_updated";

        const leadId = data.lead_id || undefined;
        const customerId = data.related_entity_type === "customer" ? (data.related_entity_id || undefined) : undefined;

        await logActivity({
          lead_id: leadId,
          customer_id: customerId,
          activity_type: activityType,
          activity_category: "task",
          title: `${activityType === "task_completed" ? "Task Completed" : activityType === "task_snoozed" ? "Task Snoozed" : "Task Updated"}: ${data.title}`,
          description: activityType === "task_completed" && data.completion_notes?.trim()
            ? data.completion_notes.trim()
            : (data.description || undefined),
          metadata: {
            task_id: data.id,
            previous: prevTask
              ? {
                  status: prevTask.status,
                  due_date: prevTask.due_date,
                  due_time: prevTask.due_time,
                  assigned_to: prevTask.assigned_to,
                  priority: prevTask.priority,
                  snoozed_until: prevTask.snoozed_until,
                }
              : null,
            updates,
            ...(activityType === "task_completed" && {
              completion_outcome: data.completion_outcome ?? null,
              completion_notes: data.completion_notes ?? null,
              completion_status: data.completion_status ?? null,
              next_action: data.next_action_type ?? null,
            }),
          },
          related_entity_type: data.related_entity_type || undefined,
          related_entity_id: data.related_entity_id || undefined,
        });
      } catch (e) {
        console.warn("Failed to log task update activity", e);
      }

      // Log to staff_activity_log
      try {
        if (user) {
          const actType = updates.status === "Completed" ? "task_completed" : "update_task";
          await logToStaffActivity(actType, user.email || "", user.id, `${actType === "task_completed" ? "Completed" : "Updated"} task: ${data.title}`, "task", data.id);
        }
      } catch (_) {
        // Staff activity log is non-critical — failure is acceptable
      }

      // Sync follow-up dates for linked lead
      if (data.lead_id) void refreshLeadsByIds([data.lead_id]);
      if (data.related_entity_type === 'lead' && data.related_entity_id && data.related_entity_id !== data.lead_id) {
        void refreshLeadsByIds([data.related_entity_id]);
      }
      // The Postgres task trigger is the sole writer for task reminders.
      if (updates.status === 'Completed') {
        await syncCompletedKitTouch(id, actorFullName, {
          outcome: (updates as TaskCompletionUpdates).completion_outcome ?? null,
          notes: (updates as TaskCompletionUpdates).completion_notes ?? null,
        });
      }

      // KIT ↔ Task sync: reschedule (due_date changed) syncs to linked kit_touch
      if (updates.due_date && updates.status !== 'Completed') {
        try {
          const { data: linkedTouch } = await supabase
            .from('kit_touches')
            .select('id, reschedule_count')
            .eq('linked_task_id', id)
            .maybeSingle();

          if (linkedTouch) {
            await supabase
              .from('kit_touches')
              .update({
                scheduled_date: updates.due_date,
                status: 'pending',
                snoozed_until: null,
                reschedule_count: (linkedTouch.reschedule_count || 0) + 1,
              })
              .eq('id', linkedTouch.id);
          }
        } catch (_kitErr) {
          // KIT sync is non-critical
        }
      }

      return data;
    } catch (error: any) {
      toast({
        title: "Error updating task",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };


  const bulkRescheduleTasks = async (
    taskIds: string[],
    input: BulkRescheduleInput,
  ): Promise<{
    updatedCount: number;
    skippedTerminalCount: number;
    skippedUnchangedCount: number;
    failedCount: number;
    auditWarningCount: number;
    failedTaskIds: string[];
  }> => {
    // Re-entry guard: a batch writing many rows must never run twice at once.
    if (bulkRescheduleInProgressRef.current) {
      throw new Error("A bulk reschedule is already in progress.");
    }

    const validation = validateBulkRescheduleInput(input);
    if (
      !validation.valid ||
      !validation.normalizedDueDate ||
      !validation.normalizedReason
    ) {
      throw new Error(validation.error || "Please provide valid reschedule details.");
    }

    const normalizedInput: BulkRescheduleInput = {
      dueDate: validation.normalizedDueDate,
      timeMode: input.timeMode,
      dueTime: validation.normalizedDueTime,
      reason: validation.normalizedReason,
    };
    const uniqueTaskIds = Array.from(new Set(taskIds));
    const selectedTasks = uniqueTaskIds
      .map((taskId) => tasks.find((task) => task.id === taskId))
      .filter((task): task is Task => Boolean(task));
    const foundIds = new Set(selectedTasks.map((task) => task.id));
    const missingTaskIds = uniqueTaskIds.filter((taskId) => !foundIds.has(taskId));
    let failedCount = missingTaskIds.length;
    const failedTaskIds: string[] = [...missingTaskIds];

    const { eligible, skippedTerminal } = partitionBulkRescheduleTasks(selectedTasks);
    const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null);
    if (!actorFullName || ["system", "staff"].includes(actorFullName.toLowerCase())) {
      throw new Error("Your staff profile must have a valid full name before bulk rescheduling tasks.");
    }
    const planEntries = eligible.map((task) => ({
      task,
      plan: buildBulkReschedulePlanItem(task, normalizedInput, actorFullName, true),
    }));
    const skippedUnchangedCount = planEntries.filter(({ plan }) => plan.unchanged).length;
    const changedEntries = planEntries.filter(({ plan }) => !plan.unchanged);
    let updatedCount = 0;
    let taskWriteCount = 0;
    let auditWarningCount = 0;

    bulkRescheduleInProgressRef.current = true;
    try {
      // Bounded concurrency: sequential chunks of at most 5 concurrent task
      // writes. Production public.tasks has one automation dispatcher trigger
      // (automation_trigger_tasks) plus reminder/follow-up sync triggers, so an
      // unbounded Promise.all across a large selection could still overwhelm
      // Postgres with concurrent trigger and synchronization work.
      const batchResult = await runBulkRescheduleBatch(
        changedEntries,
        {
          commitTask: async ({ task, plan }) => {
            const { data: updatedTaskRow, error: taskError } = await supabase
              .from("tasks")
              .update(plan.updatePayload as Database["public"]["Tables"]["tasks"]["Update"])
              .eq("id", task.id)
              .select("*")
              .single();
            if (taskError) throw taskError;
            if (!updatedTaskRow) throw new Error("Task update returned no row.");
            return updatedTaskRow;
          },
          runPostCommitWrites: async ({ task, plan }, committedRow) => {
            const updatedTaskRow = committedRow as Task;

            // Keep the linked KIT touch in step with the task. Non-critical:
            // a kit sync failure must never fail an already-committed row.
            try {
              const { data: linkedTouch } = await supabase
                .from("kit_touches")
                .select("id, reschedule_count")
                .eq("linked_task_id", task.id)
                .maybeSingle();

              if (linkedTouch) {
                await supabase
                  .from("kit_touches")
                  .update({
                    scheduled_date: plan.newDueDate,
                    scheduled_time: plan.newDueTime,
                    status: "pending",
                    snoozed_until: null,
                    reschedule_count: (linkedTouch.reschedule_count || 0) + 1,
                  })
                  .eq("id", linkedTouch.id);
              }
            } catch (_kitErr) {
              // KIT sync is non-critical, matching updateTask.
            }

            const oldValue = {
              due_date: plan.oldDueDate,
              due_time: plan.oldDueTime,
            };
            const newValue = {
              due_date: plan.newDueDate,
              due_time: plan.newDueTime,
            };
            const reason = normalizedInput.reason;
            const source = "bulk_reschedule";

            const [taskActivityResult, activityResult] = await Promise.all([
              supabase.from("task_activity_log").insert({
                task_id: task.id,
                event_type: "rescheduled",
                user_id: user?.id ?? null,
                user_name: actorFullName,
                metadata: {
                  old_value: oldValue,
                  new_value: newValue,
                  reason,
                  reschedule_count: plan.nextRescheduleCount,
                  source,
                },
                notes: null,
              }),
              supabase.from("activity_log").insert({
                lead_id: task.lead_id || null,
                customer_id: isEntityTypeMatch(task.related_entity_type, "customer")
                  ? task.related_entity_id || null
                  : null,
                activity_type: "task_rescheduled",
                activity_category: "task",
                user_id: user?.id ?? null,
                user_name: actorFullName,
                title: "Task Rescheduled: " + (task.title || "Untitled task"),
                description:
                  "Moved from " + (plan.oldDueDate || "not set") +
                  " to " + plan.newDueDate + ". Reason: " + reason,
                metadata: {
                  task_id: task.id,
                  old_value: oldValue,
                  new_value: newValue,
                  reason,
                  reschedule_count: plan.nextRescheduleCount,
                  source,
                },
                is_manual: false,
                is_editable: false,
                activity_timestamp: new Date().toISOString(),
                related_entity_type: "task",
                related_entity_id: task.id,
              }),
            ]);

            // Audit-only failures are warnings, not task failures: rethrow so
            // the runner counts them via auditWarningCount.
            if (taskActivityResult.error) throw taskActivityResult.error;
            if (activityResult.error) throw activityResult.error;

            // Silently advance a linked lead from 'new' -> 'in-progress'.
            try {
              await maybeAdvanceLeadToInProgress(updatedTaskRow, { due_date: plan.newDueDate });
            } catch (_leadErr) {
              // Non-critical, matching updateTask.
            }

            // Staff activity log is non-critical — failure is acceptable.
            try {
              if (user) {
                await logToStaffActivity(
                  "task_rescheduled",
                  user.email || "",
                  user.id,
                  "Rescheduled task: " + (task.title || "Untitled task"),
                  "task",
                  task.id,
                );
              }
            } catch (_staffErr) {
              // Non-critical.
            }
          },
          onAuditWarning: (taskId, error) => {
            console.warn("Audit log write failed for bulk-rescheduled task " + taskId, error);
          },
        },
      );

      // A committed reschedule is a success even if its audit writes warned.
      updatedCount = batchResult.updatedCount;
      taskWriteCount = batchResult.updatedCount;
      auditWarningCount = batchResult.auditWarningCount;
      failedCount += batchResult.failedCount;
      failedTaskIds.push(...batchResult.failedTaskIds);

      // Deduplicated follow-up sync for every successfully updated task —
      // non-blocking catch-up writes after all chunks finish.
      const failedIdSet = new Set(batchResult.failedTaskIds);
      const affectedLeadIds = new Set<string>();
      for (const { task } of changedEntries) {
        if (failedIdSet.has(task.id)) continue;
        if (task.lead_id) affectedLeadIds.add(task.lead_id);
        if (isEntityTypeMatch(task.related_entity_type, "lead") && task.related_entity_id) {
          affectedLeadIds.add(task.related_entity_id);
        }
      }
      void refreshLeadsByIds(Array.from(affectedLeadIds));

      // Realtime events from this batch are suppressed until this single
      // refresh completes, avoiding one full-table fetch per updated task.
      // Events that arrived mid-batch set missedRealtimeDuringBatchRef, so a
      // batch that suppressed realtime traffic always refreshes exactly once.
      if (taskWriteCount > 0 || missedRealtimeDuringBatchRef.current) {
        missedRealtimeDuringBatchRef.current = false;
        await fetchTasks();
      }

      return {
        updatedCount,
        skippedTerminalCount: skippedTerminal.length,
        skippedUnchangedCount,
        failedCount,
        auditWarningCount,
        failedTaskIds,
      };
    } finally {
      bulkRescheduleInProgressRef.current = false;
    }
  };

  const completeRecurringTask = async (id: string) => {
    const task = tasks.find((t) => t.id === id);
    if (!task || isTerminalTaskStatus(task.status)) return;
    try {
      await updateTask(id, { status: "Completed" });
      if (!task.is_recurring) return;

      const next = await createNextRecurringInstance(id);
      if (next) toast({ title: "Next recurring task created" });
    } catch (error: any) {
      toast({
        title: "Error completing recurring task",
        description: error?.message || "The recurring task could not be completed.",
        variant: "destructive",
      });
      throw error;
    }
  };

  /**
   * Compute the next due date without persisting it. Reset-from-completion
   * uses the current Asia/Kolkata calendar day, not the host timezone day.
   */
  const previewNextRecurringDueDate = (
    id: string,
    fromNow?: boolean
  ): string | null => {
    const task = tasks.find((t) => t.id === id);
    if (!task || !task.is_recurring || isTerminalTaskStatus(task.status)) return null;

    if (task.recurrence_end_type === "after_occurrences" && task.recurrence_occurrences_limit) {
      if (task.recurrence_occurrences_count + 1 >= task.recurrence_occurrences_limit) return null;
    }
    if (task.recurrence_end_type === "on_date" && task.recurrence_end_date) {
      if (new Date() >= new Date(task.recurrence_end_date)) return null;
    }

    const useFromNow = fromNow ?? !!task.recurrence_reset_from_completion;
    const baseDate = useFromNow ? getIstTodayDateString() : task.due_date;
    return calculateNextDueDate(
      baseDate,
      task.recurrence_frequency || "daily",
      task.recurrence_interval || 1,
      task.recurrence_days_of_week,
      task.recurrence_day_of_month
    );
  };

  /**
   * Create only the next occurrence. Both the in-flight guard and the partial
   * unique index make duplicate completion attempts safe across renders/tabs.
   */
  const createNextRecurringInstance = async (id: string): Promise<any | null> => {
    const task = tasks.find((t) => t.id === id);
    if (!task || !task.is_recurring) return null;
    if (recurringInstanceInFlight.has(id)) return null;

    if (task.recurrence_end_type === "after_occurrences" && task.recurrence_occurrences_limit) {
      if (task.recurrence_occurrences_count + 1 >= task.recurrence_occurrences_limit) return null;
    }
    if (task.recurrence_end_type === "on_date" && task.recurrence_end_date) {
      if (new Date() >= new Date(task.recurrence_end_date)) return null;
    }

    const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null);
    if (!actorFullName || ["system", "staff"].includes(actorFullName.toLowerCase())) {
      throw new Error("Your staff profile must have a valid full name before creating a recurring task.");
    }

    recurringInstanceInFlight.add(id);
    try {
      const baseDate = task.recurrence_reset_from_completion
        ? getIstTodayDateString()
        : task.due_date;
      const nextDueDate = calculateNextDueDate(
        baseDate,
        task.recurrence_frequency || "daily",
        task.recurrence_interval || 1,
        task.recurrence_days_of_week
      );
      const nextTask = buildNextRecurringTaskPayload(task, nextDueDate, actorFullName);
      const created = await addTask(nextTask);

      if (created) {
        const nextOccurrenceCount = (task.recurrence_occurrences_count || 0) + 1;
        const rootId = task.parent_task_id || task.id;
        const { error: countError } = await supabase
          .from("tasks")
          .update({ recurrence_occurrences_count: nextOccurrenceCount })
          .eq("id", rootId);
        if (countError) {
          console.warn("[useTasks] Next recurring task exists, but parent occurrence count could not be updated.", countError);
        }
      }

      return created ?? null;
    } catch (error: any) {
      if (error?.code === "23505") {
        // Another request has already inserted the active occurrence.
        return null;
      }
      throw error;
    } finally {
      recurringInstanceInFlight.delete(id);
    }
  };


  const runTaskLifecycleAction = async (input: TaskLifecycleInput) => {
    const result = await executeTaskLifecycleAction(input);
    const serverTask = result.task as unknown as Task;
    setTasks((previous) => previous.map((current) => current.id === serverTask.id
      ? {
          ...current,
          ...serverTask,
          lead: current.lead,
          calculatedStatus: calculateTaskStatus(serverTask),
        }
      : current
    ));

    if (result.child_task_id) {
      await fetchTasks();
    }

    if (input.action === "complete") {
      const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null) ?? "";
      await syncCompletedKitTouch(serverTask.id, actorFullName, {
        outcome: serverTask.completion_outcome ?? null,
        notes: serverTask.completion_notes ?? null,
      });
    }

    // Linked leads always refresh, even when a child task was created.
    const leadIds = new Set<string>();
    if (serverTask.lead_id) leadIds.add(serverTask.lead_id);
    if (isEntityTypeMatch(serverTask.related_entity_type, "lead") && serverTask.related_entity_id) {
      leadIds.add(serverTask.related_entity_id);
    }
    if (leadIds.size > 0) void refreshLeadsByIds(Array.from(leadIds));

    return result;
  };

  const snoozeTask = async (
    id: string,
    hoursToAdd: number,
    options?: { preserveTaskTime?: boolean }
  ) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) return;

    const actorFullName = resolveSafeStaffName(null, profile?.full_name ?? null);
    if (!actorFullName || ["system", "staff"].includes(actorFullName.toLowerCase())) {
      toast({
        title: "Cannot snooze task",
        description: "Your staff profile must have a valid full name before snoozing a task.",
        variant: "destructive",
      });
      throw new Error("A valid staff profile full name is required to snooze a task.");
    }

    try {
      const snoozedUntil = new Date(Date.now() + hoursToAdd * 60 * 60 * 1000);
      if (options?.preserveTaskTime && task.due_time) {
        const [hours, minutes] = task.due_time.split(":").map(Number);
        if (Number.isFinite(hours) && Number.isFinite(minutes)) {
          snoozedUntil.setHours(hours, minutes, 0, 0);
        }
      }
      const { dueDate, dueTime } = formatIstDateAndTime(snoozedUntil);

      // The compatibility service owns the existing snooze_task RPC contract.
      const updatedRow = await executeSnoozeTaskViaLifecycle({
        taskId: id,
        snoozedUntil: snoozedUntil.toISOString(),
        dueDate,
        dueTime,
        hoursAdded: hoursToAdd,
        userId: user?.id ?? null,
        userName: actorFullName,
        leadId: task.lead_id ?? null,
        relatedEntityType: task.related_entity_type ?? null,
        relatedEntityId: task.related_entity_id ?? null,
        taskTitle: task.title,
      }) as Record<string, unknown> | null;

      if (!updatedRow) throw new Error("The snooze operation returned no updated task.");

      if (updatedRow) {
        setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...updatedRow } as Task : t)));
      }

      // SQL v2 sets reminder=true atomically. Retain a bridge for pre-v2
      // Production while the frontend rolls out, but make zero extra writes
      // when the RPC already returned the re-armed task.
      const didRunFallback = await runSnoozeReminderFallback(
        updatedRow as { reminder?: boolean | null },
        async () => {
          const { data, error } = await supabase
            .from("tasks")
            .update({
              reminder: true,
              reminder_time: task.reminder_time?.trim() || "0",
              updated_by: actorFullName,
            })
            .eq("id", id)
            .select("id")
            .maybeSingle();
          if (error) throw error;
          if (!data) throw new Error("The task was not updated while re-arming its reminder.");
        },
      );

      if (didRunFallback) {
        setTasks((prev) => prev.map((t) =>
          t.id === id ? { ...t, reminder: true, reminder_time: t.reminder_time ?? "0" } as Task : t
        ));
      }

      try {
        if (user) {
          await logToStaffActivity(
            "snooze_task",
            user.email || "",
            user.id,
            `Snoozed task: ${task.title}`,
            "task",
            id,
            {
              task_id: id,
              lead_id: task.lead_id ?? null,
              related_entity_type: task.related_entity_type ?? null,
              related_entity_id: task.related_entity_id ?? null,
              snoozed_until: snoozedUntil.toISOString(),
              hours_added: hoursToAdd,
            },
          );
        }
      } catch (staffLogError) {
        console.warn("[useTasks] Staff snooze audit mirror failed.", staffLogError);
      }

      if (task.lead_id) void refreshLeadsByIds([task.lead_id]);
      if (task.related_entity_type === "lead" && task.related_entity_id && task.related_entity_id !== task.lead_id) {
        void refreshLeadsByIds([task.related_entity_id]);
      }

      toast({ title: "Task snoozed" });
    } catch (error: any) {
      toast({
        title: "Error snoozing task",
        description: error?.message || "The task could not be snoozed.",
        variant: "destructive",
      });
      throw error;
    }
  };

  const toggleStar = async (id: string) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) return;

    return updateTask(id, { is_starred: !task.is_starred });
  };

  const deleteTask = async (id: string) => {
    try {
      const taskToDelete = tasks.find((t) => t.id === id) || null;
      // Soft delete: tasks are never hard-removed by this action anymore.
      // Recycle Bin is the safety net an employee deleting a task by mistake
      // (or a lead getting cleaned up) needs — the row stays fully intact
      // and admin-restorable, only is_deleted/deleted_at/deleted_by change.
      const { data, error } = await supabase
        .from("tasks")
        .update({
          is_deleted: true,
          deleted_at: new Date().toISOString(),
          deleted_by: profile?.full_name ?? null,
        } as any)
        .eq("id", id)
        .select(`
          *,
          lead:leads(id, name, phone, site_plus_code, status)
        `)
        .single();
      if (error) throw error;
      setTasks((prev) => prev.map((task) => (task.id === id ? data : task)));

      try {
        const leadId = taskToDelete?.lead_id || undefined;
        const customerId = taskToDelete?.related_entity_type === "customer" ? (taskToDelete?.related_entity_id || undefined) : undefined;

        await logActivity({
          lead_id: leadId,
          customer_id: customerId,
          activity_type: "task_deleted",
          activity_category: "task",
          title: `Task Deleted: ${taskToDelete?.title || "(unknown)"}`,
          description: `Moved to Recycle Bin by ${profile?.full_name ?? "unknown"}. Restorable by an admin.`,
          metadata: {
            task_id: id,
            task: taskToDelete,
          },
          related_entity_type: taskToDelete?.related_entity_type || undefined,
          related_entity_id: taskToDelete?.related_entity_id || undefined,
        });
      } catch (e) {
        console.warn("Failed to log task_deleted activity", e);
      }

      // Log to staff_activity_log
      try {
        if (user) {
          await logToStaffActivity("task_deleted", user.email || "", user.id, `Deleted task (moved to Recycle Bin): ${taskToDelete?.title || id}`, "task", id);
        }
      } catch (_) {
        // Staff activity log is non-critical — failure is acceptable
      }

      // Sync follow-up dates for linked lead
      if (taskToDelete?.lead_id) void refreshLeadsByIds([taskToDelete.lead_id]);
      if (taskToDelete?.related_entity_type === 'lead' && taskToDelete?.related_entity_id && taskToDelete?.related_entity_id !== taskToDelete?.lead_id) {
        void refreshLeadsByIds([taskToDelete.related_entity_id]);
      }
      // The soft-delete trigger dismisses all task-linked reminders.

    } catch (error: any) {
      toast({
        title: "Error deleting task",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  // Restore a soft-deleted task out of the Recycle Bin. Admin-only at the UI
  // layer (gated in EnhancedTaskTable.tsx) — this function itself doesn't
  // re-check role, matching how deleteTask/updateTask above don't either.
  const restoreTask = async (id: string) => {
    try {
      const taskToRestore = tasks.find((t) => t.id === id) || null;
      const { data, error } = await supabase
        .from("tasks")
        .update({
          is_deleted: false,
          deleted_at: null,
          deleted_by: null,
        } as any)
        .eq("id", id)
        .select(`
          *,
          lead:leads(id, name, phone, site_plus_code, status)
        `)
        .single();
      if (error) throw error;
      setTasks((prev) => prev.map((task) => (task.id === id ? data : task)));

      try {
        const leadId = taskToRestore?.lead_id || undefined;
        const customerId = taskToRestore?.related_entity_type === "customer" ? (taskToRestore?.related_entity_id || undefined) : undefined;
        const deletedByNote = (taskToRestore as any)?.deleted_by ? ` Originally deleted by ${(taskToRestore as any).deleted_by}.` : "";

        await logActivity({
          lead_id: leadId,
          customer_id: customerId,
          activity_type: "task_restored",
          activity_category: "task",
          title: `Task Restored: ${taskToRestore?.title || "(unknown)"}`,
          description: `Restored from Recycle Bin by ${profile?.full_name ?? "unknown"}.${deletedByNote}`,
          metadata: {
            task_id: id,
            previously_deleted_by: (taskToRestore as any)?.deleted_by ?? null,
            previously_deleted_at: (taskToRestore as any)?.deleted_at ?? null,
          },
          related_entity_type: taskToRestore?.related_entity_type || undefined,
          related_entity_id: taskToRestore?.related_entity_id || undefined,
        });
      } catch (e) {
        console.warn("Failed to log task_restored activity", e);
      }

      try {
        if (user) {
          await logToStaffActivity("task_restored", user.email || "", user.id, `Restored task from Recycle Bin: ${taskToRestore?.title || id}`, "task", id);
        }
      } catch (_) {
        // Staff activity log is non-critical — failure is acceptable
      }

      // The restore trigger re-arms an enabled task reminder.

    } catch (error: any) {
      toast({
        title: "Error restoring task",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  useEffect(() => {
    // Wait for the initial auth check; querying before a session exists is
    // rejected by RLS/grants and would surface an alarming error toast.
    if (authLoading) return;
    if (!user) {
      // Shared showroom PCs: never keep a signed-out user's tasks in memory.
      setTasks([]);
      setLoading(false);
      return;
    }

    fetchTasks();

    // Subscribe to realtime changes
    const channel = supabase
      .channel("tasks-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tasks" },
        () => {
          // Batch reschedules perform one final refresh after all row updates.
          // Events that arrive mid-batch must not be lost: flag them so the
          // post-batch refresh always runs.
          if (bulkRescheduleInProgressRef.current) {
            missedRealtimeDuringBatchRef.current = true;
          } else {
            fetchTasks();
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authLoading, user]);

  return {
    tasks,
    loading,
    addTask,
    updateTask,
    runTaskLifecycleAction,
    bulkRescheduleTasks,
    deleteTask,
    restoreTask,
    completeRecurringTask,
    createNextRecurringInstance,
    previewNextRecurringDueDate,
    snoozeTask,
    toggleStar,
    refetch: fetchTasks,
  };
}

/**
 * Owns the task cache and its realtime listener for the whole authenticated app.
 * A fixed Supabase channel name can only be subscribed once, so keeping this at
 * provider scope prevents independent screens/dialogs from colliding on it.
 */
export function TasksProvider({ children }: { children: React.ReactNode }) {
  const value = useTasksStore();

  return React.createElement(TasksContext.Provider, { value }, children);
}

/** Consume the single shared task store. */
export function useTasks() {
  const context = useContext(TasksContext);

  if (!context) {
    throw new Error("useTasks must be used within a TasksProvider");
  }

  return context;
}
