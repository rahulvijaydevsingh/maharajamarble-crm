import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { formatDateOnlyLocal, parseCalendarDateLocal } from "@/lib/dateRange";
import { buildDynamicFilterOptions } from "@/lib/filterOptions";
import { filterOptionLabel } from "@/lib/filterOptionLabels";
import { isManualLeadStatusSelectable, MANUAL_WON_BLOCKED_HINT } from "@/lib/leadStatusOptions";
import { buildAssigneeFilterOptions, UNASSIGNED_FILTER_VALUE } from "@/lib/staffIdentity";
import { evaluateSavedFilter, normalizeSavedFilterConfig } from "@/lib/savedFilterEvaluation";
import { useNavigate, useSearchParams } from "react-router-dom";
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Calendar } from "@/components/ui/calendar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { 
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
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
import { 
  Edit, 
  MoreHorizontal, 
  Phone, 
  Search, 
  Settings,
  Download,
  Calendar as CalendarIcon,
  Clock,
  Filter,
  Plus,
  FileText,
  UserPlus,
  List,
  LayoutGrid,
  Loader2,
  RefreshCw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Trash2,
  Users,
  Tag,
  CheckCircle,
  Save,
  X,
  SlidersHorizontal,
  Eye,
  RotateCcw,
  ClipboardList
} from "lucide-react";
import { cn } from "@/lib/utils";
import { addDays, format, startOfToday } from "date-fns";
// EditLeadDialog removed - now using LeadDetailView with EditSmartLeadForm
import { AddToCustomerDialog } from "./actions/AddToCustomerDialog";
import { LeadKanbanView } from "./LeadKanbanView";
import { LeadDetailView } from "./LeadDetailView";
import { LeadsTableContainer } from "./LeadsTableContainer";
import { SavedFilterDialog } from "./filters/SavedFilterDialog";
import { ManageFiltersDialog } from "./filters/ManageFiltersDialog";
import { AddTaskDialog } from "@/components/tasks/AddTaskDialog";
import { DESIGNATIONS } from "@/constants/leadConstants";
import { AddQuotationDialog } from "@/components/quotations/AddQuotationDialog";
import { Lead, useLeads } from "@/hooks/useLeads";
import { useDeletedLeads } from "@/hooks/useDeletedLeads";
import { useTasks } from "@/hooks/useTasks";
import { usePendingTasksByLead, LeadPendingTasks } from "@/hooks/usePendingTasksByLead";
import { useSavedFilters, SavedFilter, FilterConfig } from "@/hooks/useSavedFilters";
import { useTablePreferences } from "@/hooks/useTablePreferences";
import { useToast } from "@/hooks/use-toast";
import { useCustomers } from "@/hooks/useCustomers";
import { usePermissions } from "@/hooks/usePermissions";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { getStaffDisplayName } from "@/lib/kitHelpers";
import { ColumnManagerDialog } from "@/components/shared/ColumnManagerDialog";
import { AdvancedRule } from "@/lib/filterRuleEngine";
import { ScrollableTableContainer } from "@/components/shared/ScrollableTableContainer";
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import {
  DESKTOP_MIN_LAYOUT_WIDTH,
  useDesktopWindow,
} from '@/contexts/DesktopWindowContext';
import { extractReferredBy } from '@/lib/referredBy';
import { BulkCollaborateDialog } from '@/components/leads/BulkCollaborateDialog';
import { ShareCrmDialog } from '@/components/shared/ShareCrmDialog';
import { canActorGrantShareAccess } from '@/lib/crmShare';
import { useAuth } from '@/contexts/AuthContext';
import { Share2 } from 'lucide-react';

const COLUMN_VISIBILITY_KEY = "leads_column_visibility";

const DEFAULT_COLUMN_VISIBILITY: ColumnVisibility = {
  name: true,
  phone: true,
  email: true,
  address: false,
  source: true,
  assignedTo: true,
  status: true,
  priority: true,
  createdDate: true,
  createdBy: true,
  lastFollowUp: true,
  nextFollowUp: true,
  materials: true,
  notes: false,
  constructionStage: false,
  estimatedQty: false,
  designation: false,
  pendingTasks: true,
};

interface ColumnVisibility {
  name: boolean;
  phone: boolean;
  email: boolean;
  address: boolean;
  source: boolean;
  assignedTo: boolean;
  status: boolean;
  priority: boolean;
  createdDate: boolean;
  createdBy: boolean;
  lastFollowUp: boolean;
  nextFollowUp: boolean;
  materials: boolean;
  notes: boolean;
  constructionStage: boolean;
  estimatedQty: boolean;
  designation: boolean;
  pendingTasks: boolean;
}

interface DateRange {
  from: Date | undefined;
  to: Date | undefined;
}

type SortDirection = "asc" | "desc" | null;
type SortField = "name" | "phone" | "email" | "status" | "priority" | "assigned_to" | "created_at" | "next_follow_up" | "last_follow_up" | "created_by" | "tasks" | null;

// Constants for statuses and priorities
const statuses: Record<string, { label: string; className: string }> = {
  'new': { label: 'New', className: 'bg-blue-50 text-blue-600 hover:bg-blue-50' },
  'in-progress': { label: 'In Progress', className: 'bg-yellow-50 text-yellow-600 hover:bg-yellow-50' },
  'quoted': { label: 'Quoted', className: 'bg-purple-50 text-purple-600 hover:bg-purple-50' },
  'deal_ready': { label: 'Deal Ready', className: 'bg-teal-50 text-teal-700 hover:bg-teal-50' },
  'won': { label: 'Won', className: 'bg-green-50 text-green-600 hover:bg-green-50' },
  'pending_lost': { label: 'Pending Approval', className: 'bg-violet-50 text-violet-600 hover:bg-violet-50' },
  'lost': { label: 'Lost', className: 'bg-red-50 text-red-600 hover:bg-red-50' },
  'deleted': { label: 'Deleted', className: 'bg-gray-50 text-gray-500 hover:bg-gray-50' },
};

const priorities = {
  1: { label: 'Very High', color: 'text-red-600' },
  2: { label: 'High', color: 'text-orange-600' },
  3: { label: 'Medium', color: 'text-yellow-600' },
  4: { label: 'Low', color: 'text-blue-600' },
  5: { label: 'Very Low', color: 'text-gray-600' }
};

type UserRole = "Admin" | "Manager" | "Sales";

interface EnhancedLeadTableProps {
  onEditLead: (lead: Lead) => void;
}

