import { useState, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import {
  executeTodoStarMutation,
  getTodoStarUpdatePayload,
  shouldApplyIncomingTodoItem,
  type TodoStarRow,
  type TodoTimestampRow,
} from "@/hooks/todoItemReconciliation";

export interface TodoItem {
  id: string;
  list_id: string;
  title: string;
  notes: string | null;
  is_completed: boolean;
  is_starred: boolean;
  due_date: string | null;
  assigned_to: string | null;
  converted_to_task_id: string | null;
  sort_order: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface TodoItemInsert {
  list_id: string;
  title: string;
  notes?: string | null;
  is_completed?: boolean;
  is_starred?: boolean;
  due_date?: string | null;
  assigned_to?: string | null;
  sort_order?: number;
  created_by?: string;
}

function todoSort(a: TodoItem, b: TodoItem): number {
  return Number(a.is_completed) - Number(b.is_completed) || a.sort_order - b.sort_order;
}

/**
 * Every subscription gets a unique channel topic: opening TodoListSheet on top
 * of a TodoListCard/Row for the SAME listId used to reuse one topic, which
 * crashes with "cannot add postgres_changes callbacks for RealtimeChannel
 * after subscribe()" and let closing the sheet tear down the card's channel.
 */
let todoItemsChannelSeq = 0;

function timestampValue(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function useTodoItems(listId?: string, refreshToken?: number) {
  const [items, setItems] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const itemsRef = useRef<TodoItem[]>([]);
  const fetchGenRef = useRef(0);
  const starInFlightRef = useRef(new Set<string>());
  const lastConfirmedAtRef = useRef(new Map<string, number>());

  const commitItems = (updater: (current: TodoItem[]) => TodoItem[]) => {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
  };

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const fetchItems = async () => {
    const requestGeneration = ++fetchGenRef.current;
    if (!listId) {
      commitItems(() => []);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const { data, error } = await supabase
        .from("todo_items")
        .select("*")
        .eq("list_id", listId)
        .order("is_completed", { ascending: true })
        .order("sort_order", { ascending: true });

      if (error) throw error;
      if (requestGeneration !== fetchGenRef.current) return;

      const fetched = (data || []) as TodoItem[];
      commitItems((current) => {
        const currentById = new Map(current.map((item) => [item.id, item]));
        const included = new Set<string>();
        const merged = fetched.map((incoming) => {
          const existing = currentById.get(incoming.id);
          included.add(incoming.id);
          const keepExisting = !shouldApplyIncomingTodoItem(
            existing as (TodoItem & TodoTimestampRow) | undefined,
            incoming as TodoItem & TodoTimestampRow,
            starInFlightRef.current.has(incoming.id),
            lastConfirmedAtRef.current.get(incoming.id),
          );
          return keepExisting && existing ? existing : incoming;
        });

        // A disappearing row cannot discard an in-flight optimistic star.
        current.forEach((item) => {
          if (!included.has(item.id) && starInFlightRef.current.has(item.id)) {
            merged.push(item);
          }
        });
        return merged.sort(todoSort);
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({
        title: "Error fetching items",
        description: message,
        variant: "destructive",
      });
    } finally {
      if (requestGeneration === fetchGenRef.current) setLoading(false);
    }
  };

  const fetchAllItems = async () => {
    const requestGeneration = ++fetchGenRef.current;
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from("todo_items")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      if (requestGeneration !== fetchGenRef.current) return;
      commitItems(() => (data || []) as TodoItem[]);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({
        title: "Error fetching items",
        description: message,
        variant: "destructive",
      });
    } finally {
      if (requestGeneration === fetchGenRef.current) setLoading(false);
    }
  };

  const addItem = async (item: TodoItemInsert) => {
    try {
      // Leave created_by to the database default; never send attribution overrides.
      const { created_by: _createdBy, ...itemWithoutCreatedBy } = item;
      const { data, error } = await supabase
        .from("todo_items")
        .insert([itemWithoutCreatedBy])
        .select()
        .single();
      if (error) throw error;
      commitItems((current) => [...current, data as TodoItem].sort(todoSort));
      return data;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({ title: "Error adding item", description: message, variant: "destructive" });
      throw error;
    }
  };

  const updateItem = async (
    id: string,
    updates: Partial<TodoItemInsert> & { is_completed?: boolean; is_starred?: boolean },
  ) => {
    try {
      const updatesWithTimestamp = updates.is_completed
        ? { ...updates, completed_at: new Date().toISOString() }
        : updates.is_completed === false
          ? { ...updates, completed_at: null }
          : updates;
      const { data, error } = await supabase
        .from("todo_items")
        .update(updatesWithTimestamp)
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      commitItems((current) => current.map((item) => item.id === id ? data as TodoItem : item).sort(todoSort));
      return data;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({ title: "Error updating item", description: message, variant: "destructive" });
      throw error;
    }
  };

  const deleteItem = async (id: string) => {
    try {
      const { error } = await supabase.from("todo_items").delete().eq("id", id);
      if (error) throw error;
      commitItems((current) => current.filter((item) => item.id !== id));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({ title: "Error deleting item", description: message, variant: "destructive" });
      throw error;
    }
  };

  const toggleComplete = async (id: string) => {
    const item = itemsRef.current.find((entry) => entry.id === id);
    if (!item) return;
    return updateItem(id, { is_completed: !item.is_completed });
  };

  const toggleStar = async (id: string, targetStarred?: boolean) => {
    return executeTodoStarMutation<TodoItem & TodoStarRow>({
      id,
      targetStarred,
      items: itemsRef.current,
      inFlight: starInFlightRef.current,
      commitItems,
      persist: async (nextStarred) => {
        const { data, error } = await supabase
          .from("todo_items")
          .update(getTodoStarUpdatePayload(nextStarred))
          .eq("id", id)
          .select()
          .single();
        if (error) throw error;
        return (data as TodoItem | null) ?? null;
      },
      recordConfirmed: (confirmedId, updatedAt) => {
        const confirmedAt = timestampValue(updatedAt);
        lastConfirmedAtRef.current.set(
          confirmedId,
          Number.isFinite(confirmedAt) ? confirmedAt : Date.now(),
        );
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        toast({
          title: "Error updating star",
          description: message,
          variant: "destructive",
        });
      },
    });
  };

  const markAsConverted = async (id: string, taskId: string) => {
    try {
      const { data, error } = await supabase
        .from("todo_items")
        .update({ converted_to_task_id: taskId })
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      commitItems((current) => current.map((item) => item.id === id ? data as TodoItem : item));
      return data;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      toast({ title: "Error updating item", description: message, variant: "destructive" });
      throw error;
    }
  };

  useEffect(() => {
    void fetchItems();
    return () => {
      fetchGenRef.current += 1;
    };
  }, [listId, refreshToken]);

  useEffect(() => {
    if (!listId) return undefined;
    const channelName = `todo-items-${listId}-${++todoItemsChannelSeq}`;
    const channel = supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "todo_items",
          filter: `list_id=eq.${listId}`,
        },
        (payload) => {
          if (payload.eventType === "DELETE") {
            const deleted = payload.old as Partial<TodoItem>;
            // Postgres DELETE payloads carry no updated_at, so timestamp
            // guards cannot validate them. An in-flight optimistic star is
            // the only reason to keep a row the server says was deleted.
            if (!deleted.id || starInFlightRef.current.has(deleted.id)) return;
            commitItems((currentItems) => currentItems.filter((item) => item.id !== deleted.id));
            return;
          }

          const incoming = payload.new as TodoItem;
          if (!incoming?.id) return;
          commitItems((currentItems) => {
            const existing = currentItems.find((item) => item.id === incoming.id);
            const shouldApply = shouldApplyIncomingTodoItem(
              existing as (TodoItem & TodoTimestampRow) | undefined,
              incoming as TodoItem & TodoTimestampRow,
              starInFlightRef.current.has(incoming.id),
              lastConfirmedAtRef.current.get(incoming.id),
            );
            if (!shouldApply) return currentItems;
            if (existing) {
              return currentItems.map((item) => item.id === incoming.id ? incoming : item).sort(todoSort);
            }
            return [...currentItems, incoming].sort(todoSort);
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [listId]);

  const completedCount = items.filter((item) => item.is_completed).length;
  const totalCount = items.length;
  const starredCount = items.filter((item) => item.is_starred).length;

  return {
    items,
    loading,
    addItem,
    updateItem,
    deleteItem,
    toggleComplete,
    toggleStar,
    markAsConverted,
    refetch: fetchItems,
    fetchAllItems,
    completedCount,
    totalCount,
    starredCount,
  };
}
