import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysToDateString, getIstDateString } from '@/lib/dateRange';
import { normalizePhone10 } from '@/lib/phone';
import { extractReferredBy } from '@/lib/referredBy';
import { getEntityTypeVariants } from '@/lib/entityType';
import { resolveToFullName, type StaffIdentityRecord } from '@/lib/staffIdentity';
import type { Database } from '@/integrations/supabase/types';
import type { CreateActivityParams } from '@/hooks/useActivityLog';
import type { CustomerInsert } from '@/hooks/useCustomers';
import type { LeadImportSummary } from '@/lib/customerAttachmentsApi';

export { getIstDateString };

export function getIstOffsetDateString(daysOffset: number, baseDate: Date = new Date()): string {
  return addDaysToDateString(getIstDateString(baseDate), daysOffset);
}

export type ConversionOption = 'convert_and_remove' | 'convert_and_keep';
export type DuplicateResolutionMode = 'create_new' | 'link_existing';

export interface ConversionSourceOption {
  value: string;
  label?: string;
}

export interface LeadConversionSource {
  id: string;
  name: string;
  phone: string;
  alternate_phone?: string | null;
  email?: string | null;
  address?: string | null;
  site_location?: string | null;
  firm_name?: string | null;
  company_name?: string | null;
  city?: string | null;
  site_plus_code?: string | null;
  notes?: string | null;
  additional_contacts?: unknown;
  material_interests?: string[] | null;
  referred_by?: unknown;
  source?: string | null;
  lead_source?: string | null;
  assigned_to?: string | null;
  status?: string | null;
}

export interface CustomerFieldOverrides {
  name?: string;
  phone?: string;
  alternate_phone?: string | null;
  email?: string | null;
  address?: string | null;
  company_name?: string | null;
  assigned_to?: string | null;
  notes?: string | null;
}

export interface ConversionFollowUpInput {
  enabled: boolean;
  title?: string;
  type?: string;
  priority?: string;
  dueDate: Date | string;
  dueTime?: string | null;
  assignedTo?: string | null;
  description?: string | null;
  reminderEnabled: boolean;
}

export interface DuplicateCustomerMatch {
  id: string;
  name: string;
  phone: string;
}

export interface LeadConversionRequest {
  lead: LeadConversionSource;
  conversionOption: ConversionOption;
  duplicateResolution: DuplicateResolutionMode;
  existingCustomerId?: string | null;
  existingCustomerName?: string | null;
  customerOverrides?: CustomerFieldOverrides;
  copyLeadFiles: boolean;
  followUp?: ConversionFollowUpInput | null;
  actorName: string;
  staffMembers: StaffIdentityRecord[];
  sourceOptions: ConversionSourceOption[];
  now?: Date;
  excludeTaskIds?: string[];
}

export interface TaskRelinkSummary {
  relinkedCount: number;
  autoCompletedCount: number;
  autoCancelledCount: number;
  preservedFeedbackCount: number;
  nextFollowUpDate: string | null;
}

export interface PipelineStepReport {
  stage: string;
  status: 'completed' | 'skipped' | 'warning';
  message: string;
}

export interface LeadConversionResult {
  customerId: string;
  customerName: string;
  wasLinkedExisting: boolean;
  conversionOption: ConversionOption;
  fileImportSummary: LeadImportSummary | null;
  taskSummary: TaskRelinkSummary;
  followUpTaskId: string | null;
  warnings: string[];
  extensionErrors: Array<{ name: string; message: string }>;
  steps: PipelineStepReport[];
}

export interface LeadConversionExtension {
  name: string;
  run: (ctx: {
    request: LeadConversionRequest;
    customerId: string;
    customerName: string;
    wasLinkedExisting: boolean;
  }) => Promise<void>;
}

export interface LeadConversionDeps {
  supabase: SupabaseClient<Database>;
  createCustomer: (payload: CustomerInsert) => Promise<{ id: string; name?: string }>;
  importLeadFiles: (leadId: string, customerId: string) => Promise<LeadImportSummary>;
  logActivity: (payload: CreateActivityParams) => Promise<unknown>;
  logStaffConversion: (params: {
    leadId: string;
    customerId: string;
    customerName: string;
    leadName: string;
    wasLinkedExisting: boolean;
    conversionOption: ConversionOption;
  }) => Promise<unknown>;
  extensions?: LeadConversionExtension[];
}

