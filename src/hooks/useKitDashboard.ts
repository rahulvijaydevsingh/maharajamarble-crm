import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type {
  KitTouch,
  KitTouchStatus,
  KitTouchMethod,
  KitSubscription,
  KitSubscriptionStatus,
  KitEntityType,
  KitPreset,
  KitTouchSequenceItem,
  KitCycleBehavior,
} from '@/constants/kitConstants';
import { fetchAllPages } from '@/lib/supabasePagination';
import {
  getIstDateString,
  parseCalendarDateLocal,
} from '@/lib/dateRange';
import {
  matchesStaffAssignment,
  StaffIdentityRecord,
} from '@/lib/staffIdentity';

interface KitTouchWithEntity extends KitTouch {
  subscription: KitSubscription & {
    entity_name?: string;
  };
}

interface KitDashboardData {
  dueNow: KitTouchWithEntity[];
  overdue: KitTouchWithEntity[];
  upcoming: KitTouchWithEntity[];
  todayCount: number;
  overdueCount: number;
  upcomingCount: number;
}

const ENTITY_TABLES: Array<{
  type: 'lead' | 'customer' | 'professional';
  table: 'leads' | 'customers' | 'professionals';
}> = [
  { type: 'lead', table: 'leads' },
  { type: 'customer', table: 'customers' },
  { type: 'professional', table: 'professionals' },
];

/**
 * Effective due date (YYYY-MM-DD calendar day) of a touch. Snoozed touches are
 * due when their snooze ends, not on the original schedule: use
 * `snoozed_until` ONLY while the touch is actually snoozed, falling back to
 * `scheduled_date`. A stale `snoozed_until` on a pending touch must never
 * override the real schedule. Date-only strings are already calendar days;
 * full timestamps are converted to their IST (Asia/Kolkata) calendar date via
 * getIstDateString().
 */
function getTouchEffectiveDueDate(touch: KitTouch): string | null {
  const raw =
    (touch.status === 'snoozed' ? (touch.snoozed_until ?? '').trim() : '') ||
    (touch.scheduled_date ?? '').trim();
  if (!raw) return null;

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnlyMatch) return raw;

  const parsed = parseCalendarDateLocal(raw);
  if (!parsed) return null;
  return getIstDateString(parsed);
}

