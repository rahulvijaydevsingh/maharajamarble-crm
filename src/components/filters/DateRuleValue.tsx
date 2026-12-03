import React from "react";
import { Input } from "@/components/ui/input";
import { toIstDateOnly } from "@/lib/filterRuleEngine";

interface DateRuleValueProps {
  value: string;
  onChange: (value: string) => void;
  isRange?: boolean;
}

/** Date-only rule input. Range values serialize as YYYY-MM-DD..YYYY-MM-DD. */
export function DateRuleValue({ value, onChange, isRange = false }: DateRuleValueProps) {
  // Guard against undefined/null flowing in from legacy saved configs.
  const safeValue = value ?? "";
  // Convert ISO timestamps to their IST calendar date (e.g. legacy
  // "2026-11-30T18:30:00.000Z" renders as "2026-12-01", never "2026-11-30").
  const datePart = (part: string) => toIstDateOnly(part) ?? "";
  const [from, to] = safeValue.includes("..")
    ? safeValue.split("..", 2).map(datePart)
    : [datePart(safeValue), ""];

  const update = (nextFrom: string, nextTo: string) => {
    onChange(isRange ? (nextFrom || nextTo ? `${nextFrom}..${nextTo}` : "") : nextFrom);
  };

  if (!isRange) {
    return <Input type="date" value={from} onChange={(event) => onChange(event.target.value)} className="flex-1 min-w-[120px]" />;
  }

  return (
    <div className="flex flex-1 min-w-[220px] gap-2">
      <Input aria-label="Start date" type="date" value={from} onChange={(event) => update(event.target.value, to)} />
      <Input aria-label="End date" type="date" value={to} onChange={(event) => update(from, event.target.value)} />
    </div>
  );
}
