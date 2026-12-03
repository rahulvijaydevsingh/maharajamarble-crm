import React, { useState, useEffect, useMemo } from "react";
import { DateRuleValue } from "@/components/filters/DateRuleValue";
import { buildDynamicFilterOptions } from "@/lib/filterOptions";
import { useControlPanelSettings } from "@/hooks/useControlPanelSettings";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { getStaffDisplayName } from "@/lib/kitHelpers";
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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Trash2, Plus, Copy } from "lucide-react";
import { SavedFilter, FilterConfig, SavedFilterInsert } from "@/hooks/useSavedFilters";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { format } from "date-fns";
import { CalendarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { UNASSIGNED_FILTER_VALUE } from "@/lib/staffIdentity";
import { useToast } from "@/hooks/use-toast";

interface FilterRule {
  id: string;
  field: string;
  operator: string;
  value: string;
  valueDate?: Date;
  logic: "and" | "or";
}

interface TaskSavedFilterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (filter: SavedFilterInsert) => Promise<any>;
  onUpdate?: (id: string, filter: Partial<SavedFilterInsert>) => Promise<any>;
  editingFilter?: SavedFilter | null;
  uniqueTypes: string[];
  /** Canonical assignee options (full-name values + explicit "Unassigned"). */
  uniqueAssignedTo: Array<{ value: string; label: string }>;
  uniqueStatuses: string[];
  uniquePriorities: string[];
  uniqueLeadStatuses: string[];
}

// Task-specific field options
const FIELD_OPTIONS = [
  // Basic Information
  { value: "title", label: "Task Title", type: "text", category: "Basic Information" },
  { value: "description", label: "Description", type: "text", category: "Basic Information" },
  
  // Task Classification
  { value: "status", label: "Status", type: "select", category: "Task Classification" },
  { value: "priority", label: "Priority", type: "select", category: "Task Classification" },
  { value: "type", label: "Task Type", type: "select", category: "Task Classification" },
  { value: "is_starred", label: "Starred", type: "boolean", category: "Task Classification" },
  { value: "is_overdue", label: "Overdue", type: "boolean", category: "Task Classification" },
  { value: "deal_ready", label: "Deal Ready", type: "boolean", category: "Task Classification" },
  
  // Completion
  { value: "completion_outcome", label: "Completion Outcome", type: "text", category: "Completion" },
  { value: "reschedule_count", label: "Reschedule Count", type: "number", category: "Completion" },
  
  // Recurrence
  { value: "is_recurring", label: "Recurring", type: "boolean", category: "Recurrence" },
  { value: "recurrence_frequency", label: "Recurrence Pattern", type: "select", category: "Recurrence" },
  
  // Subtasks
  { value: "has_subtasks", label: "Has Subtasks", type: "boolean", category: "Subtasks" },
  { value: "subtasks_status", label: "Subtasks Completion", type: "select", category: "Subtasks" },
  { value: "has_parent_task", label: "Has Parent Task", type: "boolean", category: "Subtasks" },
  
  // Assignment
  { value: "assigned_to", label: "Assigned To", type: "select", category: "Assignment" },
  { value: "created_by", label: "Created By", type: "text", category: "Assignment" },
  
  // Dates
  { value: "due_date", label: "Due Date", type: "date", category: "Dates" },
  { value: "created_at", label: "Created Date", type: "date", category: "Dates" },
  { value: "snoozed_until", label: "Snoozed Until", type: "date", category: "Dates" },
  
  // Relationship
  { value: "related_entity_type", label: "Related To Type", type: "select", category: "Relationship" },
  { value: "lead_id", label: "Has Related Lead", type: "boolean", category: "Relationship" },
  { value: "lead_status", label: "Lead Status", type: "select", category: "Relationship" },
];

