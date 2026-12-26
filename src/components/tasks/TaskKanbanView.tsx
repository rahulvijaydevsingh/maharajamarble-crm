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
import { Calendar, User, GripVertical, Clock, Phone, LinkIcon, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";
import { Task } from "@/hooks/useTasks";
import { PhoneLink } from "@/components/shared/PhoneLink";
import { useTaskDetailModal } from "@/contexts/TaskDetailModalContext";
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { useActiveStaff } from '@/hooks/useActiveStaff';
import { calculateTaskStatus, type TaskStatus } from '@/lib/taskStatusService';
import {
  buildKanbanGroups,
  getTaskKanbanDropUpdates,
  isTaskKanbanCancelConfirmation,
  type KanbanColumnOption,
} from '@/lib/kanbanGrouping';
import { resolveToFullName } from '@/lib/staffIdentity';
import { isEntityTypeMatch } from '@/lib/entityType';
import { isTerminalTaskStatus } from '@/lib/taskTerminal';

interface TaskKanbanViewProps {
  tasks: Task[];
  onTaskUpdate: (id: string, updates: Partial<Task>) => void;
  onTaskLifecycleAction?: (id: string, action: "cancel" | "reopen") => Promise<void>;
  onEditTask: (task: Task) => void;
  onRequestCompleteTask?: (task: Task) => void;
}

const KANBAN_FIELDS = [
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "assigned_to", label: "Assigned To" },
  { value: "type", label: "Task Type" },
];

const STATUS_OPTIONS = ["Pending", "In Progress", "Completed", "Cancelled", "Overdue"];
const PRIORITY_OPTIONS = ["High", "Medium", "Low"];

const statusLabels: Record<string, string> = {
  Pending: "Pending",
  "In Progress": "In Progress",
  Completed: "Completed",
  Cancelled: "Cancelled",
  Overdue: "Overdue",
};

const priorityLabels: Record<string, string> = {
  High: "High",
  Medium: "Medium",
  Low: "Low",
};

const statusColors: Record<string, string> = {
  Pending: "bg-blue-100 border-blue-300",
  "In Progress": "bg-yellow-100 border-yellow-300",
  Completed: "bg-green-100 border-green-300",
  Cancelled: "bg-gray-100 border-gray-300",
  Overdue: "bg-red-100 border-red-300",
};

const priorityColors: Record<string, string> = {
  High: "bg-red-100 border-red-300",
  Medium: "bg-yellow-100 border-yellow-300",
  Low: "bg-green-100 border-green-300",
};

type KanbanTask = Task & { computedStatus: TaskStatus };

