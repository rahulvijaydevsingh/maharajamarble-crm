import { useState, useEffect, useMemo, useCallback, createContext, useContext } from "react";
import { supabase } from "@/integrations/supabase/client";
import { startOfMonth, endOfMonth, startOfWeek, endOfWeek, addDays, parseISO, isSameDay, format } from "date-fns";
import { useAuth } from "@/contexts/AuthContext";
import React from "react";
import { toIstDayBoundaryIso } from "@/lib/dateRange";
import { matchesStaffAssignment, type StaffIdentityRecord } from "@/lib/staffIdentity";

export type CalendarEventType = 
  | "task" 
  | "reminder" 
  | "site-visit" 
  | "call" 
  | "meeting" 
  | "delivery" 
  | "follow-up"
  | "quotation"
  | "kit-touch";

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string | null;
  start: Date;
  end?: Date;
  allDay?: boolean;
  type: CalendarEventType;
  priority?: string;
  status?: string;
  assignedTo?: string;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  relatedEntityName?: string | null;
  source: "task" | "reminder" | "quotation" | "kit_touch";
  sourceId: string;
  color: string;
  icon: string;
  // KIT-specific fields
  entityPhone?: string | null;
  entityLocation?: string | null;
  touchMethod?: string;
  subscriptionId?: string;
  linkedTaskId?: string | null;
}

export interface CalendarFilters {
  eventTypes: CalendarEventType[];
  assignedTo: string[];
  status: string[];
  priority: string[];
  search: string;
}

const EVENT_TYPE_CONFIG: Record<CalendarEventType, { color: string; icon: string; label: string }> = {
  task: { color: "bg-blue-500", icon: "✓", label: "Task" },
  reminder: { color: "bg-pink-500", icon: "🔔", label: "Reminder" },
  "site-visit": { color: "bg-purple-500", icon: "🏗️", label: "Site Visit" },
  call: { color: "bg-teal-500", icon: "📞", label: "Call" },
  meeting: { color: "bg-yellow-500", icon: "👥", label: "Meeting" },
  delivery: { color: "bg-green-500", icon: "🏢", label: "Delivery" },
  "follow-up": { color: "bg-orange-500", icon: "📋", label: "Follow-up" },
  quotation: { color: "bg-amber-500", icon: "📄", label: "Quotation" },
  "kit-touch": { color: "bg-violet-500", icon: "💜", label: "KIT Touch" },
};

export const getEventTypeConfig = (type: CalendarEventType) => {
  return EVENT_TYPE_CONFIG[type] || EVENT_TYPE_CONFIG.task;
};

export const getAllEventTypes = () => Object.entries(EVENT_TYPE_CONFIG).map(([key, value]) => ({
  value: key as CalendarEventType,
  ...value,
}));

function mapTaskTypeToEventType(taskType: string): CalendarEventType {
  const typeMap: Record<string, CalendarEventType> = {
    "site_visit": "site-visit",
    "Site Visit": "site-visit",
    "call": "call",
    "Call": "call",
    "meeting": "meeting",
    "Meeting": "meeting",
    "delivery": "delivery",
    "Delivery": "delivery",
    "follow_up": "follow-up",
    "Follow Up": "follow-up",
    "Follow-Up": "follow-up",
  };
  return typeMap[taskType] || "task";
}

interface CalendarContextType {
  events: CalendarEvent[];
  eventsByDate: Record<string, CalendarEvent[]>;
  getEventsForDate: (date: Date) => CalendarEvent[];
  loading: boolean;
  filters: CalendarFilters;
  setFilters: React.Dispatch<React.SetStateAction<CalendarFilters>>;
  refetch: () => Promise<void>;
  dateRange: { start: Date; end: Date };
  currentDate: Date;
  setCurrentDate: React.Dispatch<React.SetStateAction<Date>>;
  view: "month" | "week" | "day" | "agenda";
  setView: React.Dispatch<React.SetStateAction<"month" | "week" | "day" | "agenda">>;
}

const CalendarContext = createContext<CalendarContextType | undefined>(undefined);

