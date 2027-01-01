import React, { useState, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Phone, Mail, MapPin, Calendar, User, GripVertical } from "lucide-react";
import { format } from "date-fns";
import { Lead } from "@/hooks/useLeads";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import {
  buildKanbanGroups,
  getLeadKanbanDropUpdates,
  type KanbanColumnOption,
} from "@/lib/kanbanGrouping";
import { resolveToFullName } from "@/lib/staffIdentity";
import { MANUAL_WON_BLOCKED_HINT } from "@/lib/leadStatusOptions";
import { useToast } from "@/hooks/use-toast";

interface LeadKanbanViewProps {
  leads: Lead[];
  onLeadUpdate: (id: string, updates: Partial<Lead>) => void;
  onEditLead: (lead: Lead) => void;
}

const KANBAN_FIELDS = [
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "assigned_to", label: "Assigned To" },
  { value: "source", label: "Source" },
  { value: "construction_stage", label: "Construction Stage" },
];

const PRIORITY_OPTIONS = ["1", "2", "3", "4", "5"];

const statusLabels: Record<string, string> = {
  new: "New",
  "in-progress": "In Progress",
  quoted: "Quoted",
  deal_ready: "Deal Ready",
  won: "Won",
  pending_lost: "Pending Approval",
  lost: "Lost",
};

const priorityLabels: Record<string, string> = {
  "1": "Very High",
  "2": "High",
  "3": "Medium",
  "4": "Low",
  "5": "Very Low",
};

const statusColors: Record<string, string> = {
  new: "bg-blue-100 border-blue-300",
  "in-progress": "bg-yellow-100 border-yellow-300",
  quoted: "bg-purple-100 border-purple-300",
  deal_ready: "bg-teal-100 border-teal-300",
  won: "bg-green-100 border-green-300",
  pending_lost: "bg-violet-100 border-violet-300",
  lost: "bg-red-100 border-red-300",
};