interface RoutedTask {
  id: string;
  type: string | null;
  status: string | null;
}

const PLACEHOLDER_STAFF_RE = /^(system|staff|unknown|unassigned)$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function firstNonEmptyString(
  ...values: Array<string | null | undefined>
): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

export function isInvalidActorName(value: string | null | undefined): boolean {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_STAFF_RE.test(trimmed)) return true;
  if (trimmed.includes('@') || UUID_RE.test(trimmed)) return true;
  return false;
}

/** Fail-closed actor resolver per INVARIANT-04: returns a safe staff full name or null. */
export function resolveActorStaffName(
  raw: string | null | undefined,
  staffMembers: StaffIdentityRecord[],
): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || PLACEHOLDER_STAFF_RE.test(trimmed)) return null;
  const resolved = resolveToFullName(trimmed, staffMembers, '').trim();
  if (isInvalidActorName(resolved)) return null;
  return resolved;
}

/** Compatibility resolver for assignee fields; actor attribution uses resolveActorStaffName. */
export function resolveConversionStaffName(
  raw: string | null | undefined,
  staffMembers: StaffIdentityRecord[],
  fallback: string,
): string {
  return resolveActorStaffName(raw, staffMembers) ?? fallback;
}

/** Normalizes lead source against Control Panel options (case-insensitive value or label). */
export function normalizeLeadConversionSource(
  rawSource: string | null | undefined,
  sourceOptions: ConversionSourceOption[],
): string {
  const trimmed = (rawSource ?? '').trim();
  if (!trimmed) return 'lead_conversion';
  const lower = trimmed.toLowerCase();
  const match = sourceOptions.find(
    (option) =>
      option.value.trim().toLowerCase() === lower ||
      (option.label ?? '').trim().toLowerCase() === lower,
  );
  return match ? match.value : trimmed;
}

function getOverride<T>(
  overrides: CustomerFieldOverrides | undefined,
  key: keyof CustomerFieldOverrides,
  fallback: T,
): T {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
    return overrides[key] as T;
  }
  return fallback;
}

/** Pure builder combining the best of Desktop + Mobile customer payloads. */
export function buildUnifiedCustomerPayload(params: {
  lead: LeadConversionSource;
  overrides?: CustomerFieldOverrides;
  actorName: string;
  staffMembers: StaffIdentityRecord[];
  sourceOptions: ConversionSourceOption[];
}): CustomerInsert {
  const { lead, overrides, staffMembers, sourceOptions } = params;
  const safeActor = resolveActorStaffName(params.actorName, staffMembers);
  if (!safeActor) {
    throw new Error('Could not resolve your staff profile name. Please refresh and try again.');
  }
  const assignedTo = resolveConversionStaffName(
    getOverride(overrides, 'assigned_to', lead.assigned_to ?? null),
    staffMembers,
    'Unassigned',
  );
  const rawPhone = String(getOverride(overrides, 'phone', lead.phone ?? '') ?? '').trim();
  const phone10 = normalizePhone10(rawPhone);
  const name = String(getOverride(overrides, 'name', lead.name ?? '') ?? '').trim();
  const rawAddress = getOverride(
    overrides,
    'address',
    firstNonEmptyString(lead.address, lead.site_location),
  );
  const address = typeof rawAddress === 'string' ? rawAddress.trim() || null : null;
  const rawCompanyName = getOverride(
    overrides,
    'company_name',
    firstNonEmptyString(lead.firm_name, lead.company_name),
  );
  const companyName = typeof rawCompanyName === 'string' ? rawCompanyName.trim() || null : null;
  const normalizedSource = normalizeLeadConversionSource(
    firstNonEmptyString(lead.source, lead.lead_source),
    sourceOptions,
  );
  const referred = extractReferredBy(lead.referred_by);

  return {
    name,
    phone: phone10 || rawPhone,
    alternate_phone:
      getOverride(overrides, 'alternate_phone', lead.alternate_phone ?? null)?.trim() || null,
    email: getOverride(overrides, 'email', lead.email ?? null)?.trim() || null,
    address,
    company_name: companyName,
    city: lead.city || null,
    site_plus_code: lead.site_plus_code || null,
    notes: getOverride(overrides, 'notes', lead.notes ?? null)?.trim() || null,
    additional_contacts: Array.isArray(lead.additional_contacts)
      ? lead.additional_contacts
      : [],
    materials_purchased: Array.isArray(lead.material_interests)
      ? lead.material_interests
      : [],
    referred_by: referred.name,
    referred_by_professional_id: referred.id,
    source: normalizedSource,
    customer_type: 'individual',
    status: 'active',
    priority: 3,
    created_from_lead_id: lead.id,
    assigned_to: assignedTo,
    created_by: safeActor,
    updated_by: safeActor,
  };
}

