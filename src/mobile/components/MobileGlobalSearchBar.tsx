import React, { useEffect, useMemo, useRef } from "react";
import { Briefcase, CheckSquare, FileText, Loader2, Phone, Search, Users, X } from "lucide-react";

import { useGlobalSearch, type SearchResult, type SearchResultType } from "@/hooks/useGlobalSearch";

const RESULT_GROUPS: Array<{ type: SearchResultType; label: string; icon: React.ReactNode }> = [
  { type: "lead", label: "Leads", icon: <Phone className="w-4 h-4 text-blue-500" /> },
  { type: "customer", label: "Customers", icon: <Users className="w-4 h-4 text-green-600" /> },
  { type: "professional", label: "Professionals", icon: <Briefcase className="w-4 h-4 text-purple-500" /> },
  { type: "task", label: "Tasks", icon: <CheckSquare className="w-4 h-4 text-orange-500" /> },
  { type: "quotation", label: "Quotations", icon: <FileText className="w-4 h-4 text-indigo-500" /> }
];

export const MobileGlobalSearchBar: React.FC<{
  onSelect: (result: SearchResult) => void;
  onClose: () => void;
}> = ({ onSelect, onClose }) => {
  const {
    searchQuery, setSearchQuery, searchResults, isSearching,
    selectedIndex, setSelectedIndex
  } = useGlobalSearch({ enabled: true, deferQuery: true });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const groupedResults = useMemo(
    () => RESULT_GROUPS.map((group) => ({
      ...group,
      results: searchResults.filter((result) => result.type === group.type)
    })).filter((group) => group.results.length > 0),
    [searchResults]
  );

  const selectResult = (result: SearchResult) => {
    setSearchQuery("");
    setSelectedIndex(-1);
    onSelect(result);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && searchResults.length > 0) {
      event.preventDefault();
      setSelectedIndex((index) => (index + 1) % searchResults.length);
    } else if (event.key === "ArrowUp" && searchResults.length > 0) {
      event.preventDefault();
      setSelectedIndex((index) => (index - 1 + searchResults.length) % searchResults.length);
    } else if (event.key === "Enter" && selectedIndex >= 0) {
      event.preventDefault();
      const result = searchResults[selectedIndex];
      if (result) selectResult(result);
    } else if (event.key === "Escape") {
      setSearchQuery("");
      setSelectedIndex(-1);
      onClose();
    }
  };

  return (
    <section aria-label="Global search" className="relative z-20 border-b border-[#E2E8F0] bg-white px-3 py-2.5 space-y-2">
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-3.5 w-4 h-4 text-[#64748B]" />
        <input
          ref={inputRef}
          type="search"
          aria-label="Search leads, customers, professionals, tasks and quotations"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search leads, customers, tasks..."
          className="w-full min-h-[48px] rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FA] pl-10 pr-12 text-base text-[#1A1A2E] outline-none focus:border-[#1A1A2E]"
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              setSelectedIndex(-1);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#475569]"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {isSearching ? (
        <div role="status" className="min-h-[56px] flex items-center justify-center gap-2 text-sm text-[#475569]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Searching CRM…</span>
        </div>
      ) : searchResults.length > 0 ? (
        <div className="max-h-[45dvh] overflow-y-auto -mx-1">
          {groupedResults.map((group) => (
            <section key={group.type} aria-label={group.label} className="py-1">
              <h2 className="px-3 py-1 font-utility text-[10px] font-bold uppercase tracking-[0.12em] text-[#64748B]">
                {group.label}
              </h2>
              {group.results.map((result) => {
                const index = searchResults.findIndex((item) => item.type === result.type && item.id === result.id);
                return (
                  <button
                    key={group.type + ":" + result.id}
                    type="button"
                    onClick={() => selectResult(result)}
                    aria-label={"Open " + group.label.slice(0, -1) + ": " + result.name}
                    className={"w-full min-h-[44px] px-3 flex items-center gap-3 text-left active:bg-[#F8F9FA] " + (
                      index === selectedIndex ? "bg-[#F1F5F9]" : "bg-white"
                    )}
                  >
                    <span className="shrink-0">{group.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-[#1A1A2E] truncate">{result.name}</span>
                      <span className="block text-xs text-[#64748B] truncate">{result.secondary}</span>
                    </span>
                    <span className="shrink-0 text-[10px] font-semibold capitalize text-[#64748B]">{result.type}</span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      ) : searchQuery.length >= 2 ? (
        <p className="min-h-[48px] flex items-center justify-center text-sm text-[#64748B]">No results found</p>
      ) : (
        <p className="min-h-[44px] flex items-center justify-center text-xs text-[#64748B]">
          Enter at least 2 characters to search the CRM
        </p>
      )}
    </section>
  );
};