// Operators by field type
const OPERATORS = {
  text: [
    { value: "equals", label: "equals" },
    { value: "not_equals", label: "not equals" },
    { value: "contains", label: "contains" },
    { value: "not_contains", label: "does not contain" },
    { value: "starts_with", label: "starts with" },
    { value: "ends_with", label: "ends with" },
    { value: "is_empty", label: "is empty" },
    { value: "is_not_empty", label: "is not empty" },
  ],
  select: [
    { value: "equals", label: "equals" },
    { value: "not_equals", label: "not equals" },
    { value: "is_empty", label: "is empty" },
    { value: "is_not_empty", label: "is not empty" },
  ],
  date: [
    { value: "equals", label: "equals" },
    { value: "is", label: "is" },
    { value: "before", label: "before" },
    { value: "after", label: "after" },
    { value: "between", label: "between" },
    { value: "is_empty", label: "is empty" },
    { value: "is_not_empty", label: "is not empty" },
    { value: "today", label: "is today" },
    { value: "this_week", label: "this week" },
    { value: "this_month", label: "this month" },
    { value: "last_7_days", label: "last 7 days" },
    { value: "last_30_days", label: "last 30 days" },
    { value: "next_7_days", label: "next 7 days" },
    { value: "next_30_days", label: "next 30 days" },
    { value: "overdue", label: "is overdue" },
  ],
  number: [
    { value: "equals", label: "equals" },
    { value: "not_equals", label: "not equals" },
    { value: "greater_than", label: "greater than" },
    { value: "greater_than_or_equal", label: "greater than or equal to" },
    { value: "less_than", label: "less than" },
    { value: "less_than_or_equal", label: "less than or equal to" },
    { value: "is_empty", label: "is empty" },
    { value: "is_not_empty", label: "is not empty" },
  ],
  boolean: [
    { value: "is_true", label: "Yes" },
    { value: "is_false", label: "No" },
  ],
};

const STATUS_OPTIONS = [
  { value: "Pending", label: "Pending" },
  { value: "In Progress", label: "In Progress" },
  { value: "Completed", label: "Completed" },
  { value: "Overdue", label: "Overdue" },
  { value: "Cancelled", label: "Cancelled" },
];

const PRIORITY_OPTIONS = [
  { value: "High", label: "High" },
  { value: "Medium", label: "Medium" },
  { value: "Low", label: "Low" },
];

const TYPE_OPTIONS = [
  { value: "Follow-up Call", label: "Follow-up Call" },
  { value: "Follow-up Meeting", label: "Follow-up Meeting" },
  { value: "Sample Delivery", label: "Sample Delivery" },
  { value: "Site Visit", label: "Site Visit" },
  { value: "Quotation Preparation", label: "Quotation Preparation" },
  { value: "Feedback Collection", label: "Feedback Collection" },
  { value: "Other", label: "Other" },
];

const RECURRENCE_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
];

const SUBTASKS_STATUS_OPTIONS = [
  { value: "all_complete", label: "All Complete" },
  { value: "partial", label: "Partially Complete" },
  { value: "none_complete", label: "None Complete" },
];

const RELATED_ENTITY_OPTIONS = [
  { value: "lead", label: "Lead" },
  { value: "professional", label: "Professional" },
  { value: "customer", label: "Customer" },
];

const LEAD_STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "in-progress", label: "In Progress" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
  { value: "deleted", label: "Deleted" },
];

// Date operators that require a non-empty rule value.
const DATE_VALUE_OPERATORS = ["equals", "is", "before", "after", "between"];

