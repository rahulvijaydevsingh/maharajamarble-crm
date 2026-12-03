import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildLeadConversionPatch,
  buildUnifiedCustomerPayload,
  executeLeadConversion,
  type LeadConversionDeps,
  type LeadConversionRequest,
} from '@/lib/leadConversionPipeline';

interface MockQueryOptions {
  leadUpdateError?: boolean;
  leadRow?: Record<string, unknown> | null;
  existingCustomer?: { id: string; name: string } | null;
  sweep1?: Array<{ id: string; type: string; status: string }>;
  sweep2?: Array<{ id: string; type: string; status: string }>;
  openTasks?: Array<{ due_date: string }>;
}

interface QueryFilter {
  method: string;
  column?: string;
  value?: unknown;
  extra?: unknown;
}

interface RecordedQuery {
  table: string;
  operation: string;
  payload?: unknown;
  select?: string;
  filters: QueryFilter[];
}

function createSupabaseMock(options: MockQueryOptions = {}) {
  const events: string[] = [];
  const fromTables: string[] = [];
  const queries: RecordedQuery[] = [];
  const taskStatusUpdates: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const taskInsertPayloads: Record<string, unknown>[] = [];
  const customerUpdates: Record<string, unknown>[] = [];
  const leadUpdates: Record<string, unknown>[] = [];

  const resolveQuery = async (query: RecordedQuery): Promise<{ data: any; error: any }> => {
    queries.push(query);

    if (query.table === 'leads' && query.operation === 'select') {
      return { data: options.leadRow ?? {
        id: 'lead-1',
        name: 'Lead Name',
        phone: '9876543210',
        firm_name: 'Example Firm',
        material_interests: ['Quartz'],
        source: 'Field Visit',
        assigned_to: 'alice@example.com',
      }, error: null };
    }

    if (query.table === 'customers' && query.operation === 'select') {
      return { data: options.existingCustomer ?? { id: 'customer-existing', name: 'Existing Customer' }, error: null };
    }

    if (query.table === 'leads' && query.operation === 'update') {
      events.push('leads.update');
      leadUpdates.push((query.payload || {}) as Record<string, unknown>);
      return options.leadUpdateError
        ? { data: null, error: { message: 'lead update rejected' } }
        : { data: null, error: null };
    }

    if (query.table === 'tasks' && query.operation === 'update') {
      const idFilter = query.filters.find((filter) => filter.method === 'eq' && filter.column === 'id');
      if (idFilter?.value) {
        taskStatusUpdates.push({
          id: String(idFilter.value),
          payload: (query.payload || {}) as Record<string, unknown>,
        });
      }
      const leadIdFilter = query.filters.find((filter) => filter.method === 'eq' && filter.column === 'lead_id');
      const relatedTypeFilter = query.filters.find((filter) => filter.method === 'eq' && filter.column === 'related_entity_type');
      const isNullRelatedId = query.filters.some(
        (filter) => filter.method === 'is' && filter.column === 'related_entity_id' && filter.value === null,
      );
      if (leadIdFilter && isNullRelatedId) return { data: options.sweep1 ?? [], error: null };
      if (relatedTypeFilter?.value === 'lead') return { data: options.sweep2 ?? [], error: null };
      return { data: null, error: null };
    }

    if (query.table === 'tasks' && query.operation === 'select' && query.select === 'due_date') {
      return { data: options.openTasks ?? [], error: null };
    }

    if (query.table === 'tasks' && query.operation === 'insert') {
      taskInsertPayloads.push((query.payload || {}) as Record<string, unknown>);
      return { data: { id: 'follow-up-task-1' }, error: null };
    }

    if (query.table === 'customers' && query.operation === 'update') {
      customerUpdates.push((query.payload || {}) as Record<string, unknown>);
      return { data: null, error: null };
    }

    return { data: null, error: null };
  };

  const supabase = {
    from(table: string) {
      fromTables.push(table);
      const state: RecordedQuery = {
        table,
        operation: '',
        filters: [],
      };
      const builder: any = {
        select(columns: string) {
          state.select = columns;
          if (!state.operation) state.operation = 'select';
          return builder;
        },
        update(payload: unknown) {
          state.operation = 'update';
          state.payload = payload;
          return builder;
        },
        insert(payload: unknown) {
          state.operation = 'insert';
          state.payload = payload;
          return builder;
        },
        eq(column: string, value: unknown) {
          state.filters.push({ method: 'eq', column, value });
          return builder;
        },
        is(column: string, value: unknown) {
          state.filters.push({ method: 'is', column, value });
          return builder;
        },
        not(column: string, operator: string, value: unknown) {
          state.filters.push({ method: 'not', column, value, extra: operator });
          return builder;
        },
        in(column: string, values: unknown[]) {
          state.filters.push({ method: 'in', column, value: values });
          return builder;
        },
        ilike(column: string, value: string) {
          state.filters.push({ method: 'ilike', column, value });
          return builder;
        },
        order(column: string, options?: unknown) {
          state.filters.push({ method: 'order', column, value: options });
          return builder;
        },
        limit(value: number) {
          state.filters.push({ method: 'limit', value });
          return builder;
        },
        maybeSingle() {
          return resolveQuery(state);
        },
        single() {
          return resolveQuery(state);
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return resolveQuery(state).then(resolve, reject);
        },
      };
      return builder;
    },
  };

  return {
    supabase: supabase as unknown as SupabaseClient,
    events,
    fromTables,
    queries,
    taskStatusUpdates,
    taskInsertPayloads,
    customerUpdates,
    leadUpdates,
  };
}

