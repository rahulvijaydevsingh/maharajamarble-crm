/**
 * Builds the mobile notification list from the live reminders table.
 * Every row retains its source reminder and resolved navigation target.
 */

import type { Reminder } from '@/hooks/useReminders';
import type { Task } from '@/hooks/useTasks';
import type { Customer as LiveCustomer } from '@/hooks/useCustomers';
import type { Professional as LiveProfessional } from '@/hooks/useProfessionals';
import { normalizeEntityType } from '@/lib/entityType';
import type { Customer, EntityKind, Lead, MobileRoute, NotificationItem, Professional } from '@/mobile/types/crmTypes';
import { formatShortDateTime } from '@/mobile/lib/format';
import { getEffectiveReminderTriggerMs } from '@/lib/reminderBellState';
import {
  isProfessionalDesignation,
  resolveProfessionalForProfessionalLead,
  type ProfessionalLeadCandidate,
} from '@/lib/professionalResolver';

export interface MobileNotificationLookups {
  leads: Lead[];
  customers: Customer[];
  professionals: Professional[];
  tasks?: Task[];
  getOptionLabel?: (moduleName: string, fieldName: string, value: string) => string;
  /**
   * Optional live table rows for fields the mobile view models drop:
   * a customer's `profession`/`customer_type` role badge and the live
   * professional phone/status used to resolve a lead's linked professional.
   */
  customersLive?: LiveCustomer[];
  professionalsLive?: LiveProfessional[];
}

export interface ResolvedReminderTarget {
  entityName: string;
  entityRole: string;
  entityKind: EntityKind | null;
  route?: MobileRoute;
  taskId?: string;
}

export interface MobileNotificationEntry extends NotificationItem {
  reminder: Reminder;
  reminder_id: string;
  entity_name: string;
  entity_role: string;
  task_id?: string;
  is_due: boolean;
  is_snoozed: boolean;
  trigger_label: string;
}

/** Mobile customers may carry the live role fields when callers extend the row. */
type CustomerWithRoleFields = Customer & {
  profession?: string | null;
  customer_type?: string | null;
};

/**
 * Id-keyed index built ONCE per lookups object instead of one `.find()` scan
 * per reminder. The WeakMap cache keeps `resolveReminderTarget(reminder,
 * lookups)` O(1) after the first call with the same memoised lookups.
 */
interface ResolutionIndex {
  leadsById: Map<string, Lead>;
  customersById: Map<string, CustomerWithRoleFields>;
  liveCustomersById: Map<string, LiveCustomer>;
  professionalsById: Map<string, Professional>;
  tasksById: Map<string, Task>;
  professionalCandidates: ProfessionalLeadCandidate[];
}

const resolutionIndexCache = new WeakMap<MobileNotificationLookups, ResolutionIndex>();

function getResolutionIndex(lookups: MobileNotificationLookups): ResolutionIndex {
  const cached = resolutionIndexCache.get(lookups);
  if (cached) return cached;

  const index: ResolutionIndex = {
    leadsById: new Map(lookups.leads.map((lead) => [lead.id, lead])),
    customersById: new Map(
      lookups.customers.map((customer) => [customer.id, customer as CustomerWithRoleFields]),
    ),
    liveCustomersById: new Map((lookups.customersLive ?? []).map((customer) => [customer.id, customer])),
    professionalsById: new Map(lookups.professionals.map((professional) => [professional.id, professional])),
    tasksById: new Map((lookups.tasks ?? []).map((task) => [task.id, task])),
    professionalCandidates:
      lookups.professionalsLive ?? (lookups.professionals as ProfessionalLeadCandidate[]),
  };
  resolutionIndexCache.set(lookups, index);
  return index;
}

/**
 * Resolves the professional profile a lead represents via phone + designation
 * — never `lead.professional_id`, which the mobile mapper does not populate.
 */
function resolveLeadProfessional(
  designation: string,
  phone: string,
  index: ResolutionIndex,
): Professional | null {
  if (!isProfessionalDesignation(designation)) return null;
  const professionalId = resolveProfessionalForProfessionalLead(
    designation,
    phone,
    index.professionalCandidates,
  );
  if (!professionalId) return null;
  return index.professionalsById.get(professionalId) ?? null;
}

/** The badge role for a lead: professional type, designation label, or homeowner. */
function roleForLead(
  designation: string,
  professional: Professional | null,
  lookups: MobileNotificationLookups,
): string {
  if (professional?.professional_type) {
    const type = professional.professional_type;
    return lookups.getOptionLabel?.('professionals', 'professional_type', type) || type;
  }

  const normalized = designation.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return 'Homeowner';
  if (normalized === 'owner' || normalized === 'family_member' || normalized === 'other') {
    return 'Homeowner';
  }

  const label = lookups.getOptionLabel?.('leads', 'designation', designation.trim());
  return label || designation.trim();
}

