import type { SupabaseClient } from '@supabase/supabase-js';
import { format } from 'date-fns';
import { normalizePhone10 } from '@/lib/phone';
import { extractReferredBy } from '@/lib/referredBy';
import { resolveToFullName, type StaffIdentityRecord } from '@/lib/staffIdentity';
import type { LeadImportSummary } from '@/lib/customerAttachmentsApi';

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
  supabase: SupabaseClient;
  createCustomer: (payload: Record<string, unknown>) => Promise<{ id: string; name?: string }>;
  importLeadFiles: (leadId: string, customerId: string) => Promise<LeadImportSummary>;
  logActivity: (payload: Record<string, unknown>) => Promise<unknown>;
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

/** Canonicalizes staff names per INVARIANT-04 (never 'System', UUID, or email). */
export function resolveConversionStaffName(
  raw: string | null | undefined,
  staffMembers: StaffIdentityRecord[],
  fallback: string,
): string {
  const trimmed = (raw ?? '').trim();
  const sanitized = /^(system|unassigned)?$/i.test(trimmed) ? '' : trimmed;
  return resolveToFullName(sanitized, staffMembers, fallback);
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
}): Record<string, unknown> {
  const { lead, overrides, staffMembers, sourceOptions } = params;
  const safeActor = resolveConversionStaffName(params.actorName, staffMembers, 'Staff');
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
    lead.address ?? lead.site_location ?? null,
  );
  const address = typeof rawAddress === 'string' ? rawAddress.trim() || null : null;
  const rawCompanyName = getOverride(
    overrides,
    'company_name',
    lead.firm_name ?? lead.company_name ?? null,
  );
  const companyName = typeof rawCompanyName === 'string' ? rawCompanyName.trim() || null : null;
  const normalizedSource = normalizeLeadConversionSource(
    lead.source ?? lead.lead_source,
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
}): Record<string, unknown> {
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
  supabase: SupabaseClient,
  phone: string | null | undefined,
): Promise<DuplicateCustomerMatch | null> {
  const phone10 = normalizePhone10(phone ?? '');
  if (!phone10) return null;

  const { data, error } = await supabase
    .from('customers')
    .select('id, name, phone')
    .ilike('phone', `%${phone10}`)
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ? (data as DuplicateCustomerMatch) : null;
}

function asDateString(value: Date | string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return format(value instanceof Date ? value : new Date(value), 'yyyy-MM-dd');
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
  const safeActor = resolveConversionStaffName(
    request.actorName,
    request.staffMembers,
    'Staff',
  );
  const now = request.now ?? new Date();
  const nowIso = now.toISOString();
  const steps: PipelineStepReport[] = [];
  const warnings: string[] = [];
  const extensionErrors: Array<{ name: string; message: string }> = [];
  const pendingActivityLogs: Array<Record<string, unknown>> = [];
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
  let fileImportSummary: LeadImportSummary | null = null;
  let followUpTaskId: string | null = null;
  let effectiveLead = request.lead;

  // Stage 1 — resolve/link the existing customer or create a new one.
  if (wasLinkedExisting) {
    if (!request.existingCustomerId) {
      throw new Error('Choose an existing customer before linking this lead.');
    }
    const { data, error } = await deps.supabase
      .from('customers')
      .select('id, name')
      .eq('id', request.existingCustomerId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('The selected customer no longer exists. Refresh and try again.');
    customerId = data.id;
    customerName = data.name || customerName;
    steps.push({
      stage: 'resolve_customer',
      status: 'completed',
      message: 'Linked the selected existing customer.',
    });
  } else {
    const { data: leadRow, error: leadReadError } = await deps.supabase
      .from('leads')
      .select('*')
      .eq('id', request.lead.id)
      .maybeSingle();
    if (leadReadError) throw leadReadError;
    if (!leadRow) throw new Error('The lead could not be found. Refresh and try again.');
    effectiveLead = { ...request.lead, ...leadRow } as LeadConversionSource;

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
  const { error: leadUpdateError } = await deps.supabase
    .from('leads')
    .update(leadPatch)
    .eq('id', request.lead.id);
  if (leadUpdateError) {
    throw new Error(`Could not save the lead-to-customer link: ${leadUpdateError.message}`);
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

    const { data: sweep1, error: sweep1Error } = await deps.supabase
      .from('tasks')
      .update({
        related_entity_type: 'customer',
        related_entity_id: customerId,
        updated_by: safeActor,
      })
      .eq('lead_id', request.lead.id)
      .is('related_entity_id', null)
      .select('id, type, status');
    if (sweep1Error) throw sweep1Error;

    const { data: sweep2, error: sweep2Error } = await deps.supabase
      .from('tasks')
      .update({
        related_entity_type: 'customer',
        related_entity_id: customerId,
        updated_by: safeActor,
      })
      .eq('related_entity_type', 'lead')
      .eq('related_entity_id', request.lead.id)
      .select('id, type, status');
    if (sweep2Error) throw sweep2Error;

    const seenIds = new Set<string>();
    const relinkedTasks = [...(sweep1 || []), ...(sweep2 || [])].filter((task) => {
      if (seenIds.has(task.id)) return false;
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
        const statusPatch: Record<string, unknown> = {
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

    const { data: openTasks, error: openTasksError } = await deps.supabase
      .from('tasks')
      .select('due_date')
      .eq('related_entity_type', 'customer')
      .eq('related_entity_id', customerId)
      .in('status', ['Pending', 'In Progress'])
      .not('due_date', 'is', null)
      .order('due_date', { ascending: true })
      .limit(1);
    if (openTasksError) throw openTasksError;

    taskSummary.nextFollowUpDate = openTasks?.[0]?.due_date ?? null;
    const { error: customerFollowUpError } = await deps.supabase
      .from('customers')
      .update({
        next_follow_up: taskSummary.nextFollowUpDate,
        updated_by: safeActor,
      })
      .eq('id', customerId);
    if (customerFollowUpError) throw customerFollowUpError;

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
        title: (followUp.title || `Collect feedback from ${customerName}`).trim(),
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

      // Include the newly-created follow-up when syncing the customer's next_follow_up.
      const { data: openTasks, error: openTasksError } = await deps.supabase
        .from('tasks')
        .select('due_date')
        .eq('related_entity_type', 'customer')
        .eq('related_entity_id', customerId)
        .in('status', ['Pending', 'In Progress'])
        .not('due_date', 'is', null)
        .order('due_date', { ascending: true })
        .limit(1);
      if (openTasksError) throw openTasksError;
      taskSummary.nextFollowUpDate = openTasks?.[0]?.due_date ?? null;
      const { error: customerFollowUpError } = await deps.supabase
        .from('customers')
        .update({
          next_follow_up: taskSummary.nextFollowUpDate,
          updated_by: safeActor,
        })
        .eq('id', customerId);
      if (customerFollowUpError) throw customerFollowUpError;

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

  // Stage 6 — create activity rows with the canonical staff name, then staff metrics.
  const activityPayloads: Array<Record<string, unknown>> = [];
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
      await deps.logActivity({ ...payload, user_name: safeActor });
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