const staff = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '11111111-1111-4111-8111-111111111111',
    full_name: 'Alice Smith',
    name: 'Alice Smith',
    email: 'alice@example.com',
  },
];

function makeRequest(overrides: Partial<LeadConversionRequest> = {}): LeadConversionRequest {
  return {
    lead: {
      id: 'lead-1',
      name: 'Lead Name',
      phone: '9876543210',
      assigned_to: 'alice@example.com',
    },
    conversionOption: 'convert_and_remove',
    duplicateResolution: 'create_new',
    copyLeadFiles: true,
    actorName: 'alice@example.com',
    staffMembers: staff,
    sourceOptions: [{ value: 'field_visit', label: 'Field Visit' }],
    now: new Date('2026-12-03T12:00:00.000Z'),
    ...overrides,
  };
}

function makeDeps(options: MockQueryOptions = {}) {
  const database = createSupabaseMock(options);
  const deps: LeadConversionDeps = {
    supabase: database.supabase,
    createCustomer: vi.fn(async (payload) => {
      database.events.push('createCustomer');
      return { id: 'customer-1', name: String(payload.name || 'New Customer') };
    }),
    importLeadFiles: vi.fn(async () => {
      database.events.push('importLeadFiles');
      return { imported: 2, alreadyImported: 0, skipped: [], failed: false };
    }),
    logActivity: vi.fn(async () => undefined),
    logStaffConversion: vi.fn(async () => undefined),
  };
  return { deps, database };
}

