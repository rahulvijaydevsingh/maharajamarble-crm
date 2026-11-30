import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Json } from "@/integrations/supabase/types";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { useAuth } from "@/contexts/AuthContext";
import { upsertLeadById } from "@/lib/leadListMerge";

export interface Lead {
  id: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  name: string;
  phone: string;
  alternate_phone: string | null;
  email: string | null;
  designation: string;
  firm_name: string | null;
  additional_contacts: Json;
  site_location: string | null;
  site_photo_url: string | null;
  site_plus_code: string | null;
  created_from_customer_id?: string | null;
  construction_stage: string | null;
  estimated_quantity: number | null;
  material_interests: string[] | null;
  source: string;
  referred_by: Json | null;
  assigned_to: string;
  status: string;
  priority: number;
  notes: string | null;
  address: string | null;
  last_follow_up: string | null;
  next_follow_up: string | null;
  updated_by?: string | null;
}

export interface LeadInsert {
  name: string;
  phone: string;
  alternate_phone?: string | null;
  email?: string | null;
  designation?: string;
  firm_name?: string | null;
  additional_contacts?: any[];
  site_location?: string | null;
  site_photo_url?: string | null;
  site_plus_code?: string | null;
  created_from_customer_id?: string | null;
  construction_stage?: string | null;
  estimated_quantity?: number | null;
  material_interests?: string[];
  source?: string;
  referred_by?: any | null;
  assigned_to: string;
  status?: string;
  priority?: number;
  notes?: string | null;
  address?: string | null;
  created_by?: string;
  updated_by?: string | null;
}

interface LeadsStore {
  leads: Lead[];
  loading: boolean;
  addLead: (lead: LeadInsert) => Promise<Lead>;
  updateLead: (id: string, updates: Partial<LeadInsert>) => Promise<Lead>;
  deleteLead: (id: string) => Promise<void>;
  refetch: () => Promise<void>;
}

const LeadsContext = createContext<LeadsStore | undefined>(undefined);

function useLeadsStore(): LeadsStore {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, profile, loading: authLoading } = useAuth();

  const fetchLeads = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from("leads")
        .select("*")
        .or("is_converted.is.null,is_converted.eq.false")
        .not("status", "in", '("lost","deleted")')
        .order("created_at", { ascending: false });

      if (error) throw error;
      setLeads(data || []);
    } catch (error: any) {
      toast({
        title: "Error fetching leads",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const addLead = async (lead: LeadInsert) => {
    try {
      const leadWithCreatedBy = {
        ...lead,
        // W8 (NEW-15): INVARIANT-04 — created_by stores the staff full_name
        // (or the "Staff" sentinel); never the user's email address.
        created_by: lead.created_by || profile?.full_name?.trim() || "Staff",
      };
      const { data, error } = await supabase
        .from("leads")
        .insert([leadWithCreatedBy])
        .select()
        .single();

      if (error) throw error;
      setLeads((prev) => upsertLeadById(prev, data));
      return data;
    } catch (error: any) {
      toast({
        title: "Error adding lead",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const updateLead = async (id: string, updates: Partial<LeadInsert>) => {
    try {
      const prevLead = leads.find((l) => l.id === id);
      // INVARIANT-04: updated_by must store full_name string, never UUID/email
      let updatedBy: string | null = null;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const uid = sessionData.session?.user?.id;
        if (uid) {
          const { data: prof } = await supabase
            .from('profiles')
            .select('full_name')
            .eq('id', uid)
            .maybeSingle();
          updatedBy = prof?.full_name ?? null;
        }
      } catch (_) {}
      const { data, error } = await supabase
        .from("leads")
        .update({ ...updates, updated_by: updatedBy })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      setLeads((prev) => prev.map((lead) => (lead.id === id ? data : lead)));

      // Log to staff activity
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          const changedFields = Object.keys(updates).filter((k) => {
            if (!prevLead) return false;
            const val1 = (prevLead as unknown as Record<string, unknown>)[k];
            const val2 = (updates as unknown as Record<string, unknown>)[k];
            if (val1 === val2) return false;
            if (val1 == null && val2 == null) return false;
            if (typeof val1 === 'object' && typeof val2 === 'object') {
              return JSON.stringify(val1) !== JSON.stringify(val2);
            }
            return String(val1 ?? '') !== String(val2 ?? '');
          });
          const actionType = updates.status && prevLead?.status !== updates.status 
            ? "update_lead_status" 
            : updates.assigned_to && prevLead?.assigned_to !== updates.assigned_to
            ? "lead_assigned"
            : "update_lead";
          await logToStaffActivity(
            actionType,
            u.email || "",
            u.id,
            actionType === "lead_assigned"
              ? `Assigned lead: ${data.name} to ${updates.assigned_to}`
              : `Updated lead: ${data.name}${changedFields.length ? ` (${changedFields.join(", ")})` : ""}`,
            "lead",
            id,
            { changed_fields: changedFields, old_status: prevLead?.status, new_status: updates.status, assigned_from: prevLead?.assigned_to, assigned_to: updates.assigned_to }
          );
        }
      } catch (_) {}

      return data;
    } catch (error: any) {
      toast({
        title: "Error updating lead",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const deleteLead = async (id: string) => {
    try {
      const leadToDelete = leads.find((l) => l.id === id);
      const { error } = await supabase.from("leads").delete().eq("id", id);
      if (error) throw error;
      setLeads((prev) => prev.filter((lead) => lead.id !== id));

      // Log to staff activity
      try {
        const session = await supabase.auth.getSession();
        const u = session.data.session?.user;
        if (u) {
          await logToStaffActivity("delete_lead", u.email || "", u.id, `Deleted lead: ${leadToDelete?.name || id}`, "lead", id);
        }
      } catch (_) {}
    } catch (error: any) {
      toast({
        title: "Error deleting lead",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  useEffect(() => {
    // Don't query before the initial auth check resolves — an unauthenticated
    // request is correctly rejected by the DB and would surface a scary toast.
    if (authLoading || !user) return;

    fetchLeads();

    // Subscribe to realtime changes
    const channel = supabase
      .channel("leads-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "leads" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setLeads((prev) => upsertLeadById(prev, payload.new as Lead));
          } else if (payload.eventType === "UPDATE") {
            setLeads((prev) => upsertLeadById(prev, payload.new as Lead));
          } else if (payload.eventType === "DELETE") {
            setLeads((prev) =>
              prev.filter((lead) => lead.id !== payload.old.id)
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authLoading, user]);

  return {
    leads,
    loading,
    addLead,
    updateLead,
    deleteLead,
    refetch: fetchLeads,
  };
}

/**
 * Owns the lead cache and realtime listener once for the authenticated app.
 * Supabase reuses channels by name, so independent hook instances must not
 * each subscribe to the same `leads-changes` channel.
 */
export function LeadsProvider({ children }: { children: React.ReactNode }) {
  const value = useLeadsStore();

  return React.createElement(LeadsContext.Provider, { value }, children);
}

/** Consume the app-wide lead store. */
export function useLeads() {
  const context = useContext(LeadsContext);

  if (!context) {
    throw new Error("useLeads must be used within a LeadsProvider");
  }

  return context;
}
