import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import { useLeads, type Lead } from "@/hooks/useLeads";
import { useCustomers, type Customer } from "@/hooks/useCustomers";
import {
  useProfessionals,
  type Professional,
} from "@/hooks/useProfessionals";
import { useTasks, type Task } from "@/hooks/useTasks";
import { LeadDetailView } from "@/components/leads/LeadDetailView";
import { CustomerDetailView } from "@/components/customers/CustomerDetailView";
import { ProfessionalDetailView } from "@/components/professionals/ProfessionalDetailView";
import { AddProfessionalDialog } from "@/components/professionals/AddProfessionalDialog";
import { TaskDetailView } from "@/components/tasks/TaskDetailView";
import { Button } from "@/components/ui/button";
import {
  type DesktopWindowEntityType,
  type DesktopWindowMetaPatch,
  type DesktopWindowState,
} from "@/lib/desktopWindows";

type WindowRecord = Lead | Customer | Professional | Task;

type FallbackStatus = "idle" | "loading" | "missing";

interface WindowMeta {
  title?: string;
  subtitle?: string;
  isArchived?: boolean;
}

async function fetchEntityRecord(
  entityType: DesktopWindowEntityType,
  entityId: string,
): Promise<{ data: any; error: any }> {
  if (entityType === "lead") {
    const { data, error } = await supabase
      .from("leads")
      .select("*")
      .eq("id", entityId)
      .is("deleted_at", null)
      .neq("status", "deleted")
      .maybeSingle();
    return { data, error };
  }
  if (entityType === "customer") {
    const { data, error } = await supabase
      .from("customers")
      .select("*")
      .eq("id", entityId)
      .maybeSingle();
    return { data, error };
  }
  if (entityType === "professional") {
    const { data, error } = await supabase
      .from("professionals")
      .select("*")
      .eq("id", entityId)
      .maybeSingle();
    return { data, error };
  }
  const { data, error } = await supabase
    .from("tasks")
    .select("*")
    .eq("id", entityId)
    .eq("is_deleted", false)
    .is("deleted_at", null)
    .maybeSingle();
  return { data, error };
}

function buildWindowMeta(
  entityType: DesktopWindowEntityType,
  record: WindowRecord,
): WindowMeta {
  if (entityType === "lead") {
    const lead = record as Lead;
    return {
      title: lead.name || undefined,
      subtitle:
        [lead.phone, lead.site_location].filter(Boolean).join(" · ") ||
        undefined,
      isArchived: lead.status === "lost",
    };
  }
  if (entityType === "customer") {
    const customer = record as Customer;
    return {
      title: customer.name || undefined,
      subtitle: customer.phone || customer.company_name || undefined,
    };
  }
  if (entityType === "professional") {
    const professional = record as Professional;
    return {
      title:
        professional.name || professional.firm_name || professional.phone || undefined,
      subtitle: professional.firm_name || professional.phone || undefined,
    };
  }
  const task = record as Task;
  return {
    title: task.title || undefined,
    subtitle: task.due_date ? `Due ${task.due_date}` : undefined,
  };
}