describe('unified Lead → Customer conversion pipeline', () => {
  it('persists the customer and lead link before importing encrypted files', async () => {
    const { deps, database } = makeDeps();
    await executeLeadConversion(makeRequest(), deps);

    const createIndex = database.events.indexOf('createCustomer');
    const updateIndex = database.events.indexOf('leads.update');
    const importIndex = database.events.indexOf('importLeadFiles');
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(updateIndex).toBeGreaterThan(createIndex);
    expect(importIndex).toBeGreaterThan(updateIndex);
    expect(database.leadUpdates[0]).toMatchObject({
      converted_to_customer_id: 'customer-1',
      is_converted: true,
      status: 'won',
    });
  });

  it('never imports files when persisting converted_to_customer_id fails', async () => {
    const { deps } = makeDeps({ leadUpdateError: true });
    await expect(executeLeadConversion(makeRequest(), deps)).rejects.toThrow(
      'Could not save the lead-to-customer link',
    );
    expect(deps.importLeadFiles).not.toHaveBeenCalled();
  });

  it('links an existing customer without creating one and imports files after the link', async () => {
    const { deps, database } = makeDeps({
      existingCustomer: { id: 'customer-existing', name: 'Existing Customer' },
    });
    const result = await executeLeadConversion(
      makeRequest({
        duplicateResolution: 'link_existing',
        existingCustomerId: 'customer-existing',
        existingCustomerName: 'Existing Customer',
      }),
      deps,
    );

    expect(deps.createCustomer).not.toHaveBeenCalled();
    expect(database.leadUpdates[0].converted_to_customer_id).toBe('customer-existing');
    expect(deps.importLeadFiles).toHaveBeenCalledWith('lead-1', 'customer-existing');
    expect(result.wasLinkedExisting).toBe(true);
    expect(database.events.indexOf('importLeadFiles')).toBeGreaterThan(
      database.events.indexOf('leads.update'),
    );
  });

  it.each([
    { mode: 'create_new' as const, existingCustomerId: undefined },
    { mode: 'link_existing' as const, existingCustomerId: 'customer-existing' },
  ])('does not call importLeadFiles when copying is opted out for $mode', async ({ mode, existingCustomerId }) => {
    const { deps } = makeDeps();
    await executeLeadConversion(
      makeRequest({
        duplicateResolution: mode,
        existingCustomerId,
        copyLeadFiles: false,
      }),
      deps,
    );
    expect(deps.importLeadFiles).not.toHaveBeenCalled();
  });

  it('keeps conversion successful and reports partial secure-file import failures', async () => {
    const { deps } = makeDeps();
    vi.mocked(deps.importLeadFiles).mockResolvedValue({
      imported: 1,
      alreadyImported: 0,
      skipped: [{ fileName: 'oversized.pdf', reason: 'too large' }],
      failed: true,
    });

    const result = await executeLeadConversion(makeRequest(), deps);

    expect(result.customerId).toBe('customer-1');
    expect(result.warnings.some((warning) => warning.includes('secure customer storage'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('skipped'))).toBe(true);
  });

  it('keeps conversion successful and reports thrown attachment import errors', async () => {
    const { deps } = makeDeps();
    vi.mocked(deps.importLeadFiles).mockRejectedValue(new Error('edge function unavailable'));

    const result = await executeLeadConversion(makeRequest(), deps);

    expect(result.customerId).toBe('customer-1');
    expect(result.warnings.some((warning) => warning.includes('edge function unavailable'))).toBe(true);
  });

  it('writes exact remove-versus-keep lead patches', () => {
    expect(
      buildLeadConversionPatch({
        option: 'convert_and_remove',
        customerId: 'customer-1',
        actorName: 'Alice Smith',
        nowIso: '2026-12-03T12:00:00.000Z',
      }),
    ).toEqual({
      is_converted: true,
      converted_at: '2026-12-03T12:00:00.000Z',
      converted_to_customer_id: 'customer-1',
      status: 'won',
      updated_by: 'Alice Smith',
    });

    expect(
      buildLeadConversionPatch({
        option: 'convert_and_keep',
        customerId: 'customer-1',
        actorName: 'Alice Smith',
        nowIso: '2026-12-03T12:00:00.000Z',
      }),
    ).toEqual({
      converted_to_customer_id: 'customer-1',
      updated_by: 'Alice Smith',
    });
  });

  it('builds the best-of-both customer payload with canonical staff and verified field names', () => {
    const payload = buildUnifiedCustomerPayload({
      lead: {
        id: 'lead-1',
        name: 'A Customer',
        phone: '+91 98765 43210',
        firm_name: 'Maharaja Projects',
        material_interests: ['Quartz', 'Granite'],
        source: 'Field Visit',
        assigned_to: 'alice@example.com',
        referred_by: { id: 'professional-1', name: 'Architect Name' },
      },
      overrides: { address: null },
      actorName: 'alice@example.com',
      staffMembers: staff,
      sourceOptions: [{ value: 'field_visit', label: 'Field Visit' }],
    });

    expect(payload).toMatchObject({
      name: 'A Customer',
      phone: '9876543210',
      company_name: 'Maharaja Projects',
      materials_purchased: ['Quartz', 'Granite'],
      source: 'field_visit',
      referred_by: 'Architect Name',
      referred_by_professional_id: 'professional-1',
      address: null,
      assigned_to: 'Alice Smith',
      created_by: 'Alice Smith',
      updated_by: 'Alice Smith',
    });
  });

  it('relinks both historical task sweeps and routes only open sales tasks', async () => {
    const { deps, database } = makeDeps({
      sweep1: [
        { id: 'done-task', type: 'Follow-up Call', status: 'Completed' },
        { id: 'cancelled-task', type: 'Site Visit', status: 'Cancelled' },
        { id: 'overdue-task', type: 'Site Visit', status: 'Overdue' },
        { id: 'feedback-task', type: 'Feedback Collection', status: 'Pending' },
        { id: 'unknown-task', type: 'Custom Type', status: 'Pending' },
      ],
      sweep2: [
        { id: 'overdue-task', type: 'Site Visit', status: 'Overdue' },
        { id: 'pending-sales-task', type: 'Follow-up Call', status: 'Pending' },
      ],
      openTasks: [{ due_date: '2026-12-10' }],
    });

    const result = await executeLeadConversion(makeRequest({ copyLeadFiles: false }), deps);

    expect(result.taskSummary).toEqual({
      relinkedCount: 6,
      autoCompletedCount: 1,
      autoCancelledCount: 1,
      preservedFeedbackCount: 1,
      nextFollowUpDate: '2026-12-10',
    });
    expect(database.taskStatusUpdates).toEqual(
      expect.arrayContaining([
        { id: 'overdue-task', payload: expect.objectContaining({ status: 'Cancelled', updated_by: 'Alice Smith' }) },
        { id: 'pending-sales-task', payload: expect.objectContaining({ status: 'Completed', completed_at: '2026-12-03T12:00:00.000Z' }) },
      ]),
    );
    expect(database.taskStatusUpdates.map((update) => update.id)).not.toContain('feedback-task');
    expect(database.taskStatusUpdates.map((update) => update.id)).not.toContain('unknown-task');
    expect(database.taskStatusUpdates.map((update) => update.id)).not.toContain('done-task');
    expect(database.queries.filter((query) => query.table === 'tasks' && query.operation === 'update')).toHaveLength(4);
    expect(database.customerUpdates.some((update) => update.next_follow_up === '2026-12-10')).toBe(true);
  });

  it('creates optional follow-up tasks only in tasks with singular relationship and canonical attribution', async () => {
    const { deps, database } = makeDeps();
    const result = await executeLeadConversion(
      makeRequest({
        copyLeadFiles: false,
        followUp: {
          enabled: true,
          title: 'Call customer',
          type: 'Follow-up Call',
          priority: 'High',
          dueDate: '2026-12-12',
          dueTime: '11:30',
          assignedTo: 'alice@example.com',
          description: 'Discuss kitchen measurements.',
          reminderEnabled: true,
        },
      }),
      deps,
    );

    expect(result.followUpTaskId).toBe('follow-up-task-1');
    expect(database.taskInsertPayloads[0]).toMatchObject({
      title: 'Call customer',
      type: 'Follow-up Call',
      priority: 'High',
      status: 'Pending',
      due_date: '2026-12-12',
      due_time: '11:30',
      reminder: true,
      assigned_to: 'Alice Smith',
      created_by: 'Alice Smith',
      updated_by: 'Alice Smith',
      related_entity_type: 'customer',
      related_entity_id: 'customer-1',
    });
    expect(database.fromTables).not.toContain('reminders');
  });

  it('runs extensions with the resolved customer and isolates extension failures', async () => {
    const { deps } = makeDeps();
    const successful = vi.fn(async () => undefined);
    const failing = vi.fn(async () => {
      throw new Error('extension unavailable');
    });
    deps.extensions = [
      { name: 'welcome-workflow', run: successful },
      { name: 'erp-webhook', run: failing },
    ];

    const result = await executeLeadConversion(makeRequest({ copyLeadFiles: false }), deps);

    expect(successful).toHaveBeenCalledWith(expect.objectContaining({
      customerId: 'customer-1',
      customerName: 'Lead Name',
      wasLinkedExisting: false,
    }));
    expect(result.extensionErrors).toEqual([
      { name: 'erp-webhook', message: 'extension unavailable' },
    ]);
    expect(result.customerId).toBe('customer-1');
  });
});