/** Pure builder for the lead row update patch. */
export function buildLeadConversionPatch(params: {
  option: ConversionOption;
  customerId: string;
  actorName: string;
  nowIso: string;
}): Database['public']['Tables']['leads']['Update'] {
  const { option, customerId, actorName, nowIso } = params;
  if (option === 'convert_and_keep') {
    return {
      converted_to_customer_id: customerId,
      updated_by: actorName,
    };
  }
  return {
    is_converted: true,
    converted_at: nowIso,
    converted_to_customer_id: customerId,
    status: 'won',
    updated_by: actorName,
  };
}

/** Live DB duplicate lookup by normalized 10-digit phone (same suffix match as Desktop). */
export async function findDuplicateCustomerByPhone(
  supabase: SupabaseClient<Database>,
  phone: string | null | undefined,
): Promise<DuplicateCustomerMatch | null> {
  const phone10 = normalizePhone10(phone ?? '');
  if (!phone10) return null;

  const { data, error } = await supabase
    .from('customers')
    .select('id, name, phone')
    .ilike('phone', `%${phone10}`)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ? (data as DuplicateCustomerMatch) : null;
}

function asDateString(value: Date | string | null | undefined): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      throw new Error('Follow-up due date is required and must be a valid date.');
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const parsedDateOnly = new Date(`${trimmed}T00:00:00.000Z`);
      if (
        Number.isNaN(parsedDateOnly.getTime()) ||
        parsedDateOnly.toISOString().slice(0, 10) !== trimmed
      ) {
        throw new Error('Follow-up due date is invalid.');
      }
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error('Follow-up due date is invalid.');
    }
    return getIstDateString(parsed);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return getIstDateString(value);
  }
  throw new Error('Follow-up due date is required and must be a valid date.');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Single authoritative Lead -> Customer conversion pipeline used by BOTH Desktop and Mobile.
 *
 * Strict order:
 *  1. Resolve/create customer
 *  2. Persist leads.converted_to_customer_id and the selected conversion-mode patch
 *  3. Optionally copy/encrypt lead attachments
 *  4. Run Desktop's two task relinking sweeps, status routing, and next_follow_up sync
 *  5. Optionally create one customer follow-up task (the DB trigger owns reminders)
 *  6. Log lead/customer/task activity and staff conversion activity
 *  7. Run future extensions in isolated try/catch blocks
 */
