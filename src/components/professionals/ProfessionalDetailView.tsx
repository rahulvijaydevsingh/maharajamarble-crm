import React, { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  User,
  CheckSquare,
  Paperclip,
  Bell,
  StickyNote,
  Activity,
  X,
  MoreHorizontal,
  Trash2,
  Edit,
  HeartHandshake,
  FileText,
  Plus,
  Loader2,
  Calendar,
  Clock,
  RefreshCw,
  Download,
  Share2,
  UserCheck,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Professional, useProfessionals } from '@/hooks/useProfessionals';
import { useActivityLog, useLogActivity, ActivityLogEntry } from '@/hooks/useActivityLog';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useControlPanelSettings } from '@/hooks/useControlPanelSettings';
import { EntityAttachmentsTab } from '@/components/shared/EntityAttachmentsTab';
import { KitProfileTab } from '@/components/kit/KitProfileTab';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PhoneLink } from '@/components/shared/PhoneLink';
import { PlusCodeLink } from '@/components/shared/PlusCodeLink';
import { format, isPast, isToday, isTomorrow, addHours, addDays } from 'date-fns';
import { calculateTaskStatus, TASK_STATUS_CONFIG } from '@/lib/taskStatusService';
import { isTerminalTaskStatus } from '@/lib/taskTerminal';
import { isTaskSoftDeleted } from '@/lib/taskPartition';
import { isEntityTypeMatch } from '@/lib/entityType';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { PROFESSIONAL_STATUSES } from '@/constants/professionalConstants';
import { useTasks } from '@/hooks/useTasks';
import { useReminders } from '@/hooks/useReminders';
import { useQuotations } from '@/hooks/useQuotations';
import { useTaskDetailModal } from '@/contexts/TaskDetailModalContext';
import { useDesktopWindow } from '@/contexts/DesktopWindowContext';
import { openProfileWindowOrFallback } from '@/components/desktop-windows/profileWindowFallback';
import { useActiveStaff } from '@/hooks/useActiveStaff';
import { getStaffDisplayName } from '@/lib/kitHelpers';
import { ActivityLogItem } from '@/components/leads/activity/ActivityLogItem';
import { AddManualActivityDialog } from '@/components/leads/activity/AddManualActivityDialog';
import { AddTaskDialog } from '@/components/tasks/AddTaskDialog';
import { EditTaskDialog } from '@/components/tasks/EditTaskDialog';
import { TaskCompletionDialog } from '@/components/tasks/TaskCompletionDialog';
import { AddReminderDialog } from '@/components/leads/detail-tabs/AddReminderDialog';
import { AddQuotationDialog } from '@/components/quotations/AddQuotationDialog';
import { QUOTATION_STATUSES, Quotation } from '@/types/quotation';
import { useZLayer } from '@/contexts/ZLayerContext';
import { normalizePhone } from '@/lib/professionalResolver';
import { buildAdditionalContactsContainsFilter, getProfessionalLeadRoleBadges } from '@/lib/professionalLeadAssociations';
import { formatEntityFollowUpBadge } from '@/lib/taskLifecycleService';
import { formatLeadFollowUpDateIst } from '@/lib/leadFollowUpDisplay';

interface ProfessionalDetailViewProps {
  professional: Professional | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit?: (professional: Professional) => void;
  onDelete?: (id: string) => void;
  initialTab?: string;
  initialMode?: 'view' | 'edit';
  renderMode?: 'dialog' | 'window';
  onCloseWindow?: () => void;
}

