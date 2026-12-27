import React from "react";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Edit,
  MoreHorizontal,
  Phone,
  Plus,
  FileText,
  UserPlus,
  Clock,
  Eye
} from "lucide-react";
import { format } from "date-fns";
import { Lead } from "@/hooks/useLeads";
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { ScrollableTableContainer } from "@/components/shared/ScrollableTableContainer";
import { ColumnConfig } from "@/hooks/useTablePreferences";
import { PhoneLink } from "@/components/shared/PhoneLink";
import { PlusCodeLink } from "@/components/shared/PlusCodeLink";
import { FilterableHeader } from "@/components/shared/FilterableHeader";
import { formatLeadFollowUpDateIst, isSnoozedFollowUp } from "@/lib/leadFollowUpDisplay";
import { isBlankOrUnassignedAssignee } from "@/lib/leadAssigneeGuard";

interface DateRange {
  from: Date | undefined;
  to: Date | undefined;
}

type SortField = "name" | "phone" | "email" | "status" | "priority" | "assigned_to" | "created_at" | "next_follow_up" | "last_follow_up" | "created_by" | "tasks" | null;

interface LeadsTableContainerProps {
  filteredLeads: Lead[];
  selectedLeads: string[];
  visibleColumns: ColumnConfig[];
  handleSelectAll: (checked: boolean) => void;
  handleSelectLead: (leadId: string, checked: boolean) => void;
  handleViewLead: (lead: Lead) => void;
  handleEditLeadClick: (lead: Lead) => void;
  sourceFilter: string[];
  setSourceFilter: (values: string[]) => void;
  materialsFilter: string[];
  setMaterialsFilter: (values: string[]) => void;
  constructionStageFilter: string[];
  setConstructionStageFilter: (values: string[]) => void;
  statusFilter: string[];
  setStatusFilter: (values: string[]) => void;
  priorityFilter: string[];
  setPriorityFilter: (values: string[]) => void;
  assignedToFilter: string[];
  setAssignedToFilter: (values: string[]) => void;
  createdByFilter: string[];
  setCreatedByFilter: (values: string[]) => void;
  createdByDisplayMap?: Map<string, string>;
  designationFilter: string[];
  setDesignationFilter: (values: string[]) => void;
  createdDateRange: DateRange;
  setCreatedDateRange: (range: DateRange) => void;
  lastFollowUpRange: DateRange;
  setLastFollowUpRange: (range: DateRange) => void;
  nextFollowUpRange: DateRange;
  setNextFollowUpRange: (range: DateRange) => void;
  uniqueSources: string[];
  uniqueMaterials: string[];
  uniqueAssignedTo: string[];
  assigneeDisplayMap?: Map<string, string>;
  uniqueCreatedBy: string[];
  uniqueDesignations?: string[];
  uniqueConstructionStages?: string[];
  designationLabel?: (key: string) => string;
  statuses: Record<string, { label: string; className: string }>;
  priorities: Record<number, { label: string; color: string }>;
  SortableHeader: React.FC<{ field: SortField; children: React.ReactNode }>;
  MultiSelectFilter: React.FC<{ options: string[]; selected: string[]; onSelectionChange: (values: string[]) => void; placeholder: string; renderLabel?: (option: string) => string }>;
  DateRangeFilter: React.FC<{ dateRange: DateRange; onDateRangeChange: (range: DateRange) => void }>;
  PendingTasksBadge: React.FC<{ leadId: string; leadName: string }>;
  tasksFilter: string[];
  setTasksFilter: (values: string[]) => void;
  canEdit: (resource: string) => boolean;
  hasPermission: (permission: string) => boolean;
  handleAddFollowUp: (lead: Lead) => void;
  handleViewHistory: (lead: Lead) => void;
  handleCreateQuotation: (lead: Lead) => void;
  handleAddToCustomer: (lead: Lead) => void;
}

