import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { startOfMonth, endOfMonth, subMonths, format, isAfter, parseISO, isToday, isBefore } from "date-fns";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { formatDateOnlyLocal, getIstDateString, parseCalendarDateLocal } from "@/lib/dateRange";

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

      // Fetch data in parallel
      const [
        { data: leads, error: leadsError },
        { data: tasks, error: tasksError },
        { data: customers, error: customersError },
        { data: reminders, error: remindersError },
      ] = await Promise.all([
        supabase
          .from("leads")
          .select("id, created_at, source, is_converted"),
        supabase
          .from("tasks")
          .select("id, status, due_date, due_time, completed_at, is_deleted"),
        supabase
          .from("customers")
          .select("id, status, created_at"),
        supabase
          .from("reminders")
          .select("id, is_dismissed, reminder_datetime")
          .eq("is_dismissed", false),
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
      const activeTasks = (tasks || []).filter((task) =>
        task.is_deleted !== true && !isTerminalTaskStatus(task.status)
      );
      const pendingTasks = activeTasks.filter((task) => {
        const dueDate = parseCalendarDateLocal(task.due_date);
        if (!dueDate || calculateTaskStatus(task) === "Overdue") return false;
        return formatDateOnlyLocal(dueDate) >= today;
      }).length;

      const overdueTasks = activeTasks.filter((task) =>
        calculateTaskStatus(task) === "Overdue"
      ).length;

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