// ---- Profile Tab ----
function ProfessionalProfileTab({ professional, onEdit }: { professional: Professional; onEdit?: () => void }) {
  const [referredLeadsCount, setReferredLeadsCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('referred_by->>id', professional.id)
      .is('deleted_at', null)
      .neq('status', 'deleted')
      .then(({ count }) => {
        if (!cancelled) setReferredLeadsCount(count ?? 0);
      });
    return () => { cancelled = true; };
  }, [professional.id]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Contact Information</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Name</span>
            <span className="font-medium">{professional.name || '-'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Phone</span>
            <PhoneLink
              phone={professional.phone}
              log={{
                relatedEntityType: 'professional',
                relatedEntityId: professional.id,
              }}
            />
          </div>
          {professional.alternate_phone && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Alt Phone</span>
              <PhoneLink
                phone={professional.alternate_phone}
                log={{
                  relatedEntityType: 'professional',
                  relatedEntityId: professional.id,
                }}
              />
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">Email</span>
            <span>{professional.email || '-'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Firm</span>
            <span>{professional.firm_name || '-'}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Professional Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Type</span>
            <span className="capitalize">{professional.professional_type.replace('_', ' ')}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Service Category</span>
            <span className="capitalize">{professional.service_category?.replace('_', ' ') || '-'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Status</span>
            <Badge variant="secondary" className={PROFESSIONAL_STATUSES[professional.status]?.className || ''}>
              {PROFESSIONAL_STATUSES[professional.status]?.label || professional.status}
            </Badge>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Rating</span>
            <span>{professional.rating ? `${professional.rating}/5` : '-'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Total Projects</span>
            <span>{professional.total_projects || 0}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Leads Referred</span>
            <span>{referredLeadsCount ?? '—'}</span>
          </div>
          <div className="flex justify-between items-center gap-3">
            <span className="text-muted-foreground">Last Follow-up</span>
            <span className="flex flex-wrap items-center justify-end gap-2 font-medium">
              {professional.last_follow_up ? formatLeadFollowUpDateIst(professional.last_follow_up) : '—'}
              {formatEntityFollowUpBadge(professional.last_follow_up_type) ? (
                <Badge variant="outline" className="text-xs font-normal text-muted-foreground">
                  {formatEntityFollowUpBadge(professional.last_follow_up_type)}
                </Badge>
              ) : null}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Location & Assignment</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">City</span>
            <span>{professional.city || '-'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Address</span>
            <span className="text-right max-w-[200px]">{professional.address || '-'}</span>
          </div>
          {professional.site_plus_code && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Plus Code</span>
              <PlusCodeLink plusCode={professional.site_plus_code} />
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">Assigned To</span>
            <span>{professional.assigned_to}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Created</span>
            <span>{format(new Date(professional.created_at), 'dd MMM yyyy')}</span>
          </div>
        </CardContent>
      </Card>

      {professional.notes && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Notes</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{professional.notes}</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---- Notes Tab ----
function ProfessionalNotesTab({ professional }: { professional: Professional }) {
  const [notes, setNotes] = useState<any[]>([]);
  const [newNote, setNewNote] = useState('');
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  useEffect(() => {
    loadNotes();
  }, [professional.id]);

  const loadNotes = async () => {
    try {
      const { data, error } = await supabase
        .from('activity_log')
        .select('*')
        .eq('related_entity_id', professional.id)
        .eq('related_entity_type', 'professional')
        .eq('activity_type', 'note')
        .order('created_at', { ascending: false });
      if (error) throw error;
      setNotes(data || []);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  };

  const addNote = async () => {
    if (!newNote.trim()) return;
    try {
      await supabase.from('activity_log').insert({
        related_entity_id: professional.id,
        related_entity_type: 'professional',
        activity_type: 'note',
        activity_category: 'note',
        title: 'Note Added',
        description: newNote.trim(),
        user_name: 'Current User',
      });
      setNewNote('');
      loadNotes();
      toast({ title: 'Note added' });
    } catch {
      toast({ title: 'Error adding note', variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <textarea
          className="flex-1 min-h-[80px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Add a note..."
          value={newNote}
          onChange={(e) => setNewNote(e.target.value)}
        />
        <Button onClick={addNote} disabled={!newNote.trim()}>Add</Button>
      </div>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading notes...</p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No notes yet.</p>
      ) : (
        <div className="space-y-3">
          {notes.map((note) => (
            <Card key={note.id}>
              <CardContent className="py-3">
                <p className="text-sm whitespace-pre-wrap">{note.description}</p>
                <p className="text-xs text-muted-foreground mt-2">
                  {format(new Date(note.created_at), 'dd MMM yyyy, hh:mm a')} — {note.user_name}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Activity Tab ----
function ProfessionalActivityTab({ professional }: { professional: Professional }) {
  const { user } = useAuth();
  const { role } = usePermissions();
  const { openTask } = useTaskDetailModal();
  const isAdmin = role === 'admin' || role === 'super_admin' || role === 'manager';
  const { activities, loading, hasMore, loadMore, deleteActivity, updateActivity, refetch } = useActivityLog(undefined, undefined, professional?.id);
  const { toast } = useToast();

  const [activityToDelete, setActivityToDelete] = useState<ActivityLogEntry | null>(null);
  const [activityToEdit, setActivityToEdit] = useState<ActivityLogEntry | null>(null);
  const [addManualActivityOpen, setAddManualActivityOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [isEditSaving, setIsEditSaving] = useState(false);

  const handleDelete = async () => {
    if (activityToDelete) {
      try {
        await deleteActivity(activityToDelete.id);
        setActivityToDelete(null);
      } catch (err) {
        toast({ title: "Error deleting activity", variant: "destructive" });
      }
    }
  };

  const handleEditOpen = (activity: ActivityLogEntry) => {
    setActivityToEdit(activity);
    setEditTitle(activity.title);
    setEditDescription(activity.description || '');
  };

  const handleEditSave = async () => {
    if (!activityToEdit) return;
    setIsEditSaving(true);
    try {
      await updateActivity(activityToEdit.id, {
        title: editTitle.trim(),
        description: editDescription.trim() || null,
      });
      setActivityToEdit(null);
    } catch (err) {
      toast({ title: "Error updating activity", variant: "destructive" });
    } finally {
      setIsEditSaving(false);
    }
  };

  if (loading && activities.length === 0) return <div className="flex items-center justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-3">
      <div className="flex justify-between items-center mb-4">
        <h4 className="text-sm font-semibold text-muted-foreground">Activity Timeline</h4>
        <Button variant="outline" size="sm" onClick={() => setAddManualActivityOpen(true)}>
          <Plus className="h-4 w-4 mr-1" /> Add Activity
        </Button>
      </div>

      {activities.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground border border-dashed rounded-lg">
          <Activity className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p className="mb-4">No activity recorded yet.</p>
          <Button variant="outline" size="sm" onClick={() => setAddManualActivityOpen(true)}>
            <Plus className="h-4 w-4 mr-1" /> Add First Activity
          </Button>
        </div>
      ) : (
        <div className="relative border-l border-border ml-[4px]">
          <div className="space-y-2 pl-4 pb-2">
            {activities.map((activity) => (
              <ActivityLogItem
                key={activity.id}
                activity={activity}
                isAdmin={isAdmin || activity.user_id === user?.id}
                onEdit={() => handleEditOpen(activity)}
                onDelete={(a) => setActivityToDelete(a)}
                onViewTask={(taskId) => openTask(taskId)}
              />
            ))}
          </div>
        </div>
      )}

      {hasMore && (
        <div className="flex justify-center pt-4">
          <Button variant="outline" size="sm" onClick={loadMore} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            Load more
          </Button>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!activityToDelete} onOpenChange={() => setActivityToDelete(null)}>
        <AlertDialogContent className="z-[130]" overlayClassName="z-[130]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Activity Entry</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this activity entry? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Add Manual Activity Dialog */}
      <AddManualActivityDialog
        open={addManualActivityOpen}
        onOpenChange={(open) => {
          setAddManualActivityOpen(open);
          if (!open) refetch();
        }}
        professionalId={professional.id}
      />

      {/* Edit Activity Dialog */}
      <Dialog open={!!activityToEdit} onOpenChange={(open) => { if (!open) setActivityToEdit(null); }}>
        <DialogContent className="sm:max-w-[425px] z-[130]" overlayClassName="z-[130]">
          <DialogHeader>
            <DialogTitle>Edit Activity</DialogTitle>
            <DialogDescription>Update the activity title and description.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="edit-title">Title</Label>
              <Input
                id="edit-title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="Activity title"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-description">Description</Label>
              <Textarea
                id="edit-description"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="Activity description"
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActivityToEdit(null)}>Cancel</Button>
            <Button onClick={handleEditSave} disabled={isEditSaving || !editTitle.trim()}>
              {isEditSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---- Tasks Tab (Full-featured) ----
const priorityStyles: Record<string, { label: string; className: string }> = {
  'High': { label: 'High', className: 'bg-red-100 text-red-700' },
  'Medium': { label: 'Medium', className: 'bg-yellow-100 text-yellow-700' },
  'Low': { label: 'Low', className: 'bg-blue-100 text-blue-700' },
};

const statusStyles: Record<string, { label: string; className: string }> = {
  'Pending': { label: 'Pending', className: 'bg-gray-100 text-gray-700' },
  'In Progress': { label: 'In Progress', className: 'bg-blue-100 text-blue-700' },
  'Completed': { label: 'Completed', className: 'bg-green-100 text-green-700' },
};

/**
 * The detail tabs share one status rule: the calculated status is the single
 * source of truth, so "Completed" covers a stored status, a `completed_at`
 * stamp and any casing variant.
 */
const isTaskOpen = (calculatedStatus: string | null | undefined) =>
  !isTerminalTaskStatus(calculatedStatus);

function useProfessionalLeadIds(professionalId: string) {
  const [linkedLeadIds, setLinkedLeadIds] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    supabase
      .from('lead_professionals')
      .select('lead_id')
      .eq('professional_id', professionalId)
      .then(({ data }) => {
        if (!cancelled) setLinkedLeadIds((data || []).map((r) => r.lead_id));
      });
    return () => { cancelled = true; };
  }, [professionalId]);
  return linkedLeadIds;
}

function ProfessionalTasksTab({ professional }: { professional: Professional }) {
  const { openTask } = useTaskDetailModal();
  const { openProfileWindow } = useDesktopWindow();
  const handleOpenTask = (task: { id: string; title: string }) => {
    const result = openProfileWindowOrFallback(
      openProfileWindow,
      { entityType: 'task', entityId: task.id, title: task.title, mode: 'view' },
      '',
    );
    if (result.status === 'invalid') openTask(task.id);
  };
  const { tasks, loading, updateTask, addTask, deleteTask, refetch } = useTasks();
  const { staffMembers } = useActiveStaff();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<any>(null);
  const [filter, setFilter] = useState<'all' | 'open' | 'completed' | 'overdue'>('all');
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const [taskToComplete, setTaskToComplete] = useState<any>(null);

  const linkedLeadIds = useProfessionalLeadIds(professional.id);

  const professionalTasks = useMemo(() => {
    let filtered = tasks.filter(t =>
      !isTaskSoftDeleted(t) && (
      (isEntityTypeMatch(t.related_entity_type, 'professional') && t.related_entity_id === professional.id) ||
      (t.lead_id && linkedLeadIds.includes(t.lead_id)))
    ).map(task => ({
      ...task,
      calculatedStatus: calculateTaskStatus(task),
    }));
    switch (filter) {
      case 'open':
        filtered = filtered.filter(t => isTaskOpen(t.calculatedStatus));
        break;
      case 'completed':
        filtered = filtered.filter(t => t.calculatedStatus === 'Completed');
        break;
      case 'overdue':
        filtered = filtered.filter(t => isTaskOpen(t.calculatedStatus) && t.calculatedStatus === 'Overdue');
        break;
    }
    return filtered.sort((a, b) => new Date(a.due_date).getTime() - new Date(b.due_date).getTime());
  }, [tasks, professional.id, filter, linkedLeadIds]);

  const handleComplete = async (taskId: string, isCompleted: boolean) => {
    if (isCompleted) {
      const t = tasks.find((x) => x.id === taskId) || null;
      if (t) { setTaskToComplete(t); setCompleteDialogOpen(true); }
      return;
    }
    await updateTask(taskId, { status: 'Pending', completed_at: null });
  };

  const getDueDateStyle = (task: any) => {
    const status = calculateTaskStatus(task);
    if (task.status === 'Completed') return 'text-muted-foreground';
    if (status === 'Overdue') return 'text-red-600 font-medium';
    if (isToday(new Date(task.due_date))) return 'text-orange-600 font-medium';
    return '';
  };

  const truncateText = (text: string, maxLength: number = 40) => {
    if (!text) return '-';
    return text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium">Tasks</h3>
        <div className="flex items-center gap-2">
          <Select value={filter} onValueChange={(v) => setFilter(v as any)}>
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-[100]">
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="overdue">Overdue</SelectItem>
            </SelectContent>
          </Select>
          <Button onClick={() => setAddDialogOpen(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Add Task
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : professionalTasks.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <CheckSquare className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p>{filter === 'all' ? 'No tasks yet. Create the first one!' : `No ${filter} tasks.`}</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="w-12"></TableHead>
                <TableHead className="min-w-[150px]">Title</TableHead>
                <TableHead className="min-w-[100px]">Type</TableHead>
                <TableHead className="min-w-[150px]">Description</TableHead>
                <TableHead className="min-w-[100px]">Due Date</TableHead>
                <TableHead className="min-w-[80px]">Time</TableHead>
                <TableHead className="min-w-[80px]">Priority</TableHead>
                <TableHead className="min-w-[100px]">Status</TableHead>
                <TableHead className="min-w-[100px]">Assigned To</TableHead>
                <TableHead className="min-w-[100px]">Created</TableHead>
                <TableHead className="min-w-[100px]">Updated</TableHead>
                <TableHead className="min-w-[80px] text-center">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {professionalTasks.map((task) => {
                const computedStatus = calculateTaskStatus(task);
                const priorityConfig = priorityStyles[task.priority] || { label: task.priority, className: 'bg-gray-100 text-gray-700' };
                const statusConfig = TASK_STATUS_CONFIG[computedStatus] || { label: task.status, bgColor: 'bg-gray-100 text-gray-700' };
                return (
                  <TableRow key={task.id}>
                    <TableCell>
                      <Checkbox
                        checked={task.status === 'Completed'}
                        onCheckedChange={(checked) => handleComplete(task.id, !!checked)}
                      />
                    </TableCell>
                    <TableCell className={task.status === 'Completed' ? 'line-through text-muted-foreground' : 'font-medium'}>
                      <Button variant="link" className="h-auto p-0 justify-start" onClick={() => handleOpenTask(task)}>
                        {task.title}
                      </Button>
                    </TableCell>
                    <TableCell><Badge variant="outline" className="text-xs whitespace-nowrap">{task.type || 'General'}</Badge></TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      <TooltipProvider><Tooltip><TooltipTrigger asChild><span className="cursor-default">{truncateText(task.description)}</span></TooltipTrigger>
                        {task.description && task.description.length > 40 && (<TooltipContent className="max-w-xs"><p>{task.description}</p></TooltipContent>)}
                      </Tooltip></TooltipProvider>
                    </TableCell>
                    <TableCell className={getDueDateStyle(task)}>
                      <div className="flex items-center gap-1"><Calendar className="h-3.5 w-3.5" />{format(new Date(task.due_date), 'dd MMM yyyy')}</div>
                    </TableCell>
                    <TableCell>
                      {task.due_time ? (<div className="flex items-center gap-1 text-muted-foreground"><Clock className="h-3.5 w-3.5" />{task.due_time}</div>) : '-'}
                    </TableCell>
                    <TableCell><Badge variant="secondary" className={priorityConfig.className}>{priorityConfig.label}</Badge></TableCell>
                    <TableCell><Badge variant="secondary" className={statusConfig.bgColor}>{statusConfig.label}</Badge></TableCell>
                    <TableCell className="text-sm">{getStaffDisplayName(task.assigned_to, staffMembers)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{format(new Date(task.created_at), 'dd MMM yyyy')}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{format(new Date(task.updated_at), 'dd MMM yyyy')}</TableCell>
                    <TableCell>
                      <div className="flex items-center justify-center gap-1">
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => { setSelectedTask(task); setEditDialogOpen(true); }}>
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => { setSelectedTask(task); setDeleteDialogOpen(true); }}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <AddTaskDialog
        contentClassName="z-[100]"
        overlayClassName="z-[100]"
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        onTaskCreate={async () => { setAddDialogOpen(false); await refetch(); }}
        prefilledData={{
          relatedTo: {
            id: professional.id,
            name: professional.name || professional.firm_name || professional.phone,
            phone: professional.phone,
            type: 'professional' as const,
          },
        }}
      />

      {selectedTask && (
        <EditTaskDialog
          contentClassName="z-[100]"
          overlayClassName="z-[100]"
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          taskData={selectedTask}
          onSave={async () => { setEditDialogOpen(false); setSelectedTask(null); await refetch(); }}
        />
      )}

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent className="z-[130]" overlayClassName="z-[130]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Task</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{selectedTask?.title}"? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (selectedTask) { try { await deleteTask(selectedTask.id); } catch {} finally { setDeleteDialogOpen(false); setSelectedTask(null); } }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <TaskCompletionDialog
        open={completeDialogOpen}
        onOpenChange={(o) => { setCompleteDialogOpen(o); if (!o) setTaskToComplete(null); }}
        task={taskToComplete}
        updateTask={updateTask}
        addTask={addTask}
      />
    </div>
  );
}

// ---- Reminders Tab (Full-featured) ----
function ProfessionalRemindersTab({ professional }: { professional: Professional }) {
  const { reminders, loading, addReminder, dismissReminder, snoozeReminder, deleteReminder } = useReminders('professional', professional.id);
  const { tasks } = useTasks();
  const { openTask } = useTaskDetailModal();
  const { logActivity } = useLogActivity();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [savingReminder, setSavingReminder] = useState(false);

  const linkedLeadIds = useProfessionalLeadIds(professional.id);

  const professionalTaskReminders = useMemo(() => {
    return tasks
      .filter((t) =>
        !isTaskSoftDeleted(t) &&
        ((isEntityTypeMatch(t.related_entity_type, 'professional') && t.related_entity_id === professional.id) ||
         (t.lead_id && linkedLeadIds.includes(t.lead_id))) &&
        !!t.reminder && !isTerminalTaskStatus(t.status)
      )
      .sort((a, b) => new Date(a.due_date).getTime() - new Date(b.due_date).getTime());
  }, [tasks, professional.id, linkedLeadIds]);

  const handleAddReminder = async (data: any) => {
    if (savingReminder) return;
    setSavingReminder(true);
    try {
      const result = await addReminder({
        title: data.title,
        description: data.description,
        reminder_datetime: data.reminder_datetime,
        is_recurring: data.is_recurring,
        recurrence_pattern: data.recurrence_pattern,
        recurrence_end_date: data.recurrence_end_date,
        entity_type: 'professional',
        entity_id: professional.id,
        assigned_to: data.assigned_to,
      });
      await logActivity({
        activity_type: 'reminder_created',
        activity_category: 'reminder',
        title: `Reminder Created: ${data.title}`,
        description: `Reminder set for ${format(new Date(data.reminder_datetime), 'PPP p')}`,
        metadata: { reminder_id: result?.id, reminder_title: data.title },
        related_entity_type: 'professional',
        related_entity_id: professional.id,
      });
      setAddDialogOpen(false);
    } catch {} finally { setSavingReminder(false); }
  };

  const getTimeLabel = (datetime: string) => {
    const date = new Date(datetime);
    if (isPast(date)) return 'Overdue';
    if (isToday(date)) return 'Today';
    if (isTomorrow(date)) return 'Tomorrow';
    return format(date, 'MMM d, yyyy');
  };

  const getTimeBadgeColor = (datetime: string) => {
    const date = new Date(datetime);
    if (isPast(date)) return 'bg-red-100 text-red-700';
    if (isToday(date)) return 'bg-yellow-100 text-yellow-700';
    if (isTomorrow(date)) return 'bg-blue-100 text-blue-700';
    return 'bg-gray-100 text-gray-700';
  };

  if (loading) return <div className="flex items-center justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium">Reminders</h3>
        <Button onClick={() => setAddDialogOpen(true)} disabled={savingReminder}>
          <Plus className="h-4 w-4 mr-2" />
          Add Reminder
        </Button>
      </div>

      {professionalTaskReminders.length > 0 && (
        <div className="space-y-3">
          <h4 className="text-sm font-medium text-muted-foreground">Task reminders</h4>
          {professionalTaskReminders.map((task) => (
            <div key={task.id} className="border rounded-lg p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center shrink-0">
                  <Bell className="h-5 w-5 text-muted-foreground" />
                </div>
                <div>
                  <Button variant="link" className="h-auto p-0 font-medium" onClick={() => openTask(task.id)}>
                    {task.title}
                  </Button>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground mt-1">
                    <Badge variant="outline" className="text-xs">Due: {format(new Date(task.due_date), 'MMM d, yyyy')}</Badge>
                    {task.reminder_time && <Badge variant="secondary" className="text-xs"><Clock className="h-3 w-3 mr-1" />{task.reminder_time}</Badge>}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {reminders.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Bell className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p>No reminders set for this professional.</p>
          <p className="text-sm mt-1">Create a reminder to get notified about follow-ups.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reminders.map((reminder) => {
            const isSnoozedActive = reminder.is_snoozed &&
              reminder.snooze_until &&
              new Date(reminder.snooze_until) > new Date();

            return (
              <div
                key={reminder.id}
                className={`border rounded-lg p-4 flex items-center justify-between transition-all duration-500 ${
                  isSnoozedActive ? 'opacity-60 bg-muted/30' : ''
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                    <Bell className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-medium">{reminder.title}</p>
                    {reminder.description && <p className="text-sm text-muted-foreground line-clamp-1">{reminder.description}</p>}
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground mt-1">
                      <Badge variant="secondary" className={getTimeBadgeColor(reminder.reminder_datetime)}>{getTimeLabel(reminder.reminder_datetime)}</Badge>
                      <div className="flex items-center gap-1"><Clock className="h-3 w-3" /><span>{format(new Date(reminder.reminder_datetime), 'h:mm a')}</span></div>
                      {reminder.is_recurring && <Badge variant="outline" className="text-xs"><RefreshCw className="h-3 w-3 mr-1" />{reminder.recurrence_pattern}</Badge>}
                      {isSnoozedActive && reminder.snooze_until && (
                        <Badge variant="outline" className="text-xs text-amber-600 border-amber-300">
                          <Clock className="h-3 w-3 mr-1" />
                          Snoozed until {format(new Date(reminder.snooze_until), 'MMM d, h:mm a')}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => dismissReminder(reminder.id)}>Dismiss</Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="outline" size="sm">Snooze</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => snoozeReminder(reminder.id, addHours(new Date(), 1))}>1 hour</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => snoozeReminder(reminder.id, addHours(new Date(), 3))}>3 hours</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => snoozeReminder(reminder.id, addDays(new Date(), 1))}>Tomorrow</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => snoozeReminder(reminder.id, addDays(new Date(), 7))}>Next week</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-8 w-8"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem className="text-destructive" onClick={() => deleteReminder(reminder.id)}>
                      <Trash2 className="h-4 w-4 mr-2" />Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <AddReminderDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        onSave={handleAddReminder}
        entityName={professional.name || professional.firm_name || professional.phone}
        contentClassName="z-[100]"
        overlayClassName="z-[100]"
      />
    </div>
  );
}

function ProfessionalLeadsTab({ professional }: { professional: Professional }) {
  const { openProfileWindow } = useDesktopWindow();
  const [associatedLeads, setAssociatedLeads] = useState<{
    id: string;
    name: string;
    phone: string;
    status: string;
    site_location: string | null;
    address: string | null;
    created_at: string;
    roleBadges: string[];
  }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadAssociatedLeads = async () => {
      setLoading(true);
      setLoadError(null);

      try {
        const profPhone = normalizePhone(professional.phone);
        const selectCols = 'id, name, phone, alternate_phone, designation, status, site_location, address, created_at, referred_by, additional_contacts';

        // Fetch canonical junction associations first. Group 1 and Group 3 both
        // live here, while referred_by JSONB remains a second source of truth.
        const { data: linkRows, error: linkError } = await supabase
          .from('lead_professionals')
          .select('lead_id, professional_id, is_primary_contact, contact_designation')
          .eq('professional_id', professional.id);

        if (cancelled) return;

        const normalizedLinks = linkRows || [];
        const linkedLeadIds = Array.from(new Set(
          normalizedLinks.map((row) => row.lead_id).filter((id): id is string => Boolean(id)),
        ));

        // Keep each PostgREST request independently typed and independently
        // observable. In particular, do not use JSONB .contains() with JS
        // objects: supabase-js serializes those as "[object Object]".
        const leadQueries = [
          {
            label: 'referral ID',
            query: supabase
              .from('leads')
              .select(selectCols)
              .eq('referred_by->>id', professional.id)
              .is('deleted_at', null)
              .neq('status', 'deleted'),
          },
          ...(linkedLeadIds.length > 0
            ? [{
                label: 'professional junction',
                query: supabase.from('leads').select(selectCols).in('id', linkedLeadIds)
                  .is('deleted_at', null)
                  .neq('status', 'deleted'),
              }]
            : []),
          ...(profPhone.length === 10
            ? [{
                label: 'primary professional phone',
                query: supabase
                  .from('leads')
                  .select(selectCols)
                  .or(`phone.ilike.%${profPhone}%,alternate_phone.ilike.%${profPhone}%`)
                  .is('deleted_at', null)
                  .neq('status', 'deleted'),
              }]
            : []),
          {
            label: 'legacy additional contacts',
            query: supabase
              .from('leads')
              .select(selectCols)
              .contains('additional_contacts', buildAdditionalContactsContainsFilter(professional.id))
              .is('deleted_at', null)
              .neq('status', 'deleted'),
          },
          {
            label: 'legacy referral phone',
            query: supabase
              .from('leads')
              .select(selectCols)
              .not('referred_by', 'is', null)
              .is('deleted_at', null)
              .neq('status', 'deleted'),
          },
        ];

        const queryResults = await Promise.all(leadQueries.map(async ({ label, query }) => {
          const result = await query;
          return { label, data: result.data, error: result.error };
        }));

        if (cancelled) return;

        const queryErrors = [
          ...(linkError ? [{ label: 'professional junction links', message: linkError.message }] : []),
          ...queryResults
            .filter((result) => result.error)
            .map((result) => ({
              label: result.label,
              message: result.error?.message || 'Unknown query error',
            })),
        ];

        if (queryErrors.length > 0) {
          console.error('Professional lead associations could not be fully loaded:', queryErrors);
          setLoadError(
            `Some lead associations could not be loaded (${queryErrors
              .map((failure) => `${failure.label}: ${failure.message}`)
              .join('; ')}).`,
          );
        }

        // Union the separate query results by lead.id before resolving roles.
        const candidateMap = new Map<string, any>();
        for (const result of queryResults) {
          for (const row of result.data || []) {
            if (row?.id) candidateMap.set(row.id, row);
          }
        }

        const results = Array.from(candidateMap.values())
          .filter((lead) => lead.status?.toLowerCase() !== 'deleted')
          .map((lead) => ({
            lead,
            roleBadges: getProfessionalLeadRoleBadges(
              professional.id,
              profPhone,
              lead,
              normalizedLinks,
            ),
          }))
          .filter(({ roleBadges }) => roleBadges.length > 0)
          .map(({ lead, roleBadges }) => ({
            id: lead.id,
            name: lead.name,
            phone: lead.phone,
            status: lead.status,
            site_location: lead.site_location,
            address: lead.address,
            created_at: lead.created_at,
            roleBadges,
          }))
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        setAssociatedLeads(results);
      } catch (error) {
        console.error('Failed to load associated leads for professional:', error);
        if (!cancelled) {
          setLoadError(
            error instanceof Error
              ? `Unable to load professional lead associations: ${error.message}`
              : 'Unable to load professional lead associations. Please retry.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadAssociatedLeads();
    return () => { cancelled = true; };
  }, [professional.id, professional.phone]);

  if (loading) return <div className="text-sm text-muted-foreground p-4">Loading leads…</div>;

  return (
    <div className="space-y-3">
      {loadError && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {loadError}
        </div>
      )}
      {associatedLeads.length === 0 ? (
        <div className="text-sm text-muted-foreground p-4">
          No leads linked to this professional yet.
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Site Location</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Added</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {associatedLeads.map((lead) => (
              <TableRow
                key={lead.id}
                className="cursor-pointer hover:bg-muted/50"
                onClick={() =>
                  openProfileWindowOrFallback(
                    openProfileWindow,
                    {
                      entityType: 'lead',
                      entityId: lead.id,
                      title: lead.name || undefined,
                      subtitle: lead.phone || undefined,
                      isArchived: lead.status === 'lost',
                    },
                    `/leads?view=${lead.id}`,
                  )
                }
              >
                <TableCell className="font-medium">{lead.name}</TableCell>
                <TableCell>{lead.phone}</TableCell>
                <TableCell><Badge variant="outline">{lead.status}</Badge></TableCell>
                <TableCell>{lead.site_location || lead.address || '—'}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {lead.roleBadges.map((roleBadge) => (
                      <Badge key={roleBadge} variant="secondary" className="bg-blue-50 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
                        {roleBadge}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
                <TableCell>{lead.created_at ? new Date(lead.created_at).toLocaleDateString() : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

// ---- Quotations Tab ----
function ProfessionalQuotationsTab({ professional }: { professional: Professional }) {
  const { quotations, loading } = useQuotations();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [editQuotation, setEditQuotation] = useState<Quotation | null>(null);

  const professionalQuotations = quotations.filter(q => q.client_id === professional.id);

  const formatCurrency = (value: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(value);

  const getStatusStyle = (status: string) => QUOTATION_STATUSES.find(s => s.value === status)?.color || 'bg-gray-100 text-gray-700';
  const getStatusLabel = (status: string) => QUOTATION_STATUSES.find(s => s.value === status)?.label || status;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium">Quotations</h3>
        <Button onClick={() => { setEditQuotation(null); setAddDialogOpen(true); }}>
          <Plus className="h-4 w-4 mr-2" />
          Add Quotation
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : professionalQuotations.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <FileText className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p>No quotations yet. Create the first one!</p>
        </div>
      ) : (
        <div className="border rounded-lg">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Quotation #</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Total Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {professionalQuotations.map((quotation) => (
                <TableRow key={quotation.id}>
                  <TableCell className="font-medium">{quotation.quotation_number}</TableCell>
                  <TableCell>{format(new Date(quotation.quotation_date), 'dd MMM yyyy')}</TableCell>
                  <TableCell className="font-medium">{formatCurrency(quotation.total)}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className={getStatusStyle(quotation.status)}>{getStatusLabel(quotation.status)}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="icon" className="h-8 w-8"><FileText className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8"><Edit className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8"><Download className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8"><Share2 className="h-4 w-4" /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <AddQuotationDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        editQuotation={editQuotation}
        prefillData={{
          client_name: professional.name || professional.firm_name || '',
          client_phone: professional.phone,
          client_email: professional.email || '',
          client_address: professional.address || '',
          client_id: professional.id,
          client_type: 'customer',
        }}
        contentClassName="z-[100]"
        overlayClassName="z-[100]"
      />
    </div>
  );
}

// ---- Mark as Verified Button ----
function MarkAsVerifiedButton({
  professionalId,
  onVerified,
  updateProfessional
}: {
  professionalId: string;
  onVerified: () => void;
  updateProfessional: (id: string, updates: any) => Promise<any>;
}) {
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  const handleVerify = async () => {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      await updateProfessional(professionalId, {
        verified: true,
        verified_at: new Date().toISOString(),
        verified_by: user?.id,
      });
      toast({ title: 'Professional marked as verified' });
      onVerified();
    } catch {
      toast({ title: 'Error verifying professional', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button variant="outline" size="sm" onClick={handleVerify} disabled={loading} className="text-green-700 border-green-300 hover:bg-green-50">
      <ShieldCheck className="h-4 w-4 mr-1" />
      {loading ? 'Verifying...' : 'Mark Verified'}
    </Button>
  );
}

// ---- Main Detail View ----
export function ProfessionalDetailView({
  professional,
  open,
  onOpenChange,
  onEdit,
  onDelete,
  initialTab,
  renderMode = 'dialog',
  onCloseWindow,
}: ProfessionalDetailViewProps) {
  const { zIndex } = useZLayer(
    professional ? `professional-${professional.id}` : '',
    'entity_panel',
    !!open && renderMode === 'dialog'
  );
  const [activeTab, setActiveTab] = useState(initialTab || 'profile');
  const [liftedAddTaskOpen, setLiftedAddTaskOpen] = useState(false);
  const [liftedAddReminderOpen, setLiftedAddReminderOpen] = useState(false);
  const [liftedAddQuotationOpen, setLiftedAddQuotationOpen] = useState(false);
  const { professionals, updateProfessional } = useProfessionals();
  const [localProfessional, setLocalProfessional] = useState<Professional | null>(professional);

  useEffect(() => {
    const p = professionals.find(p => p.id === professional?.id) || professional;
    setLocalProfessional(p);
    if (professional) {
      setActiveTab(initialTab || 'profile');
    }
  }, [professional?.id, initialTab, professionals, professional]);

  if (!localProfessional) return null;

  const displayName = localProfessional.name || localProfessional.firm_name || localProfessional.phone;
  const statusConfig = PROFESSIONAL_STATUSES[localProfessional.status] || { label: localProfessional.status, className: '' };

  const handleVerified = () => {
    setLocalProfessional(prev => prev ? { ...prev, verified: true } : prev);
    onOpenChange(false);
  };

  const handleClose = () => {
    onCloseWindow?.();
    onOpenChange(false);
  };

  const detailBody = (
    <>
      {renderMode === 'dialog' ? (
        <VisuallyHidden>
          <DialogTitle>Professional Details: {displayName}</DialogTitle>
        </VisuallyHidden>
      ) : (
        <h2 className="sr-only">Professional Details: {displayName}</h2>
      )}

          {/* Header */}
          {renderMode === 'window' ? (
            <div className="min-h-[44px] px-4 py-1.5 bg-muted/40 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="secondary" className={statusConfig.className}>{statusConfig.label}</Badge>
                {localProfessional.verified ? (
                  <Badge variant="secondary" className="bg-green-50 text-green-700 border-green-200">
                    <UserCheck className="h-3 w-3 mr-1" />Verified
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="bg-amber-50 text-amber-700 border-amber-200">
                    Pending Verification
                  </Badge>
                )}
                <span className="text-sm text-muted-foreground capitalize hidden md:inline">
                  {localProfessional.professional_type.replace('_', ' ')}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {!localProfessional.verified && (
                  <MarkAsVerifiedButton
                    professionalId={localProfessional.id}
                    onVerified={handleVerified}
                    updateProfessional={updateProfessional}
                  />
                )}
                {onEdit && (
                  <Button variant="outline" size="sm" className="h-7" onClick={() => onEdit(localProfessional)}>
                    <Edit className="h-4 w-4 mr-1" />
                    <span className="hidden md:inline">Edit</span>
                  </Button>
                )}

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-7">
                      <span className="hidden md:inline">More</span>
                      <MoreHorizontal className="h-4 w-4 md:ml-1" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="z-[130]">
                    {onEdit && (
                      <DropdownMenuItem onClick={() => onEdit(localProfessional)}>
                        <Edit className="h-4 w-4 mr-2" />Edit Professional
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    {onDelete && (
                      <DropdownMenuItem className="text-destructive" onClick={() => onDelete(localProfessional.id)}>
                        <Trash2 className="h-4 w-4 mr-2" />Delete Professional
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ) : (
          <div className="flex items-center justify-between px-4 md:px-6 py-4 border-b">
            <div className="flex items-center gap-3 min-w-0">
              <h2 className="text-lg md:text-xl font-semibold truncate">{displayName}</h2>
              <Badge variant="secondary" className={statusConfig.className}>{statusConfig.label}</Badge>
              {localProfessional.verified ? (
                <Badge variant="secondary" className="bg-green-50 text-green-700 border-green-200">
                  <UserCheck className="h-3 w-3 mr-1" />Verified
                </Badge>
              ) : (
                <Badge variant="secondary" className="bg-amber-50 text-amber-700 border-amber-200">
                  Pending Verification
                </Badge>
              )}
              <span className="text-sm text-muted-foreground capitalize hidden md:inline">
                {localProfessional.professional_type.replace('_', ' ')}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {!localProfessional.verified && (
                <MarkAsVerifiedButton
                  professionalId={localProfessional.id}
                  onVerified={handleVerified}
                  updateProfessional={updateProfessional}
                />
              )}
              {onEdit && (
                <Button variant="outline" size="sm" onClick={() => onEdit(localProfessional)}>
                  <Edit className="h-4 w-4 mr-1" />
                  <span className="hidden md:inline">Edit</span>
                </Button>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    <span className="hidden md:inline">More</span>
                    <MoreHorizontal className="h-4 w-4 md:ml-1" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[130]">
                  {onEdit && (
                    <DropdownMenuItem onClick={() => onEdit(localProfessional)}>
                      <Edit className="h-4 w-4 mr-2" />Edit Professional
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  {onDelete && (
                    <DropdownMenuItem className="text-destructive" onClick={() => onDelete(localProfessional.id)}>
                      <Trash2 className="h-4 w-4 mr-2" />Delete Professional
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>

              <Button variant="ghost" size="icon" onClick={handleClose}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
          )}

          {/* Tabs */}
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-hidden">
            <div className="border-b overflow-x-auto flex-shrink-0">
              <TabsList className={`h-12 bg-transparent gap-1 md:gap-2 w-max ${renderMode === 'window' ? 'px-4' : 'px-6'}`}>
                <TabsTrigger value="profile" className="gap-1.5 data-[state=active]:bg-muted">
                  <User className="h-4 w-4" /><span className="hidden sm:inline">Profile</span>
                </TabsTrigger>
                <TabsTrigger value="leads" className="gap-1.5 data-[state=active]:bg-muted">
                  <Users className="h-4 w-4" /><span className="hidden sm:inline">Leads</span>
                </TabsTrigger>
                <TabsTrigger value="tasks" className="gap-1.5 data-[state=active]:bg-muted">
                  <CheckSquare className="h-4 w-4" /><span className="hidden sm:inline">Tasks</span>
                </TabsTrigger>
                <TabsTrigger value="quotations" className="gap-1.5 data-[state=active]:bg-muted">
                  <FileText className="h-4 w-4" /><span className="hidden sm:inline">Quotations</span>
                </TabsTrigger>
                <TabsTrigger value="attachments" className="gap-1.5 data-[state=active]:bg-muted">
                  <Paperclip className="h-4 w-4" /><span className="hidden sm:inline">Attachments</span>
                </TabsTrigger>
                <TabsTrigger value="reminders" className="gap-1.5 data-[state=active]:bg-muted">
                  <Bell className="h-4 w-4" /><span className="hidden sm:inline">Reminders</span>
                </TabsTrigger>
                <TabsTrigger value="notes" className="gap-1.5 data-[state=active]:bg-muted">
                  <StickyNote className="h-4 w-4" /><span className="hidden sm:inline">Notes</span>
                </TabsTrigger>
                <TabsTrigger value="activity" className="gap-1.5 data-[state=active]:bg-muted">
                  <Activity className="h-4 w-4" /><span className="hidden sm:inline">Activity</span>
                </TabsTrigger>
                <TabsTrigger value="kit" className="gap-1.5 data-[state=active]:bg-muted">
                  <HeartHandshake className="h-4 w-4" /><span className="hidden sm:inline">KIT</span>
                </TabsTrigger>
              </TabsList>
            </div>

            <div className="flex-1 overflow-y-auto p-4 md:p-6 min-h-0">
              <TabsContent value="profile" className="m-0 h-full">
                <ProfessionalProfileTab professional={localProfessional} onEdit={() => onEdit?.(localProfessional)} />
              </TabsContent>
              <TabsContent value="leads" className="m-0 h-full">
                <ProfessionalLeadsTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="tasks" className="m-0 h-full">
                <ProfessionalTasksTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="quotations" className="m-0 h-full">
                <ProfessionalQuotationsTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="attachments" className="m-0 h-full">
                <EntityAttachmentsTab entityType="professional" entityId={localProfessional.id} />
              </TabsContent>
              <TabsContent value="reminders" className="m-0 h-full">
                <ProfessionalRemindersTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="notes" className="m-0 h-full">
                <ProfessionalNotesTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="activity" className="m-0 h-full">
                <ProfessionalActivityTab professional={localProfessional} />
              </TabsContent>
              <TabsContent value="kit" className="m-0 h-full">
                <KitProfileTab
                  entityType="professional"
                  entityId={localProfessional.id}
                  entityName={displayName}
                  defaultAssignee={localProfessional.assigned_to}
                  entityPhone={localProfessional.phone || undefined}
                  entityLocation={localProfessional.site_plus_code || undefined}
                  entityAddress={localProfessional.address || undefined}
                />
              </TabsContent>
            </div>
          </Tabs>
    </>
  );

  if (renderMode === 'window') {
    return <div className="flex h-full min-h-0 flex-col">{detailBody}</div>;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="z-[90] max-w-5xl max-h-[100dvh] md:max-h-[90vh] gap-0 overflow-hidden flex flex-col p-0 [&>button]:hidden"
        style={{ zIndex }}
      >
        {detailBody}
      </DialogContent>
    </Dialog>
  );
}