export function LeadsTableContainer({
  filteredLeads,
  selectedLeads,
  visibleColumns,
  handleSelectAll,
  handleSelectLead,
  handleViewLead,
  handleEditLeadClick,
  sourceFilter,
  setSourceFilter,
  materialsFilter,
  setMaterialsFilter,
  constructionStageFilter,
  setConstructionStageFilter,
  statusFilter,
  setStatusFilter,
  priorityFilter,
  setPriorityFilter,
  assignedToFilter,
  setAssignedToFilter,
  createdByFilter,
  setCreatedByFilter,
  createdByDisplayMap,
  designationFilter,
  setDesignationFilter,
  createdDateRange,
  setCreatedDateRange,
  lastFollowUpRange,
  setLastFollowUpRange,
  nextFollowUpRange,
  setNextFollowUpRange,
  uniqueSources,
  uniqueMaterials,
  uniqueAssignedTo,
  assigneeDisplayMap,
  uniqueCreatedBy,
  uniqueDesignations,
  uniqueConstructionStages,
  designationLabel,
  statuses,
  priorities,
  SortableHeader,
  MultiSelectFilter,
  DateRangeFilter,
  PendingTasksBadge,
  tasksFilter,
  setTasksFilter,
  canEdit,
  hasPermission,
  handleAddFollowUp,
  handleViewHistory,
  handleCreateQuotation,
  handleAddToCustomer,
}: LeadsTableContainerProps) {
  const { getOptionLabel } = useControlPanelSettings();

  // Render table header for a column
  const renderTableHeader = (columnKey: string, columnLabel: string) => {
    switch (columnKey) {
      case "name":
        return <SortableHeader field="name">{columnLabel}</SortableHeader>;
      case "phone":
        return <SortableHeader field="phone">{columnLabel}</SortableHeader>;
      case "email":
        return <SortableHeader field="email">{columnLabel}</SortableHeader>;
      case "designation":
        return (
          <FilterableHeader
            label={columnLabel}
            options={uniqueDesignations || []}
            selected={designationFilter}
            onSelectionChange={setDesignationFilter}
            placeholder="Filter by Designation"
            renderLabel={designationLabel}
            SortableHeader={SortableHeader}
            MultiSelectFilter={MultiSelectFilter}
          />
        );
      case "createdBy":
        return (
          <FilterableHeader
            sortField="created_by"
            label={columnLabel}
            options={uniqueCreatedBy}
            selected={createdByFilter}
            onSelectionChange={setCreatedByFilter}
            placeholder="Filter by Creator"
            renderLabel={(key) => createdByDisplayMap?.get(key) || key}
            SortableHeader={SortableHeader}
            MultiSelectFilter={MultiSelectFilter}
          />
        );
      case "sitePlusCode":
        return columnLabel;
      case "source":
        return (
          <div className="flex items-center justify-between">
            <span>{columnLabel}</span>
            <MultiSelectFilter options={uniqueSources} selected={sourceFilter} onSelectionChange={setSourceFilter} placeholder="Filter by Source" />
          </div>
        );
      case "status":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="status">{columnLabel}</SortableHeader>
            <MultiSelectFilter options={Object.keys(statuses)} selected={statusFilter} onSelectionChange={setStatusFilter} placeholder="Filter by Status" />
          </div>
        );
      case "priority":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="priority">{columnLabel}</SortableHeader>
            <MultiSelectFilter options={['1', '2', '3', '4', '5']} selected={priorityFilter} onSelectionChange={setPriorityFilter} placeholder="Filter by Priority" />
          </div>
        );
      case "assignedTo":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="assigned_to">{columnLabel}</SortableHeader>
            <MultiSelectFilter
              options={uniqueAssignedTo}
              selected={assignedToFilter}
              onSelectionChange={setAssignedToFilter}
              placeholder="Filter by Assignment"
              renderLabel={(key) => assigneeDisplayMap?.get(key) || key}
            />
          </div>
        );
      case "tasks":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="tasks">{columnLabel}</SortableHeader>
            <MultiSelectFilter
              options={["has_tasks", "has_overdue", "no_tasks"]}
              selected={tasksFilter}
              onSelectionChange={setTasksFilter}
              placeholder="Filter by Tasks"
            />
          </div>
        );
      case "nextFollowUp":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="next_follow_up">{columnLabel}</SortableHeader>
            <DateRangeFilter dateRange={nextFollowUpRange} onDateRangeChange={setNextFollowUpRange} />
          </div>
        );
      case "lastFollowUp":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="last_follow_up">{columnLabel}</SortableHeader>
            <DateRangeFilter dateRange={lastFollowUpRange} onDateRangeChange={setLastFollowUpRange} />
          </div>
        );
      case "createdAt":
        return (
          <div className="flex items-center justify-between">
            <SortableHeader field="created_at">{columnLabel}</SortableHeader>
            <DateRangeFilter dateRange={createdDateRange} onDateRangeChange={setCreatedDateRange} />
          </div>
        );
      case "materials":
        return (
          <FilterableHeader
            label={columnLabel}
            options={uniqueMaterials}
            selected={materialsFilter}
            onSelectionChange={setMaterialsFilter}
            placeholder="Filter by Materials"
            SortableHeader={SortableHeader}
            MultiSelectFilter={MultiSelectFilter}
          />
        );
      case "constructionStage":
        return (
          <FilterableHeader
            label={columnLabel}
            options={uniqueConstructionStages || []}
            selected={constructionStageFilter}
            onSelectionChange={setConstructionStageFilter}
            placeholder="Filter by Stage"
            renderLabel={(key) => getOptionLabel('leads', 'construction_stage', key)}
            SortableHeader={SortableHeader}
            MultiSelectFilter={MultiSelectFilter}
          />
        );
      case "actions":
        return columnLabel;
      default:
        return columnLabel;
    }
  };

  // Render cell based on column key
  const renderCell = (lead: Lead, columnKey: string) => {
    switch (columnKey) {
      case "name":
        return (
          <div className="group/namecell flex items-center gap-2 min-w-[160px] h-[40px]">
            <span
              className="font-medium truncate cursor-pointer hover:underline text-foreground"
              onClick={(e) => { e.stopPropagation(); handleViewLead(lead); }}
              title={lead.name}
            >
              {lead.name}
            </span>
            <div className="flex items-center gap-0.5 opacity-0 group-hover/namecell:opacity-100 transition-opacity duration-150 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
                onClick={(e) => { e.stopPropagation(); handleViewLead(lead); }}
              >
                View
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
                onClick={(e) => { e.stopPropagation(); handleEditLeadClick(lead); }}
              >
                Edit
              </Button>
            </div>
          </div>
        );
      case "phone":
        return (
          <div>
            <div className="flex items-center">
              <Phone className="h-3 w-3 mr-1" />
              <PhoneLink
                phone={lead.phone}
                log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                onClick={(e) => e.stopPropagation()}
              />
            </div>
            {lead.alternate_phone && (
              <div className="text-xs text-muted-foreground ml-4">
                <PhoneLink
                  phone={lead.alternate_phone}
                  className="text-xs"
                  log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            )}
          </div>
        );
      case "email":
        return lead.email || "-";
      case "createdBy":
        return (lead.created_by ? (createdByDisplayMap?.get(lead.created_by) || lead.created_by) : "-");
      case "designation":
        return <span>{lead.designation ? designationLabel?.(lead.designation) : "-"}</span>;
      case "sitePlusCode":
        return (
          <PlusCodeLink
            plusCode={lead.site_plus_code}
            log={{ leadId: lead.id, relatedEntityType: 'lead', relatedEntityId: lead.id }}
            onClick={(e) => e.stopPropagation()}
          />
        );
      case "source":
        return <span>{getOptionLabel('leads', 'source', lead.source)}</span>;
      case "status":
        return (
          <Badge variant="secondary" className={statuses[lead.status]?.className}>
            {statuses[lead.status]?.label || lead.status}
          </Badge>
        );
      case "priority":
        return (
          <span className={priorities[lead.priority as keyof typeof priorities]?.color}>
            {priorities[lead.priority as keyof typeof priorities]?.label}
          </span>
        );
      case "assignedTo": {
        if (isBlankOrUnassignedAssignee(lead.assigned_to)) {
          return <span className="text-muted-foreground">Unassigned</span>;
        }
        const trimmedAssignee = String(lead.assigned_to).trim();
        return assigneeDisplayMap?.get(trimmedAssignee)
          || assigneeDisplayMap?.get(trimmedAssignee.toLowerCase())
          || trimmedAssignee;
      }
      case "tasks":
        return <PendingTasksBadge leadId={lead.id} leadName={lead.name} />;
      case "address":
        return <span className="truncate max-w-[200px] block" title={lead.address || ""}>{lead.address || "-"}</span>;
      case "nextFollowUp":
        return lead.next_follow_up ? formatLeadFollowUpDateIst(lead.next_follow_up) : "-";
      case "lastFollowUp":
        return (
          <div className="flex items-center gap-2">
            <span>{formatLeadFollowUpDateIst(lead.last_follow_up)}</span>
            {Boolean(lead.last_follow_up) && isSnoozedFollowUp(lead.last_follow_up_type) && (
              <Badge variant="secondary" className="text-xs font-medium">Snoozed</Badge>
            )}
          </div>
        );
      case "createdAt":
        return format(new Date(lead.created_at), "MMM d, yyyy");
      case "materials":
        return (
          <span className="truncate max-w-[200px] block" title={Array.isArray(lead.material_interests) ? lead.material_interests.join(", ") : ""}>
            {Array.isArray(lead.material_interests) && lead.material_interests.length > 0
              ? lead.material_interests.join(", ")
              : "-"}
          </span>
        );
      case "notes":
        return <span className="truncate max-w-[200px] block" title={lead.notes || ""}>{lead.notes || "-"}</span>;
      case "constructionStage":
        return <span>{getOptionLabel('leads', 'construction_stage', lead.construction_stage)}</span>;
      case "estimatedQty":
        return <span>{lead.estimated_quantity ? `${lead.estimated_quantity.toLocaleString()} sq.ft.` : "-"}</span>;
      case "actions":
        return (
          <div onClick={(e) => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Actions</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => handleViewLead(lead)}>
                <Eye className="mr-2 h-4 w-4" />View Details
              </DropdownMenuItem>
              {canEdit("leads") && (
                <DropdownMenuItem onClick={() => handleEditLeadClick(lead)}>
                  <Edit className="mr-2 h-4 w-4" />Edit Details
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => handleAddFollowUp(lead)}>
                <Plus className="mr-2 h-4 w-4" />Add Follow Up
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => handleViewHistory(lead)}>
                <Clock className="mr-2 h-4 w-4" />View History
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => handleCreateQuotation(lead)}>
                <FileText className="mr-2 h-4 w-4" />Create Quotation
              </DropdownMenuItem>
              {hasPermission("leads.convert") && (
                <DropdownMenuItem onClick={() => handleAddToCustomer(lead)}>
                  <UserPlus className="mr-2 h-4 w-4" />Add to Customer Database
                </DropdownMenuItem>
              )}
                        </DropdownMenuContent>
          </DropdownMenu>
          </div>
        );
      default:
        return "-";}
  };

  return (
    <ScrollableTableContainer maxHeight="calc(100vh - 220px)">
      {/*
        NOTE: We intentionally use a plain <table> here (instead of the shadcn Table wrapper)
        so there is only ONE horizontal scroll container (ScrollableTableContainer).
        This enables the sticky top scrollbar + synced horizontal scrolling.
      */}
      <table className="w-full caption-bottom text-sm">
        <TableHeader className="sticky top-0 z-20 bg-background">
          <TableRow className="border-b-2 border-border shadow-sm">
            <TableHead className="w-12 bg-background sticky top-0">
              <Checkbox
                checked={selectedLeads.length === filteredLeads.length && filteredLeads.length > 0}
                onCheckedChange={handleSelectAll}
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
          {filteredLeads.map((lead) => (
            <TableRow
              key={lead.id}
              className="cursor-pointer hover:bg-muted/50"
              onClick={() => handleViewLead(lead)}
            >
              <TableCell onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={selectedLeads.includes(lead.id)}
                  onCheckedChange={(checked) => handleSelectLead(lead.id, checked === true)}
                />
              </TableCell>
              {visibleColumns.map((column) => (
                <TableCell key={column.key}>
                  {renderCell(lead, column.key)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </table>
    </ScrollableTableContainer>
  );
}