export async function executeLeadConversion(
  request: LeadConversionRequest,
  deps: LeadConversionDeps,
): Promise<LeadConversionResult> {
  const safeActor = resolveActorStaffName(request.actorName, request.staffMembers);
  if (!safeActor) {
    throw new Error('Your staff profile is still loading or missing a full name. Please wait a moment and try again.');
  }
  if (request.followUp?.enabled) {
    try {
      asDateString(request.followUp.dueDate);
    } catch {
      throw new Error('Follow-up due date is required and must be a valid date.');
    }
  }
  const now = request.now ?? new Date();
  const nowIso = now.toISOString();
  const steps: PipelineStepReport[] = [];
  const warnings: string[] = [];
  const extensionErrors: Array<{ name: string; message: string }> = [];
  const pendingActivityLogs: CreateActivityParams[] = [];
  const taskSummary: TaskRelinkSummary = {
    relinkedCount: 0,
    autoCompletedCount: 0,
    autoCancelledCount: 0,
    preservedFeedbackCount: 0,
    nextFollowUpDate: null,
  };

  let customerId = '';
  let customerName = request.existingCustomerName || request.customerOverrides?.name || request.lead.name;
  const wasLinkedExisting = request.duplicateResolution === 'link_existing';
  const excludedTaskIds = Array.from(new Set((request.excludeTaskIds ?? []).filter(Boolean)));
  const excludedTaskSet = new Set(excludedTaskIds);
  let currentCustomerNextFollowUp: string | null = null;
  let fileImportSummary: LeadImportSummary | null = null;
  let followUpTaskId: string | null = null;
  let effectiveLead = request.lead;

  // Stage 1 — read the live lead for both conversion paths, then resolve/link the customer.
  const { data: leadRow, error: leadReadError } = await deps.supabase
    .from('leads')
    .select('*')
    .eq('id', request.lead.id)
    .maybeSingle();
  if (leadReadError) throw leadReadError;
  if (!leadRow) throw new Error('The lead could not be found. Refresh and try again.');
  if (leadRow.is_converted && leadRow.converted_to_customer_id) {
    throw new Error('This lead has already been converted to a customer. Refresh the page to view the linked customer.');
  }
  if (!wasLinkedExisting && leadRow.converted_to_customer_id) {
    throw new Error('This lead is already linked to a customer record. Link to the existing customer instead of creating a duplicate.');
  }
  // A blank DB column must never overwrite a non-blank caller-derived lead value.
  effectiveLead = {
    ...request.lead,
    ...leadRow,
    address: firstNonEmptyString(leadRow.address, request.lead.address),
    site_location: firstNonEmptyString(leadRow.site_location, request.lead.site_location),
    firm_name: firstNonEmptyString(leadRow.firm_name, request.lead.firm_name),
    source: firstNonEmptyString(leadRow.source, request.lead.source),
  } as LeadConversionSource;

  if (wasLinkedExisting) {
    if (!request.existingCustomerId) {
      throw new Error('Choose an existing customer before linking this lead.');
    }
    const { data, error } = await deps.supabase
      .from('customers')
      .select('id, name, next_follow_up')
      .eq('id', request.existingCustomerId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('The selected customer no longer exists. Refresh and try again.');
    customerId = data.id;
    customerName = data.name || customerName;
    currentCustomerNextFollowUp = data.next_follow_up ?? null;
    steps.push({
      stage: 'resolve_customer',
      status: 'completed',
      message: 'Linked the selected existing customer.',
    });
  } else {
    const payload = buildUnifiedCustomerPayload({
      lead: effectiveLead,
      overrides: request.customerOverrides,
      actorName: safeActor,
      staffMembers: request.staffMembers,
      sourceOptions: request.sourceOptions,
    });
    const created = await deps.createCustomer(payload);
    if (!created?.id) throw new Error('The customer record could not be created.');
    customerId = created.id;
    customerName = created.name || String(payload.name || customerName);
    steps.push({
      stage: 'resolve_customer',
      status: 'completed',
      message: 'Created a new customer from the lead.',
    });
  }

  // Stage 2 — persist the customer link before any attachment import is attempted.
  const leadPatch = buildLeadConversionPatch({
    option: request.conversionOption,
    customerId,
    actorName: safeActor,
    nowIso,
  });
  const { data: updatedLead, error: leadUpdateError } = await deps.supabase
    .from('leads')
    .update(leadPatch)
    .eq('id', request.lead.id)
    .select('id')
    .maybeSingle();
  if (leadUpdateError || !updatedLead) {
    let rolledBack = false;
    let compensationNote = '';
    if (!wasLinkedExisting && customerId) {
      try {
        // RLS can delete zero rows without raising an error for non-admin users, so the delete
        // result is verified before the newly created customer is reported as rolled back.
        const { data: deletedCustomer, error: cleanupError } = await deps.supabase
          .from('customers')
          .delete()
          .eq('id', customerId)
          .select('id')
          .maybeSingle();
        if (!cleanupError && deletedCustomer?.id) {
          rolledBack = true;
          compensationNote = ' The newly created customer was rolled back automatically.';
        } else {
          compensationNote = ` Automatic cleanup of newly created customer ${customerId} did not complete; please link to that existing customer instead of creating a duplicate.`;
        }
      } catch {
        compensationNote = ` Automatic cleanup of newly created customer ${customerId} did not complete; please link to that existing customer instead of creating a duplicate.`;
      }
    }
    const reason = leadUpdateError
      ? leadUpdateError.message
      : 'no matching lead row was updated (permission denied or lead deleted)';
    const linkError = new Error(`Could not save the lead-to-customer link: ${reason}.${compensationNote}`);
    if (!wasLinkedExisting && customerId && !rolledBack) {
      Object.assign(linkError, { customerId });
    }
    throw linkError;
  }
  steps.push({
    stage: 'persist_lead_link',
    status: 'completed',
    message: 'Saved leads.converted_to_customer_id before attachment processing.',
  });

  // Stage 3 — import files for both create and link flows, but only when opted in.
  if (request.copyLeadFiles) {
    try {
      fileImportSummary = await deps.importLeadFiles(request.lead.id, customerId);
      if (fileImportSummary.failed) {
        warnings.push('The customer was saved, but one or more lead files could not be copied into secure customer storage. The original files remain on the lead.');
      }
      if (fileImportSummary.skipped.length > 0) {
        warnings.push(`${fileImportSummary.skipped.length} lead file(s) were skipped and remain on the lead.`);
      }
      steps.push({
        stage: 'copy_encrypted_files',
        status: fileImportSummary.failed || fileImportSummary.skipped.length > 0 ? 'warning' : 'completed',
        message: `Encrypted attachment import finished: ${fileImportSummary.imported} imported, ${fileImportSummary.alreadyImported} already present, ${fileImportSummary.skipped.length} skipped.`,
      });
    } catch (error) {
      const message = errorMessage(error);
      warnings.push(`The customer was saved, but secure lead-file import failed: ${message}`);
      steps.push({
        stage: 'copy_encrypted_files',
        status: 'warning',
        message: 'Secure lead-file import failed without rolling back the customer conversion.',
      });
    }
  } else {
    steps.push({
      stage: 'copy_encrypted_files',
      status: 'skipped',
      message: 'The user opted out of copying lead files.',
    });
  }

  // Stage 4 — exact Desktop two-sweep relink and intent-based task routing.
  // Option A (convert_and_keep): the lead stays active, so its open tasks stay untouched on the lead.
  if (request.conversionOption === 'convert_and_keep') {
    steps.push({
      stage: 'relink_and_route_tasks',
      status: 'skipped',
      message: 'Lead remains active (convert_and_keep); existing lead tasks were left on the lead.',
    });
  } else {
    try {
      const salesTaskTypes = [
        'Follow-up Call',
        'Follow-up Meeting',
        'Site Visit',
        'Quotation Preparation',
        'Sample Delivery',
        'KIT Call',
        'KIT WhatsApp',
        'KIT Visit',
        'KIT Email',
        'KIT Meeting',
      ];
      const feedbackTaskTypes = ['Feedback Collection'];

      let sweep1Query = deps.supabase
        .from('tasks')
        .update({
          related_entity_type: 'customer',
          related_entity_id: customerId,
          updated_by: safeActor,
        })
        .eq('lead_id', request.lead.id)
        .is('related_entity_id', null)
        .eq('is_deleted', false);
      for (const excludedTaskId of excludedTaskIds) {
        sweep1Query = sweep1Query.neq('id', excludedTaskId);
      }
      const { data: sweep1, error: sweep1Error } = await sweep1Query.select('id, type, status');
      if (sweep1Error) throw sweep1Error;

      let sweep2Query = deps.supabase
        .from('tasks')
        .update({
          related_entity_type: 'customer',
          related_entity_id: customerId,
          updated_by: safeActor,
        })
        .in('related_entity_type', getEntityTypeVariants('lead'))
        .eq('related_entity_id', request.lead.id)
        .eq('is_deleted', false);
      for (const excludedTaskId of excludedTaskIds) {
        sweep2Query = sweep2Query.neq('id', excludedTaskId);
      }
      const { data: sweep2, error: sweep2Error } = await sweep2Query.select('id, type, status');
      if (sweep2Error) throw sweep2Error;

      const seenIds = new Set<string>();
      const relinkedTasks = [...(sweep1 || []), ...(sweep2 || [])].filter((task) => {
        if (excludedTaskSet.has(task.id) || seenIds.has(task.id)) return false;
        seenIds.add(task.id);
        return true;
      }) as RoutedTask[];
      taskSummary.relinkedCount = relinkedTasks.length;

      if (relinkedTasks.length > 0) {
        pendingActivityLogs.push({
          lead_id: request.lead.id,
          customer_id: customerId,
          activity_type: 'task_updated',
          activity_category: 'task',
          title: 'Tasks Linked to Customer',
          description: `Linked ${relinkedTasks.length} task(s) from lead to customer on conversion.`,
          metadata: { task_ids: relinkedTasks.map((task) => task.id) },
        });
      }

      for (const task of relinkedTasks) {
        if (excludedTaskSet.has(task.id)) continue;
        const isOpen = !['Completed', 'Cancelled'].includes(task.status || '');
        if (!isOpen) continue;

        if (feedbackTaskTypes.includes(task.type || '')) {
          taskSummary.preservedFeedbackCount += 1;
          continue;
        }

        if (salesTaskTypes.includes(task.type || '')) {
          const newStatus = task.status === 'Overdue' ? 'Cancelled' : 'Completed';
          const note = task.status === 'Overdue'
            ? 'Auto-cancelled: sales task superseded by lead conversion'
            : 'Auto-completed: lead converted to customer';
          const statusPatch: Database['public']['Tables']['tasks']['Update'] = {
            status: newStatus,
            updated_by: safeActor,
          };
          if (newStatus === 'Completed') statusPatch.completed_at = nowIso;

          const { error } = await deps.supabase
            .from('tasks')
            .update(statusPatch)
            .eq('id', task.id);
          if (error) throw error;

          if (newStatus === 'Completed') taskSummary.autoCompletedCount += 1;
          else taskSummary.autoCancelledCount += 1;

          pendingActivityLogs.push({
            activity_type: 'task_updated',
            activity_category: 'automation',
            title: note,
            related_entity_type: 'task',
            related_entity_id: task.id,
            lead_id: request.lead.id,
            customer_id: customerId,
          });
        }
        // "Other" and unknown types intentionally retain their current status.
      }

      steps.push({
        stage: 'relink_and_route_tasks',
        status: 'completed',
        message: `Relinked ${taskSummary.relinkedCount} tasks; completed ${taskSummary.autoCompletedCount}, cancelled ${taskSummary.autoCancelledCount}, preserved ${taskSummary.preservedFeedbackCount} feedback tasks.`,
      });
    } catch (error) {
      warnings.push(`Customer conversion succeeded, but task relinking or follow-up date synchronization was incomplete: ${errorMessage(error)}`);
      steps.push({
        stage: 'relink_and_route_tasks',
        status: 'warning',
        message: 'Task relinking/routing did not fully complete; see warnings.',
      });
    }

  }

  // Stage 5 — the optional follow-up task is the sole writer; the database trigger owns reminders.
  if (request.followUp?.enabled) {
    try {
      const followUp = request.followUp;
      const assignedTo = resolveConversionStaffName(
        followUp.assignedTo,
        request.staffMembers,
        safeActor,
      );
      const taskPayload = {
        title: firstNonEmptyString(followUp.title) ?? `Collect feedback from ${customerName}`,
        description: followUp.description?.trim() || `Follow up with ${customerName} after lead conversion.`,
        type: followUp.type || 'Feedback Collection',
        priority: followUp.priority || 'Medium',
        status: 'Pending',
        due_date: asDateString(followUp.dueDate),
        due_time: followUp.dueTime || null,
        reminder: Boolean(followUp.reminderEnabled),
        assigned_to: assignedTo,
        created_by: safeActor,
        updated_by: safeActor,
        related_entity_type: 'customer',
        related_entity_id: customerId,
      };

      const { data: task, error } = await deps.supabase
        .from('tasks')
        .insert(taskPayload)
        .select('id')
        .single();
      if (error) throw error;
      followUpTaskId = task?.id ?? null;

      pendingActivityLogs.push({
        lead_id: request.lead.id,
        customer_id: customerId,
        activity_type: 'task_created',
        activity_category: 'task',
        title: 'Follow-up Task Created',
        description: taskPayload.title,
        related_entity_type: 'task',
        related_entity_id: followUpTaskId || undefined,
        metadata: {
          task_id: followUpTaskId,
          due_date: taskPayload.due_date,
          reminder: taskPayload.reminder,
        },
      });

      steps.push({
        stage: 'create_follow_up_task',
        status: 'completed',
        message: 'Created the optional follow-up task in public.tasks; reminder synchronization is database-trigger-owned.',
      });
    } catch (error) {
      warnings.push(`The customer conversion succeeded, but the optional follow-up task could not be created: ${errorMessage(error)}`);
      steps.push({
        stage: 'create_follow_up_task',
        status: 'warning',
        message: 'Optional follow-up task creation failed without rolling back the conversion.',
      });
    }
  } else {
    steps.push({
      stage: 'create_follow_up_task',
      status: 'skipped',
      message: 'No follow-up task was requested.',
    });
  }

  // Sync next_follow_up once, after both task relinking and optional task creation finish.
  try {
    const { data: openTasks, error: openTasksError } = await deps.supabase
      .from('tasks')
      .select('due_date')
      .in('related_entity_type', getEntityTypeVariants('customer'))
      .eq('related_entity_id', customerId)
      .eq('is_deleted', false)
      .in('status', ['Pending', 'In Progress'])
      .not('due_date', 'is', null)
      .order('due_date', { ascending: true })
      .limit(1);
    if (openTasksError) throw openTasksError;
    taskSummary.nextFollowUpDate = openTasks?.[0]?.due_date ?? null;

    // Production (jmohlloabmddaiyjvahp) has no trg_sync_followup_dates_on_task_change trigger
    // (that trigger exists on Preview only), so this single conditional write is the only next_follow_up sync.
    if (taskSummary.nextFollowUpDate !== currentCustomerNextFollowUp) {
      const { error: customerFollowUpError } = await deps.supabase
        .from('customers')
        .update({
          next_follow_up: taskSummary.nextFollowUpDate,
          updated_by: safeActor,
        })
        .eq('id', customerId);
      if (customerFollowUpError) throw customerFollowUpError;
    }
  } catch (error) {
    warnings.push(`Customer conversion succeeded, but next follow-up synchronization was incomplete: ${errorMessage(error)}`);
    const relinkStep = steps.find((step) => step.stage === 'relink_and_route_tasks');
    if (relinkStep) {
      relinkStep.status = 'warning';
      relinkStep.message += ' Customer next-follow-up synchronization was incomplete.';
    }
  }

  // Stage 6 — create activity rows with the canonical staff name, then staff metrics.
  const activityPayloads: CreateActivityParams[] = [];
  if (wasLinkedExisting) {
    activityPayloads.push({
      lead_id: request.lead.id,
      customer_id: customerId,
      activity_type: 'lead_converted',
      activity_category: 'conversion',
      title: 'Lead Linked to Existing Customer',
      description: request.conversionOption === 'convert_and_remove'
        ? `Lead #${request.lead.id.slice(0, 8)} - ${request.lead.name} linked to existing customer record ${customerId.slice(0, 8)} instead of creating a duplicate.`
        : 'Lead linked to existing customer record. Lead remains active.',
      metadata: {
        customer_id: customerId,
        conversion_type: 'link_to_existing',
        conversion_option: request.conversionOption,
      },
    });
    activityPayloads.push({
      customer_id: customerId,
      lead_id: request.lead.id,
      activity_type: 'lead_converted',
      activity_category: 'conversion',
      title: 'Lead Linked to This Customer',
      description: `Lead #${request.lead.id.slice(0, 8)} - ${request.lead.name} was linked to this customer record on conversion.`,
      metadata: {
        lead_id: request.lead.id,
        conversion_type: 'link_to_existing',
      },
    });
  } else {
    activityPayloads.push({
      lead_id: request.lead.id,
      activity_type: request.conversionOption === 'convert_and_remove' ? 'lead_converted' : 'customer_created',
      activity_category: 'conversion',
      title: request.conversionOption === 'convert_and_remove'
        ? 'Lead Converted to Customer'
        : 'Customer Created from Lead',
      description: request.conversionOption === 'convert_and_remove'
        ? `Lead #${request.lead.id.slice(0, 8)} - ${request.lead.name} converted to customer by user. Lead data transferred successfully.`
        : 'Customer record created from lead. Lead remains active.',
      metadata: {
        customer_id: customerId,
        conversion_type: request.conversionOption,
      },
    });
    activityPayloads.push({
      customer_id: customerId,
      activity_type: 'customer_created',
      activity_category: 'system',
      title: 'Customer Created from Lead',
      description: `Created from lead #${request.lead.id.slice(0, 8)} - ${request.lead.name}`,
      metadata: {
        lead_id: request.lead.id,
        conversion_type: request.conversionOption,
      },
    });
  }

  activityPayloads.push(...pendingActivityLogs);
  const logFailures: string[] = [];
  for (const payload of activityPayloads) {
    try {
      await deps.logActivity({ ...payload, user_name: safeActor, throwOnError: true });
    } catch (error) {
      logFailures.push(errorMessage(error));
    }
  }

  try {
    await deps.logStaffConversion({
      leadId: request.lead.id,
      customerId,
      customerName,
      leadName: request.lead.name,
      wasLinkedExisting,
      conversionOption: request.conversionOption,
    });
  } catch (error) {
    logFailures.push(errorMessage(error));
  }

  if (logFailures.length > 0) {
    warnings.push(`Conversion completed, but one or more activity logs could not be saved: ${logFailures.join('; ')}`);
  }
  steps.push({
    stage: 'write_activity_logs',
    status: logFailures.length > 0 ? 'warning' : 'completed',
    message: `Processed ${activityPayloads.length} activity entries and the staff conversion log.`,
  });

  // Stage 7 — extensions are isolated; their failures never undo core conversion.
  for (const extension of deps.extensions ?? []) {
    try {
      await extension.run({
        request: { ...request, lead: effectiveLead, actorName: safeActor },
        customerId,
        customerName,
        wasLinkedExisting,
      });
    } catch (error) {
      extensionErrors.push({
        name: extension.name,
        message: errorMessage(error),
      });
    }
  }
  steps.push({
    stage: 'run_extensions',
    status: extensionErrors.length > 0 ? 'warning' : 'completed',
    message: extensionErrors.length > 0
      ? `${extensionErrors.length} extension(s) failed; core conversion remains complete.`
      : `Executed ${deps.extensions?.length ?? 0} conversion extension(s).`,
  });

  return {
    customerId,
    customerName,
    wasLinkedExisting,
    conversionOption: request.conversionOption,
    fileImportSummary,
    taskSummary,
    followUpTaskId,
    warnings,
    extensionErrors,
    steps,
  };
}

/** Consistent user-facing summary shared by Desktop and Mobile. */
export function formatConversionToastSummary(result: LeadConversionResult): string {
  const parts = [
    result.wasLinkedExisting
      ? `Linked to existing customer ${result.customerName}.`
      : `Created customer ${result.customerName}.`,
  ];

  if (result.fileImportSummary) {
    const files = result.fileImportSummary;
    parts.push(
      `Secure files: ${files.imported} imported, ${files.alreadyImported} already present, ${files.skipped.length} skipped${files.failed ? ', with an import error' : ''}.`,
    );
  } else {
    parts.push('Lead files were left on the lead.');
  }

  if (result.taskSummary.relinkedCount > 0) {
    parts.push(
      `Relinked ${result.taskSummary.relinkedCount} tasks (${result.taskSummary.autoCompletedCount} completed, ${result.taskSummary.autoCancelledCount} cancelled, ${result.taskSummary.preservedFeedbackCount} feedback preserved).`,
    );
  }
  if (result.followUpTaskId) parts.push('A follow-up task was created.');
  return parts.join(' ');
}
