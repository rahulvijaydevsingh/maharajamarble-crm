import React, { useEffect, useMemo, useRef } from "react";
import {
  Briefcase,
  CheckSquare,
  Loader2,
  Phone,
  Search,
  Users,
  X,
} from "lucide-react";

import {
  useGlobalSearch,
  type SearchResult,
  type SearchResultType,
} from "@/hooks/useGlobalSearch";

const GROUPS: Array<{
  type: SearchResultType;
  label: string;
  singularLabel: string;
  icon: React.ReactNode;
}> = [
  {
    type: "lead",
    label: "Leads",
    singularLabel: "Lead",
    icon: <Phone className="w-4 h-4 text-blue-500" />,
  },
  {
    type: "customer",
    label: "Customers",
    singularLabel: "Customer",
    icon: <Users className="w-4 h-4 text-green-600" />,
  },
  {
    type: "professional",
    label: "Professionals",
    singularLabel: "Professional",
    icon: <Briefcase className="w-4 h-4 text-purple-500" />,
  },
  {
    type: "task",
    label: "Tasks",
    singularLabel: "Task",
    icon: <CheckSquare className="w-4 h-4 text-orange-500" />,
  },
];

export const MobileGlobalSearchBar: React.FC<{
  onSelect: (result: SearchResult) => void;
  onClose: () => void;
}> = ({ onSelect, onClose }) => {
  const {
    searchQuery,
    setSearchQuery,
    searchResults,
    isSearching,
    searchError,
    retrySearch,
    selectedIndex,
    setSelectedIndex,
  } = useGlobalSearch({ enabled: true, includeQuotations: false });

  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const indexes = useMemo(() => {
    const resultIndexes = new Map<string, number>();

    searchResults.forEach((result, index) => {
      resultIndexes.set(result.type + ":" + result.id, index);
    });

    return resultIndexes;
  }, [searchResults]);

  const groups = useMemo(
    () =>
      GROUPS.map((group) => ({
        ...group,
        results: searchResults.filter(
          (result) => result.type === group.type,
        ),
      })).filter((group) => group.results.length),
    [searchResults],
  );

  const choose = (result: SearchResult) => {
    setSearchQuery("");
    setSelectedIndex(-1);
    onSelect(result);
  };

  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && searchResults.length) {
      event.preventDefault();
      setSelectedIndex((index) => (index + 1) % searchResults.length);
    } else if (event.key === "ArrowUp" && searchResults.length) {
      event.preventDefault();
      setSelectedIndex(
        (index) =>
          (index - 1 + searchResults.length) % searchResults.length,
      );
    } else if (event.key === "Enter") {
      if (selectedIndex >= 0 && searchResults[selectedIndex]) {
        event.preventDefault();
        choose(searchResults[selectedIndex]);
      } else if (searchResults.length) {
        event.preventDefault();
        choose(searchResults[0]);
      } else {
        input.current?.blur();
      }
    } else if (event.key === "Escape") {
      setSearchQuery("");
      setSelectedIndex(-1);
      onClose();
    }
  };

  return (
    <section
      id="mobile-global-search-panel"
      aria-label="Global search"
      className="relative z-20 border-b border-[#E2E8F0] bg-white px-3 py-2.5 space-y-2"
    >
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-3.5 w-4 h-4 text-[#64748B]" />
        <input
          ref={input}
          type="search"
          aria-label="Search leads, customers, professionals and tasks"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={keyDown}
          placeholder="Search leads, customers, tasks..."
          className="w-full min-h-[48px] rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FA] pl-10 pr-12 text-base text-[#1A1A2E] outline-none focus:border-[#1A1A2E]"
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              setSelectedIndex(-1);
              input.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[10px] text-[#475569]"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {isSearching ? (
        <div
          role="status"
          className="min-h-[56px] flex items-center justify-center gap-2 text-sm text-[#475569]"
        >
          <Loader2 className="w-4 h-4 animate-spin" />
          Searching CRM…
        </div>
      ) : searchError ? (
        <div className="min-h-[56px] flex flex-col items-center justify-center gap-2 text-sm text-[#475569]">
          <span>Couldn't search — check your signal</span>
          <button
            type="button"
            onClick={retrySearch}
            className="min-h-[44px] px-5 rounded-[10px] border border-[#E2E8F0] font-semibold text-[#1A1A2E]"
          >
            Retry
          </button>
        </div>
      ) : searchResults.length ? (
        <div className="max-h-[45dvh] overflow-y-auto -mx-1">
          {groups.map((group) => (
            <section
              key={group.type}
              aria-label={group.label}
              className="py-1"
            >
              <h2 className="px-3 py-1 font-utility text-[10px] font-bold uppercase tracking-[0.12em] text-[#64748B]">
                {group.label}
              </h2>
              {group.results.map((result) => {
                const index =
                  indexes.get(result.type + ":" + result.id) ?? -1;

                return (
                  <button
                    key={group.type + ":" + result.id}
                    type="button"
                    onClick={() => choose(result)}
                    aria-label={
                      "Open " + group.singularLabel + ": " + result.name
                    }
                    className={
                      "w-full min-h-[44px] px-3 flex items-center gap-3 text-left active:bg-[#F8F9FA] " +
                      (index === selectedIndex ? "bg-[#F1F5F9]" : "bg-white")
                    }
                  >
                    <span className="shrink-0">{group.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-[#1A1A2E] truncate">
                        {result.name}
                      </span>
                      <span className="block text-xs text-[#64748B] truncate">
                        {result.secondary}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10px] font-semibold capitalize text-[#64748B]">
                      {result.type}
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      ) : searchQuery.trim().length >= 2 ? (
        <p className="min-h-[48px] flex items-center justify-center text-sm text-[#64748B]">
          No results found
        </p>
      ) : (
        <p className="min-h-[44px] flex items-center justify-center text-xs text-[#64748B]">
          Enter at least 2 characters to search the CRM
        </p>
      )}
    </section>
  );
};
