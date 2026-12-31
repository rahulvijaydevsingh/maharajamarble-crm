import React, { useEffect, useMemo, useState, useRef } from "react";
import { isEntityTypeMatch, normalizeEntityType } from "@/lib/entityType";
import { isTerminalTaskStatus } from "@/lib/taskTerminal";
import { calculateTaskStatus } from "@/lib/taskStatusService";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { usePermissions } from "@/hooks/usePermissions";
import { useTasks, Task } from "@/hooks/useTasks";
import { useLeads, Lead } from "@/hooks/useLeads";
import { useCustomers, Customer } from "@/hooks/useCustomers";
import { useToast } from "@/hooks/use-toast";
import { useActiveStaff } from "@/hooks/useActiveStaff";
import { getStaffDisplayName } from "@/lib/kitHelpers";
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { useAuth } from "@/contexts/AuthContext";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import { openProfileWindowOrFallback } from "@/components/desktop-windows/profileWindowFallback";
import { ShareCrmDialog } from "@/components/shared/ShareCrmDialog";
import { canActorGrantShareAccess } from "@/lib/crmShare";
import { createTaskMutationId } from "@/lib/taskLifecycleService";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { EntityAttachmentsTab } from "@/components/shared/EntityAttachmentsTab";
import { PhoneLink } from "@/components/shared/PhoneLink";
import { SnoozeMenu } from "@/components/tasks/form/SnoozeMenu";
import { EditTaskDialog } from "@/components/tasks/EditTaskDialog";
import { TaskCompletionDialog } from "@/components/tasks/TaskCompletionDialog";
import { useTaskActivityLog } from "@/hooks/useTaskActivityLog";
import { TaskActivityTimeline } from "@/components/tasks/TaskActivityTimeline";
import { LeadDetailView } from "@/components/leads/LeadDetailView";
import { CustomerDetailView } from "@/components/customers/CustomerDetailView";
import { ProfessionalDetailView } from "@/components/professionals/ProfessionalDetailView";
import { AddProfessionalDialog } from "@/components/professionals/AddProfessionalDialog";
import { useProfessionals, Professional } from "@/hooks/useProfessionals";
import { TaskSubtasksCard } from "@/components/tasks/TaskSubtasksCard";
import { useZLayer } from '@/contexts/ZLayerContext';
import { useReminders } from "@/hooks/useReminders";
import { AddReminderDialog } from "@/components/leads/detail-tabs/AddReminderDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Bell, Plus } from "lucide-react";

import { format } from "date-fns";
import { CheckCircle2, ChevronDown, Copy, Pencil, Trash2, X } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

type RelatedPerson =
  | { type: "lead"; id: string; name: string; phone: string | null }
  | { type: "customer"; id: string; name: string; phone: string | null }
  | { type: "professional"; id: string; name: string; phone: string | null; professional_type?: string | null }
  | null;

function ValueRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="text-sm font-medium text-right break-words">{value}</div>
    </div>
  );
}

