import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Activity,
  Plus,
  ArrowUp,
  Loader2
} from 'lucide-react';
import { Lead } from '@/hooks/useLeads';
import { useActivityLog, ActivityLogEntry } from '@/hooks/useActivityLog';
import { usePermissions } from '@/hooks/usePermissions';
import { useTaskDetailModal } from '@/contexts/TaskDetailModalContext';
import { ActivityLogFilters } from '@/components/leads/activity/ActivityLogFilters';
import { ActivityLogItem } from '@/components/leads/activity/ActivityLogItem';
import { AddManualActivityDialog } from '@/components/leads/activity/AddManualActivityDialog';
import { LeadAttemptsPanel } from '@/components/leads/detail-tabs/LeadAttemptsPanel';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { format, isToday, isYesterday, isThisWeek } from 'date-fns';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { useLeadCollaboration } from '@/hooks/useLeadCollaboration';
import { useActiveStaff } from '@/hooks/useActiveStaff';

interface LeadActivityTabProps {
  lead: Lead;
  onSwitchToTasksTab?: (taskId?: string) => void;
  onSwitchToRemindersTab?: (reminderId?: string) => void;
}

export function LeadActivityTab({ lead, onSwitchToTasksTab, onSwitchToRemindersTab }: LeadActivityTabProps) {
  const { activities, loading, hasMore, loadMore, deleteActivity, updateActivity, refetch } = useActivityLog(lead.id);
  const { role } = usePermissions();
  const { user, profile } = useAuth();
  const { collaborators, manageCollaborators } = useLeadCollaboration(lead.id);
  const { openTask } = useTaskDetailModal();
  const { toast } = useToast();
  const isAdmin = role === 'admin' || role === 'super_admin';
  const canViewAttempts = isAdmin || role === 'manager';

  // State
  const [searchQuery, setSearchQuery] = useState('');
  const [dateGrouping, setDateGrouping] = useState('all');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [attemptsOpen, setAttemptsOpen] = useState(false);
  const [attemptsRefreshKey, setAttemptsRefreshKey] = useState(0);
  const [attemptsCount, setAttemptsCount] = useState(0);
  const [activityToDelete, setActivityToDelete] = useState<ActivityLogEntry | null>(null);
  const [showBackToTop, setShowBackToTop] = useState(false);

  // Edit dialog state
  const [activityToEdit, setActivityToEdit] = useState<ActivityLogEntry | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [isEditSaving, setIsEditSaving] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setAttemptsOpen(false);
    setAttemptsCount(0);
  }, [lead.id]);

  // Filter activities
  const filteredActivities = useMemo(() => {
    let filtered = activities;

    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(a =>
        a.title.toLowerCase().includes(query) ||
        a.description?.toLowerCase().includes(query) ||
        a.user_name.toLowerCase().includes(query) ||
        a.activity_type.toLowerCase().includes(query)
      );
    }

    if (selectedCategories.length > 0) {
      filtered = filtered.filter(a => selectedCategories.includes(a.activity_category));
    }

    if (dateGrouping !== 'all') {
      filtered = filtered.filter(a => {
        const date = new Date(a.activity_timestamp);
        switch (dateGrouping) {
          case 'today': return isToday(date);
          case 'yesterday': return isYesterday(date);
          case 'this_week': return isThisWeek(date);
          default: return true;
        }
      });
    }

    return filtered;
  }, [activities, searchQuery, selectedCategories, dateGrouping]);

  // Group activities by date
  const groupedActivities = useMemo(() => {
    if (dateGrouping === 'all') {
      return { 'All Activities': filteredActivities };
    }

    const groups: Record<string, ActivityLogEntry[]> = {};

    filteredActivities.forEach(activity => {
      const date = new Date(activity.activity_timestamp);
      let key: string;

      if (isToday(date)) key = 'Today';
      else if (isYesterday(date)) key = 'Yesterday';
      else if (isThisWeek(date)) key = 'This Week';
      else key = format(date, 'MMMM yyyy');

      if (!groups[key]) groups[key] = [];
      groups[key].push(activity);
    });

    return groups;
  }, [filteredActivities, dateGrouping]);

  // Infinite scroll handler
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    setShowBackToTop(container.scrollTop > 300);

    const { scrollTop, scrollHeight, clientHeight } = container;
    if (scrollHeight - scrollTop - clientHeight < 100 && hasMore && !loading) {
      loadMore();
    }
  }, [hasMore, loading, loadMore]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (container) {
      container.addEventListener('scroll', handleScroll);
      return () => container.removeEventListener('scroll', handleScroll);
    }
  }, [handleScroll]);

  const scrollToTop = () => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async () => {
    if (activityToDelete) {
      try {
        await deleteActivity(activityToDelete.id);
      } finally {
        setActivityToDelete(null);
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
      } as any);
      setActivityToEdit(null);
      toast({ title: "Activity updated" });
    } catch {
      // Error already handled by hook
    } finally {
      setIsEditSaving(false);
    }
  };

  const ownerName = String(lead.assigned_to ?? '').trim().toLocaleLowerCase();
  const isOwner = Boolean(ownerName && [profile?.full_name, profile?.email].some((value) => String(value ?? '').trim().toLocaleLowerCase() === ownerName));
  const canManageOwnerFields = isAdmin || isOwner;
  const isCollaborator = collaborators.some((collaborator) => collaborator.user_id === user?.id);
  const canAddManualEntry = canManageOwnerFields || isCollaborator;

  // REVIEW FIX: a "Grant Collaboration" action must never target the signed-in
  // user themselves or the lead's real owner — granting either of them access
  // is a self-authorization. The owner is resolved by name OR email against
  // the active staff list so their profile id is excluded as well.
  const { staffMembers } = useActiveStaff();
  const ownerStaffId = useMemo(() => {
    if (!ownerName) return null;
    const match = staffMembers.find((member) =>
      [member.name, member.email].some((value) => String(value ?? '').trim().toLocaleLowerCase() === ownerName)
    );
    return match?.id ?? null;
  }, [ownerName, staffMembers]);
  const excludedGrantProfileIds = useMemo(
    () => new Set([user?.id, ownerStaffId].filter((id): id is string => Boolean(id))),
    [user?.id, ownerStaffId],
  );

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between mb-4 gap-2">
        <h3 className="text-lg font-medium">Activity Log</h3>
        <div className="flex items-center gap-2">
          {canViewAttempts ? (
            <Button type="button" variant="outline" size="sm" aria-expanded={attemptsOpen} onClick={() => setAttemptsOpen((value) => !value)}>
              Attempts ({attemptsCount})
            </Button>
          ) : null}
          {canAddManualEntry && (
            <Button size="sm" onClick={() => setShowAddDialog(true)}>
              <Plus className="h-4 w-4 mr-1" />
              Add Activity
            </Button>
          )}
        </div>
      </div>
      <LeadAttemptsPanel leadId={lead.id} canViewAttempts={canViewAttempts} showToggle={false} expanded={attemptsOpen} onExpandedChange={setAttemptsOpen} refreshKey={attemptsRefreshKey} onCountChange={setAttemptsCount} />

      {/* Filters */}
      <ActivityLogFilters
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        dateGrouping={dateGrouping}
        onDateGroupingChange={setDateGrouping}
        selectedCategories={selectedCategories}
        onCategoriesChange={setSelectedCategories}
      />

      {/* Activity List */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto mt-4 pr-2"
        style={{ maxHeight: 'calc(100vh - 400px)', minHeight: '300px' }}
      >
        {loading && activities.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : filteredActivities.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <Activity className="h-12 w-12 mx-auto mb-4 opacity-50" />
            <p>No activities found.</p>
            {(searchQuery || selectedCategories.length > 0) && (
              <p className="text-sm mt-2">Try adjusting your filters.</p>
            )}
          </div>
        ) : (
          <div className="relative border-l border-border ml-[4px]">

            {Object.entries(groupedActivities).map(([groupName, groupActivities]) => (
              <div key={groupName}>
                {groupName !== 'All Activities' && (
                  <div className="flex items-center gap-2 -ml-[5px] py-2">
                    <div className="h-[11px] w-[11px] rounded-full bg-background border border-border shrink-0 flex items-center justify-center">
                      <div className="h-[5px] w-[5px] rounded-full bg-muted-foreground" />
                    </div>
                    <span className="text-xs font-medium text-muted-foreground">
                      {groupName}
                    </span>
                  </div>
                )}

                <div className="space-y-2 pl-4 pb-2">
                  {groupActivities.map((activity) => (
                    <ActivityLogItem
                      key={activity.id}
                      activity={activity}
                      isAdmin={isAdmin}
                      onGrantCollaboration={canManageOwnerFields && activity.metadata?.cross_owner_drop === true && Boolean(activity.user_id) && !excludedGrantProfileIds.has(activity.user_id) && !collaborators.some((collaborator) => collaborator.user_id === activity.user_id)
                        ? async () => {
                            if (!activity.user_id) return;
                            try {
                              await manageCollaborators({ leadIds: [lead.id], userIds: [activity.user_id], action: 'add' });
                              toast({ title: 'Collaboration granted', description: 'This teammate can now access the lead.' });
                            } catch (error) {
                              toast({ title: 'Could not grant collaboration', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
                            }
                          }
                        : undefined}
                      onEdit={() => handleEditOpen(activity)}
                      onDelete={setActivityToDelete}
                      onViewTask={(taskId) => openTask(taskId)}
                      onViewReminder={(reminderId) => onSwitchToRemindersTab?.(reminderId)}
                    />
                  ))}
                </div>
              </div>
            ))}

            {loading && activities.length > 0 && (
              <div className="flex items-center justify-center py-4">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground mr-2" />
                <span className="text-sm text-muted-foreground">Loading more...</span>
              </div>
            )}

            {!hasMore && activities.length > 0 && (
              <div className="text-center py-4 text-sm text-muted-foreground">
                All activities loaded ✓
              </div>
            )}
          </div>
        )}

        {showBackToTop && (
          <Button
            variant="outline"
            size="sm"
            className="fixed bottom-4 right-4 shadow-lg"
            onClick={scrollToTop}
          >
            <ArrowUp className="h-4 w-4 mr-1" />
            Back to Top
          </Button>
        )}
      </div>

      {/* Add Manual Activity Dialog */}
      <AddManualActivityDialog
        open={showAddDialog}
        onOpenChange={setShowAddDialog}
        leadId={lead.id}
        blindDrop={false}
        entrySource="desktop_activity"
        onLogged={() => { setAttemptsRefreshKey((value) => value + 1); void refetch(); }}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!activityToDelete} onOpenChange={() => setActivityToDelete(null)}>
        <AlertDialogContent className="z-[130]">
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

      {/* Edit Activity Dialog */}
      <Dialog open={!!activityToEdit} onOpenChange={(open) => { if (!open) setActivityToEdit(null); }}>
        <DialogContent className="sm:max-w-[425px] z-[120]">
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
