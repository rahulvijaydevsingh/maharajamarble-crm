import React, { useState, useMemo, useEffect, useCallback } from "react";
import { ShareCrmDialog } from "@/components/shared/ShareCrmDialog";
import { canActorGrantShareAccess } from "@/lib/crmShare";
import { isEntityTypeMatch } from "@/lib/entityType";
import { useAuth } from "@/contexts/AuthContext";
import { Share2 } from "lucide-react";
import { formatDateOnlyLocal, parseCalendarDateLocal } from "@/lib/dateRange";
import { buildDynamicFilterOptions, UNSPECIFIED_FILTER_VALUE } from "@/lib/filterOptions";
import { filterOptionLabel } from "@/lib/filterOptionLabels";
import { buildAssigneeFilterOptions, UNASSIGNED_FILTER_VALUE } from "@/lib/staffIdentity";
import { evaluateSavedFilter, normalizeSavedFilterConfig } from "@/lib/savedFilterEvaluation";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  partitionBulkRescheduleTasks,
  type BulkRescheduleTimeMode,
} from "@/lib/bulkReschedule";
import {
  Calendar as CalendarIcon,
  Clock,
  MoreHorizontal,
  Search,
  User,
  Phone,
  CheckCircle,
  Edit,
  Trash2,
  ChevronDown,
  Download,
  Filter,
  X,
  RefreshCw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  Settings,
  Users,
  Tag,
  Save,
  SlidersHorizontal,
  Plus,
  FolderOpen,
  Star,
  Repeat,
  AlarmClock,
  Building2,
  UserCheck,
  Undo2
} from "lucide-react";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { getStaffDisplayName } from "@/lib/kitHelpers";
import { TaskSavedFilterDialog } from "@/components/tasks/filters/TaskSavedFilterDialog";
import { TaskManageFiltersDialog } from "@/components/tasks/filters/TaskManageFiltersDialog";
import { LeadDetailView } from "@/components/leads/LeadDetailView";
import { CustomerDetailView } from "@/components/customers/CustomerDetailView";
import { format, isToday, isPast, parseISO } from "date-fns";
import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { useTasks, Task } from "@/hooks/useTasks";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { isActiveBoardTask, isLostLeadTask, isLostLeadRevisitTask, isRecycleBinTask } from "@/lib/taskPartition";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { notifyTaskReassignmentBatch } from "@/lib/leadCollaboration";
import { TASK_STATUSES } from "@/constants/taskConstants";
import { useLeads, Lead } from "@/hooks/useLeads";
import { useCustomers, Customer } from "@/hooks/useCustomers";
import { useProfessionals, Professional } from "@/hooks/useProfessionals";
import { supabase } from "@/integrations/supabase/client";
import { useSavedFilters, SavedFilter, FilterConfig } from "@/hooks/useSavedFilters";
import { useTablePreferences } from "@/hooks/useTablePreferences";
import { useToast } from "@/hooks/use-toast";
import { usePermissions } from "@/hooks/usePermissions";
import { ScrollableTableContainer } from "@/components/shared/ScrollableTableContainer";
import { ColumnManagerDialog } from "@/components/shared/ColumnManagerDialog";
import { PhoneLink } from "@/components/shared/PhoneLink";
import { PlusCodeLink } from "@/components/shared/PlusCodeLink";
import {
  DESKTOP_MIN_LAYOUT_WIDTH,
  useDesktopWindow,
} from "@/contexts/DesktopWindowContext";
import { useTaskDetailModal } from "@/contexts/TaskDetailModalContext";
import { AdvancedRule } from "@/lib/filterRuleEngine";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { createTaskMutationId } from "@/lib/taskLifecycleService";

// Priority styles
const priorityStyles: Record<string, { className: string; label: string }> = {
  High: { className: "bg-red-50 text-red-600 hover:bg-red-50", label: "High" },
  Medium: { className: "bg-yellow-50 text-yellow-600 hover:bg-yellow-50", label: "Medium" },
  Low: { className: "bg-green-50 text-green-600 hover:bg-green-50", label: "Low" },
};

// Status styles
const statusStyles: Record<string, { className: string; label: string }> = {
  Pending: { className: "bg-blue-50 text-blue-600 hover:bg-blue-50", label: "Pending" },
  'In Progress': { className: "bg-orange-50 text-orange-600 hover:bg-orange-50", label: "In Progress" },
  Completed: { className: "bg-green-50 text-green-600 hover:bg-green-50", label: "Completed" },
  Overdue: { className: "bg-red-50 text-red-600 hover:bg-red-50", label: "Overdue" },
  Cancelled: { className: "bg-gray-100 text-gray-500 hover:bg-gray-100", label: "Cancelled" },
};

interface DateRange {
  from: Date | undefined;
  to: Date | undefined;
}

type SortDirection = "asc" | "desc" | null;
type SortField = "title" | "type" | "priority" | "assigned_to" | "due_date" | "status" | "created_at" | null;

interface ColumnVisibility {
  starred: boolean;
  title: boolean;
  type: boolean;
  priority: boolean;
  assignedTo: boolean;
  relatedTo: boolean;
  sitePlusCode: boolean;
  dueDate: boolean;
  recurrence: boolean;
  status: boolean;
  createdAt: boolean;
  createdBy: boolean;
}

interface TaskTableProps {
  onEditTask?: (task: Task) => void;
  initialRelatedToType?: string | null;
  initialRelatedToId?: string | null;
  initialRelatedToName?: string | null;
  onRequestCompleteTask?: (task: Task) => void;
  onProfessionalClick?: (id: string) => void;
  boardMode?: "active" | "lost" | "recycle";
  readOnly?: boolean;
}

