import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { startOfMonth, endOfMonth, subMonths, format, isAfter, parseISO, isToday, isBefore } from "date-fns";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isCountableActiveTask } from "@/lib/taskPartition";
import { fetchAllPages } from "@/lib/supabasePagination";
import { getIstDateString } from "@/lib/dateRange";

export interface DashboardStats {
  totalLeads: number;
  leadsThisMonth: number;
  leadsTrend: number;
  conversionRate: number;
  conversionTrend: number;
  pendingTasks: number;
  overdueTasks: number;
  activeCustomers: number;
  customersTrend: number;
  upcomingReminders: number;
  leadSources: { name: string; value: number }[];
}

interface DashboardLeadRow {
  id: string;
  created_at: string;
  source: string | null;
  is_converted: boolean | null;
}

interface DashboardTaskRow {
  id: string;
  status: string | null;
  due_date: string | null;
  due_time: string | null;
  completed_at: string | null;
  is_deleted: boolean | null;
  type: string | null;
  lead_id: string | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  suspended_at: string | null;
  lead: { status: string | null; deleted_at: string | null } | null;
}

interface DashboardCustomerRow {
  id: string;
  status: string | null;
  created_at: string;
}

interface DashboardReminderRow {
  id: string;
  is_dismissed: boolean;
  reminder_datetime: string;
}

export function useDashboardStats() {
  const [stats, setStats] = useState<DashboardStats>({
    totalLeads: 0,
    leadsThisMonth: 0,
    leadsTrend: 0,
    conversionRate: 0,
    conversionTrend: 0,
    pendingTasks: 0,
    overdueTasks: 0,
    activeCustomers: 0,
    customersTrend: 0,
    upcomingReminders: 0,
    leadSources: [],
  });
  const [loading, setLoading] = useState(true);

  const fetchStats = async () => {
    try {
      setLoading(true);
      const now = new Date();
      const startThisMonth = startOfMonth(now);
      const endThisMonth = endOfMonth(now);
      const startLastMonth = startOfMonth(subMonths(now, 1));
      const endLastMonth = endOfMonth(subMonths(now, 1));

      // Fetch data in parallel. Every list is paginated: a single PostgREST
      // page stops at 1,000 rows, which silently truncated the KPI counts.
      const [
        { data: leads, error: leadsError },
        { data: tasks, error: tasksError },
        { data: customers, error: customersError },
        { data: reminders, error: remindersError },
      ] = await Promise.all([
        fetchAllPages<DashboardLeadRow>(
          async (from, to) => {
            const result = await supabase
              .from("leads")
              .select("id, created_at, source, is_converted")
              .order("id", { ascending: true })
              .range(from, to);
            return { data: result.data, error: result.error };
          },
          { pageSize: 1000 },
        ),
        fetchAllPages<DashboardTaskRow>(
          async (from, to) => {
            const result = await supabase
              .from("tasks")
              .select("id, status, due_date, due_time, completed_at, is_deleted, type, lead_id, related_entity_type, related_entity_id, suspended_at, lead:leads(status, deleted_at)")
              .order("id", { ascending: true })
              .range(from, to);
            return { data: result.data, error: result.error };
          },
          { pageSize: 1000 },
        ),
        fetchAllPages<DashboardCustomerRow>(
          async (from, to) => {
            const result = await supabase
              .from("customers")
              .select("id, status, created_at")
              .order("id", { ascending: true })
              .range(from, to);
            return { data: result.data, error: result.error };
          },
          { pageSize: 1000 },
        ),
        fetchAllPages<DashboardReminderRow>(
          async (from, to) => {
            const result = await supabase
              .from("reminders")
              .select("id, is_dismissed, reminder_datetime")
              .eq("is_dismissed", false)
              .order("id", { ascending: true })
              .range(from, to);
            return { data: result.data, error: result.error };
          },
          { pageSize: 1000 },
        ),
      ]);
      
      if (leadsError) throw leadsError;
      if (tasksError) throw tasksError;
      if (customersError) throw customersError;
      if (remindersError) throw remindersError;

      const totalLeads = leads?.length || 0;
      const leadsThisMonth = leads?.filter(l => {
        const createdAt = parseISO(l.created_at);
        return isAfter(createdAt, startThisMonth) && isBefore(createdAt, endThisMonth);
      }).length || 0;

      const leadsLastMonth = leads?.filter(l => {
        const createdAt = parseISO(l.created_at);
        return isAfter(createdAt, startLastMonth) && isBefore(createdAt, endLastMonth);
      }).length || 0;

      const leadsTrend = leadsLastMonth > 0 
        ? Math.round(((leadsThisMonth - leadsLastMonth) / leadsLastMonth) * 100) 
        : leadsThisMonth > 0 ? 100 : 0;

      // Conversion rate
      const convertedLeads = leads?.filter(l => l.is_converted).length || 0;
      const conversionRate = totalLeads > 0 ? Math.round((convertedLeads / totalLeads) * 100) : 0;

      // Lead sources distribution
      const sourceCount: { [key: string]: number } = {};
      leads?.forEach(l => {
        const source = l.source || "other";
        sourceCount[source] = (sourceCount[source] || 0) + 1;
      });
      const leadSources = Object.entries(sourceCount)
        .map(([name, count]) => ({
          name: name.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase()),
          value: totalLeads > 0 ? Math.round((count / totalLeads) * 100) : 0
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 5);

      const today = getIstDateString(now);

      // The KPI counts are derived from the shared active-task predicate so
      // they can never disagree with the Sidebar badge. The previous
      // `formatDateOnlyLocal(dueDate) >= today` check compared a *local*
      // calendar date against an IST date, which mis-classified tasks whose
      // deadline had already passed today.
      let pendingTasks = 0;
      let overdueTasks = 0;
      for (const task of tasks) {
        if (!isCountableActiveTask(task, now)) continue;
        const computed = calculateTaskStatus(task, now);
        if (computed === "Overdue") {
          overdueTasks += 1;
        } else if (computed === "Pending" || computed === "In Progress") {
          pendingTasks += 1;
        }
      }

      const activeCustomers = customers?.filter(c => c.status === "active").length || 0;
      
      const customersThisMonth = customers?.filter(c => {
        const createdAt = parseISO(c.created_at);
        return isAfter(createdAt, startThisMonth) && isBefore(createdAt, endThisMonth);
      }).length || 0;

      const customersLastMonth = customers?.filter(c => {
        const createdAt = parseISO(c.created_at);
        return isAfter(createdAt, startLastMonth) && isBefore(createdAt, endLastMonth);
      }).length || 0;

      const customersTrend = customersLastMonth > 0 
        ? Math.round(((customersThisMonth - customersLastMonth) / customersLastMonth) * 100)
        : customersThisMonth > 0 ? 100 : 0;

      const upcomingReminders = reminders?.filter(r => 
        isAfter(parseISO(r.reminder_datetime), now) || 
        format(parseISO(r.reminder_datetime), "yyyy-MM-dd") === today
      ).length || 0;

      setStats({
        totalLeads,
        leadsThisMonth,
        leadsTrend,
        conversionRate,
        conversionTrend: 0, // Would need historical data
        pendingTasks: pendingTasks + overdueTasks,
        overdueTasks,
        activeCustomers,
        customersTrend,
        upcomingReminders,
        leadSources,
      });
    } catch (error) {
      console.error("Error fetching dashboard stats:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  return { stats, loading, refetch: fetchStats };
}