export function TaskDetailView({
  taskId,
  open,
  onOpenChange,
  renderMode = "dialog",
  onCloseWindow,
}: {
  taskId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  renderMode?: "dialog" | "window";
  initialMode?: "view" | "edit";
  initialTab?: string;
  onCloseWindow?: () => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { getOptionLabel } = useControlPanelSettings();
  const { canEdit, canDelete } = usePermissions();
  const {
    tasks,
    updateTask,
    runTaskLifecycleAction,
    addTask,
    deleteTask,
    snoozeTask,
    createNextRecurringInstance,
    previewNextRecurringDueDate,
  } = useTasks();
  const { leads } = useLeads();
  const { customers } = useCustomers();
  const { professionals, deleteProfessional } = useProfessionals();
  const { staffMembers } = useActiveStaff();
  const { role, profile, user } = useAuth();
  const { openProfileWindow } = useDesktopWindow();
  const { zIndex } = useZLayer(
    taskId ? `task-${taskId}` : '',
    'task_panel',
    !!open && renderMode === "dialog"
  );

  const [task, setTask] = useState<Task | null>(null);
  const [loading, setLoading] = useState(false);
  const [related, setRelated] = useState<RelatedPerson>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [addReminderOpen, setAddReminderOpen] = useState(false);
  const [savingReminder, setSavingReminder] = useState(false);

  // Reminders for this task
  const { reminders: taskReminders, addReminder: addTaskReminder, dismissReminder: dismissTaskReminder, deleteReminder: deleteTaskReminder } = useReminders('task', taskId || undefined);

  const handleAddTaskReminderSave = async (data: {
    title: string;
    description: string;
    reminder_datetime: string;
    is_recurring: boolean;
    recurrence_pattern: string | null;
    recurrence_end_date: string | null;
    assigned_to: string;
  }) => {
    if (!task || savingReminder) return;
    setSavingReminder(true);
    try {
      await addTaskReminder({
        title: data.title,
        description: data.description,
        reminder_datetime: data.reminder_datetime,
        is_recurring: data.is_recurring,
        recurrence_pattern: data.recurrence_pattern as "daily" | "weekly" | "monthly" | "yearly" | null,
        recurrence_end_date: data.recurrence_end_date,
        entity_type: 'task',
        entity_id: task.id,
        assigned_to: data.assigned_to,
      });
      setAddReminderOpen(false);
    } finally {
      setSavingReminder(false);
    }
  };

  // Parent task & follow-up children
  const [parentTask, setParentTask] = useState<{ id: string; title: string } | null>(null);
  const [followUpTasks, setFollowUpTasks] = useState<{ id: string; title: string; status: string; due_date: string }[]>([]);
  const [parentActivityEntries, setParentActivityEntries] = useState<any[]>([]);
  const [parentHistoryOpen, setParentHistoryOpen] = useState(false);

  // Related modals
  const [leadDetailOpen, setLeadDetailOpen] = useState(false);
  const [customerDetailOpen, setCustomerDetailOpen] = useState(false);
  const [professionalDetailOpen, setProfessionalDetailOpen] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [selectedProfessional, setSelectedProfessional] = useState<Professional | null>(null);
  const [editingProfessional, setEditingProfessional] = useState<Professional | null>(null);
  const [profEditDialogOpen, setProfEditDialogOpen] = useState(false);
  const pendingProfEdit = useRef<Professional | null>(null);

  // For chain navigation from timeline
  const [chainTaskId, setChainTaskId] = useState<string | null>(null);

  useEffect(() => {
    if (!professionalDetailOpen && pendingProfEdit.current !== null) {
      const profToEdit = pendingProfEdit.current;
      pendingProfEdit.current = null;
      const timerId = window.setTimeout(() => {
        setEditingProfessional(profToEdit);
        setProfEditDialogOpen(true);
      }, 200);
      return () => window.clearTimeout(timerId);
    }
  }, [professionalDetailOpen]);

  const fromStore = useMemo(
    () => (taskId ? tasks.find((t) => t.id === taskId) || null : null),
    [tasks, taskId]
  );

  // Effect 1: Sync store data to local state immediately.
  // Runs whenever the store updates — no DB fetch here.
  useEffect(() => {
    if (fromStore) {
      setTask(fromStore);
      setLoading(false);
    }
  }, [fromStore]);

  // Effect 2: Fetch fresh data from DB.
  // Runs ONLY when the modal opens or the task ID changes —
  // NOT on every background store update.
  useEffect(() => {
    let cancelled = false;

    async function loadTask() {
      if (!open) return;
      if (!taskId) {
        setTask(null);
        setRelated(null);
        setLoading(false);
        return;
      }

      // Only show spinner if we have no store data to display
      if (!fromStore) {
        setLoading(true);
      }

      try {
        const { data, error } = await supabase
          .from("tasks")
          .select(`*, lead:leads(id, name, phone, site_plus_code)`)
          .eq("id", taskId)
          .maybeSingle();

        if (error) throw error;
        if (cancelled) return;
        setTask((data as unknown as Task) || null);
      } catch (e) {
        console.error("Failed to load task:", e);
        if (!cancelled && !fromStore) setTask(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadTask();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, taskId]); // fromStore intentionally omitted — see Effect 1

  useEffect(() => {
    let cancelled = false;

    async function loadRelated() {
      if (!open) return;
      if (!task) {
        setRelated(null);
        return;
      }

      const relType = normalizeEntityType(task.related_entity_type);
      if (relType && task.related_entity_id) {
        const relId = task.related_entity_id;

        if (relType === "lead") {
          const leadFromStore = leads.find((l) => l.id === relId);
          if (leadFromStore) {
            setRelated({ type: "lead", id: relId, name: leadFromStore.name, phone: leadFromStore.phone || null });
            return;
          }
          const { data } = await supabase
            .from("leads")
            .select("id,name,phone")
            .eq("id", relId)
            .maybeSingle();
          if (!cancelled && data) setRelated({ type: "lead", id: data.id, name: data.name, phone: data.phone || null });
          return;
        }

        if (relType === "customer") {
          const customerFromStore = customers.find((c) => c.id === relId);
          if (customerFromStore) {
            setRelated({ type: "customer", id: relId, name: customerFromStore.name, phone: customerFromStore.phone || null });
            return;
          }
          const { data } = await supabase
            .from("customers")
            .select("id,name,phone")
            .eq("id", relId)
            .maybeSingle();
          if (!cancelled && data) setRelated({ type: "customer", id: data.id, name: data.name, phone: data.phone || null });
          return;
        }

        if (relType === "professional") {
          const professionalFromStore = professionals.find((p) => p.id === relId);
          if (professionalFromStore) {
            setRelated({
              type: "professional",
              id: relId,
              name: professionalFromStore.name,
              phone: professionalFromStore.phone || null,
              professional_type: professionalFromStore.professional_type || null,
            });
            return;
          }

          const { data } = await supabase
            .from("professionals")
            .select("id,name,phone,professional_type")
            .eq("id", relId)
            .maybeSingle();
          if (!cancelled && data) {
            setRelated({
              type: "professional",
              id: data.id,
              name: data.name,
              phone: data.phone || null,
              professional_type: data.professional_type || null,
            });
          }
          return;
        }
      }

      if (task.lead?.id) {
        setRelated({ type: "lead", id: task.lead.id, name: task.lead.name, phone: task.lead.phone || null });
        return;
      }

      setRelated(null);
    }

    void loadRelated();
    return () => {
      cancelled = true;
    };
  }, [open, task, leads, customers, professionals]);

  // Load parent task and follow-up children
  useEffect(() => {
    let cancelled = false;

    async function loadChain() {
      if (!open || !task) {
        setParentTask(null);
        setFollowUpTasks([]);
        return;
      }

      // Parent
      if (task.parent_task_id) {
        const { data } = await supabase
          .from("tasks")
          .select("id, title")
          .eq("id", task.parent_task_id)
          .maybeSingle();
        if (!cancelled && data) setParentTask({ id: data.id, title: data.title });
        else if (!cancelled) setParentTask(null);

        // Fetch parent's activity log
        const { data: parentActivity } = await (supabase
          .from("task_activity_log" as any)
          .select("*")
          .eq("task_id", task.parent_task_id)
          .order("created_at", { ascending: true })
          .limit(50) as any);
        if (!cancelled) setParentActivityEntries(parentActivity || []);
      } else {
        setParentTask(null);
        setParentActivityEntries([]);
      }

      // Children
      const { data: children } = await supabase
        .from("tasks")
        .select("id, title, status, due_date")
        .eq("parent_task_id", task.id)
        .order("due_date", { ascending: true })
        .limit(20);
      if (!cancelled) setFollowUpTasks(children || []);
    }

    void loadChain();
    return () => { cancelled = true; };
  }, [open, task?.id, task?.parent_task_id]);

  const { entries, loading: activityLoading, hasMore, loadMore } = useTaskActivityLog(taskId);

  const canEditTask = canEdit("tasks");
  const canDeleteTask = canDelete("tasks");

  const openLeadDetailLegacyDialog = async (leadId: string) => {
    const leadFromStore = leads.find((l) => l.id === leadId);
    if (leadFromStore) {
      setSelectedLead(leadFromStore);
      setLeadDetailOpen(true);
      return;
    }

    try {
      const { data, error } = await supabase.from("leads").select("*").eq("id", leadId).maybeSingle();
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
      console.error("Failed to fetch lead:", e);
      toast({ title: "Could not open lead", description: e?.message || "Please try again.", variant: "destructive" });
    }
  };

  const openCustomerDetailLegacyDialog = async (customerId: string) => {
    const customerFromStore = customers.find((c) => c.id === customerId);
    if (customerFromStore) {
      setSelectedCustomer(customerFromStore);
      setCustomerDetailOpen(true);
      return;
    }

    try {
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .eq("id", customerId)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        toast({ title: "Customer not found", description: "It may have been deleted.", variant: "destructive" });
        return;
      }
      setSelectedCustomer(data as unknown as Customer);
      setCustomerDetailOpen(true);
    } catch (e: any) {
      console.error("Failed to fetch customer:", e);
      toast({ title: "Could not open customer", description: e?.message || "Please try again.", variant: "destructive" });
    }
  };

  const openProfessionalDetailLegacyDialog = async (professionalId: string) => {
    const fromStore = professionals.find((p) => p.id === professionalId);
    if (fromStore) {
      setSelectedProfessional(fromStore);
      setProfessionalDetailOpen(true);
      return;
    }
    try {
      const { data, error } = await supabase
        .from("professionals")
        .select("*")
        .eq("id", professionalId)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        toast({ title: "Professional not found", description: "It may have been deleted.", variant: "destructive" });
        return;
      }
      setSelectedProfessional(data as unknown as Professional);
      setProfessionalDetailOpen(true);
    } catch (e: any) {
      console.error("Failed to fetch professional:", e);
      toast({ title: "Could not open professional", description: e?.message || "Please try again.", variant: "destructive" });
    }
  };

  const openLeadDetailById = async (leadId: string) => {
    const leadFromStore = leads.find((item) => item.id === leadId);
    const result = openProfileWindowOrFallback(
      openProfileWindow,
      {
        entityType: "lead",
        entityId: leadId,
        title: leadFromStore?.name || "Lead",
        subtitle: leadFromStore?.phone || undefined,
        mode: "view",
      },
      "",
    );
    if (result.status === "invalid") {
      await openLeadDetailLegacyDialog(leadId);
    }
  };

  const openCustomerDetailById = async (customerId: string) => {
    const customerFromStore = customers.find((item) => item.id === customerId);
    const result = openProfileWindowOrFallback(
      openProfileWindow,
      {
        entityType: "customer",
        entityId: customerId,
        title: customerFromStore?.name || "Customer",
        subtitle: customerFromStore?.phone || undefined,
        mode: "view",
      },
      "",
    );
    if (result.status === "invalid") {
      await openCustomerDetailLegacyDialog(customerId);
    }
  };

  const openProfessionalDetailById = async (professionalId: string) => {
    const professionalFromStore = professionals.find((item) => item.id === professionalId);
    const result = openProfileWindowOrFallback(
      openProfileWindow,
      {
        entityType: "professional",
        entityId: professionalId,
        title: professionalFromStore?.name || "Professional",
        subtitle: professionalFromStore?.phone || undefined,
        mode: "view",
      },
      "",
    );
    if (result.status === "invalid") {
      await openProfessionalDetailLegacyDialog(professionalId);
    }
  };

  const handleShare = () => {
    if (!taskId) return;
    setShareOpen(true);
  };

  const handleOpenRelated = () => {
    if (!related) return;
    if (related.type === "lead") {
      void openLeadDetailById(related.id);
      return;
    }
    if (related.type === "customer") {
      void openCustomerDetailById(related.id);
      return;
    }
    void openProfessionalDetailById(related.id);
  };

  const displayStatus = task ? calculateTaskStatus(task) : null;

  const handleTaskLifecycleAction = async (action: "cancel" | "reopen") => {
    if (!task) return;
    try {
      const result = await runTaskLifecycleAction({ action, taskId: task.id, clientMutationId: createTaskMutationId("desktop-task"), source: "desktop" });
      setTask((current) => current ? { ...current, ...(result.task as Partial<Task>) } : current);
      toast({ title: action === "cancel" ? "Task cancelled" : "Task reopened" });
    } catch (error) {
      toast({ title: action === "cancel" ? "Could not cancel task" : "Could not reopen task", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  const handleClose = () => {
    onCloseWindow?.();
    onOpenChange(false);
  };

  const detailBody = (
    <>
      {renderMode === "dialog" ? (
        <VisuallyHidden>
          <DialogTitle>{task?.title || "Task Details"}</DialogTitle>
        </VisuallyHidden>
      ) : (
        <h2 className="sr-only">{task?.title || "Task Details"}</h2>
      )}
          <div className={renderMode === "window" ? "min-h-[44px] px-4 py-1.5 bg-muted/40 border-b border-border flex flex-wrap items-center justify-between gap-2" : "flex flex-wrap items-start gap-x-4 gap-y-3 px-6 py-4 border-b"}>
            <div className="min-w-0 flex-1">
              {renderMode === "dialog" ? (
                <h2 className="text-xl font-semibold truncate">
                  {task?.title || (loading ? "Loading…" : "Task")}
                </h2>
              ) : null}

              {task && (
                <div className={renderMode === "window" ? "flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-2 mt-2"}>
                  <Badge variant="outline">{getOptionLabel('tasks', 'type', task.type)}</Badge>
                  <Badge variant="secondary">{task.priority}</Badge>
                  <Badge
                    variant={displayStatus === "Completed" ? "secondary" : "outline"}
                    className={displayStatus === "Overdue" ? "border-red-200 bg-red-100 text-red-800" : undefined}
                  >
                    {displayStatus}
                  </Badge>
                </div>
              )}

            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              {task && canEditTask && isTerminalTaskStatus(task.status) ? (
                <Button variant="outline" size="sm" className={renderMode === "window" ? "h-7" : undefined} onClick={() => void handleTaskLifecycleAction("reopen")}>Reopen</Button>
              ) : task && canEditTask ? (
                <Button variant="outline" size="sm" className={renderMode === "window" ? "h-7" : undefined} onClick={() => void handleTaskLifecycleAction("cancel")}>Cancel</Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className={renderMode === "window" ? "h-7" : undefined}
                onClick={() => setCompleteOpen(true)}
                disabled={!task || isTerminalTaskStatus(task.status)}
              >
                <CheckCircle2 className="h-4 w-4 mr-2" />
                Complete
              </Button>

              <SnoozeMenu
                variant="button"
                disabled={!task || isTerminalTaskStatus(task.status)}
                onSnooze={(hours, options) => {
                  if (!task) return;
                  void snoozeTask(task.id, hours, options);
                }}
              />

              {canEditTask && task && (
                <Button variant="outline" size="sm" className={renderMode === "window" ? "h-7" : undefined} onClick={() => setEditOpen(true)}>
                  <Pencil className="h-4 w-4 mr-2" />
                  Edit
                </Button>
              )}

              {canDeleteTask && task && (
                <Button variant="destructive" size="sm" className={renderMode === "window" ? "h-7" : undefined} onClick={() => setDeleteOpen(true)}>
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete
                </Button>
              )}

              <Button variant="outline" size="sm" className={renderMode === "window" ? "h-7" : undefined} onClick={handleShare} disabled={!taskId}>
                <Copy className="h-4 w-4 mr-2" />
                Share
              </Button>

              {renderMode === "dialog" && (
                <Button variant="ghost" size="icon" onClick={handleClose} title="Close">
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>

            {task && (
              <div className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="text-muted-foreground">Related:</span>
                {task.lead_id ? (
                  <>
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto p-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        void openLeadDetailById(task.lead_id!);
                      }}
                    >
                      {task.lead?.name || leads.find(l => l.id === task.lead_id)?.name || 'View Lead'}
                    </Button>
                    <span className="text-muted-foreground">•</span>
                    <PhoneLink
                      phone={task.lead?.phone || leads.find(l => l.id === task.lead_id)?.phone || null}
                      onClick={(e) => e.stopPropagation()}
                      log={{
                        relatedEntityType: "lead",
                        relatedEntityId: task.lead_id!,
                      }}
                    />
                    {isEntityTypeMatch(task.related_entity_type, 'professional') && task.related_entity_id && (
                      <>
                        <span className="text-muted-foreground">•</span>
                        {(() => {
                          const linkedProfessional = professionals.find((p) => p.id === task.related_entity_id);
                          const professionalTypeLabel = linkedProfessional?.professional_type
                            ? getOptionLabel('professionals', 'professional_type', linkedProfessional.professional_type)
                            : null;

                          return (
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                              <span className="text-muted-foreground">Professional:</span>
                              <Button
                                type="button"
                                variant="link"
                                className="h-auto p-0 text-primary hover:text-primary font-medium"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const relatedEntityId = task.related_entity_id;
                                  if (!relatedEntityId) return;
                                  void openProfessionalDetailById(relatedEntityId);
                                }}
                              >
                                {linkedProfessional?.name || 'View Professional'}
                              </Button>
                              {professionalTypeLabel && (
                                <Badge variant="outline" className="h-5 px-2 py-0 text-[10px]">
                                  {professionalTypeLabel}
                                </Badge>
                              )}
                            </span>
                          );
                        })()}
                      </>
                    )}
                  </>
                ) : related ? (
                  <>
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto p-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenRelated();
                      }}
                    >
                      {related.name}
                    </Button>
                    {related.type === 'professional' && related.professional_type && (
                      <Badge variant="outline" className="text-[10px] px-2 py-0 h-5">
                        {getOptionLabel('professionals', 'professional_type', related.professional_type)}
                      </Badge>
                    )}
                    <span className="text-muted-foreground">•</span>
                    <PhoneLink
                      phone={related.phone}
                      onClick={(e) => e.stopPropagation()}
                      log={{
                        relatedEntityType: related.type,
                        relatedEntityId: related.id,
                      }}
                    />
                  </>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-6">
            {loading ? (
              <div className="text-sm text-muted-foreground">Loading task…</div>
            ) : !task ? (
              <Card>
                <CardContent className="py-10 text-center">
                  <div className="text-lg font-semibold">Task not found</div>
                  <div className="text-sm text-muted-foreground mt-1">
                    It may have been deleted or you may not have access.
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-6">
                  {/* Parent Task Banner + Activity History */}
                  {parentTask && (
                    <div className="rounded-md border border-border bg-muted/40 p-3 text-sm space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground">Follow-up to:</span>
                        <Button
                          variant="link"
                          className="h-auto p-0 text-sm"
                          onClick={() => setChainTaskId(parentTask.id)}
                        >
                          {parentTask.title}
                        </Button>
                      </div>
                      {parentActivityEntries.length > 0 && (
                        <Collapsible open={parentHistoryOpen} onOpenChange={setParentHistoryOpen}>
                          <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer">
                            <ChevronDown className={`h-3 w-3 transition-transform ${parentHistoryOpen ? "rotate-180" : ""}`} />
                            <span>View parent history — {parentActivityEntries.length} event(s)</span>
                          </CollapsibleTrigger>
                          <CollapsibleContent className="mt-2 opacity-60">
                            <TaskActivityTimeline
                              entries={parentActivityEntries}
                              loading={false}
                              hasMore={false}
                              onLoadMore={() => {}}
                              onOpenTask={(id) => setChainTaskId(id)}
                            />
                          </CollapsibleContent>
                        </Collapsible>
                      )}
                    </div>
                  )}

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle>Task Details</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <ValueRow label="Assigned to" value={getStaffDisplayName(task.assigned_to, staffMembers)} />
                      <ValueRow
                        label="Due"
                        value={
                          <span>
                            {format(new Date(task.due_date), "dd MMM yyyy")}
                            {task.due_time ? ` • ${task.due_time}` : ""}
                          </span>
                        }
                      />

                      {(task.reschedule_count ?? 0) > 0 && (
                        <>
                          <ValueRow label="Rescheduled" value={`${task.reschedule_count} time(s)`} />
                          {task.reschedule_reason && (
                            <ValueRow label="Last reason" value={task.reschedule_reason} />
                          )}
                        </>
                      )}

                      {task.reminder_offset_hours && (
                        <ValueRow label="Auto reminder" value={`${task.reminder_offset_hours}h before due`} />
                      )}
                      {task.custom_reminder_at && (
                        <ValueRow label="Custom reminder" value={format(new Date(task.custom_reminder_at), "dd MMM yyyy, HH:mm")} />
                      )}

                      <ValueRow
                        label="Reminder"
                        value={
                          task.reminder ? (
                            <span>
                              On{task.reminder_time ? ` • ${task.reminder_time}` : ""}
                            </span>
                          ) : (
                            "Off"
                          )
                        }
                      />

                      <ValueRow label="Created by" value={getStaffDisplayName(task.created_by, staffMembers)} />
                      <ValueRow label="Created" value={format(new Date(task.created_at), "dd MMM yyyy, HH:mm")} />
                      <ValueRow label="Updated" value={format(new Date(task.updated_at), "dd MMM yyyy, HH:mm")} />
                      {task.description && (
                        <>
                          <Separator />
                          <div>
                            <div className="text-sm text-muted-foreground">Description</div>
                            <div className="text-sm mt-1 whitespace-pre-wrap">{task.description}</div>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle>Completion Details</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {task.status !== "Completed" ? (
                        <div className="text-sm text-muted-foreground">Not completed yet.</div>
                      ) : (
                        <>
                          <ValueRow label="Completion status" value={task.completion_status || "-"} />
                          <ValueRow label="Outcome" value={task.completion_outcome || "-"} />
                          <ValueRow label="Next action" value={task.next_action_type || "-"} />
                          {task.completed_at && (
                            <ValueRow
                              label="Completed at"
                              value={format(new Date(task.completed_at), "dd MMM yyyy, HH:mm")}
                            />
                          )}
                          {task.completion_notes && (
                            <>
                              <Separator />
                              <div>
                                <div className="text-sm text-muted-foreground">Notes</div>
                                <div className="text-sm mt-1 whitespace-pre-wrap">{task.completion_notes}</div>
                              </div>
                            </>
                          )}
                        </>
                      )}
                    </CardContent>
                  </Card>

                  <TaskSubtasksCard taskId={task.id} />

                  {/* Follow-up Tasks */}
                  {followUpTasks.length > 0 && (
                    <Card>
                      <CardHeader className="pb-3">
                        <CardTitle>Follow-up Tasks</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-2">
                        {followUpTasks.map((ft) => {
                          // Show the live computed status (e.g. Overdue once
                          // the due date passes) while every action guard
                          // keeps using the stored status.
                          const ftDisplayStatus = ft.status && ft.due_date ? calculateTaskStatus(ft) : null;
                          return (
                          <div key={ft.id} className="flex items-center justify-between text-sm">
                            <Button
                              variant="link"
                              className="h-auto p-0 text-sm text-left"
                              onClick={() => setChainTaskId(ft.id)}
                            >
                              {ft.title}
                            </Button>
                            <div className="flex items-center gap-2">
                              <Badge
                                variant={ft.status === "Completed" ? "secondary" : "outline"}
                                className={ftDisplayStatus === "Overdue" ? "border-red-200 bg-red-100 text-red-800 text-xs" : "text-xs"}
                              >
                                {ftDisplayStatus ?? ft.status}
                              </Badge>
                              <span className="text-xs text-muted-foreground">
                                {format(new Date(ft.due_date), "dd MMM")}
                              </span>
                            </div>
                          </div>
                          );
                        })}
                      </CardContent>
                    </Card>
                  )}

                  <EntityAttachmentsTab entityType="task" entityId={task.id} title="Attachments" />

                  {/* Reminders */}
                  <Card>
                    <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
                      <CardTitle className="flex items-center gap-2">
                        <Bell className="h-4 w-4" /> Reminders
                      </CardTitle>
                      <Button size="sm" variant="outline" onClick={() => setAddReminderOpen(true)}>
                        <Plus className="h-3.5 w-3.5 mr-1" /> Add Reminder
                      </Button>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      {taskReminders.length === 0 ? (
                        <div className="text-sm text-muted-foreground py-4 text-center">No reminders for this task.</div>
                      ) : (
                        taskReminders.map((r) => (
                          <div key={r.id} className="flex items-start justify-between gap-3 border rounded-md p-3">
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-sm">{r.title}</div>
                              <div className="text-xs text-muted-foreground mt-0.5">
                                {format(new Date(r.reminder_datetime), "dd MMM yyyy, HH:mm")} • {r.assigned_to}
                              </div>
                              {r.is_snoozed && (
                                <Badge variant="outline" className="mt-1 text-xs">Snoozed</Badge>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <Button size="sm" variant="ghost" onClick={() => dismissTaskReminder(r.id)}>
                                Dismiss
                              </Button>
                              {canEditTask && (
                                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => deleteTaskReminder(r.id)}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </CardContent>
                  </Card>
                </div>

                <div className="space-y-6">
                  <TaskActivityTimeline
                    entries={entries}
                    loading={activityLoading}
                    hasMore={hasMore}
                    onLoadMore={loadMore}
                    onOpenTask={(id) => setChainTaskId(id)}
                  />
                </div>
              </div>
            )}
          </div>
    </>
  );

  const mainContent =
    renderMode === "window" ? (
      <div className="flex h-full min-h-0 flex-col">{detailBody}</div>
    ) : (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="max-w-5xl max-h-[90vh] overflow-hidden flex flex-col p-0 [&>button]:hidden"
          style={{ zIndex }}
        >
          {detailBody}
        </DialogContent>
      </Dialog>
    );

  return (
    <>
      {mainContent}

      {task && (
        <>
          {editOpen && (
            <EditTaskDialog
              open={editOpen}
              onOpenChange={setEditOpen}
              taskData={task}
              overlayClassName="z-[100]"
              onSave={() => setEditOpen(false)}
            />
          )}

          <TaskCompletionDialog
            open={completeOpen}
            onOpenChange={setCompleteOpen}
            task={task}
            updateTask={updateTask}
            addTask={addTask}
            createNextRecurringInstance={createNextRecurringInstance}
            previewNextRecurringDueDate={previewNextRecurringDueDate}
          />

          {(() => {
            const linkedLeadId = task.lead_id ?? (isEntityTypeMatch(task.related_entity_type, "lead") ? task.related_entity_id : null);
            const actorName = String(profile?.full_name ?? "").trim().toLowerCase();
            const actorEmail = String(profile?.email ?? "").trim().toLowerCase();
            const actorId = String(user?.id ?? "").trim().toLowerCase();
            const matchesActor = (value: string | null | undefined) => {
              const normalized = String(value ?? "").trim().toLowerCase();
              return normalized.length > 0 && (normalized === actorName || normalized === actorEmail || normalized === actorId);
            };
            const linkedLead = linkedLeadId ? leads.find((lead) => lead.id === linkedLeadId) : null;
            const linkedLeadAssignedTo =
              linkedLead?.assigned_to ??
              (task as { lead?: { assigned_to?: string | null } | null }).lead?.assigned_to;
            const canGrant = canActorGrantShareAccess({
              actor: {
                role,
                isActive: true,
                isLeadOwner: matchesActor(linkedLeadAssignedTo),
                isTaskAssignee: matchesActor(task.assigned_to),
                isTaskCreator: matchesActor(task.created_by),
              },
              entityType: "task",
              isLeadLinkedTask: Boolean(linkedLeadId),
            });
            return (
              <ShareCrmDialog
                open={shareOpen}
                onOpenChange={setShareOpen}
                entityType="task"
                items={[{ id: task.id, label: task.title || "Task" }]}
                canGrantAccess={canGrant}
                copyUrl={`${window.location.origin}/tasks/${task.id}`}
              />
            );
          })()}

          <AddReminderDialog
            open={addReminderOpen}
            onOpenChange={setAddReminderOpen}
            onSave={handleAddTaskReminderSave}
            entityName={task.title}
            contentClassName="z-[100]"
            overlayClassName="z-[100]"
          />

          <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
            <AlertDialogContent className="z-[130]" overlayClassName="z-[130]">
              <AlertDialogHeader>
                <AlertDialogTitle>Delete task</AlertDialogTitle>
                <AlertDialogDescription>
                  Are you sure you want to delete “{task.title}”? This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  onClick={async () => {
                    await deleteTask(task.id);
                    onOpenChange(false);
                  }}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}

      <LeadDetailView
        lead={selectedLead}
        open={leadDetailOpen}
        onOpenChange={(o) => {
          setLeadDetailOpen(o);
          if (!o) setSelectedLead(null);
        }}
      />

      <CustomerDetailView
        customer={selectedCustomer}
        open={customerDetailOpen}
        onOpenChange={(o) => {
          setCustomerDetailOpen(o);
          if (!o) setSelectedCustomer(null);
        }}
      />

      <ProfessionalDetailView
        professional={selectedProfessional}
        open={professionalDetailOpen}
        onOpenChange={(o) => {
          setProfessionalDetailOpen(o);
          if (!o) setSelectedProfessional(null);
        }}
        onEdit={(professional) => {
          pendingProfEdit.current = professional;
          setEditingProfessional(professional);
          setProfessionalDetailOpen(false);
        }}
        onDelete={async (id) => {
          await deleteProfessional(id);
          setProfessionalDetailOpen(false);
          setSelectedProfessional(null);
        }}
      />

      <AddProfessionalDialog
        open={profEditDialogOpen}
        onOpenChange={(o) => {
          setProfEditDialogOpen(o);
          if (!o) setEditingProfessional(null);
        }}
        editingProfessional={editingProfessional}
      />

      {/* Chain navigation - open another task */}
      {chainTaskId && (
        <TaskDetailView
          taskId={chainTaskId}
          open={!!chainTaskId}
          onOpenChange={(o) => {
            if (!o) setChainTaskId(null);
          }}
        />
      )}
    </>
  );
}