export function DesktopProfileWindowBody({
  windowState,
}: {
  windowState: DesktopWindowState;
}) {
  const { closeWindow, updateWindowMeta } = useDesktopWindow();
  const { leads, refetch: refetchLeads } = useLeads();
  const { customers } = useCustomers();
  const { professionals, deleteProfessional } = useProfessionals();
  const { tasks } = useTasks();

  const [fallbackRecord, setFallbackRecord] = useState<WindowRecord | null>(
    null,
  );
  const [fallbackStatus, setFallbackStatus] =
    useState<FallbackStatus>("idle");
  const requestIdRef = useRef(0);
  const [editingProfessional, setEditingProfessional] =
    useState<Professional | null>(null);
  const [editProfessionalOpen, setEditProfessionalOpen] = useState(false);

  const handleDirtyChange = useCallback(
    (dirty: boolean) => {
      updateWindowMeta(windowState.id, { hasUnsavedChanges: dirty });
    },
    [updateWindowMeta, windowState.id],
  );

  const storeRecord = useMemo<WindowRecord | null>(() => {
    switch (windowState.entityType) {
      case "lead":
        return leads.find((lead) => lead.id === windowState.entityId) ?? null;
      case "customer":
        return (
          customers.find((customer) => customer.id === windowState.entityId) ??
          null
        );
      case "professional":
        return (
          professionals.find(
            (professional) => professional.id === windowState.entityId,
          ) ?? null
        );
      case "task":
        return tasks.find((task) => task.id === windowState.entityId) ?? null;
      default:
        return null;
    }
  }, [
    windowState.entityType,
    windowState.entityId,
    leads,
    customers,
    professionals,
    tasks,
  ]);

  useEffect(() => {
    if (storeRecord) {
      setFallbackRecord(null);
      setFallbackStatus("idle");
      return;
    }

    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    let cancelled = false;

    setFallbackRecord(null);
    setFallbackStatus("loading");

    void (async () => {
      try {
        const { data, error } = await fetchEntityRecord(
          windowState.entityType,
          windowState.entityId,
        );
        if (cancelled || requestIdRef.current !== requestId) return;
        if (error || !data) {
          setFallbackStatus("missing");
          return;
        }
        setFallbackRecord(data as WindowRecord);
        setFallbackStatus("idle");
      } catch {
        if (cancelled || requestIdRef.current !== requestId) return;
        setFallbackStatus("missing");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [storeRecord, windowState.entityType, windowState.entityId]);

  const record = storeRecord ?? fallbackRecord;
  const isMissing = !record && fallbackStatus === "missing";
  const isLoading = !record && !isMissing;

  useEffect(() => {
    if (!record) return;
    const meta = buildWindowMeta(windowState.entityType, record);
    const patch: DesktopWindowMetaPatch = {};

    if (meta.title && meta.title !== windowState.title) {
      patch.title = meta.title;
    }
    if (meta.subtitle !== undefined && meta.subtitle !== windowState.subtitle) {
      patch.subtitle = meta.subtitle;
    }
    if (
      meta.isArchived !== undefined &&
      meta.isArchived !== windowState.isArchived
    ) {
      patch.isArchived = meta.isArchived;
    }

    if (Object.keys(patch).length > 0) {
      updateWindowMeta(windowState.id, patch);
    }
  }, [
    record,
    updateWindowMeta,
    windowState.entityType,
    windowState.id,
    windowState.isArchived,
    windowState.subtitle,
    windowState.title,
  ]);

  if (isLoading) {
    return (
      <div
        role="status"
        aria-label="Loading profile"
        className="space-y-3 p-4"
      >
        <div className="h-5 w-1/3 animate-pulse rounded bg-muted" />
        <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
        <div className="h-32 w-full animate-pulse rounded bg-muted" />
      </div>
    );
  }

  if (isMissing || !record) {
    return (
      <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 p-4 text-center">
        <p className="text-sm font-medium text-foreground">
          Record not found or access restricted
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => closeWindow(windowState.id)}
        >
          Close
        </Button>
      </div>
    );
  }

  const handleOpenChange = (next: boolean) => {
    if (!next) closeWindow(windowState.id);
  };

  if (windowState.entityType === "lead") {
    const lead = record as Lead;
    return (
      <LeadDetailView
        renderMode="window"
        open
        lead={lead}
        isArchived={lead.status === "lost" || Boolean(windowState.isArchived)}
        initialMode={windowState.mode}
        initialTab={windowState.initialTab}
        onOpenChange={handleOpenChange}
        onCloseWindow={() => closeWindow(windowState.id)}
        onDirtyChange={handleDirtyChange}
        onLeadUpdated={async () => {
          await refetchLeads();
        }}
      />
    );
  }

  if (windowState.entityType === "customer") {
    const customer = record as Customer;
    return (
      <CustomerDetailView
        renderMode="window"
        open
        customer={customer}
        initialMode={windowState.mode}
        initialTab={windowState.initialTab}
        onOpenChange={handleOpenChange}
        onCloseWindow={() => closeWindow(windowState.id)}
        onDirtyChange={handleDirtyChange}
      />
    );
  }

  if (windowState.entityType === "professional") {
    const professional = record as Professional;
    return (
      <>
        <ProfessionalDetailView
          renderMode="window"
          open
          professional={professional}
          initialMode={windowState.mode}
          initialTab={windowState.initialTab}
          onOpenChange={handleOpenChange}
          onCloseWindow={() => closeWindow(windowState.id)}
          onEdit={(nextProfessional) => {
            setEditingProfessional(nextProfessional);
            setEditProfessionalOpen(true);
          }}
          onDelete={async (id) => {
            await deleteProfessional(id);
            closeWindow(windowState.id);
          }}
        />
        <AddProfessionalDialog
          open={editProfessionalOpen}
          onOpenChange={(next) => {
            setEditProfessionalOpen(next);
            if (!next) setEditingProfessional(null);
          }}
          editingProfessional={editingProfessional}
        />
      </>
    );
  }

  return (
    <TaskDetailView
      renderMode="window"
      open
      taskId={windowState.entityId}
      initialMode={windowState.mode}
      initialTab={windowState.initialTab}
      onOpenChange={handleOpenChange}
      onCloseWindow={() => closeWindow(windowState.id)}
    />
  );
}
