import React, { useState, useEffect, useRef, createContext, useContext } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { logToStaffActivity } from "@/lib/staffActivityLogger";
import { Json, type Database } from "@/integrations/supabase/types";

export interface Customer {
  id: string;
  name: string;
  phone: string;
  alternate_phone: string | null;
  email: string | null;
  company_name: string | null;
  address: string | null;
  city: string | null;
  customer_type: string;
  industry: string | null;
  status: string;
  priority: number;
  total_orders: number;
  total_spent: number;
  notes: string | null;
  source: string | null;
  lead_id: string | null;
  assigned_to: string;
  created_by: string;
  last_purchase: string | null;
  last_follow_up: string | null;
  last_follow_up_type?: string | null;
  next_follow_up: string | null;
  created_at: string;
  updated_at: string;
  created_from_lead_id: string | null;
  is_repeat_customer: boolean | null;
  original_lead_id: string | null;
  site_plus_code?: string | null;
  additional_contacts: Json;
  referred_by: string | null;
  referred_by_professional_id: string | null;
  profession: string | null;
  materials_purchased: string[];
  quantity_purchased: number | null;
  quantity_unit: string;
  bill_number: string | null;
  pending_followups: string[];
  updated_by?: string | null;
}

/**
 * DB-verified customer insert row, derived from the generated Supabase types so every
 * optional column emitted by buildUnifiedCustomerPayload() (updated_by,
 * materials_purchased, referred_by_professional_id, site_plus_code, additional_contacts,
 * company_name, city, alternate_phone, customer_type, status, priority,
 * created_from_lead_id) is included by construction. buildUnifiedCustomerPayload() and
 * addCustomer(payload) therefore compile with zero casts.
 */
export type CustomerInsert = Database['public']['Tables']['customers']['Insert'];

interface CustomersContextType {
  customers: Customer[];
  loading: boolean;
  addCustomer: (customer: CustomerInsert) => Promise<any>;
  updateCustomer: (id: string, updates: Partial<CustomerInsert>) => Promise<any>;
  deleteCustomer: (id: string) => Promise<void>;
  refetch: () => Promise<void>;
}

const CustomersContext = createContext<CustomersContextType | undefined>(undefined);

export function mergeCustomerById(customers: Customer[], customer: Customer): Customer[] {
  const existingIndex = customers.findIndex((existing) => existing.id === customer.id);

  if (existingIndex === -1) {
    return [customer, ...customers];
  }

  const nextCustomers = [...customers];
  nextCustomers[existingIndex] = customer;
  return nextCustomers;
}

async function getSessionUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

