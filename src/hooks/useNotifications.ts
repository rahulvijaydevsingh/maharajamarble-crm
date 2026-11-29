import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { Notification } from "@/types/automation";
import { useEffect, useMemo, useState, useCallback, createContext, useContext } from "react";
import { useAuth } from "@/contexts/AuthContext";
import React from "react";

interface NotificationsContextValue {
  isRealtimeConnected: boolean;
}

const NotificationsContext = createContext<NotificationsContextValue | undefined>(undefined);

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userEmail = user?.email || "";
  const userId = user?.id;
  const [isRealtimeConnected, setIsRealtimeConnected] = React.useState(false);

  // Set up real-time subscription once at Provider level
  useEffect(() => {
    if (!userId) {
      setIsRealtimeConnected(false);
      return;
    }

    const matchesCurrentUser = (payloadUserId: unknown) => {
      if (typeof payloadUserId !== "string") return false;
      return payloadUserId === userId || (!!userEmail && payloadUserId === userEmail);
    };

    const handleNotificationInsert = (payload: { new: Record<string, unknown> }) => {
      if (!matchesCurrentUser(payload.new?.user_id)) return;

      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });

      // Show toast for new notification
      const newNotification = payload.new as unknown as Notification;
      if (newNotification.priority === "urgent") {
        toast({
          title: newNotification.title,
          description: newNotification.message,
          variant: "destructive",
        });
      } else if (newNotification.priority === "important") {
        toast({
          title: newNotification.title,
          description: newNotification.message,
        });
      }
    };

    const handleNotificationChange = (payload: { new: Record<string, unknown>; old: Record<string, unknown> }) => {
      const affectedUser = payload.new?.user_id ?? payload.old?.user_id;
      if (!matchesCurrentUser(affectedUser)) return;

      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });
    };
    
    const channel = supabase
      .channel("notifications-changes")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
        },
        (payload) => {
          handleNotificationInsert(payload as { new: Record<string, unknown> });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "notifications",
        },
        (payload) => {
          handleNotificationChange(payload as { new: Record<string, unknown>; old: Record<string, unknown> });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "notifications",
        },
        (payload) => {
          handleNotificationChange(payload as { new: Record<string, unknown>; old: Record<string, unknown> });
        }
      )
      .subscribe((status) => {
        setIsRealtimeConnected(status === "SUBSCRIBED");
      });
    
    return () => {
      setIsRealtimeConnected(false);
      supabase.removeChannel(channel);
    };
  }, [userId, userEmail, queryClient]);

  return React.createElement(
    NotificationsContext.Provider,
    { value: { isRealtimeConnected } },
    children
  );
}

function useNotificationsContext() {
  const context = useContext(NotificationsContext);
  if (!context) {
    throw new Error("Notifications hooks must be used within a NotificationsProvider");
  }
  return context;
}

// Fetch notifications for a user.
// CF-01: the fixed `.limit(50)` cap silently truncated the feed. Notifications
// are now fetched page-by-page (offset pagination with deterministic
// `created_at DESC, id DESC` ordering) and callers can load more on demand.
export const NOTIFICATIONS_PAGE_SIZE = 50;