function useCalendarEventsStore(viewDate: Date, view: "month" | "week" | "day" | "agenda") {
  const { user, loading: authLoading } = useAuth();
  const [tasks, setTasks] = useState<any[]>([]);
  const [reminders, setReminders] = useState<any[]>([]);
  const [quotations, setQuotations] = useState<any[]>([]);
  const [kitTouches, setKitTouches] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState<CalendarFilters>({
    eventTypes: [],
    assignedTo: [],
    status: [],
    priority: [],
    search: "",
  });

  // Calculate date range based on view
  const dateRange = useMemo(() => {
    const now = viewDate || new Date();
    switch (view) {
      case "day":
        return { start: now, end: now };
      case "week":
        return { start: startOfWeek(now), end: endOfWeek(now) };
      case "agenda":
        return { start: now, end: addDays(now, 30) };
      case "month":
      default:
        const monthStart = startOfMonth(now);
        const monthEnd = endOfMonth(now);
        return { 
          start: startOfWeek(monthStart), 
          end: endOfWeek(monthEnd) 
        };
    }
  }, [viewDate, view]);

  const fetchData = async () => {
    if (authLoading || !user) return;
    try {
      setLoading(true);
      const startStr = format(dateRange.start, "yyyy-MM-dd");
      const endStr = format(dateRange.end, "yyyy-MM-dd");

      // Fetch tasks
      const { data: tasksData, error: tasksError } = await supabase
        .from("tasks")
        .select(`
          id, title, description, due_date, due_time, type, priority, status,
          assigned_to, related_entity_type, related_entity_id, completed_at
        `)
        .eq("is_deleted", false)
        .gte("due_date", startStr)
        .lte("due_date", endStr)
        .order("due_date", { ascending: true });

      if (tasksError) throw tasksError;
      setTasks(tasksData || []);

      // Fetch reminders
      const { data: remindersData, error: remindersError } = await supabase
        .from("reminders")
        .select(`
          id, title, description, reminder_datetime, entity_type, entity_id,
          assigned_to, is_dismissed, is_snoozed, snooze_until
        `)
        .gte("reminder_datetime", toIstDayBoundaryIso(startStr, "start"))
        .lte("reminder_datetime", toIstDayBoundaryIso(endStr, "end"))
        .eq("is_dismissed", false)
        .order("reminder_datetime", { ascending: true });

      if (remindersError) throw remindersError;
      setReminders(remindersData || []);

      // Fetch quotations (valid_until dates)
      const { data: quotationsData, error: quotationsError } = await supabase
        .from("quotations")
        .select(`
          id, quotation_number, client_name, valid_until, status, assigned_to
        `)
        .not("valid_until", "is", null)
        .gte("valid_until", startStr)
        .lte("valid_until", endStr)
        .in("status", ["Draft", "Sent", "Pending"])
        .order("valid_until", { ascending: true });

      if (quotationsError) throw quotationsError;
      setQuotations(quotationsData || []);

      // Fetch KIT touches
      const { data: kitTouchesData, error: kitTouchesError } = await supabase
        .from("kit_touches")
        .select(`
          id, method, scheduled_date, scheduled_time, assigned_to, status, linked_task_id,
          subscription:kit_subscriptions!inner(
            id, status, entity_type, entity_id, preset:kit_presets(name)
          )
        `)
        .eq("subscription.status", "active")
        .gte("scheduled_date", startStr)
        .lte("scheduled_date", endStr)
        .in("status", ["pending", "snoozed"])
        .order("scheduled_date", { ascending: true });

      if (kitTouchesError) throw kitTouchesError;

      // Fetch entity names and contact info for KIT touches
      const touches = kitTouchesData || [];
      const entityLookup: Record<string, { name: string; phone?: string; location?: string }> = {};
      
      if (touches.length > 0) {
        // Collect unique entity IDs by type
        const leadIds: string[] = [];
        const customerIds: string[] = [];
        const professionalIds: string[] = [];
        
        touches.forEach((touch: any) => {
          const sub = touch.subscription;
          if (!sub?.entity_id || !sub?.entity_type) return;
          if (entityLookup[sub.entity_id]) return;
          
          if (sub.entity_type === "lead") leadIds.push(sub.entity_id);
          else if (sub.entity_type === "customer") customerIds.push(sub.entity_id);
          else if (sub.entity_type === "professional") professionalIds.push(sub.entity_id);
        });
        
        // Fetch entity details in parallel
        const [leadsResult, customersResult, professionalsResult] = await Promise.all([
          leadIds.length > 0 
            ? supabase.from("leads").select("id, name, phone, site_plus_code").in("id", leadIds)
            : { data: [] },
          customerIds.length > 0
            ? supabase.from("customers").select("id, name, phone, site_plus_code").in("id", customerIds)
            : { data: [] },
          professionalIds.length > 0
            ? supabase.from("professionals").select("id, name, phone, site_plus_code").in("id", professionalIds)
            : { data: [] },
        ]);
        
        // Build lookup
        [...(leadsResult.data || []), ...(customersResult.data || []), ...(professionalsResult.data || [])].forEach((entity: any) => {
          entityLookup[entity.id] = {
            name: entity.name,
            phone: entity.phone,
            location: entity.site_plus_code,
          };
        });
      }
      
      // Attach entity info to touches
      const enrichedTouches = touches.map((touch: any) => ({
        ...touch,
        _entityInfo: touch.subscription?.entity_id 
          ? entityLookup[touch.subscription.entity_id] 
          : null,
      }));
      
      setKitTouches(enrichedTouches);

    } catch (error) {
      console.error("Error fetching calendar events:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (authLoading || !user) return;
    fetchData();

    // Set up realtime subscriptions
    const tasksChannel = supabase
      .channel("calendar-tasks")
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, fetchData)
      .subscribe();

    const remindersChannel = supabase
      .channel("calendar-reminders")
      .on("postgres_changes", { event: "*", schema: "public", table: "reminders" }, fetchData)
      .subscribe();

    return () => {
      supabase.removeChannel(tasksChannel);
      supabase.removeChannel(remindersChannel);
    };
  }, [authLoading, user, dateRange.start.toISOString(), dateRange.end.toISOString()]);

  // Transform data into calendar events
  const events = useMemo(() => {
    const allEvents: CalendarEvent[] = [];

    // Transform tasks
    tasks.forEach((task) => {
      const eventType = mapTaskTypeToEventType(task.type || "task");
      const config = getEventTypeConfig(eventType);
      
      let startDate: Date;
      if (task.due_time) {
        startDate = new Date(`${task.due_date}T${task.due_time}`);
      } else {
        startDate = new Date(`${task.due_date}T09:00:00`);
      }

      allEvents.push({
        id: `task-${task.id}`,
        title: task.title,
        description: task.description,
        start: startDate,
        end: task.due_time ? new Date(startDate.getTime() + 30 * 60000) : undefined,
        allDay: !task.due_time,
        type: eventType,
        priority: task.priority,
        status: task.status,
        assignedTo: task.assigned_to,
        relatedEntityType: task.related_entity_type,
        relatedEntityId: task.related_entity_id,
        source: "task",
        sourceId: task.id,
        color: config.color,
        icon: config.icon,
      });
    });

    // Transform reminders
    reminders.forEach((reminder) => {
      const config = getEventTypeConfig("reminder");
      const startDate = new Date(reminder.reminder_datetime);

      allEvents.push({
        id: `reminder-${reminder.id}`,
        title: reminder.title,
        description: reminder.description,
        start: startDate,
        allDay: false,
        type: "reminder",
        assignedTo: reminder.assigned_to,
        relatedEntityType: reminder.entity_type,
        relatedEntityId: reminder.entity_id,
        source: "reminder",
        sourceId: reminder.id,
        color: config.color,
        icon: config.icon,
        status: reminder.is_snoozed ? "Snoozed" : "Pending",
      });
    });

    // Transform quotations
    quotations.forEach((quotation) => {
      const config = getEventTypeConfig("quotation");
      const startDate = new Date(`${quotation.valid_until}T17:00:00`);

      allEvents.push({
        id: `quotation-${quotation.id}`,
        title: `Quote Expires: ${quotation.quotation_number}`,
        description: `Quotation for ${quotation.client_name} expires today`,
        start: startDate,
        allDay: true,
        type: "quotation",
        assignedTo: quotation.assigned_to,
        relatedEntityName: quotation.client_name,
        source: "quotation",
        sourceId: quotation.id,
        color: config.color,
        icon: config.icon,
        status: quotation.status,
      });
    });

    // Transform KIT touches
    kitTouches.forEach((touch) => {
      const config = getEventTypeConfig("kit-touch");
      const sub = touch.subscription as { id: string; entity_type: string; entity_id: string; preset: { name: string } | null } | null;
      const entityInfo = touch._entityInfo as { name: string; phone?: string; location?: string } | null;
      
      let startDate: Date;
      if (touch.scheduled_time) {
        startDate = new Date(`${touch.scheduled_date}T${touch.scheduled_time}`);
      } else {
        startDate = new Date(`${touch.scheduled_date}T10:00:00`);
      }

      const methodLabel = touch.method.charAt(0).toUpperCase() + touch.method.slice(1);
      const entityName = entityInfo?.name || sub?.entity_id?.slice(0, 8) || "Unknown";
      const presetName = sub?.preset?.name || "Custom";

      allEvents.push({
        id: `kit-${touch.id}`,
        title: `${methodLabel} - ${entityName}`,
        description: `${presetName} • KIT ${methodLabel} touch`,
        start: startDate,
        allDay: !touch.scheduled_time,
        type: "kit-touch",
        assignedTo: touch.assigned_to,
        relatedEntityType: sub?.entity_type || null,
        relatedEntityId: sub?.entity_id || null,
        relatedEntityName: entityName,
        source: "kit_touch",
        sourceId: touch.id,
        color: config.color,
        icon: config.icon,
        status: touch.status === "snoozed" ? "Snoozed" : "Pending",
        entityPhone: entityInfo?.phone || null,
        entityLocation: entityInfo?.location || null,
        touchMethod: touch.method,
        subscriptionId: sub?.id,
        linkedTaskId: touch.linked_task_id,
      });
    });

    return allEvents.sort((a, b) => a.start.getTime() - b.start.getTime());
  }, [tasks, reminders, quotations, kitTouches]);

  // Apply filters
  const filteredEvents = useMemo(() => {
    return events.filter((event) => {
      if (filters.eventTypes.length > 0 && !filters.eventTypes.includes(event.type)) {
        return false;
      }
      if (filters.status.length > 0 && event.status && 
          !filters.status.includes(event.status)) {
        return false;
      }
      if (filters.priority.length > 0 && event.priority && 
          !filters.priority.includes(event.priority)) {
        return false;
      }
      if (filters.search) {
        const searchLower = filters.search.toLowerCase();
        const matchesTitle = event.title.toLowerCase().includes(searchLower);
        const matchesDesc = event.description?.toLowerCase().includes(searchLower);
        const matchesRelated = event.relatedEntityName?.toLowerCase().includes(searchLower);
        if (!matchesTitle && !matchesDesc && !matchesRelated) {
          return false;
        }
      }
      return true;
    });
  }, [events, filters]);

  const getEventsForDate = (date: Date) => {
    return filteredEvents.filter((event) => isSameDay(event.start, date));
  };

  const eventsByDate = useMemo(() => {
    const grouped: Record<string, CalendarEvent[]> = {};
    filteredEvents.forEach((event) => {
      const dateKey = format(event.start, "yyyy-MM-dd");
      if (!grouped[dateKey]) {
        grouped[dateKey] = [];
      }
      grouped[dateKey].push(event);
    });
    return grouped;
  }, [filteredEvents]);

  return {
    events: filteredEvents,
    eventsByDate,
    getEventsForDate,
    loading,
    filters,
    setFilters,
    refetch: fetchData,
    dateRange,
  };
}