function useCustomersStore() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;
  // Which person the list on screen was loaded for.
  const loadedForUserRef = useRef<string | null>(null);

  const fetchCustomers = async () => {
    try {
      // Only the first load for a person shows the loading screen. Later refreshes run quietly in the background,
      // otherwise an open customer window would be closed and reset every time the list refreshes.
      if (loadedForUserRef.current !== userId) {
        setCustomers([]);
        setLoading(true);
      }
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      setCustomers(data || []);
      loadedForUserRef.current = userId;
    } catch (error: any) {
      console.error("Error fetching customers:", error);
      toast({
        title: "Error fetching customers",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const addCustomer = async (customer: CustomerInsert) => {
    try {
      const { data, error } = await supabase
        .from("customers")
        .insert([customer])
        .select()
        .single();

      if (error) throw error;

      setCustomers((prev) => mergeCustomerById(prev, data));
      toast({ title: "Customer added successfully" });

      // Log to staff activity
      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("create_customer", u.email || "", u.id, `Created customer: ${customer.name}`, "customer", data.id, { customer_name: customer.name, phone: customer.phone });
      }

      return data;
    } catch (error: any) {
      console.error("Error adding customer:", error);
      toast({
        title: "Error adding customer",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const updateCustomer = async (id: string, updates: Partial<CustomerInsert>) => {
    try {
      // INVARIANT-04: updated_by must store full_name string, never UUID/email
      let updatedBy: string | null = null;
      try {
        const u = await getSessionUser();
        if (u) {
          const { data: prof } = await supabase
            .from('profiles')
            .select('full_name')
            .eq('id', u.id)
            .maybeSingle();
          updatedBy = prof?.full_name ?? null;
        }
      } catch (_) {}
      const { data, error } = await supabase
        .from("customers")
        .update({ ...updates, updated_by: updatedBy })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;

      setCustomers((prev) =>
        prev.map((c) => (c.id === id ? data : c))
      );
      toast({ title: "Customer updated successfully" });

      // Log to staff activity
      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("update_customer", u.email || "", u.id, `Updated customer: ${data.name}`, "customer", id, { updated_fields: Object.keys(updates) });
      }

      return data;
    } catch (error: any) {
      console.error("Error updating customer:", error);
      toast({
        title: "Error updating customer",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  const deleteCustomer = async (id: string) => {
    try {
      const customer = customers.find((c) => c.id === id);

      // Unlink converted leads before deleting the customer. A deleted
      // customer must never strand a converted 'won' lead invisibly out of
      // Active Leads, so reset the conversion state and return it to work.
      const { error: wonLeadResetError } = await supabase
        .from("leads")
        .update({
          converted_to_customer_id: null,
          is_converted: false,
          converted_at: null,
          status: "in-progress",
        })
        .eq("converted_to_customer_id", id)
        .eq("status", "won")
        .is("deleted_at", null)
        .neq("status", "deleted");
      if (wonLeadResetError) throw wonLeadResetError;

      const { error: linkedLeadResetError } = await supabase
        .from("leads")
        .update({
          converted_to_customer_id: null,
          is_converted: false,
          converted_at: null,
        })
        .eq("converted_to_customer_id", id)
        .neq("status", "won")
        .is("deleted_at", null)
        .neq("status", "deleted");
      if (linkedLeadResetError) throw linkedLeadResetError;

      // Fail closed for any remaining linked rows (for example soft-deleted
      // leads) so customers.delete() cannot hit a 23503 FK violation.
      const { error: remainingLinkedLeadUnlinkError } = await supabase
        .from("leads")
        .update({ converted_to_customer_id: null })
        .eq("converted_to_customer_id", id);
      if (remainingLinkedLeadUnlinkError) throw remainingLinkedLeadUnlinkError;

      const { error } = await supabase
        .from("customers")
        .delete()
        .eq("id", id);

      if (error) throw error;

      setCustomers((prev) => prev.filter((c) => c.id !== id));
      toast({ title: "Customer deleted successfully" });

      // Log to staff activity
      const u = await getSessionUser();
      if (u) {
        logToStaffActivity("delete_customer", u.email || "", u.id, `Deleted customer: ${customer?.name || id}`, "customer", id, { customer_name: customer?.name });
      }
    } catch (error: any) {
      console.error("Error deleting customer:", error);
      toast({
        title: "Error deleting customer",
        description: error.message,
        variant: "destructive",
      });
      throw error;
    }
  };

  useEffect(() => {
    // Wait for the initial auth check before querying (avoids pre-login errors).
    if (authLoading) return;
    if (!userId) {
      // Shared showroom PCs: never keep a signed-out user's customers in memory.
      setCustomers([]);
      loadedForUserRef.current = null;
      setLoading(false);
      return;
    }

    fetchCustomers();

    const channel = supabase
      .channel("customers-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "customers" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            setCustomers((prev) => mergeCustomerById(prev, payload.new as Customer));
          } else if (payload.eventType === "UPDATE") {
            setCustomers((prev) =>
              prev.map((c) =>
                c.id === (payload.new as Customer).id
                  ? (payload.new as Customer)
                  : c
              )
            );
          } else if (payload.eventType === "DELETE") {
            setCustomers((prev) =>
              prev.filter((c) => c.id !== (payload.old as Customer).id)
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authLoading, userId]);

  return {
    customers,
    loading,
    addCustomer,
    updateCustomer,
    deleteCustomer,
    refetch: fetchCustomers,
  };
}

export function CustomersProvider({ children }: { children: React.ReactNode }) {
  const value = useCustomersStore();
  return React.createElement(CustomersContext.Provider, { value }, children);
}

export function useCustomers() {
  const context = useContext(CustomersContext);
  if (!context) {
    throw new Error("useCustomers must be used within a CustomersProvider");
  }
  return context;
}