export function TaskSavedFilterDialog({
  open,
  onOpenChange,
  onSave,
  onUpdate,
  editingFilter,
  uniqueTypes,
  uniqueAssignedTo,
  uniqueStatuses,
  uniquePriorities,
  uniqueLeadStatuses,
}: TaskSavedFilterDialogProps) {
  const { staffMembers } = useActiveStaff();
  const { getFieldOptions } = useControlPanelSettings();
  const { toast } = useToast();
  const [rules, setRules] = useState<FilterRule[]>([]);
  const [filterName, setFilterName] = useState("");
  const [isShared, setIsShared] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (editingFilter) {
      setFilterName(editingFilter.name);
      setIsShared(editingFilter.is_shared);
      setIsDefault(editingFilter.is_default);
      
      const config = editingFilter.filter_config;
      const newRules: FilterRule[] = [];
      
      if (config.advancedRules?.length) {
        // Load from advancedRules ONLY to avoid duplicates
        config.advancedRules.forEach((rule: any) => {
          newRules.push({
            id: crypto.randomUUID(),
            field: rule.field,
            operator: rule.operator,
            value: rule.value,
            logic: rule.logic || "and",
          });
        });
      } else {
        // Legacy fallback for old filters without advancedRules.
        // Multiple values in the same selector array are joined with OR.
        const pushLegacyGroup = (field: string, values: string[] | undefined) => {
          (values || []).forEach((v, index) => {
            newRules.push({
              id: crypto.randomUUID(),
              field,
              operator: "equals",
              value: v,
              logic: index < (values || []).length - 1 ? "or" : "and",
            });
          });
        };
        pushLegacyGroup("status", config.statusFilter);
        pushLegacyGroup("priority", config.priorityFilter);
        pushLegacyGroup("type", config.sourceFilter); // sourceFilter stores task types
        pushLegacyGroup("assigned_to", config.assignedToFilter);
      }
      
      setRules(newRules.length > 0 ? newRules : [createEmptyRule()]);
    } else {
      resetForm();
    }
  }, [editingFilter, open]);

  const createEmptyRule = (): FilterRule => ({
    id: crypto.randomUUID(),
    field: "",
    operator: "equals",
    value: "",
    logic: "and",
  });

  const resetForm = () => {
    setRules([createEmptyRule()]);
    setFilterName("");
    setIsShared(false);
    setIsDefault(false);
  };

  const addRule = () => {
    setRules([...rules, createEmptyRule()]);
  };

  const duplicateRule = (index: number) => {
    const ruleToCopy = rules[index];
    const newRule = { ...ruleToCopy, id: crypto.randomUUID() };
    const newRules = [...rules];
    newRules.splice(index + 1, 0, newRule);
    setRules(newRules);
  };

  const removeRule = (id: string) => {
    if (rules.length > 1) {
      setRules(rules.filter((r) => r.id !== id));
    }
  };

  const updateRule = (id: string, updates: Partial<FilterRule>) => {
    setRules(rules.map((r) => (r.id === id ? { ...r, ...updates } : r)));
  };

  const getFieldConfig = (field: string) => {
    return FIELD_OPTIONS.find((f) => f.value === field);
  };

  const getFieldType = (field: string) => {
    return getFieldConfig(field)?.type || "text";
  };

  const getOperators = (field: string) => {
    const type = getFieldType(field) as keyof typeof OPERATORS;
    return OPERATORS[type] || OPERATORS.text;
  };

  const getValueOptions = (field: string) => {
    switch (field) {
      case "status":
        return buildDynamicFilterOptions([...getFieldOptions("tasks", "status"), ...STATUS_OPTIONS], uniqueStatuses, { includeUnspecified: true });
      case "priority":
        return buildDynamicFilterOptions([...getFieldOptions("tasks", "priority"), ...PRIORITY_OPTIONS], uniquePriorities, { includeUnspecified: true });
      case "type":
        return buildDynamicFilterOptions([...getFieldOptions("tasks", "type"), ...TYPE_OPTIONS], uniqueTypes, { includeUnspecified: true });
      case "assigned_to": {
        const options = (uniqueAssignedTo || []).map((option) => ({ ...option }));
        if (!options.some((option) => option.value === UNASSIGNED_FILTER_VALUE)) {
          options.push({ value: UNASSIGNED_FILTER_VALUE, label: "Unassigned" });
        }
        return options;
      }
      case "recurrence_frequency":
        return RECURRENCE_OPTIONS;
      case "subtasks_status":
        return SUBTASKS_STATUS_OPTIONS;
      case "related_entity_type":
        return RELATED_ENTITY_OPTIONS;
      case "lead_status":
        return buildDynamicFilterOptions([...getFieldOptions("leads", "status"), ...LEAD_STATUS_OPTIONS], uniqueLeadStatuses, { includeUnspecified: true });
      default:
        return [];
    }
  };

  const needsValueInput = (operator: string) => {
    return !["is_empty", "is_not_empty", "today", "this_week", "this_month", "last_7_days", "last_30_days", "next_7_days", "next_30_days", "overdue", "is_true", "is_false"].includes(operator);
  };

  const buildFilterConfig = (): FilterConfig => {
    const config: FilterConfig = {
      statusFilter: [],
      assignedToFilter: [],
      sourceFilter: [], // Used for task types
      priorityFilter: [],
      materialsFilter: [],
      createdDateRange: { from: null, to: null },
      lastFollowUpRange: { from: null, to: null },
      nextFollowUpRange: { from: null, to: null },
      advancedRules: [],
    };

    rules.forEach((rule) => {
      if (!rule.field) return;

      config.advancedRules = config.advancedRules || [];
      config.advancedRules.push({
        field: rule.field,
        operator: rule.operator,
        value: rule.value,
        logic: rule.logic,
      });
    });

    return config;
  };

  const handleSubmit = async () => {
    if (!filterName.trim()) return;

    // Block saving date rules whose operator requires a value but has none.
    const emptyDateRule = rules.find(
      (rule) =>
        rule.field &&
        getFieldType(rule.field) === "date" &&
        DATE_VALUE_OPERATORS.includes(rule.operator) &&
        !rule.value.trim(),
    );
    if (emptyDateRule) {
      toast({
        title: "Date value required",
        description: `The "${FIELD_OPTIONS.find((f) => f.value === emptyDateRule.field)?.label || emptyDateRule.field}" rule uses "${emptyDateRule.operator}" and needs a date value.`,
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const filterConfig = buildFilterConfig();

      if (editingFilter && onUpdate) {
        await onUpdate(editingFilter.id, {
          name: filterName,
          filter_config: filterConfig,
          is_shared: isShared,
          is_default: isDefault,
        });
      } else {
        await onSave({
          name: filterName,
          filter_config: filterConfig,
          is_shared: isShared,
          is_default: isDefault,
        });
      }

      onOpenChange(false);
      resetForm();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Group fields by category
  const groupedFields = FIELD_OPTIONS.reduce((acc, field) => {
    if (!acc[field.category]) {
      acc[field.category] = [];
    }
    acc[field.category].push(field);
    return acc;
  }, {} as Record<string, typeof FIELD_OPTIONS>);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[700px] max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle>{editingFilter ? "Edit Filter" : "Create Task Filter"}</DialogTitle>
          <DialogDescription>
            {editingFilter ? "Modify your saved filter rules." : "Create filter rules with advanced logic to save and apply later."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4 flex-1 overflow-y-auto">
          {/* Add Rule Select */}
          <div className="flex gap-2 items-center">
            <Select onValueChange={(field) => {
              if (rules.length === 1 && !rules[0].field) {
                updateRule(rules[0].id, { field });
              } else {
                setRules([...rules, { ...createEmptyRule(), field }]);
              }
            }}>
              <SelectTrigger className="flex-1">
                <SelectValue placeholder="+ Add Filter Rule" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(groupedFields).map(([category, fields]) => (
                  <SelectGroup key={category}>
                    <SelectLabel>{category}</SelectLabel>
                    {fields.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" size="icon" onClick={addRule}>
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          {/* Rules List */}
          <div className="space-y-2 max-h-[350px] overflow-y-auto">
            {rules.map((rule, index) => (
              <div key={rule.id} className="space-y-2">
                {/* Logic operator between rules */}
                {index > 0 && (
                  <div className="flex justify-center">
                    <RadioGroup
                      value={rules[index - 1].logic}
                      onValueChange={(v) => updateRule(rules[index - 1].id, { logic: v as "and" | "or" })}
                      className="flex gap-4 bg-muted/50 rounded-full px-4 py-1"
                    >
                      <div className="flex items-center space-x-1">
                        <RadioGroupItem value="and" id={`and-${index}`} className="h-3 w-3" />
                        <Label htmlFor={`and-${index}`} className="text-xs font-medium cursor-pointer">AND</Label>
                      </div>
                      <div className="flex items-center space-x-1">
                        <RadioGroupItem value="or" id={`or-${index}`} className="h-3 w-3" />
                        <Label htmlFor={`or-${index}`} className="text-xs font-medium cursor-pointer">OR</Label>
                      </div>
                    </RadioGroup>
                  </div>
                )}

                {/* Rule Row */}
                <div className={cn(
                  "flex items-center gap-2 p-3 border rounded-lg transition-colors",
                  rule.field ? "bg-card" : "bg-muted/30"
                )}>
                  {/* Field Select */}
                  <Select value={rule.field} onValueChange={(v) => updateRule(rule.id, { field: v, operator: "equals", value: "" })}>
                    <SelectTrigger className="w-[140px]">
                      <SelectValue placeholder="Field" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(groupedFields).map(([category, fields]) => (
                        <SelectGroup key={category}>
                          <SelectLabel>{category}</SelectLabel>
                          {fields.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>

                  {/* Operator Select */}
                  {rule.field && (
                    <Select
                        value={rule.operator}
                        onValueChange={(v) => updateRule(rule.id, {
                          operator: v,
                          value: getFieldType(rule.field) === "date" ? "" : rule.value,
                        })}
                      >
                      <SelectTrigger className="w-[140px]">
                        <SelectValue placeholder="Operator" />
                      </SelectTrigger>
                      <SelectContent>
                        {getOperators(rule.field).map((op) => (
                          <SelectItem key={op.value} value={op.value}>
                            {op.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  {/* Value Input */}
                  {rule.field && needsValueInput(rule.operator) && (
                    <>
                      {getFieldType(rule.field) === "select" ? (
                        <Select value={rule.value} onValueChange={(v) => updateRule(rule.id, { value: v })}>
                          <SelectTrigger className="flex-1">
                            <SelectValue placeholder="Value" />
                          </SelectTrigger>
                          <SelectContent>
                            {getValueOptions(rule.field).map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : getFieldType(rule.field) === "date" ? (
                        <DateRuleValue value={rule.value} isRange={rule.operator === "between"} onChange={(value) => updateRule(rule.id, { value })} />
                      ) : getFieldType(rule.field) === "number" ? (
                        <Input
                          type="number"
                          min={0}
                          value={rule.value}
                          onChange={(e) => updateRule(rule.id, { value: e.target.value })}
                          placeholder="Enter number"
                          className="flex-1"
                        />
                      ) : (
                        <Input
                          value={rule.value}
                          onChange={(e) => updateRule(rule.id, { value: e.target.value })}
                          placeholder="Value"
                          className="flex-1"
                        />
                      )}
                    </>
                  )}

                  {/* Actions */}
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" size="icon" onClick={() => duplicateRule(index)} className="h-8 w-8">
                      <Copy className="h-3 w-3" />
                    </Button>
                    <Button 
                      type="button" 
                      variant="ghost" 
                      size="icon" 
                      onClick={() => removeRule(rule.id)}
                      disabled={rules.length === 1}
                      className="h-8 w-8 text-red-600 hover:text-red-700"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Filter Settings */}
          <div className="space-y-4 pt-4 border-t">
            <div className="space-y-2">
              <Label htmlFor="filterName">Filter Name *</Label>
              <Input
                id="filterName"
                value={filterName}
                onChange={(e) => setFilterName(e.target.value)}
                placeholder="Enter filter name..."
              />
            </div>
            
            <div className="flex items-center justify-between">
              <div>
                <Label>Share with team</Label>
                <p className="text-xs text-muted-foreground">Make this filter available to all team members</p>
              </div>
              <Switch checked={isShared} onCheckedChange={setIsShared} />
            </div>
            
            <div className="flex items-center justify-between">
              <div>
                <Label>Set as default</Label>
                <p className="text-xs text-muted-foreground">Apply this filter automatically when loading tasks</p>
              </div>
              <Switch checked={isDefault} onCheckedChange={setIsDefault} />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={!filterName.trim() || isSubmitting}>
            {isSubmitting ? "Saving..." : editingFilter ? "Update Filter" : "Save Filter"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