export const useNotifications = (userId: string, unreadOnly = false, userEmail?: string) => {
  const { isRealtimeConnected } = useNotificationsContext();

  const [olderPages, setOlderPages] = useState<Notification[]>([]);
  const [pagesLoaded, setPagesLoaded] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const pageQuery = useQuery({
    queryKey: ["notifications", userId, userEmail, unreadOnly],
    queryFn: async () => {
      // Query by both UUID and email to catch legacy + new notifications
      const orFilter = userEmail
        ? `user_id.eq.${userId},user_id.eq.${userEmail}`
        : `user_id.eq.${userId}`;
      let query = supabase
        .from("notifications")
        .select("*")
        .or(orFilter)
        .eq("is_dismissed", false)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(0, NOTIFICATIONS_PAGE_SIZE - 1);

      if (unreadOnly) {
        query = query.eq("is_read", false);
      }

      const { data, error } = await query;

      if (error) throw error;

      return data as Notification[];
    },
    enabled: !!userId,
    refetchInterval: isRealtimeConnected ? false : 30000,
  });

  const firstPage = useMemo(() => pageQuery.data ?? [], [pageQuery.data]);

  // Reset accumulated pages when the feed identity changes so a new user /
  // filter never inherits another feed's older pages.
  useEffect(() => {
    setOlderPages([]);
    setPagesLoaded(1);
    setHasMore(true);
    setLoadingMore(false);
  }, [userId, userEmail, unreadOnly]);

  // Deduplicate by `id`: the freshly refetched first page always wins, so a
  // realtime refresh never produces duplicate notification IDs while the
  // previously loaded older pages (the loaded page count) are preserved.
  const dedupedOlderPages = useMemo(() => {
    const seen = new Set(firstPage.map((n) => n.id));
    const out: Notification[] = [];
    for (const notification of olderPages) {
      if (seen.has(notification.id)) continue;
      seen.add(notification.id);
      out.push(notification);
    }
    return out;
  }, [firstPage, olderPages]);

  // A short first page means the whole feed fits on one page — no point
  // offering "Load more".
  useEffect(() => {
    if (firstPage.length > 0 && firstPage.length < NOTIFICATIONS_PAGE_SIZE) {
      setHasMore(false);
    }
  }, [firstPage]);

  const loadMoreNotifications = useCallback(async () => {
    if (!userId || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const orFilter = userEmail
        ? `user_id.eq.${userId},user_id.eq.${userEmail}`
        : `user_id.eq.${userId}`;
      const offset = pagesLoaded * NOTIFICATIONS_PAGE_SIZE;
      let query = supabase
        .from("notifications")
        .select("*")
        .or(orFilter)
        .eq("is_dismissed", false)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + NOTIFICATIONS_PAGE_SIZE - 1);

      if (unreadOnly) {
        query = query.eq("is_read", false);
      }

      const { data, error } = await query;
      if (error) throw error;

      const rows = (data ?? []) as Notification[];
      setOlderPages((prev) => {
        const seen = new Set(
          [...firstPage.map((n) => n.id), ...prev.map((n) => n.id)],
        );
        const fresh = rows.filter((n) => !seen.has(n.id));
        return [...prev, ...fresh];
      });
      setPagesLoaded((page) => page + 1);
      if (rows.length < NOTIFICATIONS_PAGE_SIZE) {
        setHasMore(false);
      }
    } finally {
      setLoadingMore(false);
    }
  }, [userId, userEmail, unreadOnly, loadingMore, hasMore, pagesLoaded, firstPage]);

  const data = useMemo(
    () => [...firstPage, ...dedupedOlderPages],
    [firstPage, dedupedOlderPages],
  );

  return {
    ...pageQuery,
    data,
    hasMore,
    loadingMore,
    loadMoreNotifications,
  };
};

// Get unread count
export const useUnreadNotificationCount = (userId: string, userEmail?: string) => {
  const { isRealtimeConnected } = useNotificationsContext();

  const orFilter = userEmail
    ? `user_id.eq.${userId},user_id.eq.${userEmail}`
    : `user_id.eq.${userId}`;
  return useQuery({
    queryKey: ["notifications-unread-count", userId, userEmail],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("notifications")
        .select("*", { count: "exact", head: true })
        .or(orFilter)
        .eq("is_read", false)
        .eq("is_dismissed", false);
      
      if (error) throw error;
      
      return count || 0;
    },
    enabled: !!userId,
    refetchInterval: isRealtimeConnected ? false : 30000,
  });
};

// Mark notification as read
export const useMarkNotificationRead = () => {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: async (notificationId: string) => {
      const { error } = await supabase
        .from("notifications")
        .update({ is_read: true })
        .eq("id", notificationId);
      
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });
    },
  });
};

// Mark all notifications as read and dismissed
export const useMarkAllNotificationsRead = () => {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: async ({ userId, userEmail }: { userId?: string; userEmail?: string }) => {
      if (!userId && !userEmail) {
        throw new Error("User identifier is required");
      }

      const orFilter = userId && userEmail
        ? `user_id.eq.${userId},user_id.eq.${userEmail}`
        : `user_id.eq.${userId || userEmail}`;

      const { error } = await supabase
        .from("notifications")
        .update({ is_read: true, is_dismissed: true })
        .or(orFilter)
        .eq("is_dismissed", false);
      
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });
      toast({
        title: "All Cleared",
        description: "All notifications have been dismissed.",
      });
    },
  });
};

// Dismiss notification
export const useDismissNotification = () => {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: async (notificationId: string) => {
      const { error } = await supabase
        .from("notifications")
        .update({ is_dismissed: true })
        .eq("id", notificationId);
      
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });
    },
  });
};

// Create notification (utility for automation engine)
export const useCreateNotification = () => {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: async (notification: Omit<Notification, "id" | "created_at">) => {
      const { data, error } = await supabase
        .from("notifications")
        .insert(notification)
        .select()
        .single();
      
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count"] });
    },
  });
};

// Clear old notifications
export const useClearOldNotifications = () => {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: async ({ userId, daysOld }: { userId: string; daysOld: number }) => {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysOld);
      
      const { error } = await supabase
        .from("notifications")
        .delete()
        .eq("user_id", userId)
        .lt("created_at", cutoffDate.toISOString());
      
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast({
        title: "Notifications Cleared",
        description: "Old notifications have been removed.",
      });
    },
  });
};
