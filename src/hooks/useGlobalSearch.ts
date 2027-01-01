import { useDeferredValue, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type SearchResultType =
  | "lead"
  | "customer"
  | "professional"
  | "task"
  | "quotation";

export interface SearchResult {
  id: string;
  type: SearchResultType;
  name: string;
  secondary: string;
  url: string;
  isLost?: boolean;
  status?: string | null;
}

export interface UseGlobalSearchOptions {
  enabled?: boolean;
  deferQuery?: boolean;
  includeQuotations?: boolean;
}

export interface GlobalSearchResponse {
  results: SearchResult[];
  hadError: boolean;
}

interface LeadSearchRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: string | null;
}

interface CustomerSearchRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

interface ProfessionalSearchRow {
  id: string;
  name: string;
  firm_name: string | null;
  phone: string | null;
}

interface TaskSearchRow {
  id: string;
  title: string;
  status: string | null;
}

interface QuotationSearchRow {
  id: string;
  quotation_number: string;
  client_name: string | null;
}

interface SearchResponse<T> {
  data: T[] | null;
  error: unknown;
}

type SearchRequest<T> = PromiseLike<SearchResponse<T>>;

export const GLOBAL_SEARCH_DEBOUNCE_MS = 300;

export function shouldRunGlobalSearch(enabled: boolean, query: string): boolean {
  return enabled && query.trim().length >= 2;
}

export function resolveGlobalSearchViewState(
  enabled: boolean,
  query: string,
  isSearching: boolean,
  resultCount: number,
  hasSettledQuery = false,
) {
  const shouldSearch = shouldRunGlobalSearch(enabled, query);
  const effectiveSearching = shouldSearch && (isSearching || !hasSettledQuery);
  const showNoResults = shouldSearch && !effectiveSearching && resultCount === 0;

  return {
    shouldSearch,
    isSearching: effectiveSearching,
    showNoResults,
  };
}

