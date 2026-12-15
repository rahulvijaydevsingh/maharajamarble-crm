import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { resolveCanonicalActivityActorName } from "@/lib/activityAttribution";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { fetchAllPages } from "@/lib/supabasePagination";
import { isDuplicateLeadDbError } from "@/lib/leadDuplicateCheck";

export interface DeletedLead {
  id: string;
  name: string;
  phone: string;
  assigned_to: string;
  deleted_at: string;
  deleted_by: string | null;
  status: string;
  previous_status: string | null;
  priority: number;
  source: string;
  created_at: string;
}

export function useDeletedLeads() {
  const [deletedLeads, setDeletedLeads] = useState<DeletedLead[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, profile, isAdmin } = useAuth();

  const mirrorLeadLifecycleActivity = async (activityType: "lead_deleted" | "lead_restored", title: string, description: string, leadId: string) => {
    try {
      const userName = await resolveCanonicalActivityActorName({ userId: user?.id, userEmail: user?.email, profileFullName: profile?.full_name });
      const { error } = await supabase.from("activity_log" as any).insert({
        lead_id: leadId,
        activity_type: activityType,
        activity_category: "lifecycle",
        title,
        description,
        user_id: user?.id ?? null,
        user_name: userName,
      });
      if (error) throw error;
    } catch (activityError) {
      console.warn("[deleted leads] Activity timeline mirror failed.", activityError);
    }
  };

  const fetchDeletedLeads = async () => {
    try {
      setLoading(true);
      // Paginate beyond the PostgREST page size so the recycle bin never truncates.
      const { data, error } = await fetchAllPages<DeletedLead>(async (from, to) => {
        const result = await supabase
          .from("leads")
          .select("id, name, phone, assigned_to, deleted_at, deleted_by, status, previous_status, priority, source, created_at")
          .eq("status", "deleted")
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to);
        return { data: result.data, error: result.error };
      });

      if (error) throw error;
      setDeletedLeads(data || []);
    } catch (error: any) {
      toast({
        title: "Error fetching deleted leads",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const softDeleteLead = async (leadId: string, leadName: string) => {
    try {
      const session = await supabase.auth.getSession();
      const userId = session.data.session?.user?.id;

      // Get open task count
      const { count } = await supabase
        .from("tasks")
        .select("*", { count: "exact", head: true })
        .eq("lead_id", leadId)
        .in("status", ["Pending", "In Progress", "Overdue"]);

      // Get current lead status to save as previous_status
      const { data: currentLead, error: currentLeadError } = await supabase
        .from("leads")
        .select("status")
        .eq("id", leadId)
        .maybeSingle();
      if (currentLeadError) throw currentLeadError;
      if (!currentLead) throw new Error("This lead is no longer available to move to the Recycle Bin.");

      // Soft delete the lead and verify that RLS allowed an affected row.
      const { data: deletedLead, error } = await supabase
        .from("leads")
        .update({
          status: "deleted",
          deleted_at: new Date().toISOString(),
          deleted_by: userId || null,
          previous_status: currentLead.status || "new",
        })
        .eq("id", leadId)
        .select("id")
        .maybeSingle();

      if (error) throw error;
      if (!deletedLead) throw new Error("This lead was not moved to the Recycle Bin. It may already be deleted or you may not have permission.");

      // Suspend all open tasks linked to this lead
      if (count && count > 0) {
        await supabase
          .from("tasks")
          .update({
            suspended_at: new Date().toISOString(),
            suspension_reason: "Lead deleted — moved to Recycle Bin",
          })
          .eq("lead_id", leadId)
          .in("status", ["Pending", "In Progress", "Overdue"]);
      }

      void mirrorLeadLifecycleActivity(
        "lead_deleted",
        "Lead Deleted",
        `Moved ${leadName} to the Recycle Bin.`,
        leadId,
      );
      try {
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity(
            "delete_lead",
            u.email || "",
            u.id,
            `Moved lead to Recycle Bin: ${leadName} (${count || 0} tasks suspended)`,
            "lead",
            leadId
          );
        }
      } catch (_) {}

      toast({ title: "Lead moved to Recycle Bin" });
      return { taskCount: count || 0 };
    } catch (error: any) {
      toast({
        title: "Error deleting lead",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const restoreLead = async (leadId: string, leadName: string) => {
    try {
      // Get previous status
      const { data: lead, error: leadLookupError } = await supabase
        .from("leads")
        .select("previous_status")
        .eq("id", leadId)
        .maybeSingle();
      if (leadLookupError) throw leadLookupError;
      if (!lead) throw new Error("This lead is no longer in the Recycle Bin.");

      const restoreStatus = lead.previous_status || "new";

      const { data: restoredLead, error } = await supabase
        .from("leads")
        .update({
          status: restoreStatus,
          deleted_at: null,
          deleted_by: null,
          previous_status: null,
        })
        .eq("id", leadId)
        .select("id")
        .maybeSingle();

      if (error) {
        if (isDuplicateLeadDbError(error)) {
          throw new Error("This lead cannot be restored because an active lead already uses the same phone number. Resolve the duplicate first.");
        }
        throw error;
      }
      if (!restoredLead) throw new Error("This lead was not restored. It may already be active or you may not have permission.");

      // Reactivate suspended tasks
      await supabase
        .from("tasks")
        .update({
          suspended_at: null,
          suspension_reason: null,
        })
        .eq("lead_id", leadId)
        .not("suspended_at", "is", null);

      void mirrorLeadLifecycleActivity(
        "lead_restored",
        "Lead Restored",
        `Restored ${leadName} to ${restoreStatus}.`,
        leadId,
      );
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity(
            "restore_lead",
            u.email || "",
            u.id,
            `Restored lead from Recycle Bin: ${leadName} → ${restoreStatus}`,
            "lead",
            leadId
          );
        }
      } catch (_) {}

      toast({ title: "Lead restored successfully" });
      fetchDeletedLeads();
    } catch (error: any) {
      toast({
        title: "Error restoring lead",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  const permanentlyDeleteLead = async (leadId: string, leadName: string) => {
    try {
      const callerIsAdmin = typeof isAdmin === "function" ? isAdmin() : Boolean(isAdmin);
      if (!callerIsAdmin) {
        throw new Error("Only administrators can permanently delete leads.");
      }
      // Delete all tasks linked to this lead. An empty child set is valid.
      const { error: taskDeleteError } = await supabase.from("tasks").delete().eq("lead_id", leadId);
      if (taskDeleteError) throw taskDeleteError;
      // Delete all activity log entries for this lead. An empty child set is valid.
      const { error: activityDeleteError } = await supabase.from("activity_log").delete().eq("lead_id", leadId);
      if (activityDeleteError) throw activityDeleteError;
      // Verify the lead row itself was deleted; RLS can otherwise return zero rows without an error.
      const { data: deletedLead, error } = await supabase
        .from("leads")
        .delete()
        .eq("id", leadId)
        .eq("status", "deleted")
        .select("id")
        .maybeSingle();

      if (error) throw error;
      if (!deletedLead) throw new Error("This lead was not permanently deleted. It may already be gone or you may not have permission.");

      // Log activity
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity(
            "permanent_delete_lead",
            u.email || "",
            u.id,
            `Permanently deleted lead: ${leadName}`,
            "lead",
            leadId
          );
        }
      } catch (_) {}

      toast({ title: "Lead permanently deleted" });
      setDeletedLeads((prev) => prev.filter((l) => l.id !== leadId));
    } catch (error: any) {
      toast({
        title: "Error permanently deleting lead",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  useEffect(() => {
    fetchDeletedLeads();
  }, []);

  return {
    deletedLeads,
    loading,
    softDeleteLead,
    restoreLead,
    permanentlyDeleteLead,
    refetch: fetchDeletedLeads,
  };
}