function findDirectEntity(
  entityType: string,
  entityId: string,
  lookups: MobileNotificationLookups,
  index: ResolutionIndex,
): Omit<ResolvedReminderTarget, 'route'> & { route: MobileRoute } | null {
  const normalizedType = normalizeEntityType(entityType);
  if (normalizedType === 'lead') {
    const lead = index.leadsById.get(entityId);
    const designation = lead?.designation ?? '';
    const phone = lead?.phone ?? '';
    const professional = resolveLeadProfessional(designation, phone, index);
    return {
      entityName: lead?.full_name || 'Lead',
      entityRole: roleForLead(designation, professional, lookups),
      entityKind: 'lead',
      route: { name: 'entity_profile', entityType: 'lead', entityId, initialTab: 'overview' },
    };
  }

  if (normalizedType === 'customer') {
    const customer = index.customersById.get(entityId);
    const liveCustomer = index.liveCustomersById.get(entityId);
    // The specific customer role badge (profession / customer_type) survives
    // instead of collapsing everything to the generic "Customer".
    const role =
      liveCustomer?.profession?.trim() ||
      liveCustomer?.customer_type?.trim() ||
      customer?.profession?.trim() ||
      customer?.customer_type?.trim() ||
      'Customer';
    return {
      entityName: customer?.full_name || 'Customer',
      entityRole: role,
      entityKind: 'customer',
      route: { name: 'entity_profile', entityType: 'customer', entityId, initialTab: 'overview' },
    };
  }

  if (normalizedType === 'professional') {
    const professional = index.professionalsById.get(entityId);
    const type = professional?.professional_type?.trim() ?? '';
    return {
      entityName: professional?.full_name || 'Professional',
      entityRole: type
        ? lookups.getOptionLabel?.('professionals', 'professional_type', type) || type
        : 'Professional',
      entityKind: 'professional',
      route: { name: 'entity_profile', entityType: 'professional', entityId, initialTab: 'overview' },
    };
  }

  return null;
}

/** Resolve direct profile reminders and task reminders to the task and its linked person. */
export function resolveReminderTarget(
  reminder: Reminder,
  lookups: MobileNotificationLookups,
): ResolvedReminderTarget {
  const index = getResolutionIndex(lookups);
  const direct = findDirectEntity(reminder.entity_type, reminder.entity_id, lookups, index);
  if (direct) return direct;

  // Legacy rows store the plural entity type, and some rows store the type
  // with a different case — both must route to the task exactly like 'task'.
  const normalizedEntityType = reminder.entity_type?.trim().toLowerCase() ?? '';
  if (normalizedEntityType !== 'task' && normalizedEntityType !== 'tasks') {
    return {
      entityName: reminder.description?.trim() || reminder.title,
      entityRole: 'Follow-up',
      entityKind: null,
    };
  }

  const task = index.tasksById.get(reminder.entity_id);
  if (!task) {
    return {
      entityName: reminder.description?.trim() || reminder.title || 'Task follow-up',
      entityRole: 'Follow-up',
      entityKind: null,
      route: { name: 'work' },
    };
  }

  const linkedType = task.lead_id ? 'lead' : task.related_entity_type;
  const linkedId = task.lead_id || task.related_entity_id || '';
  const linked = linkedId ? findDirectEntity(linkedType || '', linkedId, lookups, index) : null;

  return {
    entityName: linked?.entityName || task.lead?.name || task.title || 'Task follow-up',
    entityRole: linked?.entityRole || 'Follow-up',
    entityKind: linked?.entityKind || null,
    route: { name: 'work', taskId: task.id },
    taskId: task.id,
  };
}

/**
 * Dismissed reminders are excluded. Rows are ordered by their effective due
 * timestamp so an expired snooze is sorted by its re-fire time.
 */
export function buildMobileNotifications(
  reminders: Reminder[] | null | undefined,
  lookups: MobileNotificationLookups = { leads: [], customers: [], professionals: [] },
  nowMs: number = Date.now(),
): MobileNotificationEntry[] {
  if (!Array.isArray(reminders)) return [];

  const index = getResolutionIndex(lookups);

  return reminders
    .filter((reminder) => !reminder.is_dismissed)
    .sort((left, right) => {
      const leftMs = getEffectiveReminderTriggerMs(left) ?? Number.POSITIVE_INFINITY;
      const rightMs = getEffectiveReminderTriggerMs(right) ?? Number.POSITIVE_INFINITY;
      return leftMs - rightMs;
    })
    .map((reminder) => {
      const target = resolveReminderTarget(reminder, lookups);
      const triggerMs = getEffectiveReminderTriggerMs(reminder);
      const triggerIso = triggerMs === null ? reminder.reminder_datetime : new Date(triggerMs).toISOString();
      return {
        id: `reminder-${reminder.id}`,
        title: reminder.title,
        body: target.entityName,
        time_label: formatShortDateTime(triggerIso),
        category: 'reminder' as const,
        read: reminder.is_snoozed,
        target_route: target.route,
        reminder,
        reminder_id: reminder.id,
        entity_name: target.entityName,
        entity_role: target.entityRole,
        task_id: target.taskId,
        is_due: triggerMs !== null && triggerMs <= nowMs,
        is_snoozed: reminder.is_snoozed,
        trigger_label: formatShortDateTime(triggerIso),
      };
    });
}