export function TaskKanbanView({ tasks, onTaskUpdate, onTaskLifecycleAction, onEditTask, onRequestCompleteTask }: TaskKanbanViewProps) {
  const { getOptionLabel, getFieldOptions } = useControlPanelSettings();
  const { staffMembers } = useActiveStaff();
  const { openTask } = useTaskDetailModal();
  const [groupBy, setGroupBy] = useState("status");
  const [draggedTask, setDraggedTask] = useState<KanbanTask | null>(null);

  // Every task uses the same status rules as the task table, including due_time and Cancelled.
  const transformedTasks = useMemo<KanbanTask[]>(
    () => tasks.map((task) => ({ ...task, computedStatus: calculateTaskStatus(task) })),
    [tasks],
  );

  const baseColumns = useMemo<KanbanColumnOption[]>(() => {
    if (groupBy === "status") {
      return STATUS_OPTIONS.map((value) => ({ value, label: statusLabels[value] || value }));
    }
    if (groupBy === "priority") {
      return PRIORITY_OPTIONS.map((value) => ({ value, label: priorityLabels[value] || value }));
    }
    if (groupBy === "type") {
      return (getFieldOptions("tasks", "type") ?? []).map((option) => ({
        value: option.value,
        label: option.label || option.value,
      }));
    }
    return [];
  }, [getFieldOptions, groupBy]);

  const getRawValue = useMemo(
    () =>
      (task: KanbanTask): string => {
        switch (groupBy) {
          case "status":
            return task.computedStatus ?? "";
          case "priority":
            return task.priority ?? "";
          case "type":
            return task.type ?? "";
          case "assigned_to":
            // Legacy rows may store an email; resolve it to the staff member's
            // canonical full name so those rows merge into the same column.
            return resolveToFullName(task.assigned_to, staffMembers, task.assigned_to ?? "");
          default:
            return "";
        }
      },
    [groupBy, staffMembers],
  );

  const unspecifiedLabel = groupBy === "assigned_to" ? "Unassigned" : "Unspecified";

  const { columns: kanbanColumns, groups: groupedTasks } = useMemo(
    () =>
      buildKanbanGroups<KanbanTask>({
        items: transformedTasks,
        baseColumns,
        getRawValue,
        unspecifiedLabel,
      }),
    [baseColumns, getRawValue, transformedTasks, unspecifiedLabel],
  );

  const getColumnLabel = (value: string) => {
    const column = kanbanColumns.find((candidate) => candidate.value === value);
    if (column) return column.label || value;
    if (groupBy === "status") return statusLabels[value] || value;
    if (groupBy === "priority") return priorityLabels[value] || value;
    return value || unspecifiedLabel;
  };

  const getColumnColor = (value: string) => {
    if (groupBy === "status") return statusColors[value] || "bg-gray-50 border-gray-200";
    if (groupBy === "priority") return priorityColors[value] || "bg-gray-50 border-gray-200";
    return "bg-gray-50 border-gray-200";
  };

  const handleDragStart = (e: React.DragEvent, task: KanbanTask) => {
    setDraggedTask(task);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = async (e: React.DragEvent, targetColumn: string) => {
    e.preventDefault();
    if (!draggedTask) return;

    const result = getTaskKanbanDropUpdates(
      draggedTask,
      groupBy,
      targetColumn,
      staffMembers,
    );

    if (!result) {
      setDraggedTask(null);
      return;
    }

    // Cancelling a task is destructive, so a stray drag must never do it.
    if (isTaskKanbanCancelConfirmation(result)) {
      const confirmed =
        typeof window === "undefined" ||
        window.confirm(
          `Cancel "${draggedTask.title}"? The task will be marked as cancelled.`,
        );
      if (confirmed) {
        if (onTaskLifecycleAction) await onTaskLifecycleAction(draggedTask.id, "cancel");
        else onTaskUpdate(draggedTask.id, { status: "Cancelled" });
      }
      setDraggedTask(null);
      return;
    }

    // Completing a task goes through the existing completion workflow.
    if (result.status === "Completed" && onRequestCompleteTask) {
      onRequestCompleteTask(draggedTask);
      setDraggedTask(null);
      return;
    }

    if (groupBy === "status" && isTerminalTaskStatus(draggedTask.status) && result.status === "Pending" && onTaskLifecycleAction) {
      await onTaskLifecycleAction(draggedTask.id, "reopen");
    } else {
      onTaskUpdate(draggedTask.id, result as Partial<Task>);
    }
    setDraggedTask(null);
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
            onDrop={(e) => { void handleDrop(e, column.value); }}
          >
            <Card className={`h-full ${getColumnColor(column.value)}`}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium flex items-center justify-between">
                  <span>{getColumnLabel(column.value)}</span>
                  <Badge variant="secondary" className="ml-2">
                    {groupedTasks.get(column.value)?.length || 0}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 max-h-[600px] overflow-y-auto">
                {groupedTasks.get(column.value)?.map((task) => (
                  <Card
                    key={task.id}
                    className="cursor-pointer hover:shadow-md transition-shadow bg-background"
                    draggable
                    onDragStart={(e) => handleDragStart(e, task)}
                    onClick={() => openTask(task.id)}
                  >
                    <CardContent className="p-3">
                      <div className="flex items-start gap-2">
                        <GripVertical className="h-4 w-4 text-muted-foreground mt-0.5 cursor-grab" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-medium truncate">{task.title}</div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditTask(task);
                              }}
                              title="Edit"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                          </div>

                          {task.lead && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground mt-1">
                              <LinkIcon className="h-3 w-3" />
                              <span className="truncate">{task.lead.name}</span>
                            </div>
                          )}

                          {task.lead?.phone && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground">
                              <Phone className="h-3 w-3" />
                              <PhoneLink
                                phone={task.lead.phone}
                                className="text-xs"
                                onClick={(e) => e.stopPropagation()}
                                log={{
                                  leadId: task.lead_id || undefined,
                                  customerId: isEntityTypeMatch(task.related_entity_type, 'customer') ? (task.related_entity_id || undefined) : undefined,
                                  relatedEntityType: task.related_entity_type || undefined,
                                  relatedEntityId: task.related_entity_id || undefined,
                                }}
                              />
                            </div>
                          )}

                          <div className="flex flex-wrap gap-1 mt-2">
                            <Badge
                              variant="outline"
                              className={`text-xs ${
                                task.priority === "High" ? "border-red-300 text-red-600" :
                                task.priority === "Low" ? "border-green-300 text-green-600" :
                                "border-yellow-300 text-yellow-600"
                              }`}
                            >
                              {task.priority}
                            </Badge>
                            <Badge variant="outline" className="text-xs">
                              {getOptionLabel('tasks', 'type', task.type)}
                            </Badge>
                          </div>

                          <div className="flex items-center justify-between mt-2 text-xs text-muted-foreground">
                            <div className="flex items-center gap-1">
                              <User className="h-3 w-3" />
                              <span>{task.assigned_to}</span>
                            </div>
                            {task.due_date && (
                              <div className={`flex items-center gap-1 ${
                                task.computedStatus === 'Overdue' ? 'text-red-600' : ''
                              }`}>
                                <Clock className="h-3 w-3" />
                                <span>{format(new Date(task.due_date), "MMM d")}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {(!groupedTasks.get(column.value) || groupedTasks.get(column.value)?.length === 0) && (
                  <div className="text-center text-sm text-muted-foreground py-4">
                    No tasks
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