// Multi-select filter component matching leads page style
function MultiSelectFilter({
  options,
  selectedValues,
  onSelectionChange,
  placeholder,
  renderLabel
}: {
  options: string[];
  selectedValues: string[];
  onSelectionChange: (values: string[]) => void;
  placeholder: string;
  renderLabel?: (value: string) => string;
}) {
  const handleToggle = (value: string) => {
    const newSelection = selectedValues.includes(value)
      ? selectedValues.filter(v => v !== value)
      : [...selectedValues, value];
    onSelectionChange(newSelection);
  };

  const handleClearAll = () => {
    onSelectionChange([]);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-xs font-normal hover:bg-muted/50"
        >
          <Filter className="mr-1 h-3 w-3" />
          {selectedValues.length > 0 ? `${selectedValues.length}` : "All"}
          <ChevronDown className="ml-1 h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        {selectedValues.length > 0 && (
          <>
            <DropdownMenuItem onClick={handleClearAll} className="text-red-600">
              <X className="mr-2 h-4 w-4" />
              Clear All
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option}
            checked={selectedValues.includes(option)}
            onCheckedChange={() => handleToggle(option)}
          >
            {filterOptionLabel(option, renderLabel ? renderLabel(option) : option)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Staff multi-select filter with {value, label} options
function StaffMultiSelectFilter({
  options,
  selectedValues,
  onSelectionChange,
  placeholder
}: {
  options: { value: string; label: string }[];
  selectedValues: string[];
  onSelectionChange: (values: string[]) => void;
  placeholder: string;
}) {
  const handleToggle = (value: string) => {
    const newSelection = selectedValues.includes(value)
      ? selectedValues.filter(v => v !== value)
      : [...selectedValues, value];
    onSelectionChange(newSelection);
  };

  const handleClearAll = () => {
    onSelectionChange([]);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-xs font-normal hover:bg-muted/50"
        >
          <Filter className="mr-1 h-3 w-3" />
          {selectedValues.length > 0 ? `${selectedValues.length}` : "All"}
          <ChevronDown className="ml-1 h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {selectedValues.length > 0 && (
          <>
            <DropdownMenuItem onClick={handleClearAll} className="text-destructive">
              <X className="mr-2 h-4 w-4" />
              Clear All
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={selectedValues.includes(option.value)}
            onCheckedChange={() => handleToggle(option.value)}
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function DateRangeFilter({
  startDate,
  endDate,
  onDateChange
}: {
  startDate: Date | undefined;
  endDate: Date | undefined;
  onDateChange: (start: Date | undefined, end: Date | undefined) => void;
}) {
  const hasDateFilter = startDate || endDate;

  const handleClearDates = () => {
    onDateChange(undefined, undefined);
  };

  return (
    <div className="flex items-center gap-1">
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs font-normal hover:bg-muted/50"
          >
            <CalendarIcon className="mr-1 h-3 w-3" />
            {startDate ? format(startDate, "MM/dd") : "From"}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={startDate}
            onSelect={(date) => onDateChange(date, endDate)}
            initialFocus
            className="pointer-events-auto"
          />
        </PopoverContent>
      </Popover>

      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs font-normal hover:bg-muted/50"
          >
            <CalendarIcon className="mr-1 h-3 w-3" />
            {endDate ? format(endDate, "MM/dd") : "To"}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={endDate}
            onSelect={(date) => onDateChange(startDate, date)}
            initialFocus
            className="pointer-events-auto"
          />
        </PopoverContent>
      </Popover>

      {hasDateFilter && (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-1 text-red-600 hover:text-red-700 hover:bg-red-50"
          onClick={handleClearDates}
        >
          <X className="h-3 w-3" />
        </Button>
      )}
    </div>
  );
}

// Sortable header component
function SortableHeader({
  field,
  sortField,
  sortDirection,
  onSort,
  children
}: {
  field: SortField;
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-1 cursor-pointer select-none hover:text-foreground"
      onClick={() => onSort(field)}
    >
      {children}
      {sortField === field ? (
        sortDirection === "asc" ? (
          <ArrowUp className="h-3 w-3" />
        ) : (
          <ArrowDown className="h-3 w-3" />
        )
      ) : (
        <ArrowUpDown className="h-3 w-3 opacity-50" />
      )}
    </div>
  );
}

export function EnhancedTaskTable({
  onEditTask,
  initialRelatedToType,
  initialRelatedToId,
  initialRelatedToName,
  onRequestCompleteTask,
  onProfessionalClick,
  boardMode = "active",
  readOnly = false,
}: TaskTableProps) {
  const { getFieldOptions, getOptionLabel } = useControlPanelSettings();
  const { tasks, loading, updateTask, runTaskLifecycleAction, bulkRescheduleTasks, deleteTask, restoreTask, refetch, toggleStar, snoozeTask } = useTasks();
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals } = useProfessionals();
  const leadById = useMemo(
    () => new Map<string, Lead>(leads.map((lead): [string, Lead] => [lead.id, lead])),
    [leads],
  );
  const customerById = useMemo(
    () => new Map<string, Customer>(customers.map((customer): [string, Customer] => [customer.id, customer])),
    [customers],
  );
  const professionalById = useMemo(
    () => new Map<string, Professional>(professionals.map((professional): [string, Professional] => [professional.id, professional])),
    [professionals],
  );

  // Search/export use already-loaded stores and add no network requests.
  const getRelatedEntityInfo = useCallback((task: Task): { name: string; phone: string | null } | null => {
    if (task.lead) {
      return { name: task.lead?.name || "", phone: task.lead?.phone || null };
    }

    const entityId = task.related_entity_id;
    const entityType = task.related_entity_type?.toLowerCase();
    if (!entityId || !entityType) return null;

    if (entityType === "professional") {
      const professional = entityId ? professionalById.get(entityId) : undefined;
      return { name: professional?.name || "", phone: professional?.phone || null };
    }
    if (entityType === "customer" || entityType === "customers") {
      const customer = entityId ? customerById.get(entityId) : undefined;
      return { name: customer?.name || "", phone: customer?.phone || null };
    }
    if (entityType === "lead") {
      const lead = entityId ? leadById.get(entityId) : undefined;
      return { name: lead?.name || "", phone: lead?.phone || null };
    }

    return { name: entityId.substring(0, 8) + "...", phone: null };
  }, [customerById, leadById, professionalById]);
  const { staffMembers } = useActiveStaff();
  const { filters: savedFilters, addFilter, updateFilter, deleteFilter: removeSavedFilter } = useSavedFilters("tasks");
  const {
    columns,
    visibleColumns,
    saving: savingPrefs,
    savePreferences,
    resetToDefaults
  } = useTablePreferences("tasks");
  const { toast } = useToast();
  const { canEdit, canDelete, canBulkAction, hasPermission, role } = usePermissions();
  const { profile, user } = useAuth();
  const isAdmin = role === "admin" || role === "super_admin";
  const navigate = useNavigate();
  const { openTask } = useTaskDetailModal();
  const { openProfileWindow, viewport } = useDesktopWindow();
  const isDesktopLayout = viewport.width >= DESKTOP_MIN_LAYOUT_WIDTH;

  // Detail view states for Related To links
  const [leadDetailOpen, setLeadDetailOpen] = useState(false);
  const [customerDetailOpen, setCustomerDetailOpen] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);

  const openLeadDetailById = async (leadId: string) => {
    // Prefer already-loaded leads list first
    const leadFromStore = leads.find((l) => l.id === leadId);
    if (isDesktopLayout) {
      const result = openProfileWindow({
        entityType: "lead",
        entityId: leadId,
        title: leadFromStore?.name || undefined,
        subtitle:
          leadFromStore?.phone || leadFromStore?.site_location || undefined,
        mode: "view",
        isArchived: leadFromStore?.status === "lost",
      });
      if (
        result.status === "opened" ||
        result.status === "focused" ||
        result.status === "limit_reached"
      ) {
        return;
      }
    }
    if (leadFromStore) {
      setSelectedLead(leadFromStore);
      setLeadDetailOpen(true);
      return;
    }

    // Fallback: fetch full lead record (tasks only join id/name/phone)
    try {
      const { data, error } = await supabase
        .from("leads")
        .select("*")
        .eq("id", leadId)
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        toast({
          title: "Lead not found",
          description: "This lead may have been converted or deleted.",
          variant: "destructive",
        });
        return;
      }

      setSelectedLead(data as unknown as Lead);
      setLeadDetailOpen(true);
    } catch (e: any) {
      console.error("Failed to fetch lead for task related-to:", e);
      toast({
        title: "Could not open lead",
        description: e?.message || "Please try again.",
        variant: "destructive",
      });
    }
  };

  const [searchTerm, setSearchTerm] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // Filter states
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedPriorities, setSelectedPriorities] = useState<string[]>([]);
  const [selectedAssignees, setSelectedAssignees] = useState<string[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);
  const [selectedLeadStatuses, setSelectedLeadStatuses] = useState<string[]>([]);
  const [dueDateRange, setDueDateRange] = useState<DateRange>({ from: undefined, to: undefined });
  const [createdDateRange, setCreatedDateRange] = useState<DateRange>({ from: undefined, to: undefined });
  const [relatedToFilter, setRelatedToFilter] = useState<string | null>(null);

  // Initialize filter from URL params
  useEffect(() => {
    if (initialRelatedToId) {
      setRelatedToFilter(initialRelatedToId);
    }
  }, [initialRelatedToId]);

  // Sorting state
  const [sortField, setSortField] = useState<SortField>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);

  // Selection state
  const [selectedTasks, setSelectedTasks] = useState<string[]>([]);
  const [bulkShareOpen, setBulkShareOpen] = useState(false);

  // Bulk action dialog and complete reschedule form.
  const [bulkActionDialogOpen, setBulkActionDialogOpen] = useState(false);
  const [bulkActionType, setBulkActionType] = useState<string>("");
  const [bulkActionValue, setBulkActionValue] = useState("");
  const [bulkRescheduleDate, setBulkRescheduleDate] = useState<Date | undefined>(undefined);
  const [bulkRescheduleTimeMode, setBulkRescheduleTimeMode] = useState<BulkRescheduleTimeMode>("keep");
  const [bulkRescheduleTime, setBulkRescheduleTime] = useState("10:00");
  const [bulkRescheduleReason, setBulkRescheduleReason] = useState("");
  // Double-submit lock: a bulk write is in flight. Buttons and the dialog
  // close path consult this so a second click cannot re-run the batch.
  const [bulkActionSubmitting, setBulkActionSubmitting] = useState(false);

  const resetBulkRescheduleFields = () => {
    setBulkRescheduleDate(undefined);
    setBulkRescheduleTimeMode("keep");
    setBulkRescheduleTime("10:00");
    setBulkRescheduleReason("");
  };

  const selectedTaskObjects = useMemo(
    () => tasks.filter((task) => selectedTasks.includes(task.id)),
    [tasks, selectedTasks],
  );
  const bulkReschedulePartition = useMemo(
    () => partitionBulkRescheduleTasks(selectedTaskObjects),
    [selectedTaskObjects],
  );

  // Column visibility (for backward compatibility with existing table render)
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibility>({
    starred: true,
    title: true,
    type: true,
    priority: true,
    assignedTo: true,
    relatedTo: true,
    sitePlusCode: false,
    dueDate: true,
    recurrence: true,
    status: true,
    createdAt: false,
    createdBy: false,
  });
  const [columnManagerOpen, setColumnManagerOpen] = useState(false);

  // Saved filters
  const [activeFilterId, setActiveFilterId] = useState<string | null>(null);
  const [activeAdvancedRules, setActiveAdvancedRules] = useState<AdvancedRule[]>([]);
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const [manageFiltersDialogOpen, setManageFiltersDialogOpen] = useState(false);
  const [editingFilter, setEditingFilter] = useState<SavedFilter | null>(null);

  // Transform tasks to include computed status
  const transformedTasks = useMemo(() => {
    const mapped = tasks.map(task => ({
      ...task,
      computedStatus: task.calculatedStatus || calculateTaskStatus(task) || task.status
    }));
    // Capture "now" once so every predicate receives a real Date instead of
    // the array index (the bare-filter form passed the index as `now`).
    const now = new Date();
    if (boardMode === "lost") return mapped.filter((task) => isLostLeadTask(task, now));
    if (boardMode === "recycle") return mapped.filter((task) => isRecycleBinTask(task));
    return mapped.filter((task) => isActiveBoardTask(task, now));
  }, [tasks, boardMode]);

  // Selections must never carry across the Active / Lost / Recycle boards —
  // a task picked on one board is rarely valid on another.
  useEffect(() => {
    setSelectedTasks([]);
  }, [boardMode]);

  // Preserve raw observations for saved-filter dialogs; derive merged options for inline controls.
  const uniqueTypes = useMemo(
    () => Array.from(new Set(transformedTasks.map((task) => task.type ?? ""))),
    [transformedTasks],
  );
  const uniquePriorities = useMemo(
    () => Array.from(new Set(transformedTasks.map((task) => task.priority ?? ""))),
    [transformedTasks],
  );
  const uniqueStatuses = useMemo(
    () => Array.from(new Set(transformedTasks.map((task) => task.computedStatus ?? ""))),
    [transformedTasks],
  );
  const uniqueLeadStatuses = useMemo(
    () => Array.from(new Set(transformedTasks.map((task) => task.lead?.status ?? ""))),
    [transformedTasks],
  );
  const inlineUniqueTypes = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("tasks", "type"), uniqueTypes, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueTypes],
  );
  const inlineUniquePriorities = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("tasks", "priority"), uniquePriorities, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniquePriorities],
  );
  const inlineUniqueStatuses = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("tasks", "status"), uniqueStatuses, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueStatuses],
  );
  const inlineUniqueLeadStatuses = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("leads", "status"), uniqueLeadStatuses, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueLeadStatuses],
  );

  // Canonical staff-name options resolve email/UUID aliases in the shared evaluator.
  const uniqueAssignees = useMemo(() => {
    const options = buildAssigneeFilterOptions(transformedTasks, staffMembers).map((option) => ({
      ...option,
      label: option.value === UNASSIGNED_FILTER_VALUE
        ? option.label
        : getStaffDisplayName(option.value, staffMembers) || option.label,
    }));
    if (!options.some((option) => option.value === UNASSIGNED_FILTER_VALUE)) {
      options.push({ value: UNASSIGNED_FILTER_VALUE, label: "Unassigned" });
    }
    return options;
  }, [transformedTasks, staffMembers]);

  // Filter and sort tasks
  const matchesTaskSavedFilter = (task: (typeof transformedTasks)[number], config: Partial<FilterConfig>, respectRelatedTo = true) => {
    if (respectRelatedTo && relatedToFilter && task.lead_id !== relatedToFilter && task.related_entity_id !== relatedToFilter) return false;
    return evaluateSavedFilter(
      {
        ...task,
        status: task.computedStatus || task.calculatedStatus || task.status,
        lead_status: task.lead?.status ?? null,
        is_overdue: (task.computedStatus || task.calculatedStatus) === "Overdue",
        lead_id: Boolean(task.lead_id),
        deal_ready: Boolean(task.deal_ready),
        has_subtasks: (task.subtasks_count ?? 0) > 0,
        subtasks_status: (task.subtasks_count ?? 0) > 0 && (task.subtasks_completed ?? 0) >= (task.subtasks_count ?? 0)
          ? "all_complete"
          : (task.subtasks_completed ?? 0) > 0
            ? "partial"
            : "none_complete",
      } as Record<string, any>,
      config,
      "tasks",
      { staffMembers },
    );
  };

  const filteredTasks = useMemo(() => {
    const liveConfig: Partial<FilterConfig> = {
      statusFilter: selectedStatuses, priorityFilter: selectedPriorities, sourceFilter: selectedTypes,
      assignedToFilter: selectedAssignees, leadStatusFilter: selectedLeadStatuses,
      dueDateRange: {
        from: dueDateRange.from ? formatDateOnlyLocal(dueDateRange.from) : null,
        to: dueDateRange.to ? formatDateOnlyLocal(dueDateRange.to) : null,
      },
      createdDateRange: {
        from: createdDateRange.from ? formatDateOnlyLocal(createdDateRange.from) : null,
        to: createdDateRange.to ? formatDateOnlyLocal(createdDateRange.to) : null,
      },
      advancedRules: activeAdvancedRules,
    };
    let result = transformedTasks.filter((task) => {
      const normalizedSearch = searchTerm.toLowerCase();
      let matchesSearch = true;
      if (searchTerm.length >= 2) {
        const relatedEntity = getRelatedEntityInfo(task);
        matchesSearch =
          task.title.toLowerCase().includes(normalizedSearch) ||
          (relatedEntity?.name || "").toLowerCase().includes(normalizedSearch) ||
          (relatedEntity?.phone || "").includes(searchTerm) ||
          (task.description || "").toLowerCase().includes(normalizedSearch) ||
          (task.assigned_to || "").toLowerCase().includes(normalizedSearch);
      }
      return matchesSearch && matchesTaskSavedFilter(task, liveConfig);
    });
    if (sortField && sortDirection) {
      result = [...result].sort((a, b) => {
        let aVal: any = a[sortField as keyof typeof a];
        let bVal: any = b[sortField as keyof typeof b];
        if (aVal === null || aVal === undefined) aVal = "";
        if (bVal === null || bVal === undefined) bVal = "";
        if (typeof aVal === "string") aVal = aVal.toLowerCase();
        if (typeof bVal === "string") bVal = bVal.toLowerCase();
        if (aVal < bVal) return sortDirection === "asc" ? -1 : 1;
        if (aVal > bVal) return sortDirection === "asc" ? 1 : -1;
        return 0;
      });
    }
    return result;
  }, [transformedTasks, searchTerm, getRelatedEntityInfo, selectedTypes, selectedPriorities,
      selectedAssignees, selectedStatuses, selectedLeadStatuses, dueDateRange, createdDateRange,
      sortField, sortDirection, relatedToFilter, activeAdvancedRules, staffMembers]);

  const savedFilterCounts = useMemo(
    () => new Map(
      savedFilters.map((filter) => [
        filter.id,
        transformedTasks.filter((task) =>
          matchesTaskSavedFilter(task, normalizeSavedFilterConfig(filter.filter_config, "tasks"), false),
        ).length,
      ]),
    ),
    [savedFilters, transformedTasks, staffMembers],
  );

  const getFilterCount = (filter: SavedFilter): number =>
    savedFilterCounts.get(filter.id) ?? 0;


  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === "asc") {
        setSortDirection("desc");
      } else if (sortDirection === "desc") {
        setSortField(null);
        setSortDirection(null);
      }
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
    toast({ title: "Tasks refreshed" });
  };

  const handleSelectAll = (checked: boolean) => {
    setSelectedTasks(checked ? filteredTasks.map(task => task.id) : []);
  };

  const handleSelectTask = (taskId: string, checked: boolean) => {
    setSelectedTasks(prev =>
      checked ? [...prev, taskId] : prev.filter(id => id !== taskId)
    );
  };

  const handleCompleteTask = async (taskId: string) => {
    const t = tasks.find((x) => x.id === taskId) || null;
    if (t && onRequestCompleteTask) {
      onRequestCompleteTask(t);
      return;
    }
    // Fallback (should be avoided): keep old behavior if dialog isn't wired.
    try {
      await updateTask(taskId, { status: "Completed" });
      toast({ title: "Task marked as completed" });
    } catch (error) {
      console.error("Failed to complete task:", error);
    }
  };

  const handleToggleStar = async (taskId: string) => {
    try {
      await toggleStar(taskId);
    } catch (error) {
      console.error("Failed to toggle star:", error);
    }
  };

  const handleQuickSnooze = async (taskId: string, hours: number) => {
    try {
      await snoozeTask(taskId, hours);
      toast({ title: `Snoozed for ${hours} hours` });
    } catch (error) {
      console.error("Failed to snooze task:", error);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (confirm("Delete this task? It will move to the Recycle Bin and can be restored by an admin.")) {
      try {
        await deleteTask(taskId);
        toast({ title: "Task moved to Recycle Bin" });
      } catch (error) {
        console.error("Failed to delete task:", error);
      }
    }
  };

  const handleRestoreTask = async (taskId: string) => {
    try {
      await restoreTask(taskId);
      toast({ title: "Task restored" });
    } catch (error) {
      console.error("Failed to restore task:", error);
    }
  };

  // Bulk actions
  const handleBulkAction = async () => {
    if (bulkActionSubmitting) return;
    if (selectedTasks.length === 0) return;

    // Filter sentinels are read-side only. They must never reach the assigned_to
    // column, so reject them before any updateTask write is issued.
    if (bulkActionValue === UNASSIGNED_FILTER_VALUE || bulkActionValue === UNSPECIFIED_FILTER_VALUE) {
      toast({
        title: "Invalid bulk update value",
        description: "Filter sentinels cannot be applied to tasks. Please select a valid option.",
        variant: "destructive",
      });
      return;
    }

    if (bulkActionType === "reschedule") {
      if (!bulkRescheduleDate) {
        toast({
          title: "A new due date is required",
          description: "Please select the date for the selected tasks.",
          variant: "destructive",
        });
        return;
      }

      try {
        setBulkActionSubmitting(true);
        const result = await bulkRescheduleTasks(Array.from(selectedTasks), {
          dueDate: format(bulkRescheduleDate, "yyyy-MM-dd"),
          timeMode: bulkRescheduleTimeMode,
          dueTime: bulkRescheduleTimeMode === "set" ? bulkRescheduleTime : null,
          reason: bulkRescheduleReason,
        });

        const auditSuffix = result.auditWarningCount > 0
          ? ` · ${result.auditWarningCount} audit log warning${result.auditWarningCount === 1 ? "" : "s"}`
          : "";

        if (result.updatedCount === 0 && result.failedCount > 0) {
          // Nothing committed: keep the dialog open with the selection, date,
          // time and reason intact so the user can simply retry.
          toast({
            title: "Bulk reschedule failed",
            description: `0 updated · ${result.failedCount} failed${auditSuffix}. Please review the reschedule details and try again.`,
            variant: "destructive",
          });
          return;
        }

        if (result.failedCount > 0) {
          // Partial success: keep only the failed tasks selected and leave the
          // dialog open so the user can retry just the leftovers.
          toast({
            title: "Bulk reschedule partially finished",
            description: `${result.updatedCount} updated · ${result.failedCount} failed${auditSuffix}. The failed tasks stay selected — retry when ready.`,
            variant: "destructive",
          });
          setSelectedTasks(result.failedTaskIds);
          return;
        }

        toast({
          title: "Bulk reschedule finished",
          description: [
            result.updatedCount + " updated",
            result.skippedTerminalCount + " completed/cancelled/suspended/deleted skipped",
            result.skippedUnchangedCount + " unchanged skipped",
            result.auditWarningCount > 0 ? result.auditWarningCount + " audit log warning" + (result.auditWarningCount === 1 ? "" : "s") : null,
          ].filter(Boolean).join(" · "),
        });
        setSelectedTasks([]);
        setBulkActionDialogOpen(false);
        setBulkActionType("");
        setBulkActionValue("");
        resetBulkRescheduleFields();
      } catch (error) {
        // The batch never ran (validation/re-entry): keep the dialog open with
        // every field intact so the user can correct and retry.
        toast({
          title: "Bulk reschedule failed",
          description: error instanceof Error ? error.message : "Please review the reschedule details and try again.",
          variant: "destructive",
        });
      } finally {
        setBulkActionSubmitting(false);
      }
      return;
    }

    if (bulkActionType === "complete" && !isAdmin) {
      toast({
        title: "Bulk complete not allowed",
        description: "Tasks must be completed one-by-one to capture outcome, next action, and notes.",
        variant: "destructive",
      });
      return;
    }

    try {
      setBulkActionSubmitting(true);
      const nowIso = new Date().toISOString();
      let reassignmentNotificationWarning = false;
      let reassignedTaskCount: number | null = null;
      if (bulkActionType === "assigned_to") {
        const requestedAssigneeName = bulkActionValue.trim();
        const targetKey = requestedAssigneeName.toLocaleLowerCase();
        const taskIdsToReassign = selectedTasks.filter((taskId) => {
          const task = tasks.find((item) => item.id === taskId);
          return String(task?.assigned_to ?? "").trim().toLocaleLowerCase() !== targetKey;
        });
        if (taskIdsToReassign.length === 0) {
          toast({ title: "No task assignments changed", description: "All selected tasks already have this assignee." });
          setSelectedTasks([]);
          setBulkActionDialogOpen(false);
          setBulkActionType("");
          setBulkActionValue("");
          return;
        }
        const results = await Promise.allSettled(taskIdsToReassign.map((taskId) =>
          updateTask(taskId, { assigned_to: requestedAssigneeName }, { skipReassignNotification: true }),
        ));
        const updatedTaskIds = results.flatMap((result, index) =>
          result.status === "fulfilled" ? [taskIdsToReassign[index]] : [],
        );
        const failedTaskIds = results.flatMap((result, index) =>
          result.status === "rejected" ? [taskIdsToReassign[index]] : [],
        );
        reassignedTaskCount = updatedTaskIds.length;
        const firstFulfilled = results.find((result) => result.status === "fulfilled");
        const resolvedAssigneeName = firstFulfilled?.status === "fulfilled"
          ? String(firstFulfilled.value?.assigned_to ?? "").trim()
          : "";
        if (updatedTaskIds.length > 0 && resolvedAssigneeName &&
          resolvedAssigneeName.toLowerCase() !== "unassigned" && resolvedAssigneeName !== "__unassigned__") {
          const notificationResult = await notifyTaskReassignmentBatch(updatedTaskIds, resolvedAssigneeName);
          reassignmentNotificationWarning = !notificationResult.notified;
        }
        if (failedTaskIds.length > 0) {
          setSelectedTasks(failedTaskIds);
          toast({
            title: "Bulk reassignment partially finished",
            description: `${updatedTaskIds.length} reassigned · ${failedTaskIds.length} failed. Failed tasks remain selected for retry.${reassignmentNotificationWarning ? " Reassignment notification was not sent." : ""}`,
            variant: "destructive",
          });
          return;
        }
      } else {
        await Promise.all(selectedTasks.map((taskId) => {
        const selectedTask = tasks.find((item) => item.id === taskId);
        if (bulkActionType === "status" && bulkActionValue === "Cancelled") return runTaskLifecycleAction({ action: "cancel", taskId, clientMutationId: createTaskMutationId("desktop-task"), source: "desktop" });
        if (bulkActionType === "status" && bulkActionValue === "Pending") {
          // Reopen terminal tasks so already-open tasks never get false audit rows.
          if (!selectedTask) return Promise.resolve();
          if (isTerminalTaskStatus(selectedTask.status)) {
            return runTaskLifecycleAction({ action: "reopen", taskId, clientMutationId: createTaskMutationId("desktop-task"), source: "desktop" });
          }
          if (selectedTask.status === "Pending") return Promise.resolve();
        }
        if (bulkActionType === "status") return updateTask(taskId, { status: bulkActionValue });
        if (bulkActionType === "priority") return updateTask(taskId, { priority: bulkActionValue });
        if (bulkActionType === "type") return updateTask(taskId, { type: bulkActionValue });
        if (bulkActionType === "complete") {
          if (selectedTask && isTerminalTaskStatus(selectedTask.status)) return Promise.resolve();
          return runTaskLifecycleAction({ action: "complete", taskId, clientMutationId: createTaskMutationId("desktop-task"), source: "desktop" });
        }
        if (bulkActionType === "incomplete") return runTaskLifecycleAction({ action: "reopen", taskId, clientMutationId: createTaskMutationId("desktop-task"), source: "desktop" });
        if (bulkActionType === "star") return updateTask(taskId, { is_starred: true });
        if (bulkActionType === "unstar") return updateTask(taskId, { is_starred: false });
        if (bulkActionType === "delete") return deleteTask(taskId);
          return Promise.resolve();
        }));
      }
      const actionLabel = bulkActionType === "delete" ? "Deleted" :
                          bulkActionType === "complete" ? "Completed" :
                          bulkActionType === "star" ? "Starred" :
                          bulkActionType === "unstar" ? "Unstarred" :
                          bulkActionType === "reschedule" ? "Rescheduled" : "Updated";
      toast({
        title: `${actionLabel} ${reassignedTaskCount ?? selectedTasks.length} tasks`,
        description: reassignmentNotificationWarning ? "The tasks were reassigned, but the owner notification could not be sent." : undefined,
      });
      setSelectedTasks([]);
      setBulkActionDialogOpen(false);
      setBulkActionType("");
      setBulkActionValue("");
      setBulkRescheduleDate(undefined);
    } catch (error) {
      toast({ title: "Error performing bulk action", variant: "destructive" });
    } finally {
      setBulkActionSubmitting(false);
    }
  };

  const openBulkActionDialog = (type: string) => {
    if (type === "reschedule") resetBulkRescheduleFields();
    setBulkActionType(type);
    // For actions that don't need a dialog, execute immediately
    if (["complete", "incomplete", "star", "unstar"].includes(type)) {
      setBulkActionDialogOpen(false);
      // Execute immediately
      handleBulkActionImmediate(type);
    } else {
      setBulkActionDialogOpen(true);
    }
  };

  const handleBulkActionImmediate = async (type: string) => {
    if (selectedTasks.length === 0) return;

    if (type === "complete" && !isAdmin) {
      toast({
        title: "Bulk complete not allowed",
        description: "Tasks must be completed one-by-one to capture outcome, next action, and notes.",
        variant: "destructive",
      });
      return;
    }
    try {
      await Promise.all(selectedTasks.map((taskId) => {
        if (type === "complete") {
          const selectedTask = tasks.find((item) => item.id === taskId);
          if (selectedTask && isTerminalTaskStatus(selectedTask.status)) return Promise.resolve();
          return runTaskLifecycleAction({
            action: "complete",
            taskId,
            clientMutationId: createTaskMutationId("desktop-task"),
            source: "desktop",
          });
        }
        if (type === "incomplete") {
          const selectedTask = tasks.find((item) => item.id === taskId);
          if (!selectedTask || !isTerminalTaskStatus(selectedTask.status)) return Promise.resolve();
          return runTaskLifecycleAction({
            action: "reopen",
            taskId,
            clientMutationId: createTaskMutationId("desktop-task"),
            source: "desktop",
          });
        }
        if (type === "star") return updateTask(taskId, { is_starred: true });
        if (type === "unstar") return updateTask(taskId, { is_starred: false });
        return Promise.resolve();
      }));
      const actionLabel = type === "complete" ? "Completed" :
                          type === "incomplete" ? "Reopened" :
                          type === "star" ? "Starred" : "Unstarred";
      toast({ title: `${actionLabel} ${selectedTasks.length} tasks` });
      setSelectedTasks([]);
    } catch (error) {
      toast({ title: "Error performing bulk action", variant: "destructive" });
    }
  };

  // Apply saved filter - map sourceFilter to types for tasks
  const applyFilter = (filter: SavedFilter) => {
    const config = normalizeSavedFilterConfig(filter.filter_config, "tasks");
    setRelatedToFilter(null);
    setSelectedLeadStatuses(config.leadStatusFilter || []);
    setDueDateRange({ from: config.dueDateRange?.from ? parseCalendarDateLocal(config.dueDateRange.from) ?? undefined : undefined, to: config.dueDateRange?.to ? parseCalendarDateLocal(config.dueDateRange.to) ?? undefined : undefined });
    setCreatedDateRange({ from: config.createdDateRange?.from ? parseCalendarDateLocal(config.createdDateRange.from) ?? undefined : undefined, to: config.createdDateRange?.to ? parseCalendarDateLocal(config.createdDateRange.to) ?? undefined : undefined });
    setSelectedTypes(config.sourceFilter || []); // Using sourceFilter for task types
    setSelectedPriorities(config.priorityFilter || []);
    setSelectedAssignees(config.assignedToFilter || []);
    setSelectedStatuses(config.statusFilter || []);
    setActiveAdvancedRules((config as any).advancedRules || []);
    setActiveFilterId(filter.id);
  };

  const clearFilters = () => {
    setSelectedTypes([]);
    setSelectedPriorities([]);
    setSelectedAssignees([]);
    setSelectedStatuses([]);
    setSelectedLeadStatuses([]);
    setDueDateRange({ from: undefined, to: undefined });
    setCreatedDateRange({ from: undefined, to: undefined });
    setActiveAdvancedRules([]);
    setActiveFilterId(null);
    // `relatedToFilter` is counted by `hasActiveFilters`, so leaving it set
    // kept the "Clear Filters" button disabled and the list still narrowed.
    setRelatedToFilter(null);
  };

  const exportToExcel = async () => {
    setIsExporting(true);
    try {
      const XLSX = await import("xlsx");
      const tasksToExport = selectedTasks.length > 0
        ? filteredTasks.filter(t => selectedTasks.includes(t.id))
        : filteredTasks;

      const exportData = tasksToExport.map(task => {
        const relatedEntity = getRelatedEntityInfo(task);
        return {
          'Title': task.title,
          'Type': task.type,
          'Priority': task.priority,
          'Assigned To': task.assigned_to,
          'Related To': relatedEntity?.name || '-',
          'Phone': relatedEntity?.phone || '-',
          'Due Date': task.due_date,
          'Due Time': task.due_time || '-',
          'Status': task.computedStatus,
          'Description': task.description || '',
          'Created At': format(new Date(task.created_at), 'yyyy-MM-dd'),
          'Created By': task.created_by,
        };
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(exportData);
      XLSX.utils.book_append_sheet(wb, ws, "Tasks");
      XLSX.writeFile(wb, `tasks_export_${format(new Date(), 'yyyy-MM-dd_HH-mm')}.xlsx`);

      toast({ title: "Export Complete", description: `Exported ${exportData.length} tasks` });
    } catch (error) {
      console.error("Task export failed:", error);
      toast({
        title: "Export unavailable",
        description: "Could not load the export tool. Please check your connection and try again.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const toggleColumnVisibility = (column: keyof ColumnVisibility) => {
    setColumnVisibility(prev => ({ ...prev, [column]: !prev[column] }));
  };

  // Render table header for a column
  const renderTableHeader = (columnKey: string, columnLabel: string) => {
    switch (columnKey) {
      case "starred":
        return <Star className="h-4 w-4" />;
      case "title":
        return (
          <SortableHeader field="title" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
            {columnLabel}
          </SortableHeader>
        );
      case "type":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="type" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <MultiSelectFilter
              options={inlineUniqueTypes}
              selectedValues={selectedTypes}
              onSelectionChange={setSelectedTypes}
              placeholder="All"
              renderLabel={(val) => getOptionLabel('tasks', 'type', val)}
            />
          </div>
        );
      case "priority":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="priority" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <MultiSelectFilter
              options={inlineUniquePriorities}
              selectedValues={selectedPriorities}
              onSelectionChange={setSelectedPriorities}
              placeholder="All"
              renderLabel={(val) => getOptionLabel('tasks', 'priority', val)}
            />
          </div>
        );
      case "assignedTo":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="assigned_to" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <StaffMultiSelectFilter
              options={uniqueAssignees}
              selectedValues={selectedAssignees}
              onSelectionChange={setSelectedAssignees}
              placeholder="All"
            />
          </div>
        );
      case "relatedTo":
        return (
          <div className="flex items-center gap-1">
            {columnLabel}
            <MultiSelectFilter
              options={inlineUniqueLeadStatuses}
              selectedValues={selectedLeadStatuses}
              onSelectionChange={setSelectedLeadStatuses}
              placeholder="Lead Status"
            />
          </div>
        );
      case "sitePlusCode":
        return columnLabel;
      case "dueDate":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="due_date" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <DateRangeFilter
              startDate={dueDateRange.from}
              endDate={dueDateRange.to}
              onDateChange={(start, end) => setDueDateRange({ from: start, to: end })}
            />
          </div>
        );
      case "recurrence":
        return columnLabel;
      case "status":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="status" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <MultiSelectFilter
              options={inlineUniqueStatuses}
              selectedValues={selectedStatuses}
              onSelectionChange={setSelectedStatuses}
              placeholder="All"
            />
          </div>
        );
      case "createdAt":
        return (
          <div className="flex items-center gap-1">
            <SortableHeader field="created_at" sortField={sortField} sortDirection={sortDirection} onSort={handleSort}>
              {columnLabel}
            </SortableHeader>
            <DateRangeFilter
              startDate={createdDateRange.from}
              endDate={createdDateRange.to}
              onDateChange={(start, end) => setCreatedDateRange({ from: start, to: end })}
            />
          </div>
        );
      case "createdBy":
        return columnLabel;
      case "actions":
        return columnLabel;
      default:
        return columnLabel;
    }
  };

  // Render cell based on column key
  const renderCell = (task: Task & { computedStatus: string }, columnKey: string) => {
    switch (columnKey) {
      case "starred":
        return (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0"
            onClick={() => handleToggleStar(task.id)}
          >
            <Star
              className={cn(
                "h-4 w-4",
                task.is_starred ? "fill-yellow-400 text-yellow-400" : "text-muted-foreground"
              )}
            />
          </Button>
        );
      case "title":
        return (
          <div>
            <Button
              variant="link"
              className="h-auto p-0 font-medium justify-start"
              onClick={(e) => {
                e.stopPropagation();
                openTask(task.id);
              }}
            >
              {task.title}
            </Button>
            {boardMode === "active" && isLostLeadRevisitTask(task) && (
              <Badge className="mt-1 border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-50">Lost Lead Revisit</Badge>
            )}
            {task.description && (
              <div className="text-sm text-muted-foreground mt-1 line-clamp-1">
                {task.description}
              </div>
            )}
          </div>
        );
      case "type":
        return <Badge variant="outline">{getOptionLabel('tasks', 'type', task.type)}</Badge>;
      case "priority":
        const pLabel = getOptionLabel('tasks', 'priority', task.priority);
        return (
          <Badge
            variant="secondary"
            className={priorityStyles[task.priority]?.className || priorityStyles[pLabel]?.className || ""}
          >
            {pLabel}
          </Badge>
        );
      case "assignedTo":
        return (
          <div className="flex items-center gap-2">
            <User className="h-4 w-4" />
            <span className="text-sm">{getStaffDisplayName(task.assigned_to, staffMembers)}</span>
          </div>
        );
      case "relatedTo": {
        const entityType = task.related_entity_type?.toLowerCase();
        const entityId = task.related_entity_id;
        const leadId = task.lead_id;
        const leadData = leadId ? task.lead || leadById.get(leadId) : undefined;
        const linkedProfessionalId =
          entityType === "professional" ? entityId : null;

        return leadId ? (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => {
                if (leadId) {
                  void openLeadDetailById(leadId);
                }
              }}
              className="text-left p-1 -m-1 rounded transition-colors cursor-pointer group"
              title="View Lead Details"
            >
              <div className="flex items-center gap-2">
                <User className="h-3 w-3 text-primary shrink-0" />
                <span className="text-sm font-medium text-primary group-hover:underline truncate">
                  {leadData?.name || "View Lead"}
                </span>
              </div>
            </button>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Phone className="h-3 w-3 shrink-0" />
              <span className="-ml-1">
                <PhoneLink
                  phone={leadData?.phone}
                  className="inline-flex items-center rounded px-1 py-0.5 hover:bg-muted/50"
                />
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs">Lead</Badge>
              {linkedProfessionalId && (
                <button
                  type="button"
                  onClick={() => {
                    if (linkedProfessionalId) {
                      if (onProfessionalClick) onProfessionalClick(linkedProfessionalId);
                      else navigate(`/professionals?view=${linkedProfessionalId}`);
                    }
                  }}
                  title="View Professional Details"
                  className="text-muted-foreground hover:text-purple-600 cursor-pointer"
                >
                  <UserCheck className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        ) : entityType && entityId ? (
          <button
            onClick={() => {
              if (entityType === "lead" && entityId) {
                void openLeadDetailById(entityId);
              } else if ((entityType === "customer" || entityType === "customers") && entityId) {
                const customerData = entityId ? customerById.get(entityId) : undefined;
                if (customerData) {
                  if (isDesktopLayout) {
                    const result = openProfileWindow({
                      entityType: "customer",
                      entityId,
                      title: customerData.name,
                      subtitle:
                        customerData.phone || customerData.company_name || undefined,
                      mode: "view",
                    });
                    if (
                      result.status === "opened" ||
                      result.status === "focused" ||
                      result.status === "limit_reached"
                    ) {
                      return;
                    }
                  }
                  setSelectedCustomer(customerData);
                  setCustomerDetailOpen(true);
                }
              } else if (entityType === "professional" && entityId) {
                if (onProfessionalClick) {
                  onProfessionalClick(entityId);
                } else {
                  navigate(`/professionals?view=${entityId}`);
                }
              }
            }}
            className="text-left p-1 -m-1 rounded transition-colors cursor-pointer group"
            title={`View ${task.related_entity_type} Details`}
          >
            <div className="flex items-center gap-1">
              {(entityType === "customer" || entityType === "customers") ? (
                <Building2 className="h-3 w-3 text-emerald-600 shrink-0" />
              ) : entityType === "professional" ? (
                <UserCheck className="h-3 w-3 text-purple-600 shrink-0" />
              ) : (
                <User className="h-3 w-3 text-primary shrink-0" />
              )}
              <span className="text-sm font-medium text-primary group-hover:underline truncate">
                {entityType === "lead"
                  ? (task.lead?.name || (entityId ? leadById.get(entityId)?.name : undefined) || "View Details")
                  : (entityType === "customer" || entityType === "customers")
                    ? ((entityId ? customerById.get(entityId)?.name : undefined) || "View Details")
                    : entityType === "professional"
                      ? ((entityId ? professionalById.get(entityId)?.name : undefined) || "View Details")
                      : "View Details"}
              </span>
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              {(() => {
                let phone: string | null | undefined;
                if (entityType === "lead") {
                  phone = task.lead?.phone || (entityId ? leadById.get(entityId)?.phone : undefined);
                } else if (entityType === "customer" || entityType === "customers") {
                  phone = entityId ? customerById.get(entityId)?.phone : undefined;
                } else if (entityType === "professional") {
                  phone = entityId ? professionalById.get(entityId)?.phone : undefined;
                }
                return phone ? (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Phone className="h-3 w-3 shrink-0" />
                    <PhoneLink phone={phone} className="text-xs" />
                  </div>
                ) : null;
              })()}
            </div>
            <Badge variant="outline" className="text-xs capitalize mt-0.5">
              {entityType === "customers" ? "customer" : task.related_entity_type}
            </Badge>
          </button>
        ) : (
          <span className="text-muted-foreground">-</span>
        );
      }
      case "sitePlusCode": {
        const entityType = task.related_entity_type?.toLowerCase();
        const entityId = task.related_entity_id;
        const plusCodeFromLead = task.lead?.site_plus_code || null;
        const plusCodeFromCustomer =
          entityType === "customer" || entityType === "customers"
            ? (entityId ? customerById.get(entityId)?.site_plus_code || null : null)
            : null;
        const plusCodeFromProfessional =
          entityType === "professional"
            ? (entityId ? professionalById.get(entityId)?.site_plus_code || null : null)
            : null;

        const plusCode = plusCodeFromLead || plusCodeFromCustomer || plusCodeFromProfessional;
        return (
          <PlusCodeLink
            plusCode={plusCode}
            log={{
              leadId: task.lead_id || undefined,
              customerId: (entityType === "customer" || entityType === "customers") ? entityId || undefined : undefined,
              relatedEntityType: task.related_entity_type || undefined,
              relatedEntityId: entityId || undefined,
            }}
          />
        );
      }
      case "dueDate":
        return (
          <div className="space-y-1">
            <div className="flex items-center gap-1 text-sm">
              <CalendarIcon className="h-3 w-3" />
              {format(new Date(task.due_date), 'MMM dd, yyyy')}
            </div>
            {task.due_time && (
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <Clock className="h-3 w-3" />
                {task.due_time}
              </div>
            )}
          </div>
        );
      case "recurrence":
        return task.is_recurring ? (
          <div className="flex items-center gap-1">
            <Repeat className="h-3 w-3 text-blue-500" />
            <span className="text-xs text-muted-foreground capitalize">
              {task.recurrence_frequency || 'Recurring'}
            </span>
          </div>
        ) : (
          <span className="text-muted-foreground text-xs">-</span>
        );
      case "status":
        return (
          <Badge
            variant="secondary"
            className={statusStyles[task.computedStatus]?.className || ""}
          >
            {task.computedStatus}
          </Badge>
        );
      case "createdAt":
        return <span className="text-sm">{format(new Date(task.created_at), 'MMM dd, yyyy')}</span>;
      case "createdBy":
        return <span className="text-sm">{task.created_by}</span>;
      case "actions":
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {readOnly ? (
                isAdmin ? (
                  <DropdownMenuItem onClick={() => handleRestoreTask(task.id)}>
                    <Undo2 className="mr-2 h-4 w-4" />
                    Restore Task
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem disabled>
                    Admin access required to restore
                  </DropdownMenuItem>
                )
              ) : (
                <>
                  {task.status !== 'Completed' && (
                    <>
                      <DropdownMenuItem
                        onClick={() => handleCompleteTask(task.id)}
                        className="text-green-600"
                      >
                        <CheckCircle className="mr-2 h-4 w-4" />
                        Mark Complete
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-xs text-muted-foreground">Snooze</DropdownMenuLabel>
                      <DropdownMenuItem onClick={() => handleQuickSnooze(task.id, 1)}>
                        <AlarmClock className="mr-2 h-4 w-4" />
                        1 Hour
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => handleQuickSnooze(task.id, 4)}>
                        <AlarmClock className="mr-2 h-4 w-4" />
                        4 Hours
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => handleQuickSnooze(task.id, 24)}>
                        <AlarmClock className="mr-2 h-4 w-4" />
                        Tomorrow
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem onClick={() => handleToggleStar(task.id)}>
                    <Star className={cn("mr-2 h-4 w-4", task.is_starred && "fill-yellow-400 text-yellow-400")} />
                    {task.is_starred ? "Unstar" : "Star"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onEditTask?.(task)}>
                    <Edit className="mr-2 h-4 w-4" />
                    Edit Task
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => handleDeleteTask(task.id)}
                    className="text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      default:
        return "-";
    }
  };

  const hasActiveFilters = selectedTypes.length > 0 || selectedPriorities.length > 0 ||
    selectedAssignees.length > 0 || selectedStatuses.length > 0 || selectedLeadStatuses.length > 0 ||
    dueDateRange.from || dueDateRange.to || createdDateRange.from || createdDateRange.to || relatedToFilter || activeAdvancedRules.length > 0;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Related Entity Filter Banner */}
      {relatedToFilter && initialRelatedToName && (
        <div className="flex items-center gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <User className="h-4 w-4 text-blue-600" />
          <span className="text-sm font-medium text-blue-800">
            Showing tasks for: <strong>{initialRelatedToName}</strong>
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-blue-600 hover:text-blue-800 hover:bg-blue-100"
            onClick={() => {
              setRelatedToFilter(null);
              window.history.replaceState(null, '', '/tasks');
            }}
          >
            <X className="mr-1 h-3 w-3" /> Clear Filter
          </Button>
        </div>
      )}

      {/* Saved Filter Quick Access */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {savedFilters.map((filter) => {
          const count = getFilterCount(filter);
          const isActive = activeFilterId === filter.id;
          return (
            <Button
              key={filter.id}
              variant={isActive ? "default" : "outline"}
              size="sm"
              onClick={() => applyFilter(filter)}
              className="h-8 gap-2 rounded-md px-3 text-sm whitespace-nowrap"
            >
              {filter.name}
              <Badge
                variant="secondary"
                className={cn(
                  "min-w-[22px] justify-center border-none px-1.5 py-0.5 text-sm font-semibold tabular-nums",
                  isActive ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-foreground",
                )}
              >
                {count}
              </Badge>
            </Button>
          );
        })}
        {activeFilterId && (
          <Button variant="ghost" size="sm" onClick={clearFilters} className="text-xs text-red-600 whitespace-nowrap">
            <X className="mr-1 h-3 w-3" /> Clear Filter
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setEditingFilter(null);
              setFilterDialogOpen(true);
            }}
          >
            <Plus className="mr-1 h-3 w-3" /> Create Filter
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setManageFiltersDialogOpen(true)}
          >
            <FolderOpen className="mr-1 h-3 w-3" /> Manage Filters
          </Button>
        </div>
      </div>

      {/* Bulk Actions Bar - only show if user has bulk action permission */}
      {selectedTasks.length > 0 && canBulkAction("tasks") && !readOnly && (
        <div className="flex items-center gap-2 p-3 bg-primary/10 border border-primary/20 rounded-lg flex-wrap">
          <span className="text-sm font-semibold text-primary">{selectedTasks.length} selected</span>
          <div className="h-4 w-px bg-border" />

          {/* Primary Actions - require edit permission */}
          {canEdit("tasks") && (
            <>
              <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("complete")} className="bg-green-50 hover:bg-green-100 border-green-200">
                <CheckCircle className="mr-1 h-3 w-3 text-green-600" /> Complete
              </Button>
              <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("incomplete")}>
                <RefreshCw className="mr-1 h-3 w-3" /> Reopen
              </Button>
              <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("star")}>
                <Star className="mr-1 h-3 w-3 text-yellow-500" /> Star
              </Button>
              <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("unstar")}>
                <Star className="mr-1 h-3 w-3" /> Unstar
              </Button>

              <div className="h-4 w-px bg-border" />

              {/* Secondary Actions */}
              {hasPermission("tasks.assign") && (
                <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("assigned_to")}>
                  <Users className="mr-1 h-3 w-3" /> Reassign
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => openBulkActionDialog("reschedule")}>
                <CalendarIcon className="mr-1 h-3 w-3" /> Reschedule
              </Button>
            </>
          )}

          <Button variant="outline" size="sm" onClick={() => setBulkShareOpen(true)}>
            <Share2 className="mr-1 h-3 w-3" /> Share
          </Button>

          {/* More Actions Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                More <ChevronDown className="ml-1 h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {canEdit("tasks") && (
                <>
                  <DropdownMenuItem onClick={() => openBulkActionDialog("type")}>
                    <Tag className="mr-2 h-4 w-4" /> Change Task Type
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openBulkActionDialog("priority")}>
                    <ArrowUpDown className="mr-2 h-4 w-4" /> Change Priority
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openBulkActionDialog("status")}>
                    <CheckCircle className="mr-2 h-4 w-4" /> Change Status
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onClick={exportToExcel} disabled={isExporting}>
                {isExporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                {isExporting ? "Loading export..." : "Export Selected"}
              </DropdownMenuItem>
              {canDelete("tasks") && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => openBulkActionDialog("delete")}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="mr-2 h-4 w-4" /> Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <div className="ml-auto">
            <Button variant="ghost" size="sm" onClick={() => setSelectedTasks([])}>
              <X className="h-3 w-3 mr-1" /> Clear
            </Button>
          </div>
        </div>
      )}

      {/* Search, Filters, and Actions */}
      <div className="flex gap-4 items-center justify-between flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder="Search tasks by title, contact name..."
            className="pl-8"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="flex gap-2 items-center">
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
          </Button>

          {hasActiveFilters && (
            <Button variant="outline" size="sm" onClick={() => setFilterDialogOpen(true)}>
              <Save className="mr-1 h-4 w-4" /> Save Filter
            </Button>
          )}

          <Button variant="outline" size="sm" onClick={clearFilters} disabled={!hasActiveFilters}>
            <SlidersHorizontal className="mr-1 h-4 w-4" /> Clear Filters
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setColumnManagerOpen(true)}
            title="Manage Columns"
          >
            <Settings className="mr-1 h-4 w-4" /> Columns
          </Button>

          <Button onClick={exportToExcel} variant="outline" size="sm" disabled={isExporting}>
            {isExporting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Download className="mr-1 h-4 w-4" />}
            {isExporting ? "Loading..." : "Export"}
          </Button>
        </div>
      </div>

      {/* Tasks Table */}
      <ScrollableTableContainer>
        <table className="w-full caption-bottom text-sm">
          <TableHeader className="sticky top-0 z-20 bg-background">
            <TableRow className="border-b-2 border-border shadow-sm">
              <TableHead className="w-[40px] bg-background sticky top-0">
                <Checkbox
                  checked={selectedTasks.length === filteredTasks.length && filteredTasks.length > 0}
                  onCheckedChange={(checked) => handleSelectAll(!!checked)}
                />
              </TableHead>
              {visibleColumns.map((column) => (
                <TableHead key={column.key} className="bg-background sticky top-0">
                  {renderTableHeader(column.key, column.label)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredTasks.map((task) => (
              <TableRow key={task.id} className={selectedTasks.includes(task.id) ? "bg-muted/50" : ""}>
                <TableCell>
                  <Checkbox
                    checked={selectedTasks.includes(task.id)}
                    onCheckedChange={(checked) => handleSelectTask(task.id, !!checked)}
                  />
                </TableCell>
                {visibleColumns.map((column) => (
                  <TableCell key={column.key}>
                    {renderCell(task, column.key)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </table>
      </ScrollableTableContainer>

      {filteredTasks.length === 0 && (
        <div className="text-center py-8 text-muted-foreground">
          No tasks found matching your filters.
        </div>
      )}

      {/* Bulk Action Dialog */}
      <Dialog open={bulkActionDialogOpen} onOpenChange={(open) => {
        // Never close mid-flight via Esc/overlay — the submit lock owns the
        // dialog lifecycle until the batch settles.
        if (bulkActionSubmitting) return;
        setBulkActionDialogOpen(open);
        if (!open) {
          setBulkActionType("");
          setBulkActionValue("");
          resetBulkRescheduleFields();
        } else {
          resetBulkRescheduleFields();
        }
      }}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>
              {bulkActionType === "delete" ? "Delete Tasks" :
               bulkActionType === "reschedule" ? "Reschedule Tasks" :
               bulkActionType === "type" ? "Change Task Type" :
               bulkActionType === "priority" ? "Change Priority" :
               bulkActionType === "status" ? "Change Status" :
               bulkActionType === "assigned_to" ? "Reassign Tasks" : "Bulk Update"}
            </DialogTitle>
            <DialogDescription>
              {bulkActionType === "delete"
                ? `Are you sure you want to delete ${selectedTasks.length} tasks? This cannot be undone.`
                : `Update ${selectedTasks.length} selected tasks`}
            </DialogDescription>
          </DialogHeader>

          {bulkActionType !== "delete" && (
            <div className="space-y-4">
              {bulkActionType === "status" && (
                <div className="space-y-2">
                  <Label>New Status</Label>
                  <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent className="z-[200]">
                      <SelectItem value="Pending">Pending</SelectItem>
                      <SelectItem value="In Progress">In Progress</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Tasks must be completed individually via Complete so outcomes,
                    recurring rules, and Deal Ready automations run.
                  </p>
                </div>
              )}

              {bulkActionType === "priority" && (
                <div className="space-y-2">
                  <Label>New Priority</Label>
                  <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select priority" />
                    </SelectTrigger>
                    <SelectContent className="z-[200]">
                      {inlineUniquePriorities
                        .filter((priority) => priority !== UNSPECIFIED_FILTER_VALUE)
                        .map(priority => (
                          <SelectItem key={priority} value={priority}>
                            {getOptionLabel('tasks', 'priority', priority)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {bulkActionType === "type" && (
                <div className="space-y-2">
                  <Label>New Task Type</Label>
                  <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select task type" />
                    </SelectTrigger>
                    <SelectContent className="z-[200]">
                      {inlineUniqueTypes
                        .filter((type) => type !== UNSPECIFIED_FILTER_VALUE)
                        .map(type => (
                          <SelectItem key={type} value={type}>
                            {getOptionLabel('tasks', 'type', type)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {bulkActionType === "assigned_to" && (
                <div className="space-y-2">
                  <Label>Assign To</Label>
                  <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select team member" />
                    </SelectTrigger>
                    <SelectContent className="z-[200]">
                      {staffMembers
                        .filter((s) => Boolean(s.name) && s.name !== UNASSIGNED_FILTER_VALUE)
                        .map((s) => (
                          <SelectItem key={s.id || s.email || s.name} value={s.name}>
                            {getStaffDisplayName(s.name, staffMembers) || s.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {bulkActionType === "reschedule" && (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <p className="text-sm font-medium">
                      Rescheduling {bulkReschedulePartition.eligible.length} open task(s)
                    </p>
                    {bulkReschedulePartition.skippedTerminal.length > 0 && (
                      <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        {bulkReschedulePartition.skippedTerminal.length} completed/cancelled/suspended/deleted task(s) in your selection will be skipped.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label>New Due Date *</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full justify-start text-left font-normal">
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {bulkRescheduleDate ? format(bulkRescheduleDate, "PPP") : "Pick a date"}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar
                          mode="single"
                          selected={bulkRescheduleDate}
                          onSelect={setBulkRescheduleDate}
                          initialFocus
                        />
                      </PopoverContent>
                    </Popover>
                  </div>

                  <div className="space-y-2">
                    <Label>Due Time</Label>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Bulk reschedule time mode">
                      <label className={cn(
                        "flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm",
                        bulkRescheduleTimeMode === "keep" && "border-primary bg-primary/5",
                      )}>
                        <input
                          type="radio"
                          name="bulk-reschedule-time-mode"
                          value="keep"
                          checked={bulkRescheduleTimeMode === "keep"}
                          onChange={() => setBulkRescheduleTimeMode("keep")}
                          className="mt-0.5"
                        />
                        <span>
                          <span className="block font-medium">Keep original time</span>
                          <span className="block text-xs text-muted-foreground">Preserve each task's current due time.</span>
                        </span>
                      </label>
                      <label className={cn(
                        "flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm",
                        bulkRescheduleTimeMode === "set" && "border-primary bg-primary/5",
                      )}>
                        <input
                          type="radio"
                          name="bulk-reschedule-time-mode"
                          value="set"
                          checked={bulkRescheduleTimeMode === "set"}
                          onChange={() => setBulkRescheduleTimeMode("set")}
                          className="mt-0.5"
                        />
                        <span>
                          <span className="block font-medium">Set new time</span>
                          <span className="block text-xs text-muted-foreground">Apply one time to every eligible task.</span>
                        </span>
                      </label>
                    </div>
                    {bulkRescheduleTimeMode === "set" && (
                      <Input
                        type="time"
                        value={bulkRescheduleTime}
                        onChange={(event) => setBulkRescheduleTime(event.target.value)}
                        aria-label="New due time"
                      />
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label>Reason for Rescheduling *</Label>
                    <Textarea
                      value={bulkRescheduleReason}
                      onChange={(event) => setBulkRescheduleReason(event.target.value)}
                      placeholder="Why are these tasks being rescheduled?"
                      rows={3}
                    />
                    <p className="text-xs text-muted-foreground">
                      A reason is required and will be saved in each task's reschedule history.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" disabled={bulkActionSubmitting} onClick={() => {
              setBulkActionDialogOpen(false);
              setBulkActionType("");
              setBulkActionValue("");
              resetBulkRescheduleFields();
            }}>
              Cancel
            </Button>
            <Button
              variant={bulkActionType === "delete" ? "destructive" : "default"}
              onClick={handleBulkAction}
              disabled={
                bulkActionSubmitting ||
                (bulkActionType === "reschedule" && (
                  bulkReschedulePartition.eligible.length === 0 ||
                  !bulkRescheduleDate ||
                  bulkRescheduleReason.trim().length === 0 ||
                  (bulkRescheduleTimeMode === "set" && !bulkRescheduleTime)
                )) ||
                (["status", "priority", "type", "assigned_to"].includes(bulkActionType) && !bulkActionValue)
              }
            >
              {bulkActionType === "delete" ? "Delete" :
               bulkActionType === "reschedule" ? "Reschedule" : "Update"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Save Filter Dialog - Use new TaskSavedFilterDialog */}
      <TaskSavedFilterDialog
        open={filterDialogOpen}
        onOpenChange={setFilterDialogOpen}
        onSave={addFilter}
        onUpdate={updateFilter}
        editingFilter={editingFilter}
        uniqueTypes={uniqueTypes}
        uniqueAssignedTo={uniqueAssignees}
        uniqueStatuses={uniqueStatuses}
        uniquePriorities={uniquePriorities}
        uniqueLeadStatuses={uniqueLeadStatuses}
      />

      {/* Manage Filters Dialog */}
      <TaskManageFiltersDialog
        open={manageFiltersDialogOpen}
        onOpenChange={setManageFiltersDialogOpen}
        filters={savedFilters}
        onEdit={(filter) => {
          setEditingFilter(filter);
          setManageFiltersDialogOpen(false);
          setFilterDialogOpen(true);
        }}
        onDelete={removeSavedFilter}
        getFilterCount={getFilterCount}
      />

      {(() => {
        const shareItems = selectedTasks.map((id) => ({
          id,
          label: tasks.find((task) => task.id === id)?.title || "Task",
        }));
        const actorName = String(profile?.full_name ?? "").trim().toLowerCase();
        const actorEmail = String(profile?.email ?? "").trim().toLowerCase();
        const actorId = String(user?.id ?? "").trim().toLowerCase();
        const matchesActor = (value: string | null | undefined) => {
          const normalized = String(value ?? "").trim().toLowerCase();
          return normalized.length > 0 && (normalized === actorName || normalized === actorEmail || normalized === actorId);
        };
        const selectedTaskRows = tasks.filter((task) => selectedTasks.includes(task.id));
        const canGrant = selectedTaskRows.length > 0 && selectedTaskRows.every((task) => {
          const linkedLeadId = task.lead_id ?? (isEntityTypeMatch(task.related_entity_type, "lead") ? task.related_entity_id : null);
          const leadAssignedTo =
            leads.find((item) => item.id === linkedLeadId)?.assigned_to ??
            (task as { lead?: { assigned_to?: string | null } | null }).lead?.assigned_to;
          return canActorGrantShareAccess({
            actor: {
              role,
              isActive: true,
              isLeadOwner: matchesActor(leadAssignedTo),
              isTaskAssignee: matchesActor(task.assigned_to),
              isTaskCreator: matchesActor(task.created_by),
            },
            entityType: "task",
            isLeadLinkedTask: Boolean(linkedLeadId),
          });
        });
        return (
          <ShareCrmDialog
            open={bulkShareOpen}
            onOpenChange={setBulkShareOpen}
            entityType="task"
            items={shareItems}
            canGrantAccess={canGrant}
            onShared={() => setSelectedTasks([])}
          />
        );
      })()}

      {/* Lead Detail View Modal */}
      <LeadDetailView
        lead={selectedLead}
        open={leadDetailOpen}
        onOpenChange={setLeadDetailOpen}
      />

      {/* Customer Detail View Modal */}
      <CustomerDetailView
        customer={selectedCustomer}
        open={customerDetailOpen}
        onOpenChange={setCustomerDetailOpen}
      />

      {/* Column Manager Dialog */}
      <ColumnManagerDialog
        open={columnManagerOpen}
        onOpenChange={setColumnManagerOpen}
        columns={columns}
        onSave={savePreferences}
        onReset={resetToDefaults}
        saving={savingPrefs}
      />
    </div>
  );
}