export async function performGlobalSearch(
  query: string,
  enabled = true,
  includeQuotations = true,
): Promise<GlobalSearchResponse> {
  const trimmed = query.trim();

  if (!shouldRunGlobalSearch(enabled, trimmed)) {
    return { results: [], hadError: false };
  }

  const results: SearchResult[] = [];
  const escaped = trimmed.replace(/[\\"]/g, "\\$&");
  const pattern = '"%' + escaped + '%"';
  const filter = (...fields: string[]) =>
    fields.map((field) => field + ".ilike." + pattern).join(",");

  try {
    const leadsRequest: SearchRequest<LeadSearchRow> = supabase
      .from("leads")
      .select("id, name, phone, alternate_phone, email, status, address, site_location, construction_stage, firm_name, notes")
      .neq("status", "deleted")
      .neq("status", "won")
      .is("deleted_at", null)
      // Converted leads live on as customers: they must never surface as
      // searchable leads. NULL is included because legacy rows predate the
      // column. Lost leads stay searchable so the result can route to Archive.
      .or("is_converted.is.null,is_converted.eq.false")
      .or(filter(
        "name",
        "phone",
        "alternate_phone",
        "email",
        "address",
        "site_location",
        "firm_name",
        "construction_stage",
        "notes",
      ))
      .limit(5);

    const customersRequest: SearchRequest<CustomerSearchRow> = supabase
      .from("customers")
      .select("id, name, phone, alternate_phone, email, address, company_name, notes")
      .or(filter(
        "name",
        "phone",
        "alternate_phone",
        "email",
        "address",
        "company_name",
        "notes",
      ))
      .limit(5);

    const professionalsRequest: SearchRequest<ProfessionalSearchRow> = supabase
      .from("professionals")
      .select("id, name, phone, alternate_phone, email, firm_name, address, notes")
      .or(filter(
        "name",
        "phone",
        "alternate_phone",
        "email",
        "firm_name",
        "address",
        "notes",
      ))
      .limit(5);

    const tasksRequest: SearchRequest<TaskSearchRow> = supabase
      .from("tasks")
      .select("id, title, description, status, assigned_to, completion_notes, reschedule_reason")
      .eq("is_deleted", false)
      .is("deleted_at", null)
      .neq("status", "deleted")
      .or(filter("title", "description", "completion_notes", "reschedule_reason"))
      .limit(5);

    const quotationsRequest: SearchRequest<QuotationSearchRow> | null =
      includeQuotations
        ? supabase
            .from("quotations")
            .select("id, quotation_number, client_name, status")
            .or(filter("quotation_number", "client_name"))
            .limit(5)
        : null;

    const [searchResponses, quotationsResponse] = await Promise.all([
      Promise.all([
        leadsRequest,
        customersRequest,
        professionalsRequest,
        tasksRequest,
      ]),
      quotationsRequest ?? Promise.resolve(null),
    ]);

    const [
      leadsResponse,
      customersResponse,
      professionalsResponse,
      tasksResponse,
    ] = searchResponses;

    const hadError = [
      leadsResponse,
      customersResponse,
      professionalsResponse,
      tasksResponse,
      quotationsResponse,
    ].some((response) => Boolean(response?.error));

    leadsResponse.data?.forEach((row) => {
      results.push({
        id: row.id,
        type: "lead",
        name: row.name,
        secondary: row.phone || row.email || "",
        url:
          row.status === "lost"
            ? "/leads?archive=true&leadId=" + row.id
            : "/leads?view=" + row.id,
        isLost: row.status === "lost",
        status: row.status,
      });
    });

    customersResponse.data?.forEach((row) => {
      results.push({
        id: row.id,
        type: "customer",
        name: row.name,
        secondary: row.phone || row.email || "",
        url: "/customers?view=" + row.id,
      });
    });

    professionalsResponse.data?.forEach((row) => {
      results.push({
        id: row.id,
        type: "professional",
        name: row.name,
        secondary: row.firm_name || row.phone || "",
        url: "/professionals?view=" + row.id,
      });
    });

    tasksResponse.data?.forEach((row) => {
      results.push({
        id: row.id,
        type: "task",
        name: row.title,
        secondary: row.status || "",
        url: "/tasks?view=" + row.id,
      });
    });

    quotationsResponse?.data?.forEach((row) => {
      results.push({
        id: row.id,
        type: "quotation",
        name: row.quotation_number,
        secondary: row.client_name || "",
        url: "/quotations?view=" + row.id,
      });
    });

    return { results, hadError };
  } catch (error) {
    console.error("Search error:", error);
    return { results, hadError: true };
  }
}

export function useGlobalSearch(options: UseGlobalSearchOptions = {}) {
  const {
    enabled = true,
    deferQuery = false,
    includeQuotations = true,
  } = options;

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [settledQuery, setSettledQuery] = useState("");
  const [searchError, setSearchError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const deferredQuery = useDeferredValue(searchQuery);
  const activeQuery = deferQuery ? deferredQuery : searchQuery;

  useEffect(() => {
    const pendingState = resolveGlobalSearchViewState(
      enabled,
      activeQuery,
      false,
      0,
    );

    if (!pendingState.shouldSearch) {
      setSearchResults([]);
      setSearchOpen(false);
      setSelectedIndex(-1);
      setIsSearching(false);
      setSettledQuery("");
      setSearchError(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    setSearchError(false);

    const timer = setTimeout(() => {
      void performGlobalSearch(activeQuery, enabled, includeQuotations).then(
        ({ results, hadError }) => {
          if (cancelled) return;

          setSearchResults(results);
          setSearchOpen(results.length > 0);
          setSelectedIndex(-1);
          setSearchError(hadError);
          setSettledQuery(activeQuery.trim());
          setIsSearching(false);
        },
      );
    }, GLOBAL_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      setIsSearching(false);
    };
  }, [activeQuery, enabled, includeQuotations, retryToken]);

  const effectiveSearching =
    shouldRunGlobalSearch(enabled, activeQuery) &&
    (isSearching || settledQuery !== activeQuery.trim());

  const retrySearch = () => {
    setSettledQuery("");
    setRetryToken((current) => current + 1);
  };

  return {
    searchQuery,
    setSearchQuery,
    searchResults,
    isSearching: effectiveSearching,
    searchError,
    retrySearch,
    searchOpen,
    setSearchOpen,
    selectedIndex,
    setSelectedIndex,
  };
}