export function EnhancedLeadTable({ onEditLead }: EnhancedLeadTableProps) {
  const { openProfileWindow, viewport } = useDesktopWindow();
  const isDesktopLayout = viewport.width >= DESKTOP_MIN_LAYOUT_WIDTH;
  const { role, profile, user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { getFieldOptions, getOptionLabel } = useControlPanelSettings();
  const { leads, loading, updateLead, refetch } = useLeads();
  const { softDeleteLead } = useDeletedLeads();
  const { getLeadTasks, refetch: refetchTasks } = usePendingTasksByLead();
  const { filters: savedFilters, addFilter, updateFilter, deleteFilter: removeSavedFilter } = useSavedFilters("leads");
  const { 
    columns, 
    visibleColumns, 
    saving: savingPrefs, 
    savePreferences, 
    resetToDefaults 
  } = useTablePreferences("leads");
  const { addCustomer } = useCustomers();
  const { toast } = useToast();
  const { canEdit, canDelete, canBulkAction, hasPermission } = usePermissions();
  const { staffMembers } = useActiveStaff();
  const { addTask, tasks } = useTasks();
  
  const [viewMode, setViewMode] = useState<"list" | "kanban">(() => {
    return (sessionStorage.getItem("leadViewMode") as "list" | "kanban") || "list";
  });
  
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [assignedToFilter, setAssignedToFilter] = useState<string[]>([]);
  const [sourceFilter, setSourceFilter] = useState<string[]>([]);
  const [priorityFilter, setPriorityFilter] = useState<string[]>([]);
  const [materialsFilter, setMaterialsFilter] = useState<string[]>([]);
  const [constructionStageFilter, setConstructionStageFilter] = useState<string[]>([]);
  const [createdByFilter, setCreatedByFilter] = useState<string[]>([]);
  const [designationFilter, setDesignationFilter] = useState<string[]>([]);
  const [createdDateRange, setCreatedDateRange] = useState<DateRange>({ from: undefined, to: undefined });
  const [lastFollowUpRange, setLastFollowUpRange] = useState<DateRange>({ from: undefined, to: undefined });
  const [nextFollowUpRange, setNextFollowUpRange] = useState<DateRange>({ from: undefined, to: undefined });
  const [tasksFilter, setTasksFilter] = useState<string[]>([]);
  const [selectedLeads, setSelectedLeads] = useState<string[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [columnManagerOpen, setColumnManagerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  
  // Sorting state
  const [sortField, setSortField] = useState<SortField>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);
  
  // Active saved filter
  const [activeFilterId, setActiveFilterId] = useState<string | null>(null);
  const [activeAdvancedRules, setActiveAdvancedRules] = useState<AdvancedRule[]>([]);
  
  // Filter dialogs
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const [manageFiltersDialogOpen, setManageFiltersDialogOpen] = useState(false);
  const [editingFilter, setEditingFilter] = useState<SavedFilter | null>(null);
  
  // Bulk action dialog
  const [bulkActionDialogOpen, setBulkActionDialogOpen] = useState(false);
  const [bulkActionType, setBulkActionType] = useState<string>("");
  const [bulkActionValue, setBulkActionValue] = useState("");
  const [bulkTaskDialogOpen, setBulkTaskDialogOpen] = useState(false);
  const [bulkCollaborateOpen, setBulkCollaborateOpen] = useState(false);
  
  // Pending tasks popover
  const [tasksPopoverLeadId, setTasksPopoverLeadId] = useState<string | null>(null);
  
  // Load column visibility from localStorage
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibility>(() => {
    try {
      const saved = localStorage.getItem(COLUMN_VISIBILITY_KEY);
      if (saved) {
        return { ...DEFAULT_COLUMN_VISIBILITY, ...JSON.parse(saved) };
      }
    } catch (e) {
      console.error("Error loading column visibility:", e);
    }
    return DEFAULT_COLUMN_VISIBILITY;
  });

  // Dialog states
  // editDialogOpen removed - now using LeadDetailView with edit mode
  const [followUpDialogOpen, setFollowUpDialogOpen] = useState(false);
  const [detailInitialTab, setDetailInitialTab] = useState<string | undefined>(undefined);
  const [quotationDialogOpen, setQuotationDialogOpen] = useState(false);
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false);
  const [detailViewOpen, setDetailViewOpen] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);

  const currentUserRole: UserRole = "Admin" as UserRole;

  // Save column visibility to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_VISIBILITY_KEY, JSON.stringify(columnVisibility));
    } catch (e) {
      console.error("Error saving column visibility:", e);
    }
  }, [columnVisibility]);

  // Apply default filter on load
  useEffect(() => {
    const defaultFilter = savedFilters.find(f => f.is_default);
    if (defaultFilter && !activeFilterId) {
      applyFilter(defaultFilter);
    }
  }, [savedFilters]);

  const retriedViewId = useRef<string | null>(null);
  const failedViewId = useRef<string | null>(null);

  // Handle ?view=, ?selected=, or ?edit= URL parameters to open lead detail view.
  useEffect(() => {
    const explicitViewId = searchParams.get("view") || searchParams.get("selected");
    const editLeadId = searchParams.get("edit");
    const viewLeadId = explicitViewId || editLeadId;
    const viewTab = searchParams.get("tab");
    const isEditDeepLink = !explicitViewId && Boolean(editLeadId);

    if (!viewLeadId) {
      retriedViewId.current = null;
      failedViewId.current = null;
      return;
    }

    const leadToView = leads.find((lead) => lead.id === viewLeadId);
    if (leadToView) {
      retriedViewId.current = null;
      failedViewId.current = null;
      if (isDesktopLayout) {
        const result = openProfileWindow({
          entityType: "lead",
          entityId: leadToView.id,
          title: leadToView.name,
          subtitle: leadToView.phone || leadToView.site_location || undefined,
          mode: isEditDeepLink ? "edit" : "view",
          initialTab: viewTab || undefined,
          isArchived: leadToView.status === "lost",
        });
        if (result.status === "opened" || result.status === "focused") {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete("view");
          nextParams.delete("selected");
          nextParams.delete("edit");
          nextParams.delete("tab");
          setSearchParams(nextParams, { replace: true });
          return;
        }
      }
      setSelectedLead(leadToView);
      setDetailInitialTab(viewTab || undefined);
      setDetailViewOpen(true);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("view");
      nextParams.delete("selected");
      nextParams.delete("edit");
      nextParams.delete("tab");
      setSearchParams(nextParams, { replace: true });
      return;
    }

    // Do not fail while the initial or a subsequent fetch is still in flight.
    if (loading) return;

    // Give newly-created leads one fresh fetch before treating the URL as stale.
    if (retriedViewId.current !== viewLeadId && typeof refetch === "function") {
      retriedViewId.current = viewLeadId;
      void refetch();
      return;
    }

    if (failedViewId.current !== viewLeadId) {
      failedViewId.current = viewLeadId;
      toast({
        title: "Lead not available",
        description: "This lead is no longer available. It may have been deleted or converted.",
        variant: "destructive",
      });
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("view");
    nextParams.delete("selected");
    nextParams.delete("edit");
    nextParams.delete("tab");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, leads, loading, refetch, setSearchParams, toast, isDesktopLayout, openProfileWindow]);

  // Reset column visibility to defaults
  const resetColumnVisibility = useCallback(() => {
    setColumnVisibility(DEFAULT_COLUMN_VISIBILITY);
    toast({ title: "Column settings reset to defaults" });
  }, [toast]);

  // Get unique values for filters
  // Keep observed database values (including blanks) separate from inline option lists.
  const uniqueSources = useMemo(
    () => Array.from(new Set(leads.map((lead) => lead.source ?? ""))),
    [leads],
  );
  const uniqueMaterials = useMemo(
    () => Array.from(new Set(leads.flatMap((lead) => (lead.material_interests as string[]) || []))),
    [leads],
  );
  const uniqueCreatedBy = useMemo(
    () => Array.from(new Set(leads.map((lead) => lead.created_by).filter(Boolean))),
    [leads],
  );
  const uniqueStatuses = useMemo(
    () => Array.from(new Set(leads.map((lead) => lead.status ?? ""))),
    [leads],
  );
  const uniquePriorities = useMemo(
    () => Array.from(new Set(leads.map((lead) => String(lead.priority ?? "")))),
    [leads],
  );
  const uniqueDesignations = useMemo(
    () => Array.from(new Set(leads.map((lead) => lead.designation ?? ""))),
    [leads],
  );
  const uniqueConstructionStages = useMemo(
    () => Array.from(new Set(leads.map((lead) => lead.construction_stage ?? ""))),
    [leads],
  );
  const inlineUniqueSources = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("leads", "source"), uniqueSources, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueSources],
  );
  const inlineUniqueMaterials = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("leads", "material_interests"), uniqueMaterials, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueMaterials],
  );
  const inlineUniqueDesignations = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("leads", "designation"), uniqueDesignations, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueDesignations],
  );
  const inlineUniqueConstructionStages = useMemo(
    () => buildDynamicFilterOptions(getFieldOptions("leads", "construction_stage"), uniqueConstructionStages, { includeUnspecified: true }).map((option) => option.value),
    [getFieldOptions, uniqueConstructionStages],
  );
  const inlineStatusOptions = useMemo(
    () => buildDynamicFilterOptions(
      [...getFieldOptions("leads", "status"), ...Object.entries(statuses).map(([value, option]) => ({ value, label: option.label }))],
      uniqueStatuses,
      { includeUnspecified: true },
    ),
    [getFieldOptions, uniqueStatuses],
  );
  const inlineStatuses: Record<string, { label: string; className: string }> = Object.fromEntries(
    inlineStatusOptions.map((option) => [
      option.value,
      {
        label: option.label,
        className: statuses[option.value]?.className || "bg-gray-50 text-gray-600 hover:bg-gray-50",
      },
    ]),
  );
  const inlinePriorityOptions = useMemo(
    () => buildDynamicFilterOptions(
      [...getFieldOptions("leads", "priority"), ...Object.entries(priorities).map(([value, option]) => ({ value, label: option.label }))],
      uniquePriorities,
      { includeUnspecified: true },
    ),
    [getFieldOptions, uniquePriorities],
  );
  const inlinePriorities = Object.fromEntries(
    inlinePriorityOptions.map((option) => [
      option.value,
      {
        label: option.label,
        color: priorities[Number(option.value) as keyof typeof priorities]?.color || "text-gray-600",
      },
    ]),
  ) as Record<number, { label: string; color: string }>;

  const designationLabel = useCallback((key: string): string => {
    return getOptionLabel("leads", "designation", key);
  }, [getOptionLabel]);

  // Build staff-based creator display map
  const createdByDisplayMap = useMemo(() => {
    const displayMap = new Map<string, string>();
    for (const email of uniqueCreatedBy || []) {
      if (!email) continue;
      const lower = email.toLowerCase();
      const staffMatch = (staffMembers || []).find(
        s => s.email && s.email.toLowerCase() === lower
      );
      displayMap.set(email, staffMatch?.name || email);
    }
    return displayMap;
  }, [uniqueCreatedBy, staffMembers]);

  // Canonical staff-name values are resolved against stored email/UUID aliases at evaluation time.
  const { uniqueAssignedTo, uniqueAssignedToOptions, assigneeDisplayMap } = useMemo(() => {
    const options = buildAssigneeFilterOptions(leads, staffMembers).map((option) => ({
      ...option,
      label: option.value === UNASSIGNED_FILTER_VALUE
        ? option.label
        : getStaffDisplayName(option.value, staffMembers) || option.label,
    }));
    if (!options.some((option) => option.value === UNASSIGNED_FILTER_VALUE)) {
      options.push({ value: UNASSIGNED_FILTER_VALUE, label: "Unassigned" });
    }
    return {
      uniqueAssignedTo: options.map((option) => option.value),
      uniqueAssignedToOptions: options,
      assigneeDisplayMap: new Map(options.map((option) => [option.value, option.label])),
    };
  }, [leads, staffMembers]);

  const getLeadTaskTypes = useCallback((leadId: string): string[] => {
    return Array.from(new Set(
      tasks
        .filter((task) =>
          task.lead_id === leadId ||
          (task.related_entity_type === "lead" && task.related_entity_id === leadId)
        )
        .map((task) => task.type)
        .filter((type): type is string => Boolean(type))
    ));
  }, [tasks]);

  // Filter and sort leads
  const matchesLeadSavedFilter = (lead: (typeof leads)[number], config: Partial<FilterConfig>) =>
    evaluateSavedFilter(lead as Record<string, any>, config, "leads", { staffMembers, getLeadTasks, getLeadTaskTypes });

  const filteredLeads = useMemo(() => {
    const liveConfig: Partial<FilterConfig> = {
      statusFilter, assignedToFilter, sourceFilter, priorityFilter, materialsFilter,
      constructionStageFilter, createdByFilter, designationFilter,
      createdDateRange: {
        from: createdDateRange.from ? formatDateOnlyLocal(createdDateRange.from) : null,
        to: createdDateRange.to ? formatDateOnlyLocal(createdDateRange.to) : null,
      },
      lastFollowUpDateRange: {
        from: lastFollowUpRange.from ? formatDateOnlyLocal(lastFollowUpRange.from) : null,
        to: lastFollowUpRange.to ? formatDateOnlyLocal(lastFollowUpRange.to) : null,
      },
      nextFollowUpDateRange: {
        from: nextFollowUpRange.from ? formatDateOnlyLocal(nextFollowUpRange.from) : null,
        to: nextFollowUpRange.to ? formatDateOnlyLocal(nextFollowUpRange.to) : null,
      },
      tasksFilter, advancedRules: activeAdvancedRules,
    };
    let result = leads.filter((lead) => {
      const searchMatch = searchTerm.length < 2 ||
        lead.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        lead.phone.includes(searchTerm) ||
        (lead.email || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
        (lead.address || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
        (lead.notes || "").toLowerCase().includes(searchTerm.toLowerCase());
      return searchMatch && matchesLeadSavedFilter(lead, liveConfig);
    });
    if (sortField && sortDirection) {
      result = [...result].sort((a, b) => {
        let aVal: any;
        let bVal: any;
        if (sortField === "tasks") {
          aVal = getLeadTasks(a.id).total;
          bVal = getLeadTasks(b.id).total;
        } else {
          aVal = a[sortField];
          bVal = b[sortField];
        }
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
  }, [leads, searchTerm, statusFilter, assignedToFilter, sourceFilter, priorityFilter, materialsFilter,
      constructionStageFilter, createdByFilter, designationFilter, createdDateRange, lastFollowUpRange,
      nextFollowUpRange, tasksFilter, sortField, sortDirection, getLeadTasks, getLeadTaskTypes,
      activeAdvancedRules, staffMembers]);

  const savedFilterCounts = useMemo(
    () => new Map(
      savedFilters.map((filter) => [
        filter.id,
        leads.filter((lead) =>
          matchesLeadSavedFilter(lead, normalizeSavedFilterConfig(filter.filter_config, "leads")),
        ).length,
      ]),
    ),
    [savedFilters, leads, staffMembers, getLeadTasks, getLeadTaskTypes],
  );

  const getFilterCount = (filter: SavedFilter): number =>
    savedFilterCounts.get(filter.id) ?? 0;


  const handleViewModeChange = (mode: "list" | "kanban") => {
    setViewMode(mode);
    sessionStorage.setItem("leadViewMode", mode);
  };

  const handleSelectAll = (checked: boolean) => {
    setSelectedLeads(checked ? filteredLeads.map(lead => lead.id) : []);
  };

  const handleSelectLead = (leadId: string, checked: boolean) => {
    setSelectedLeads(prev => 
      checked ? [...prev, leadId] : prev.filter(id => id !== leadId)
    );
  };

  const toggleColumnVisibility = (column: keyof ColumnVisibility) => {
    setColumnVisibility(prev => ({ ...prev, [column]: !prev[column] }));
  };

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
    await Promise.all([refetch(), refetchTasks()]);
    setRefreshing(false);
    toast({ title: "Data refreshed" });
  };

  const handleExport = async (format: 'excel' | 'csv' | 'pdf') => {
    setIsExporting(true);
    try {
      const { exportLeads } = await import("@/lib/exportLeads");
      const leadsToExport = selectedLeads.length > 0
        ? filteredLeads.filter(l => selectedLeads.includes(l.id))
        : filteredLeads;

      const taskData: { [leadId: string]: { total: number; overdue: number; pending: number } } = {};
      leadsToExport.forEach(lead => {
        const info = getLeadTasks(lead.id);
        taskData[lead.id] = { total: info.total, overdue: info.overdue, pending: info.upcoming };
      });

      const result = await exportLeads(leadsToExport, {
        scope: selectedLeads.length > 0 ? 'selected' : 'filtered',
        format,
        columns: ['name', 'phone', 'email', 'status', 'assignedTo', 'source', 'address', 'priority', 'nextFollowUp', 'createdDate', 'materials', 'designation', 'firmName', 'notes'],
        includeTaskStatus: true,
        includeLastFollowUp: true,
        includeTimestamp: true,
      }, taskData);

      if (result.error) {
        toast({ title: "Export failed", description: result.error, variant: "destructive" });
      } else {
        toast({
          title: "Export complete",
          description: `Exported ${result.rowCount} leads as ${format.toUpperCase()}.`,
        });
      }
    } catch (error) {
      console.error("Export error:", error);
      toast({
        title: "Export unavailable",
        description: "Could not load the export tool. Please check your connection and try again.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleLeadUpdate = async (id: string, updates: Partial<Lead>) => {
    try {
      await updateLead(id, updates as any);
    } catch (error) {
      console.error("Failed to update lead:", error);
    }
  };

  const applyFilter = (filter: SavedFilter) => {
    const config = normalizeSavedFilterConfig(filter.filter_config, "leads");
    setCreatedByFilter(config.createdByFilter || []);
    setTasksFilter(Array.isArray(config.tasksFilter) ? config.tasksFilter : config.tasksFilter ? [config.tasksFilter] : config.pendingTasksFilter || []);
    setStatusFilter(config.statusFilter || []);
    setAssignedToFilter(config.assignedToFilter || []);
    setSourceFilter(config.sourceFilter || []);
    setPriorityFilter(config.priorityFilter || []);
    setMaterialsFilter(config.materialsFilter || []);

    // Advanced rules keep their own AND/OR logic. Copying construction stage or
    // designation values out of advancedRules into the manual toolbar filters
    // would collapse OR rules into AND, so those selectors stay empty whenever
    // advanced rules are present. Legacy filters are only restored otherwise.
    const hasAdvancedRules = Boolean(config.advancedRules && config.advancedRules.length > 0);
    setConstructionStageFilter(hasAdvancedRules ? [] : config.constructionStageFilter || []);
    setDesignationFilter(hasAdvancedRules ? [] : config.designationFilter || []);

    setCreatedDateRange({
      from: config.createdDateRange?.from ? parseCalendarDateLocal(config.createdDateRange.from) ?? undefined : undefined,
      to: config.createdDateRange?.to ? parseCalendarDateLocal(config.createdDateRange.to) ?? undefined : undefined,
    });
    const lastFollowUp = config.lastFollowUpDateRange || config.lastFollowUpRange;
    setLastFollowUpRange({
      from: lastFollowUp?.from ? parseCalendarDateLocal(lastFollowUp.from) ?? undefined : undefined,
      to: lastFollowUp?.to ? parseCalendarDateLocal(lastFollowUp.to) ?? undefined : undefined,
    });
    const nextFollowUp = config.nextFollowUpDateRange || config.nextFollowUpRange;
    setNextFollowUpRange({
      from: nextFollowUp?.from ? parseCalendarDateLocal(nextFollowUp.from) ?? undefined : undefined,
      to: nextFollowUp?.to ? parseCalendarDateLocal(nextFollowUp.to) ?? undefined : undefined,
    });
    setActiveAdvancedRules((config as any).advancedRules || []);
    setActiveFilterId(filter.id);
  };

  const clearFilters = () => {
    setStatusFilter([]);
    setAssignedToFilter([]);
    setSourceFilter([]);
    setPriorityFilter([]);
    setMaterialsFilter([]);
    setConstructionStageFilter([]);
    setCreatedByFilter([]);
    setDesignationFilter([]);
    setCreatedDateRange({ from: undefined, to: undefined });
    setLastFollowUpRange({ from: undefined, to: undefined });
    setNextFollowUpRange({ from: undefined, to: undefined });
    setTasksFilter([]);
    setActiveAdvancedRules([]);
    setActiveFilterId(null);
  };
  
  const hasActiveFilters =
    statusFilter.length > 0 ||
    assignedToFilter.length > 0 ||
    sourceFilter.length > 0 ||
    priorityFilter.length > 0 ||
    materialsFilter.length > 0 ||
    constructionStageFilter.length > 0 ||
    createdByFilter.length > 0 ||
    designationFilter.length > 0 ||
    tasksFilter.length > 0 ||
    Boolean(createdDateRange.from || createdDateRange.to) ||
    Boolean(lastFollowUpRange.from || lastFollowUpRange.to) ||
    Boolean(nextFollowUpRange.from || nextFollowUpRange.to) ||
    activeAdvancedRules.length > 0;


  const handleEditFilter = (filter: SavedFilter) => {
    setEditingFilter(filter);
    setFilterDialogOpen(true);
  };

  const handleDeleteFilter = async (id: string) => {
    await removeSavedFilter(id);
    if (activeFilterId === id) {
      clearFilters();
    }
  };

  // Bulk actions - batched with progress
  const [bulkActionProgress, setBulkActionProgress] = useState<{ current: number; total: number } | null>(null);

  const handleBulkAction = async () => {
    if (!bulkActionType || selectedLeads.length === 0) return;

    const total = selectedLeads.length;
    setBulkActionProgress({ current: 0, total });

    let successCount = 0;
    let errorCount = 0;
    let reviewTaskErrorCount = 0;
    const BATCH_SIZE = 10;

    try {
      for (let i = 0; i < selectedLeads.length; i += BATCH_SIZE) {
        const batch = selectedLeads.slice(i, i + BATCH_SIZE);
        const results = await Promise.allSettled(
          batch.map(async (leadId) => {
            const lead = leads.find(l => l.id === leadId);
            if (!lead) return;

            if (bulkActionType === "convert_customer") {
              const assignedCandidate = lead.assigned_to?.trim() || "";
              const matchedStaff = staffMembers.find(
                (member) =>
                  member.id === assignedCandidate ||
                  member.name?.trim() === assignedCandidate,
              );
              const looksLikeAccountId =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                  assignedCandidate,
                ) || assignedCandidate.includes("@");
              const customerAssignedName =
                matchedStaff?.name?.trim() ||
                (looksLikeAccountId ? "" : assignedCandidate);

              if (!customerAssignedName) {
                throw new Error(
                  "The lead's assignee is empty or an unmatched account id, so a staff name cannot be used for the customer.",
                );
              }

              const referredByValue = extractReferredBy(lead.referred_by);

              const newCustomer = await addCustomer({
                name: lead.name,
                phone: lead.phone,
                alternate_phone: lead.alternate_phone,
                email: lead.email,
                company_name: lead.firm_name,
                address: lead.site_location || lead.address,
                assigned_to: customerAssignedName,
                source: lead.source,
                lead_id: lead.id,
                notes: lead.notes,
                customer_type: "individual",
                status: "active",
                priority: lead.priority,
                additional_contacts: Array.isArray(lead.additional_contacts)
                  ? lead.additional_contacts
                  : [],
                referred_by: referredByValue.name,
                referred_by_professional_id: referredByValue.id,
              });

              if (!newCustomer?.id) {
                throw new Error("Customer creation returned no customer id.");
              }

              try {
                await addTask({
                  title: "Collect feedback from " + lead.name,
                  type: "Feedback Collection",
                  assigned_to: newCustomer.assigned_to,
                  priority: "Medium",
                  status: "Pending",
                  due_date: format(
                    addDays(startOfToday(), 7),
                    "yyyy-MM-dd",
                  ),
                  due_time: "10:00",
                  reminder: false,
                  reminder_time: null,
                  related_entity_type: "customer",
                  related_entity_id: newCustomer.id,
                });
              } catch (error) {
                reviewTaskErrorCount += 1;
                console.error(
                  "[bulk customer conversion] Failed to create review task:",
                  error,
                );
              }

              await updateLead(leadId, { status: "won" });
            } else if (bulkActionType === "status") {
              await updateLead(leadId, { status: bulkActionValue });
            } else if (bulkActionType === "priority") {
              await updateLead(leadId, { priority: parseInt(bulkActionValue) });
            } else if (bulkActionType === "assigned_to") {
              await updateLead(leadId, { assigned_to: bulkActionValue });
            } else if (bulkActionType === "delete") {
              const lead = leads.find(l => l.id === leadId);
              await softDeleteLead(leadId, lead?.name || "Unknown");
            }
          })
        );
        results.forEach(r => r.status === "fulfilled" ? successCount++ : errorCount++);
        setBulkActionProgress({ current: Math.min(i + BATCH_SIZE, total), total });
        // Yield to UI thread
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      const conversionMessage = bulkActionType === "convert_customer"
        ? `Converted ${successCount} leads to customers`
        : `Updated ${successCount} of ${total} leads${errorCount > 0 ? ` (${errorCount} errors)` : ''}`;
      const msg =
        bulkActionType === "convert_customer" && reviewTaskErrorCount > 0
          ? conversionMessage + ` (${reviewTaskErrorCount} review tasks failed)`
          : conversionMessage;
      toast({ title: msg });
      setSelectedLeads([]);
      setBulkActionDialogOpen(false);
      setBulkActionType("");
      setBulkActionValue("");
    } catch (error) {
      toast({ title: "Error performing bulk action", variant: "destructive" });
    } finally {
      setBulkActionProgress(null);
    }
  };

  const handleEditLeadClick = (lead: Lead) => {
    if (isDesktopLayout) {
      const result = openProfileWindow({
        entityType: "lead",
        entityId: lead.id,
        title: lead.name,
        subtitle: lead.phone || lead.site_location || undefined,
        mode: "edit",
        isArchived: lead.status === "lost",
      });
      if (
        result.status === "opened" ||
        result.status === "focused" ||
        result.status === "limit_reached"
      ) {
        return;
      }
    }
    setSelectedLead(lead);
    setDetailInitialTab(undefined);
    setDetailViewOpen(true);
    // The edit mode will be triggered from within LeadDetailView
    setTimeout(() => {
      // Trigger edit mode after dialog opens
      const event = new CustomEvent('triggerLeadEdit', { detail: { leadId: lead.id } });
      window.dispatchEvent(event);
    }, 100);
  };

  const handleAddFollowUp = (lead: Lead) => {
    setSelectedLead(lead);
    setFollowUpDialogOpen(true);
  };

  const handleViewHistory = (lead: Lead) => {
    setSelectedLead(lead);
    setDetailInitialTab('activity');
    setDetailViewOpen(true);
  };

  const handleCreateQuotation = (lead: Lead) => {
    setSelectedLead(lead);
    setQuotationDialogOpen(true);
  };

  const handleAddToCustomer = (lead: Lead) => {
    setSelectedLead(lead);
    setCustomerDialogOpen(true);
  };

  const handleViewLead = (lead: Lead) => {
    if (isDesktopLayout) {
      const result = openProfileWindow({
        entityType: "lead",
        entityId: lead.id,
        title: lead.name,
        subtitle: lead.phone || lead.site_location || undefined,
        mode: "view",
        isArchived: lead.status === "lost",
      });
      if (
        result.status === "opened" ||
        result.status === "focused" ||
        result.status === "limit_reached"
      ) {
        return;
      }
    }
    setSelectedLead(lead);
    setDetailInitialTab(undefined);
    setDetailViewOpen(true);
  };

  const SortableHeader = ({ field, children }: { field: SortField; children: React.ReactNode }) => (
    <div 
      className="flex items-center gap-1 cursor-pointer select-none hover:text-foreground"
      onClick={() => handleSort(field)}
    >
      {children}
      {sortField === field ? (
        sortDirection === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
      ) : (
        <ArrowUpDown className="h-3 w-3 opacity-50" />
      )}
    </div>
  );

  const PendingTasksBadge = ({ leadId, leadName }: { leadId: string; leadName: string }) => {
    const taskInfo = getLeadTasks(leadId);
    
    if (taskInfo.total === 0) {
      return <span className="text-muted-foreground text-sm">-</span>;
    }

    const handleNavigateToTasks = () => {
      navigate(`/tasks?related_to_type=lead&related_to_id=${leadId}&related_to_name=${encodeURIComponent(leadName)}`);
    };

    // Determine badge styling based on urgency
    const getStyles = () => {
      if (taskInfo.overdue > 0) {
        return {
          bg: "bg-red-500",
          hover: "hover:bg-red-600",
          text: "text-white",
        };
      }
      if (taskInfo.dueToday > 0) {
        return {
          bg: "bg-amber-500",
          hover: "hover:bg-amber-600", 
          text: "text-white",
        };
      }
      return {
        bg: "bg-emerald-500",
        hover: "hover:bg-emerald-600",
        text: "text-white",
      };
    };

    const styles = getStyles();
    
    // Build tooltip text
    const tooltipParts = [];
    if (taskInfo.overdue > 0) tooltipParts.push(`${taskInfo.overdue} overdue`);
    if (taskInfo.dueToday > 0) tooltipParts.push(`${taskInfo.dueToday} due today`);
    if (taskInfo.upcoming > 0) tooltipParts.push(`${taskInfo.upcoming} upcoming`);
    const tooltipText = `${taskInfo.total} task${taskInfo.total > 1 ? 's' : ''}: ${tooltipParts.join(', ')}. Click to view.`;

    return (
      <Badge 
        className={cn(
          "cursor-pointer transition-all font-semibold min-w-[28px] justify-center",
          styles.bg, styles.hover, styles.text
        )}
        title={tooltipText}
        onClick={handleNavigateToTasks}
      >
        {taskInfo.overdue > 0 ? `${taskInfo.overdue}/${taskInfo.total}` : taskInfo.total}
      </Badge>
    );
  };

  const MultiSelectFilter = ({ 
    options, 
    selected, 
    onSelectionChange, 
    placeholder,
    renderLabel
  }: { 
    options: string[]; 
    selected: string[]; 
    onSelectionChange: (values: string[]) => void; 
    placeholder: string; 
    renderLabel?: (option: string) => string;
  }) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 px-2">
          <Filter className="h-3 w-3" />
          {selected.length > 0 && (
            <span className="ml-1 text-xs bg-blue-100 text-blue-800 px-1 rounded">
              {selected.length}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        <DropdownMenuLabel>{placeholder}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option}
            checked={selected.includes(option)}
            onCheckedChange={(checked) => {
              onSelectionChange(checked ? [...selected, option] : selected.filter(s => s !== option));
            }}
          >
            {filterOptionLabel(option, renderLabel ? renderLabel(option) : option)}
          </DropdownMenuCheckboxItem>
        ))}
        {selected.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onSelectionChange([])}>Clear All</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const DateRangeFilter = ({ 
    dateRange, 
    onDateRangeChange 
  }: { 
    dateRange: DateRange; 
    onDateRangeChange: (range: DateRange) => void; 
  }) => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 px-2">
          <CalendarIcon className="h-3 w-3" />
          {(dateRange.from || dateRange.to) && (
            <span className="ml-1 text-xs bg-blue-100 text-blue-800 px-1 rounded">1</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="p-3 space-y-2">
          <div className="text-sm font-medium">Date Range</div>
          <div className="flex space-x-2">
            <div>
              <label className="text-xs text-muted-foreground">From</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="w-full justify-start text-left font-normal">
                    {dateRange.from ? format(dateRange.from, "MMM dd") : "Start date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0">
                  <Calendar
                    mode="single"
                    selected={dateRange.from}
                    onSelect={(date) => onDateRangeChange({ ...dateRange, from: date })}
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">To</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="w-full justify-start text-left font-normal">
                    {dateRange.to ? format(dateRange.to, "MMM dd") : "End date"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0">
                  <Calendar
                    mode="single"
                    selected={dateRange.to}
                    onSelect={(date) => onDateRangeChange({ ...dateRange, to: date })}
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
          </div>
          {(dateRange.from || dateRange.to) && (
            <Button 
              variant="outline" 
              size="sm" 
              onClick={() => onDateRangeChange({ from: undefined, to: undefined })}
              className="w-full"
            >
              Clear
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Saved Filters Quick Access */}
      {savedFilters.length > 0 && (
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
            <Button variant="ghost" size="sm" className="whitespace-nowrap" onClick={clearFilters}>
              <X className="h-4 w-4 mr-1" />
              Clear
            </Button>
          )}
        </div>
      )}

      {/* Search and Controls */}
      <div className="flex flex-col md:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder="Search leads by name, phone, email, address, notes..."
            className="pl-8"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="flex gap-2 items-center flex-wrap">
          {/* Bulk Actions - only show if user has bulk action permission */}
          {selectedLeads.length > 0 && canBulkAction("leads") && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  <CheckCircle className="mr-2 h-4 w-4" />
                  Bulk Actions ({selectedLeads.length})
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>Actions</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setShareOpen(true)}>
                  <Share2 className="mr-2 h-4 w-4" />Share Selected
                </DropdownMenuItem>
                {hasPermission("leads.convert") && (
                  <DropdownMenuItem onClick={() => { setBulkActionType("convert_customer"); setBulkActionDialogOpen(true); }}>
                    <UserPlus className="mr-2 h-4 w-4" />Convert to Customer
                  </DropdownMenuItem>
                )}
                {canEdit("leads") && (
                  <>
                    <DropdownMenuItem onClick={() => setBulkCollaborateOpen(true)}>
                      <Users className="mr-2 h-4 w-4" />Bulk Collaborate
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => { setBulkActionType("assigned_to"); setBulkActionDialogOpen(true); }}>
                      <Users className="mr-2 h-4 w-4" />Assign To
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => { setBulkActionType("status"); setBulkActionDialogOpen(true); }}>
                      <Tag className="mr-2 h-4 w-4" />Change Status
                    </DropdownMenuItem>
                     <DropdownMenuItem onClick={() => { setBulkActionType("priority"); setBulkActionDialogOpen(true); }}>
                      <ArrowUpDown className="mr-2 h-4 w-4" />Change Priority
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setBulkTaskDialogOpen(true)}>
                      <ClipboardList className="mr-2 h-4 w-4" />Create Task
                    </DropdownMenuItem>
                  </>
                )}
                {canDelete("leads") && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem 
                      onClick={() => { setBulkActionType("delete"); setBulkActionDialogOpen(true); }}
                      className="text-red-600"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />Delete Selected
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Refresh Button */}
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
          </Button>

          {/* Filter Actions */}
          <Button variant="outline" size="sm" onClick={() => { setEditingFilter(null); setFilterDialogOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" />
            Create Filter
          </Button>
          
          {savedFilters.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setManageFiltersDialogOpen(true)}>
              <SlidersHorizontal className="mr-2 h-4 w-4" />
              Manage Filters
            </Button>
          )}

          {hasActiveFilters && (
            <Button variant="outline" size="sm" onClick={clearFilters}>
              <X className="mr-1 h-4 w-4" /> Clear Filters
            </Button>
          )}

          {/* View Toggle */}
          <Tabs value={viewMode} onValueChange={(v) => handleViewModeChange(v as "list" | "kanban")}>
            <TabsList>
              <TabsTrigger value="list" className="px-3">
                <List className="h-4 w-4 mr-1" />
                List
              </TabsTrigger>
              <TabsTrigger value="kanban" className="px-3">
                <LayoutGrid className="h-4 w-4 mr-1" />
                Kanban
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={isExporting}>
                {isExporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                {isExporting ? "Loading export..." : "Export"}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>Export Format</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => handleExport('excel')} disabled={isExporting}>Export as Excel</DropdownMenuItem>
              <DropdownMenuItem onClick={() => handleExport('csv')} disabled={isExporting}>Export as CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => handleExport('pdf')} disabled={isExporting}>Export as PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button 
            variant="outline" 
            size="sm" 
            onClick={() => setColumnManagerOpen(true)}
            title="Manage Columns"
          >
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Results Summary */}
      <div className="text-sm text-muted-foreground">
        Showing {filteredLeads.length} of {leads.length} leads
        {selectedLeads.length > 0 && ` (${selectedLeads.length} selected)`}
      </div>

      {/* Kanban View */}
      {viewMode === "kanban" ? (
        <LeadKanbanView 
          leads={filteredLeads} 
          onLeadUpdate={handleLeadUpdate}
          onEditLead={handleEditLeadClick}
        />
      ) : (
        /* List View with sticky headers and independent scrolling */
        <LeadsTableContainer
          filteredLeads={filteredLeads}
          selectedLeads={selectedLeads}
          visibleColumns={visibleColumns}
          handleSelectAll={handleSelectAll}
          handleSelectLead={handleSelectLead}
          handleViewLead={handleViewLead}
          handleEditLeadClick={handleEditLeadClick}
          sourceFilter={sourceFilter}
          setSourceFilter={setSourceFilter}
          materialsFilter={materialsFilter}
          setMaterialsFilter={setMaterialsFilter}
          constructionStageFilter={constructionStageFilter}
          setConstructionStageFilter={setConstructionStageFilter}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          priorityFilter={priorityFilter}
          setPriorityFilter={setPriorityFilter}
          assignedToFilter={assignedToFilter}
          setAssignedToFilter={setAssignedToFilter}
          createdByFilter={createdByFilter}
          setCreatedByFilter={setCreatedByFilter}
          createdByDisplayMap={createdByDisplayMap}
          designationFilter={designationFilter}
          setDesignationFilter={setDesignationFilter}
          createdDateRange={createdDateRange}
          setCreatedDateRange={setCreatedDateRange}
          lastFollowUpRange={lastFollowUpRange}
          setLastFollowUpRange={setLastFollowUpRange}
          nextFollowUpRange={nextFollowUpRange}
          setNextFollowUpRange={setNextFollowUpRange}
          uniqueSources={inlineUniqueSources}
          uniqueMaterials={inlineUniqueMaterials}
          uniqueAssignedTo={uniqueAssignedTo}
          assigneeDisplayMap={assigneeDisplayMap}
          uniqueCreatedBy={uniqueCreatedBy}
          uniqueDesignations={inlineUniqueDesignations}
          uniqueConstructionStages={inlineUniqueConstructionStages}
          designationLabel={designationLabel}
          statuses={inlineStatuses}
          priorities={inlinePriorities}
          SortableHeader={SortableHeader}
          MultiSelectFilter={MultiSelectFilter}
          DateRangeFilter={DateRangeFilter}
          PendingTasksBadge={PendingTasksBadge}
          tasksFilter={tasksFilter}
          setTasksFilter={setTasksFilter}
          canEdit={canEdit}
          hasPermission={hasPermission}
          handleAddFollowUp={handleAddFollowUp}
          handleViewHistory={handleViewHistory}
          handleCreateQuotation={handleCreateQuotation}
          handleAddToCustomer={handleAddToCustomer}
        />
      )}

      {/* Filter Dialogs */}
      <SavedFilterDialog
        open={filterDialogOpen}
        onOpenChange={(open) => {
          setFilterDialogOpen(open);
          if (!open) setEditingFilter(null);
        }}
        onSave={addFilter}
        onUpdate={updateFilter}
        editingFilter={editingFilter}
        uniqueSources={uniqueSources}
        uniqueAssignedTo={uniqueAssignedToOptions}
        uniqueStatuses={uniqueStatuses}
        uniquePriorities={uniquePriorities}
        uniqueMaterials={uniqueMaterials}
        uniqueCreatedBy={uniqueCreatedBy}
        createdByDisplayMap={createdByDisplayMap}
        uniqueDesignations={uniqueDesignations}
        uniqueConstructionStages={uniqueConstructionStages}
      />

      <ManageFiltersDialog
        open={manageFiltersDialogOpen}
        onOpenChange={setManageFiltersDialogOpen}
        filters={savedFilters}
        onEdit={handleEditFilter}
        onDelete={handleDeleteFilter}
        getFilterCount={getFilterCount}
      />

      <BulkCollaborateDialog open={bulkCollaborateOpen} onOpenChange={setBulkCollaborateOpen} leadIds={selectedLeads} onSuccess={() => setSelectedLeads([])} />

      {/* Bulk Action Dialog */}
      <Dialog open={bulkActionDialogOpen} onOpenChange={setBulkActionDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {bulkActionType === "delete" ? "Delete Leads" : 
               bulkActionType === "convert_customer" ? "Convert to Customers" :
               "Bulk Update"}
            </DialogTitle>
            <DialogDescription>
              {bulkActionType === "delete" 
                ? `Are you sure you want to delete ${selectedLeads.length} leads? This action cannot be undone.`
                : bulkActionType === "convert_customer"
                ? `Convert ${selectedLeads.length} selected leads to customers. Their status will be set to "Won".`
                : `Update ${selectedLeads.length} selected leads.`
              }
            </DialogDescription>
          </DialogHeader>
          {bulkActionType !== "delete" && bulkActionType !== "convert_customer" && (
            <div className="py-4">
              {bulkActionType === "status" && (
                <div className="space-y-2">
                  <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(statuses)
                        .filter(([key]) => isManualLeadStatusSelectable(key, null))
                        .map(([key, { label }]) => (
                          <SelectItem key={key} value={key}>{label}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{MANUAL_WON_BLOCKED_HINT}</p>
                </div>
              )}
              {bulkActionType === "priority" && (
                <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select priority" />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(priorities).map(([key, { label }]) => (
                      <SelectItem key={key} value={key}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {bulkActionType === "assigned_to" && (
                <Select value={bulkActionValue} onValueChange={setBulkActionValue}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select assignee" />
                  </SelectTrigger>
                  <SelectContent>
                    {staffMembers.map((staff) => (
                      <SelectItem key={staff.id} value={staff.name}>{staff.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}
          {bulkActionProgress && (
            <div className="py-2">
              <div className="text-sm text-muted-foreground mb-1">
                Processing {bulkActionProgress.current} of {bulkActionProgress.total}...
              </div>
              <div className="w-full bg-secondary rounded-full h-2">
                <div className="bg-primary h-2 rounded-full transition-all" style={{ width: `${(bulkActionProgress.current / bulkActionProgress.total) * 100}%` }} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { 
              setBulkActionDialogOpen(false); 
              setBulkActionType(""); 
              setBulkActionValue(""); 
              setBulkActionProgress(null);
            }}>
              Cancel
            </Button>
            <Button 
              variant={bulkActionType === "delete" ? "destructive" : "default"}
              onClick={handleBulkAction}
              disabled={
                bulkActionProgress !== null ||
                (bulkActionType !== "delete" && bulkActionType !== "convert_customer" && !bulkActionValue)
              }
            >
              {bulkActionProgress ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Processing...</>
              ) : bulkActionType === "delete" ? "Delete" 
                : bulkActionType === "convert_customer" ? "Convert" 
                : "Update"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Task Creation Dialog */}
      <AddTaskDialog
        open={bulkTaskDialogOpen}
        onOpenChange={setBulkTaskDialogOpen}
        bulkMode={true}
        bulkLeadCount={selectedLeads.length}
        onTaskCreate={() => {}}
        onBulkTaskSubmit={async (taskData, subtasks) => {
          const total = selectedLeads.length;
          setBulkActionProgress({ current: 0, total });
          let successCount = 0;
          let errorCount = 0;
          const BATCH_SIZE = 10;
          try {
            for (let i = 0; i < selectedLeads.length; i += BATCH_SIZE) {
              const batch = selectedLeads.slice(i, i + BATCH_SIZE);
              const results = await Promise.allSettled(
                batch.map(async (leadId) => {
                  const createdTask = await addTask({
                    ...taskData,
                    lead_id: leadId,
                    related_entity_type: "lead",
                    related_entity_id: leadId,
                  });
                  if (subtasks.length > 0 && createdTask) {
                    const { supabase } = await import("@/integrations/supabase/client");
                    for (let j = 0; j < subtasks.length; j++) {
                      await supabase.from("task_subtasks").insert({
                        task_id: createdTask.id,
                        title: subtasks[j].title,
                        sort_order: j,
                      });
                    }
                  }
                })
              );
              results.forEach(r => r.status === "fulfilled" ? successCount++ : errorCount++);
              setBulkActionProgress({ current: Math.min(i + BATCH_SIZE, total), total });
              await new Promise(resolve => setTimeout(resolve, 0));
            }
            toast({
              title: `Created tasks for ${successCount} of ${total} leads${errorCount > 0 ? ` (${errorCount} errors)` : ''}`,
            });
            setSelectedLeads([]);
          } catch (error) {
            toast({ title: "Error creating bulk tasks", variant: "destructive" });
          } finally {
            setBulkActionProgress(null);
          }
        }}
      />

      {/* Dialog Components - always rendered, not conditional on selectedLead */}
      <AddTaskDialog
        open={followUpDialogOpen}
        onOpenChange={(open) => {
          setFollowUpDialogOpen(open);
          if (!open) setTimeout(() => { if (!detailViewOpen && !quotationDialogOpen && !customerDialogOpen) setSelectedLead(null); }, 200);
        }}
        onTaskCreate={(taskData) => {
          console.log("Task created:", taskData);
          refetch();
        }}
        prefilledData={selectedLead ? {
          relatedTo: {
            id: selectedLead.id,
            name: selectedLead.name,
            phone: selectedLead.phone,
            type: "lead"
          }
        } : undefined}
      />

      <AddQuotationDialog
        open={quotationDialogOpen}
        onOpenChange={(open) => {
          setQuotationDialogOpen(open);
          if (!open) setTimeout(() => { if (!detailViewOpen && !followUpDialogOpen && !customerDialogOpen) setSelectedLead(null); }, 200);
        }}
        prefillData={selectedLead ? {
          client_name: selectedLead.name,
          client_phone: selectedLead.phone,
          client_email: selectedLead.email || undefined,
          client_address: selectedLead.address || selectedLead.site_location || undefined,
          client_id: selectedLead.id,
          client_type: 'lead'
        } : undefined}
      />

      <AddToCustomerDialog
        open={customerDialogOpen}
        onOpenChange={(open) => {
          setCustomerDialogOpen(open);
          if (!open) setTimeout(() => { if (!detailViewOpen && !followUpDialogOpen && !quotationDialogOpen) setSelectedLead(null); }, 200);
        }}
        leadData={selectedLead ? { 
          id: selectedLead.id, 
          name: selectedLead.name,
          phone: selectedLead.phone,
          alternate_phone: selectedLead.alternate_phone || undefined,
          email: selectedLead.email || undefined,
          address: selectedLead.address || selectedLead.site_location || undefined,
          assigned_to: selectedLead.assigned_to,
          source: selectedLead.source,
          notes: selectedLead.notes || undefined,
          site_plus_code: selectedLead.site_plus_code || undefined,
        } : { id: '', name: '', phone: '', assigned_to: '', source: '' }}
        onConvert={(data) => console.log("Converting to customer:", data)}
      />

      <LeadDetailView
        lead={selectedLead}
        open={detailViewOpen}
        onOpenChange={(open) => {
          setDetailViewOpen(open);
          if (!open) {
            setTimeout(() => {
              if (!followUpDialogOpen && !quotationDialogOpen && !customerDialogOpen) setSelectedLead(null);
            }, 200);
          }
        }}
        initialTab={detailInitialTab}
        onEdit={(lead) => {
          setDetailViewOpen(false);
          handleEditLeadClick(lead);
        }}
        onConvertToCustomer={(lead) => {
          setDetailViewOpen(false);
          handleAddToCustomer(lead);
        }}
        onDelete={async (id) => {
          const lead = leads.find(l => l.id === id);
          setDetailViewOpen(false);
          await softDeleteLead(id, lead?.name || "Unknown");
          refetch();
        }}
      />
      
      {(() => {
        const shareItems = selectedLeads.map((id) => ({
          id,
          label: leads.find((lead) => lead.id === id)?.name || "Lead",
        }));
        const actorName = String(profile?.full_name ?? "").trim().toLowerCase();
        const actorEmail = String(profile?.email ?? "").trim().toLowerCase();
        const actorId = String(user?.id ?? "").trim().toLowerCase();
        const isOwnerOfAllSelected = selectedLeads.length > 0 && selectedLeads.every((id) => {
          const assigned = String(leads.find((lead) => lead.id === id)?.assigned_to ?? "").trim().toLowerCase();
          return assigned.length > 0 && (assigned === actorName || assigned === actorEmail || assigned === actorId);
        });
        const canGrant = canActorGrantShareAccess({
          actor: { role, isActive: true, isLeadOwner: isOwnerOfAllSelected },
          entityType: "lead",
        });
        return (
          <ShareCrmDialog
            open={shareOpen}
            onOpenChange={setShareOpen}
            entityType="lead"
            items={shareItems}
            canGrantAccess={canGrant}
            onShared={() => setSelectedLeads([])}
          />
        );
      })()}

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
