import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Json } from "@/integrations/supabase/types";
import type { LeadFollowUpType } from "@/lib/leadFollowUpDisplay";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { useAuth } from "@/contexts/AuthContext";
import { upsertLeadById } from "@/lib/leadListMerge";
import {
  checkActiveLeadPhoneDuplicate,
  formatDuplicateLeadBlockMessage,
  isDuplicateLeadDbError,
} from "@/lib/leadDuplicateCheck";
import { assertValidLeadAssigneeUpdate } from "@/lib/leadAssigneeGuard";
import { isActiveLeadRow } from "@/lib/leadStatusOptions";

function duplicateLeadErrorMessage(error: any): string {
  const message = typeof error?.message === "string" ? error.message : "";
  const isDetailed = ["Assigned to:", "professional designations", "Duplicate active leads"]
    .some((marker) => message.includes(marker));
  return isDetailed
    ? message
    : "An active lead already uses this phone number. Verify the phone and designation, then retry.";
}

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
  location_source?: string | null;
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
  last_follow_up_type?: LeadFollowUpType | null;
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
  location_source?: string | null;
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

/**
 * Options of a lead mutation.
 *
 * `suppressToast` is used by the offline outbox: the replay reports the
 * failure once, through the outbox drawer, instead of showing a toast for
 * every retry.
 */
export interface LeadMutationOptions {
  suppressToast?: boolean;
}

interface LeadsStore {
  leads: Lead[];
  loading: boolean;
  addLead: (lead: LeadInsert, options?: LeadMutationOptions) => Promise<Lead>;
  updateLead: (id: string, updates: Partial<LeadInsert>, options?: LeadMutationOptions) => Promise<Lead>;
  deleteLead: (id: string) => Promise<void>;
  refetch: () => Promise<void>;
  refreshLeadsByIds: (leadIds: string[]) => Promise<void>;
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
        .not("status", "in", '("lost","deleted","won")')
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

  const refreshLeadsByIds = async (leadIds: string[]): Promise<void> => {
    const uniqueIds = Array.from(
      new Set(
        leadIds
          .filter((id) => typeof id === "string")
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    );
    if (uniqueIds.length === 0) return;

    try {
      const refreshedLeads: Lead[] = [];

      for (let i = 0; i < uniqueIds.length; i += 100) {
        const batchIds = uniqueIds.slice(i, i + 100);
        const { data, error } = await supabase
          .from("leads")
          .select("*")
          .in("id", batchIds)
          .is("deleted_at", null)
          .not("status", "in", '("lost","deleted","won")')
          .or("is_converted.is.null,is_converted.eq.false");

        if (error) throw error;
        if (data?.length) refreshedLeads.push(...data);
      }

      if (refreshedLeads.length) {
        setLeads((prev) =>
          refreshedLeads.reduce((current, lead) => upsertLeadById(current, lead), prev),
        );
      }
    } catch (error) {
      console.error("[refreshLeadsByIds] Failed to refresh leads:", error);
    }
  };

  const addLead = async (lead: LeadInsert, options?: LeadMutationOptions) => {
    try {
      const creatorName = profile?.full_name?.trim();
      if (!creatorName) {
        throw new Error("Your staff profile needs a valid full name before a lead can be created.");
      }
      const duplicateCheck = await checkActiveLeadPhoneDuplicate(lead.phone, lead.designation || "owner");
      if (duplicateCheck.ok === false) throw new Error(duplicateCheck.error);
      if (duplicateCheck.result.blocked) {
        throw Object.assign(new Error(formatDuplicateLeadBlockMessage(duplicateCheck.result)), {
          code: "23505",
        });
      }
      const leadWithCreatedBy = {
        ...lead,
        // INVARIANT-04: canonical profile full_name, never caller-supplied identity data.
        created_by: creatorName,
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
      if (options?.suppressToast !== true) {
        toast({
          title: isDuplicateLeadDbError(error) ? "Duplicate lead blocked" : "Error adding lead",
          description: isDuplicateLeadDbError(error)
            ? duplicateLeadErrorMessage(error)
            : error.message,
          variant: "destructive",
        });
      }
      throw error;
    }
  };

  const updateLead = async (id: string, updates: Partial<LeadInsert>, options?: LeadMutationOptions) => {
    try {
      const prevLead = leads.find((l) => l.id === id);
      const phoneChanged = updates.phone !== undefined && updates.phone !== (prevLead?.phone ?? "");
      const designationChanged = updates.designation !== undefined && updates.designation !== (prevLead?.designation ?? "owner");
      if (phoneChanged || designationChanged) {
        const duplicateCheck = await checkActiveLeadPhoneDuplicate(
          updates.phone ?? prevLead?.phone ?? "",
          updates.designation ?? prevLead?.designation ?? "owner",
          id,
        );
        if (duplicateCheck.ok === false) throw new Error(duplicateCheck.error);
        if (duplicateCheck.result.blocked) {
          throw Object.assign(new Error(formatDuplicateLeadBlockMessage(duplicateCheck.result)), {
            code: "23505",
          });
        }
      }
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
      if (!updatedBy) {
        throw new Error("Your staff profile needs a valid full name before a lead can be updated.");
      }
      const sanitizedUpdates = assertValidLeadAssigneeUpdate(updates);
      const { data, error } = await supabase
        .from("leads")
        .update({ ...sanitizedUpdates, updated_by: updatedBy })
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
      if (options?.suppressToast !== true) {
        toast({
          title: isDuplicateLeadDbError(error) ? "Duplicate lead blocked" : "Error updating lead",
          description: isDuplicateLeadDbError(error)
            ? duplicateLeadErrorMessage(error)
            : error.message,
          variant: "destructive",
        });
      }
      throw error;
    }
  };

  const deleteLead = async (id: string) => {
    try {
      const leadToDelete = leads.find((l) => l.id === id);
      const { data, error } = await supabase.from("leads").delete().eq("id", id).select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Lead could not be deleted; access may be restricted.");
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
    if (authLoading) return;
    if (!user) {
      // Shared showroom PCs: never keep a signed-out user's leads in memory.
      setLeads([]);
      setLoading(false);
      return;
    }

    fetchLeads();

    // Subscribe to realtime changes
    const channel = supabase
      .channel("leads-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "leads" },
        (payload) => {
          if (payload.eventType === "INSERT" || payload.eventType === "UPDATE") {
            const row = payload.new as Lead;
            setLeads((prev) => {
              if (!isActiveLeadRow(row)) {
                return prev.filter((lead) => lead.id !== row.id);
              }
              return upsertLeadById(prev, row);
            });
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
    refreshLeadsByIds,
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
