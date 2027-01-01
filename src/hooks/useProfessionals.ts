import { useState, useEffect, createContext, useContext } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import React from "react";

export interface Professional {
  id: string;
  name: string;
  phone: string;
  alternate_phone: string | null;
  email: string | null;
  firm_name: string | null;
  address: string | null;
  city: string | null;
  professional_type: string;
  service_category: string | null;
  status: string;
  priority: number;
  rating: number | null;
  total_projects: number;
  notes: string | null;
  referred_by: any | null;
  assigned_to: string;
  created_by: string;
  last_follow_up: string | null;
  last_follow_up_type?: string | null;
  next_follow_up: string | null;
  created_at: string;
  updated_at: string;
  site_plus_code?: string | null;
  verified?: boolean;
  verified_at?: string | null;
  verified_by?: string | null;
  updated_by?: string | null;
  /** The lead this professional was created from, when there was one. */
  added_via_lead_id?: string | null;
}

export interface ProfessionalInsert {
  name: string;
  phone: string;
  alternate_phone?: string | null;
  email?: string | null;
  firm_name?: string | null;
  address?: string | null;
  city?: string | null;
  professional_type?: string;
  service_category?: string | null;
  status?: string;
  priority?: number;
  rating?: number | null;
  total_projects?: number;
  notes?: string | null;
  referred_by?: any | null;
  assigned_to: string;
  created_by?: string;
  last_follow_up?: string | null;
  next_follow_up?: string | null;
  site_plus_code?: string | null;
  verified?: boolean;
  verified_at?: string | null;
  verified_by?: string | null;
  updated_by?: string | null;
}

interface ProfessionalsContextType {
  professionals: Professional[];
  loading: boolean;
  addProfessional: (professional: ProfessionalInsert) => Promise<any>;
  updateProfessional: (id: string, updates: Partial<ProfessionalInsert>) => Promise<any>;
  deleteProfessional: (id: string) => Promise<void>;
  refetch: () => Promise<void>;
}

const ProfessionalsContext = createContext<ProfessionalsContextType | undefined>(undefined);

export function mergeProfessionalById(
  professionals: Professional[],
  professional: Professional,
): Professional[] {
  const existingIndex = professionals.findIndex((existing) => existing.id === professional.id);

  if (existingIndex === -1) {
    return [professional, ...professionals];
  }

  const nextProfessionals = [...professionals];
  nextProfessionals[existingIndex] = professional;
  return nextProfessionals;
}

async function getSessionUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

function useProfessionalsStore() {
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();

  const fetchProfessionals = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from("professionals")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      setProfessionals(data || []);
    } catch (error: any) {
      console.error("Error fetching professionals:", error);
      toast({
        title: "Error fetching professionals",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const addProfessional = async (professional: ProfessionalInsert) => {
    try {
      const normalizedPhone = String(professional.phone || "").replace(/\D/g, "").slice(-10);
      if (normalizedPhone.length === 10) {
        const { data: existing } = await supabase
          .from("professionals")
          .select("id, name")
          .or(`phone.eq.${normalizedPhone},alternate_phone.eq.${normalizedPhone}`)
          .limit(1);
        if (existing && existing.length > 0) {
          toast({
            title: "Duplicate professional",
            description: `A professional (${existing[0].name}) already exists with this phone number.`,
            variant: "destructive",
          });
          throw new Error("Duplicate professional phone");
        }
      }

      const { data, error } = await supabase
        .from("professionals")
        .insert([professional])
        .select()
        .single();

      if (error) throw error;

      setProfessionals((prev) => mergeProfessionalById(prev, data));
      toast({ title: "Professional added successfully" });

      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("create_professional", u.email || "", u.id, `Created professional: ${professional.name}`, "professional", data.id, { name: professional.name, type: professional.professional_type });
      }

      return data;
    } catch (error: any) {
      console.error("Error adding professional:", error);
      toast({
        title: "Error adding professional",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const updateProfessional = async (id: string, updates: Partial<ProfessionalInsert>) => {
    try {
      let updatedBy: string | null = null;
      try {
        const u = await getSessionUser();
        if (u) {
          const { data: prof } = await supabase
            .from("profiles")
            .select("full_name")
            .eq("id", u.id)
            .maybeSingle();
          updatedBy = prof?.full_name ?? null;
        }
      } catch (_) {}
      const { data, error } = await supabase
        .from("professionals")
        .update({ ...updates, updated_by: updatedBy })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;

      setProfessionals((prev) =>
        prev.map((p) => (p.id === id ? data : p))
      );
      toast({ title: "Professional updated successfully" });

      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("update_professional", u.email || "", u.id, `Updated professional: ${data.name}`, "professional", id, { updated_fields: Object.keys(updates) });
      }

      return data;
    } catch (error: any) {
      console.error("Error updating professional:", error);
      toast({
        title: "Error updating professional",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const deleteProfessional = async (id: string) => {
    try {
      const professional = professionals.find((p) => p.id === id);

      // Fail closed: an RLS-blocked or already-gone delete silently affects
      // zero rows and still reports success. Selecting the deleted id back
      // proves the row actually left the table before the UI celebrates.
      const { data, error } = await supabase
        .from("professionals")
        .delete()
        .eq("id", id)
        .select("id")
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error("Professional was not deleted because the row was not found or access was denied.");
      }

      setProfessionals((prev) => prev.filter((p) => p.id !== id));
      toast({ title: "Professional deleted successfully" });

      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("delete_professional", u.email || "", u.id, `Deleted professional: ${professional?.name || id}`, "professional", id, { name: professional?.name });
      }
    } catch (error: any) {
      console.error("Error deleting professional:", error);
      toast({
        title: "Error deleting professional",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      // Shared showroom PCs: never keep a signed-out user's professionals in memory.
      setProfessionals([]);
      setLoading(false);
      return;
    }

    fetchProfessionals();

    const channel = supabase
      .channel("professionals-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "professionals" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setProfessionals((prev) => mergeProfessionalById(prev, payload.new as Professional));
          } else if (payload.eventType === "UPDATE") {
            setProfessionals((prev) =>
              prev.map((p) =>
                p.id === (payload.new as Professional).id
                  ? (payload.new as Professional)
                  : p
              )
            );
          } else if (payload.eventType === "DELETE") {
            setProfessionals((prev) =>
              prev.filter((p) => p.id !== (payload.old as Professional).id)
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
    professionals,
    loading,
    addProfessional,
    updateProfessional,
    deleteProfessional,
    refetch: fetchProfessionals,
  };
}

export function ProfessionalsProvider({ children }: { children: React.ReactNode }) {
  const value = useProfessionalsStore();
  return React.createElement(ProfessionalsContext.Provider, { value }, children);
}

export function useProfessionals() {
  const context = useContext(ProfessionalsContext);
  if (!context) {
    throw new Error("useProfessionals must be used within a ProfessionalsProvider");
  }
  return context;
}