export function CalendarProvider({ children }: { children: React.ReactNode }) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [view, setView] = useState<"month" | "week" | "day" | "agenda">("month");
  const value = useCalendarEventsStore(currentDate, view);

  const contextValue = useMemo(() => ({
    ...value,
    currentDate,
    setCurrentDate,
    view,
    setView,
  }), [value, currentDate, view]);

  return React.createElement(CalendarContext.Provider, { value: contextValue }, children);
}

/**
 * Stable empty staff list.
 *
 * A module-level constant keeps the default parameter reference-stable, so a
 * caller that does not pass staff members never invalidates the memoised
 * filters below.
 */
const EMPTY_STAFF_LIST: StaffIdentityRecord[] = [];

export function useCalendarEvents(staffMembers: StaffIdentityRecord[] = EMPTY_STAFF_LIST) {
  const context = useContext(CalendarContext);
  const sourceEvents = context?.events ?? [];
  const selectedAssignees = context?.filters.assignedTo ?? [];

  const events = useMemo(() => {
    if (selectedAssignees.length === 0) return sourceEvents;
    return sourceEvents.filter((event) =>
      matchesStaffAssignment(event.assignedTo, selectedAssignees, staffMembers),
    );
  }, [sourceEvents, selectedAssignees, staffMembers]);

  const eventsByDate = useMemo(() => {
    const grouped: Record<string, CalendarEvent[]> = {};
    events.forEach((event) => {
      const dateKey = format(event.start, "yyyy-MM-dd");
      if (!grouped[dateKey]) grouped[dateKey] = [];
      grouped[dateKey].push(event);
    });
    return grouped;
  }, [events]);

  const getEventsForDate = useCallback(
    (date: Date) => events.filter((event) => isSameDay(event.start, date)),
    [events],
  );

  if (!context) {
    throw new Error("useCalendarEvents must be used within a CalendarProvider");
  }
  return { ...context, events, eventsByDate, getEventsForDate };
}