export function useKitDashboard(assignedTo?: string) {
  const dashboardQuery = useQuery({
    queryKey: ['kit-dashboard', assignedTo ?? null],
    queryFn: async (): Promise<KitDashboardData> => {
      const today = getIstDateString();

      // CF-02 / NEW-17: never `.limit(50)` before checking subscription status.
      // The inner join keeps only touches whose kit_subscription is active, and
      // fetchAllPages removes the PostgREST 1,000-row ceiling so no touch is
      // silently truncated. Ordering is deterministic: scheduled_date ASC, id ASC.
      const { data: touches, error } = await fetchAllPages<KitTouch>(
        async (from, to) => {
          const result = await supabase
            .from('kit_touches')
            .select(
              `
              *,
              subscription:kit_subscriptions!inner(
                *,
                preset:kit_presets(*)
              )
            `,
            )
            .in('status', ['pending', 'snoozed'])
            // Filter by the embed alias, not the raw table name: the select
            // renames `kit_subscriptions!inner(...)` to `subscription`, so
            // PostgREST rejects `kit_subscriptions.status` (PGRST108).
            .eq('subscription.status', 'active')
            .order('scheduled_date', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to);
          return {
            data: (result.data ?? []) as unknown as KitTouch[],
            error: result.error,
          };
        },
      );

      if (error) throw error;

      // Resolve assignee aliasing only when a filter is requested, so the
      // common unfiltered path stays a single round trip.
      let staffMembers: StaffIdentityRecord[] = [];
      const hasAssigneeFilter = !!(assignedTo && assignedTo.trim());
      if (hasAssigneeFilter) {
        const { data: staffRows, error: staffError } = await supabase
          .from('profiles')
          .select('id, full_name, email')
          .eq('is_active', true);
        if (staffError) throw staffError;
        staffMembers = (staffRows ?? []).map((p) => ({
          id: p.id,
          full_name: p.full_name,
          email: p.email,
        }));
      }

      // Batch-resolve entity names (one query per entity type) so fetching the
      // full touch list does not fan out into one query per touch. Missing
      // entities (deleted) keep the original behavior: the touch is skipped.
      const entityIdsByType: Record<'lead' | 'customer' | 'professional', Set<string>> = {
        lead: new Set(),
        customer: new Set(),
        professional: new Set(),
      };
      for (const touch of touches) {
        const sub = touch.subscription as unknown as KitSubscription | null;
        if (!sub || sub.status !== 'active') continue;
        const type =
          sub.entity_type === 'lead'
            ? 'lead'
            : sub.entity_type === 'customer'
              ? 'customer'
              : 'professional';
        entityIdsByType[type].add(sub.entity_id);
      }

      const entityNameLookup = new Map<string, string | null>();
      await Promise.all(
        ENTITY_TABLES.map(async ({ type, table }) => {
          const ids = Array.from(entityIdsByType[type]);
          if (ids.length === 0) return;
          const { data: entities, error: entityError } = await supabase
            .from(table)
            .select('id, name')
            .in('id', ids);
          if (entityError) throw entityError;
          for (const entity of entities || []) {
            entityNameLookup.set(`${type}:${entity.id}`, entity.name);
          }
        }),
      );

      const processedTouches: KitTouchWithEntity[] = [];

      for (const touch of touches) {
        const sub = touch.subscription as unknown as (KitSubscription & { preset: KitPreset | null }) | null;
        if (!sub || sub.status !== 'active') continue;

        // NEW-17: restore the optional assignee filter with full alias
        // resolution (full_name / email / UUID equivalence). All active
        // touches stay visible when no assignee is provided.
        if (hasAssigneeFilter) {
          const passes = matchesStaffAssignment(
            touch.assigned_to,
            [assignedTo as string],
            staffMembers,
          );
          if (!passes) continue;
        }

        const entityType =
          sub.entity_type === 'lead'
            ? 'lead'
            : sub.entity_type === 'customer'
              ? 'customer'
              : 'professional';
        const lookupKey = `${entityType}:${sub.entity_id}`;
        if (!entityNameLookup.has(lookupKey)) continue; // entity deleted — skip this touch
        const entityName = entityNameLookup.get(lookupKey);

        processedTouches.push({
          ...touch,
          method: touch.method as KitTouchMethod,
          status: touch.status as KitTouchStatus,
          subscription: {
            ...sub,
            status: sub.status as KitSubscriptionStatus,
            entity_type: sub.entity_type as KitEntityType,
            entity_name: entityName ?? 'Unknown',
            preset: sub.preset ? {
              ...sub.preset,
              touch_sequence: (sub.preset.touch_sequence as unknown as KitTouchSequenceItem[]) || [],
              default_cycle_behavior: sub.preset.default_cycle_behavior as KitCycleBehavior,
            } : undefined,
          },
        });
      }

      // NEW-17: partition by effective due date in IST calendar days, and
      // include BOTH pending and snoozed touches — a snoozed touch re-enters
      // overdue/today when its snooze ends instead of disappearing entirely.
      const overdue = processedTouches.filter(t => {
        const due = getTouchEffectiveDueDate(t);
        return due !== null && due < today;
      });

      const dueNow = processedTouches.filter(t => {
        const due = getTouchEffectiveDueDate(t);
        return due !== null && due === today;
      });

      const upcoming = processedTouches.filter(t => {
        const due = getTouchEffectiveDueDate(t);
        return due !== null && due > today;
      });

      return {
        dueNow,
        overdue,
        // CF-02: return the FULL upcoming list — the widget decides how many
        // rows to display, so the count can never contradict the payload.
        upcoming,
        todayCount: dueNow.length,
        overdueCount: overdue.length,
        upcomingCount: upcoming.length,
      };
    },
    refetchInterval: 60000, // Refresh every minute
  });

  return {
    data: dashboardQuery.data,
    loading: dashboardQuery.isLoading,
    error: dashboardQuery.error,
    refetch: dashboardQuery.refetch,
  };
}
