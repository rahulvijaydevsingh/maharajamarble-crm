import { useDeferredValue, useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";

export type SearchResultType = "lead" | "customer" | "professional" | "task" | "quotation";

export interface SearchResult {
  id: string;
  type: SearchResultType;
  name: string;
  secondary: string;
  url: string;
}

export interface UseGlobalSearchOptions {
  enabled?: boolean;
  deferQuery?: boolean;
}

export const GLOBAL_SEARCH_DEBOUNCE_MS = 300;

export function shouldRunGlobalSearch(enabled: boolean, query: string): boolean {
  return enabled && query.length >= 2;
}

/**
 * Single source of truth for Desktop and Mobile Global Search.
 * Matching fields, PostgREST ilike filters, result limit, category order, and
 * destinations preserve the original Desktop Header implementation.
 * The authenticated Supabase client retains the same RLS visibility.
 */
export async function performGlobalSearch(query: string, enabled = true): Promise<SearchResult[]> {
  if (!shouldRunGlobalSearch(enabled, query)) return [];

  const results: SearchResult[] = [];
  const pattern = "%" + query + "%";

  try {
    const [leadsRes, customersRes, professionalsRes, tasksRes, quotationsRes] = await Promise.all([
      supabase.from("leads").select("id, name, phone, alternate_phone, email, status, address, site_location, construction_stage, firm_name, notes").or(
        "name.ilike." + pattern + ",phone.ilike." + pattern + ",alternate_phone.ilike." + pattern + ",email.ilike." + pattern + ",address.ilike." + pattern + ",site_location.ilike." + pattern + ",firm_name.ilike." + pattern + ",construction_stage.ilike." + pattern + ",notes.ilike." + pattern
      ).limit(5),
      supabase.from("customers").select("id, name, phone, alternate_phone, email, address, company_name, notes").or(
        "name.ilike." + pattern + ",phone.ilike." + pattern + ",alternate_phone.ilike." + pattern + ",email.ilike." + pattern + ",address.ilike." + pattern + ",company_name.ilike." + pattern + ",notes.ilike." + pattern
      ).limit(5),
      supabase.from("professionals").select("id, name, phone, alternate_phone, email, firm_name, address, notes").or(
        "name.ilike." + pattern + ",phone.ilike." + pattern + ",alternate_phone.ilike." + pattern + ",email.ilike." + pattern + ",firm_name.ilike." + pattern + ",address.ilike." + pattern + ",notes.ilike." + pattern
      ).limit(5),
      supabase.from("tasks").select("id, title, description, status, assigned_to, completion_notes, reschedule_reason").or(
        "title.ilike." + pattern + ",description.ilike." + pattern + ",completion_notes.ilike." + pattern + ",reschedule_reason.ilike." + pattern
      ).limit(5),
      supabase.from("quotations").select("id, quotation_number, client_name, status").or(
        "quotation_number.ilike." + pattern + ",client_name.ilike." + pattern
      ).limit(5)
    ]);

    leadsRes.data?.forEach((lead) => {
      const url = lead.status === "lost"
        ? "/leads?archive=true&leadId=" + lead.id
        : "/leads?view=" + lead.id;
      results.push({ id: lead.id, type: "lead", name: lead.name, secondary: lead.phone || lead.email || "", url });
    });
    customersRes.data?.forEach((customer) => results.push({
      id: customer.id, type: "customer", name: customer.name,
      secondary: customer.phone || customer.email || "", url: "/customers?view=" + customer.id
    }));
    professionalsRes.data?.forEach((professional) => results.push({
      id: professional.id, type: "professional", name: professional.name,
      secondary: professional.firm_name || professional.phone || "", url: "/professionals?view=" + professional.id
    }));
    tasksRes.data?.forEach((task) => results.push({
      id: task.id, type: "task", name: task.title, secondary: task.status || "",
      url: "/tasks?view=" + task.id
    }));
    quotationsRes.data?.forEach((quotation) => results.push({
      id: quotation.id, type: "quotation", name: quotation.quotation_number,
      secondary: quotation.client_name || "", url: "/quotations?view=" + quotation.id
    }));
  } catch (error) {
    console.error("Search error:", error);
  }

  return results;
}

/** Shared state and debounce; disabled consumers schedule no timers or queries. */
export function useGlobalSearch(options: UseGlobalSearchOptions = {}) {
  const { enabled = true, deferQuery = false } = options;
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const deferredQuery = useDeferredValue(searchQuery);
  const activeQuery = deferQuery ? deferredQuery : searchQuery;

  useEffect(() => {
    if (!enabled || !shouldRunGlobalSearch(true, activeQuery)) {
      setSearchResults([]);
      setSearchOpen(false);
      setSelectedIndex(-1);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setIsSearching(true);
      void performGlobalSearch(activeQuery, enabled).then((results) => {
        if (cancelled) return;
        setSearchResults(results);
        setSearchOpen(results.length > 0);
        setSelectedIndex(-1);
        setIsSearching(false);
      });
    }, GLOBAL_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeQuery, enabled]);

  return {
    searchQuery, setSearchQuery, searchResults, isSearching,
    searchOpen, setSearchOpen, selectedIndex, setSelectedIndex
  };
}
