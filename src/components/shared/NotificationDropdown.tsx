import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, Check, Clock, AlertCircle, X, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { format, isPast, isToday, formatDistanceToNow, parseISO } from "date-fns";
import { useReminderFeed } from "@/hooks/useReminderFeed";
import { useNotificationClearSync } from "@/hooks/useNotificationClearSync";
import {
  computeSnoozeUntil,
  countDueUnclearedReminders,
  getDueReminders,
  getEffectiveReminderTriggerMs,
} from "@/lib/reminderBellState";
import type { Reminder } from "@/hooks/useReminders";
import type { Notification } from "@/types/automation";
import { 
  useNotifications, 
  useUnreadNotificationCount, 
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  useDismissNotification 
} from "@/hooks/useNotifications";
import { useConversations, useUnreadCounts } from "@/hooks/useChat";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { useTaskDetailModal } from "@/contexts/TaskDetailModalContext";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import { openProfileWindowOrFallback } from "@/components/desktop-windows/profileWindowFallback";
import {
  isUrgentNotification,
  resolveDesktopNotificationAction,
} from "@/lib/notificationRouting";
import { normalizeEntityType } from "@/lib/entityType";
import { resolveReminderRoute } from "@/lib/reminderRoutes";

export { resolveReminderRoute } from "@/lib/reminderRoutes";