export function LeadKanbanView({ leads, onLeadUpdate, onEditLead }: LeadKanbanViewProps) {
  const { getFieldOptions } = useControlPanelSettings();
  const { staffMembers } = useActiveStaff();
  const { toast } = useToast();
  const [groupBy, setGroupBy] = useState("status");
  const [draggedLead, setDraggedLead] = useState<Lead | null>(null);

  /**
   * The Control Panel options of the grouped field. `source` and
   * `construction_stage` are reconciled through the same builder, so a lead
   * stored as `"Field Visit"` lands in the canonical `field_visit` column
   * instead of creating a second, parallel column.
   */
  const baseColumns = useMemo<KanbanColumnOption[]>(() => {
    if (groupBy === "status") {
      // Won is owned by Convert to Customer. An active Kanban column for it
      // would be a drag target that creates orphan won leads.
      return (getFieldOptions("leads", "status") ?? [])
        .filter((option) => option.value.trim().toLowerCase() !== "won")
        .map((option) => ({
          value: option.value,
          label: option.label || option.value,
        }));
    }
    if (groupBy === "priority") {
      return PRIORITY_OPTIONS.map((value) => ({
        value,
        label: priorityLabels[value] || `Priority ${value}`,
      }));
    }
    if (groupBy === "source" || groupBy === "construction_stage") {
      return (getFieldOptions("leads", groupBy) ?? []).map((option) => ({
        value: option.value,
        label: option.label || option.value,
      }));
    }
    return [];
  }, [getFieldOptions, groupBy]);

  /** Reads the grouped field, resolving assignees to their canonical name. */
  const getRawValue = useMemo(
    () =>
      (lead: Lead): string => {
        switch (groupBy) {
          case "status":
            return lead.status ?? "";
          case "priority":
            return lead.priority == null ? "" : String(lead.priority);
          case "assigned_to":
            // Legacy rows may store an email; resolve it to the staff member's
            // canonical full name so those rows merge into the same column.
            return resolveToFullName(lead.assigned_to, staffMembers, lead.assigned_to ?? "");
          case "source":
            return lead.source ?? "";
          case "construction_stage":
            return lead.construction_stage ?? "";
          default:
            return "";
        }
      },
    [groupBy, staffMembers],
  );

  const getFallbackLabel = useMemo(
    () =>
      (value: string): string => {
        if (groupBy === "status") {
          return statusLabels[value.trim().toLowerCase()] || value;
        }
        if (groupBy === "priority") {
          return priorityLabels[value.trim()] || `Priority ${value}`;
        }
        return value;
      },
    [groupBy],
  );

  const unspecifiedLabel = groupBy === "assigned_to" ? "Unassigned" : "Unspecified";

  const { columns: kanbanColumns, groups: groupedLeads } = useMemo(
    () =>
      buildKanbanGroups<Lead>({
        items: leads,
        baseColumns,
        getRawValue,
        getFallbackLabel,
        unspecifiedLabel,
      }),
    [baseColumns, getFallbackLabel, getRawValue, leads, unspecifiedLabel],
  );

  const getColumnLabel = (value: string) => {
    const column = kanbanColumns.find((candidate) => candidate.value === value);
    return column?.label || value || unspecifiedLabel;
  };

  const handleDragStart = (e: React.DragEvent, lead: Lead) => {
    setDraggedLead(lead);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (e: React.DragEvent, targetColumn: string) => {
    e.preventDefault();
    if (!draggedLead) {
      setDraggedLead(null);
      return;
    }

    const updates = getLeadKanbanDropUpdates(
      draggedLead,
      groupBy,
      targetColumn,
      staffMembers,
    );

    if (updates) {
      onLeadUpdate(draggedLead.id, updates as Partial<Lead>);
    } else if (
      groupBy === "status" &&
      targetColumn.trim().toLowerCase() === "won" &&
      (draggedLead.status ?? "").trim().toLowerCase() !== "won"
    ) {
      toast({
        title: "Cannot move this lead to Won",
        description: MANUAL_WON_BLOCKED_HINT,
        variant: "destructive",
      });
    }
    setDraggedLead(null);
  };

  return (
    <div className="space-y-4">
      {/* Group By Selector */}
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">Group by:</span>
        <Select value={groupBy} onValueChange={setGroupBy}>
          <SelectTrigger className="w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KANBAN_FIELDS.map((field) => (
              <SelectItem key={field.value} value={field.value}>
                {field.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Kanban Columns */}
      <div className="flex gap-4 overflow-x-auto pb-4">
        {kanbanColumns.map((column) => (
          <div
            key={column.value}
            className="flex-shrink-0 w-[300px]"
            onDragOver={handleDragOver}
            onDrop={(e) => handleDrop(e, column.value)}
          >
            <Card className={`h-full ${groupBy === "status" ? statusColors[column.value] || "bg-gray-50 border-gray-200" : "bg-gray-50 border-gray-200"}`}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center justify-between">
                  <span>{getColumnLabel(column.value)}</span>
                  <Badge variant="secondary" className="ml-2">
                    {groupedLeads.get(column.value)?.length || 0}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 max-h-[600px] overflow-y-auto">
                {groupedLeads.get(column.value)?.map((lead) => (
                  <Card
                    key={lead.id}
                    className="cursor-pointer hover:shadow-md transition-shadow bg-background"
                    draggable
                    onDragStart={(e) => handleDragStart(e, lead)}
                    onClick={() => onEditLead(lead)}
                  >
                    <CardContent className="p-3">
                      <div className="flex items-start gap-2">
                        <GripVertical className="h-4 w-4 text-muted-foreground mt-0.5 cursor-grab" />
                        <div className="flex-1 min-w-0">
                          <div className="font-medium truncate">{lead.name}</div>
                          <div className="flex items-center gap-1 text-xs text-muted-foreground mt-1">
                            <Phone className="h-3 w-3" />
                            <span>{lead.phone}</span>
                          </div>
                          {lead.email && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Mail className="h-3 w-3" />
                              <span className="truncate">{lead.email}</span>
                            </div>
                          )}
                          {lead.site_location && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <MapPin className="h-3 w-3" />
                              <span className="truncate">{lead.site_location}</span>
                            </div>
                          )}
                          <div className="flex flex-wrap gap-1 mt-2">
                            {(lead.material_interests as string[] || [])?.slice(0, 2).map((mat) => (
                              <Badge key={mat} variant="outline" className="text-xs">
                                {mat}
                              </Badge>
                            ))}
                            {((lead.material_interests as string[] || [])?.length || 0) > 2 && (
                              <Badge variant="outline" className="text-xs">
                                +{((lead.material_interests as string[] || [])?.length || 0) - 2}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center justify-between mt-2 text-xs text-muted-foreground">
                            <div className="flex items-center gap-1">
                              <User className="h-3 w-3" />
                              <span>{lead.assigned_to}</span>
                            </div>
                            {lead.next_follow_up && (
                              <div className="flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                <span>{format(new Date(lead.next_follow_up), "MMM d")}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {(!groupedLeads.get(column.value) || groupedLeads.get(column.value)?.length === 0) && (
                  <div className="text-center text-sm text-muted-foreground py-4">
                    No leads
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        ))}
      </div>
    </div>
  );
}