export function NotificationDropdown() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { openTask } = useTaskDetailModal();
  const { openProfileWindow } = useDesktopWindow();
  const [open, setOpen] = useState(false);
  
  // Force re-render every 60s so overdue badge count updates
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => forceUpdate(n => n + 1), 60000);
    return () => clearInterval(interval);
  }, []);
  
  // ONE shared personal feed: the query is already scoped to the signed-in
  // user's profile.full_name and dismiss/snooze mutate that same feed, so a
  // Done tap updates this popover immediately (no duplicate fetches, and no
  // `@/mobile` code pulled into the Desktop bundle).
  const {
    reminders: activeReminders,
    dismissReminder,
    snoozeReminder,
    pendingIds,
  } = useReminderFeed();
  const { clearedAt } = useNotificationClearSync();
  const now = new Date();
  const dueReminders = getDueReminders(activeReminders, now.getTime());
  
  // Notifications - query by email since automation engine stores email as user_id
  const userEmail = user?.email || "";
  const {
    data: notifications = [],
    hasMore: hasMoreNotifications,
    loadingMore: loadingMoreNotifications,
    loadMoreNotifications,
  } = useNotifications(user?.id || "", false, userEmail);
  const { data: unreadCount = 0 } = useUnreadNotificationCount(user?.id || "", userEmail);
  const markAsRead = useMarkNotificationRead();
  const markAllAsRead = useMarkAllNotificationsRead();
  const dismissNotification = useDismissNotification();

  // Direct Messages
  const { data: conversations = [] } = useConversations();
  const { data: unreadCounts } = useUnreadCounts();
  const unreadMessagesCount = unreadCounts?.messages || 0;

  // Get conversations with unread messages
  const conversationsWithUnread = conversations.filter(c => c.unread_count && c.unread_count > 0);

  const reminderUnreadCount = countDueUnclearedReminders(activeReminders, clearedAt, now.getTime());
  const totalUnread = unreadCount + unreadMessagesCount + reminderUnreadCount;

  /** The reminder's effective due time — the later of schedule and snooze. */
  const getTriggerMs = (reminder: Reminder): number | null => {
    const triggerMs = getEffectiveReminderTriggerMs(reminder);
    return triggerMs !== null && Number.isFinite(triggerMs) ? triggerMs : null;
  };

  const getTimeLabel = (triggerMs: number | null) => {
    // An invalid/missing date renders as an em dash instead of throwing a
    // RangeError from date-fns.
    if (triggerMs === null) return "—";
    const date = new Date(triggerMs);
    if (Number.isNaN(date.getTime())) return "—";
    if (isPast(date)) return "Overdue";
    if (isToday(date)) return `Today at ${format(date, "h:mm a")}`;
    return format(date, "MMM d, h:mm a");
  };

  const handleDismissReminder = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await dismissReminder(id);
  };

  const handleSnoozeReminder = async (reminder: Reminder, e: React.MouseEvent) => {
    e.stopPropagation();
    // Snoozing a still-future reminder moves it +1h from its trigger, never
    // earlier than the reminder was already due.
    const snoozeUntil = computeSnoozeUntil(reminder);
    await snoozeReminder(reminder.id, snoozeUntil);
  };

  const handleReminderClick = (reminder: Reminder) => {
    setOpen(false);
    const canonicalType = normalizeEntityType(reminder.entity_type);
    if (canonicalType === "task") {
      openTask(reminder.entity_id);
      return;
    }

    const route = resolveReminderRoute(
      reminder.entity_type,
      reminder.entity_id,
      reminder.id,
    );
    if (route) navigate(route);
  };

  const handleNotificationClick = (notification: Notification) => {
    // Always mark as read + close dropdown
    if (!notification.is_read) {
      markAsRead.mutate(notification.id);
    }
    setOpen(false);

    const action = resolveDesktopNotificationAction(notification);
    if (action.kind === 'route') {
      navigate(action.url);
      return;
    }
    if (action.kind === 'profile_window') {
      const request = {
        entityType: action.entityType,
        entityId: action.entityId,
        title: notification.title || undefined,
        mode: 'view' as const,
      };
      if (action.entityType === 'task') {
        openTask(action.entityId);
      }
      openProfileWindowOrFallback(
        openProfileWindow,
        request,
        action.entityType === 'lead'
          ? `/leads?view=${encodeURIComponent(action.entityId)}`
          : `/tasks?view=${encodeURIComponent(action.entityId)}`,
        (url) => navigate(url),
      );
      return;
    }
  };

  const handleMarkNotificationRead = (notificationId: string) => {
    markAsRead.mutate(notificationId);
  };

  const handleDismissNotification = (notificationId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    e?.preventDefault();
    dismissNotification.mutate(notificationId);
  };

  const handleMarkAllRead = () => {
    markAllAsRead.mutate({
      userId: user?.id,
      userEmail: user?.email,
    });
  };

  const handleMessageClick = (conversationId: string) => {
    setOpen(false);
    navigate(`/messages?conversation=${conversationId}`);
  };

  const handleViewAllMessages = () => {
    setOpen(false);
    navigate('/messages');
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative">
          <Bell className="h-5 w-5" />
          {totalUnread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-5 h-5 px-1 rounded-full bg-destructive text-destructive-foreground text-xs flex items-center justify-center font-medium tabular-nums">
              {totalUnread}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[400px] p-0">
        <div className="flex items-center justify-between p-3 border-b">
          <h3 className="font-semibold">Notifications</h3>
          {unreadCount > 0 && (
            <Button variant="ghost" size="sm" onClick={handleMarkAllRead} className="text-xs h-7">
              Mark all as read
            </Button>
          )}
        </div>
        
        <Tabs defaultValue="reminders" className="w-full">
          <TabsList className="w-full grid grid-cols-3 rounded-none border-b">
            <TabsTrigger value="messages" className="relative text-xs">
              <MessageSquare className="h-3.5 w-3.5 mr-1" />
              Inbox
              {unreadMessagesCount > 0 && (
                <Badge variant="destructive" className="ml-1 h-4 text-[10px] px-1">
                  {unreadMessagesCount}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="reminders" className="relative text-xs">
              <Clock className="h-3.5 w-3.5 mr-1" />
              Reminders
              {dueReminders.length > 0 ? (
                <Badge variant="secondary" className="ml-1 h-4 text-[10px] px-1">
                  {dueReminders.length}
                </Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="notifications" className="relative text-xs">
              <Bell className="h-3.5 w-3.5 mr-1" />
              Alerts
              {unreadCount > 0 && (
                <Badge variant="secondary" className="ml-1 h-4 text-[10px] px-1">
                  {unreadCount}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>

          {/* Inbox / Direct Messages Tab */}
          <TabsContent value="messages" className="m-0">
            <ScrollArea className="h-[300px]">
              {conversationsWithUnread.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-[200px] text-muted-foreground">
                  <MessageSquare className="h-8 w-8 mb-2" />
                  <p className="text-sm">No unread messages</p>
                  <Button 
                    variant="link" 
                    size="sm" 
                    onClick={handleViewAllMessages}
                    className="mt-2"
                  >
                    View all messages
                  </Button>
                </div>
              ) : (
                <div className="divide-y">
                  {conversationsWithUnread.map((conversation) => (
                    <div
                      key={conversation.id}
                      onClick={() => handleMessageClick(conversation.id)}
                      className="p-3 hover:bg-muted/50 transition-colors cursor-pointer bg-primary/5"
                    >
                      <div className="flex items-start gap-3">
                        <Avatar className="h-9 w-9">
                          <AvatarImage src={conversation.other_participant?.avatar_url || undefined} />
                          <AvatarFallback className="text-xs">
                            {conversation.other_participant?.full_name?.split(" ").map(n => n[0]).join("").toUpperCase() || "?"}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between">
                            <p className="font-medium text-sm truncate">
                              {conversation.other_participant?.full_name || "Unknown"}
                            </p>
                            {conversation.unread_count && conversation.unread_count > 0 && (
                              <Badge variant="destructive" className="h-5 text-xs">
                                {conversation.unread_count}
                              </Badge>
                            )}
                          </div>
                          {conversation.last_message && (
                            <p className="text-xs text-muted-foreground truncate">
                              {conversation.last_message.content}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {conversation.last_message_at 
                              ? formatDistanceToNow(parseISO(conversation.last_message_at), { addSuffix: true })
                              : "No messages yet"}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                  <div className="p-2 border-t">
                    <Button 
                      variant="ghost" 
                      size="sm" 
                      onClick={handleViewAllMessages}
                      className="w-full text-xs"
                    >
                      View all messages
                    </Button>
                  </div>
                </div>
              )}
            </ScrollArea>
          </TabsContent>
          
          {/* Reminders Tab */}
          <TabsContent value="reminders" className="m-0">
            <ScrollArea className="h-[300px]">
              {dueReminders.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-[200px] text-muted-foreground">
                  <Check className="h-8 w-8 mb-2 text-green-500" />
                  <p className="text-sm">No pending reminders</p>
                </div>
              ) : (
                <div className="divide-y">
                  {dueReminders.map((reminder) => {
                    const triggerMs = getTriggerMs(reminder);
                    const isOverdue = triggerMs !== null && triggerMs <= now.getTime();
                    const actedPending = pendingIds.has(reminder.id);
                    return (
                    <div
                      key={reminder.id}
                      onClick={() => handleReminderClick(reminder)}
                      className={cn(
                        "p-3 hover:bg-muted/50 transition-colors cursor-pointer",
                        isOverdue && "bg-destructive/5"
                      )}
                    >
                      <div className="flex items-start gap-3">
                        <div className={cn(
                          "mt-0.5 p-1.5 rounded-full",
                          isOverdue
                            ? "bg-destructive/10 text-destructive"
                            : "bg-primary/10 text-primary"
                        )}>
                          {isOverdue ? (
                            <AlertCircle className="h-4 w-4" />
                          ) : (
                            <Clock className="h-4 w-4" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-sm">{reminder.title}</p>
                          {reminder.description && (
                            <p className="text-xs text-muted-foreground truncate">
                              {reminder.description}
                            </p>
                          )}
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <p className={cn(
                              "text-xs",
                              isOverdue
                                ? "text-destructive"
                                : "text-muted-foreground"
                            )}>
                              {getTimeLabel(triggerMs)}
                            </p>
                            <div className="flex items-center gap-2 shrink-0">
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                disabled={actedPending}
                                onClick={(e) => handleSnoozeReminder(reminder, e)}
                                title="Snooze 1 hour"
                              >
                                <Clock className="h-3.5 w-3.5 mr-1" />
                                Snooze
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                disabled={actedPending}
                                onClick={(e) => handleDismissReminder(reminder.id, e)}
                                title="Done"
                              >
                                <Check className="h-3.5 w-3.5 mr-1" />
                                Done
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </TabsContent>
          
          {/* Alerts / System Notifications Tab */}
          <TabsContent value="notifications" className="m-0">
            <ScrollArea className="h-[300px]">
              {notifications.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-[200px] text-muted-foreground">
                  <Bell className="h-8 w-8 mb-2" />
                  <p className="text-sm">No notifications</p>
                </div>
              ) : (
                <div className="divide-y">
                  {notifications.map((notification) => (
                    <div
                      key={notification.id}
                      className={cn(
                        "p-3 hover:bg-muted/50 transition-colors cursor-pointer",
                        !notification.is_read && "bg-primary/5"
                      )}
                      onClick={() => handleNotificationClick(notification)}
                    >
                      <div className="flex items-start gap-3">
                        <div className="mt-0.5 p-1.5 rounded-full bg-primary/10 text-primary">
                          <Bell className="h-4 w-4" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className={cn("text-sm", !notification.is_read && "font-medium")}>
                            {notification.title}
                          </p>
                          {isUrgentNotification(notification) ? (
                            <Badge variant="destructive" className="mt-1 gap-1 text-[10px]">
                              <AlertCircle className="h-3 w-3" />
                              Special Attention
                            </Badge>
                          ) : null}
                          {notification.message && (
                            <p className="text-xs text-muted-foreground truncate">
                              {notification.message}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground mt-1">
                            {formatDistanceToNow(parseISO(notification.created_at), { addSuffix: true })}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={(e) => {
                            handleDismissNotification(notification.id, e);
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {hasMoreNotifications && (
                    <div className="p-2 border-t">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full text-xs"
                        disabled={loadingMoreNotifications}
                        onClick={() => loadMoreNotifications()}
                      >
                        {loadingMoreNotifications
                          ? "Loading..."
                          : "Load more notifications"}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}