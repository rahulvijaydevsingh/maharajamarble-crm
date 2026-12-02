import React from "react";
import { Input } from "@/components/ui/input";

interface DateRuleValueProps {
  value: string;
  onChange: (value: string) => void;
  isRange?: boolean;
}

/** Date-only rule input. Range values serialize as YYYY-MM-DD..YYYY-MM-DD. */
export function DateRuleValue({ value, onChange, isRange = false }: DateRuleValueProps) {
  const datePart = (part: string) => /^\d{4}-\d{2}-\d{2}/.test(part) ? part.slice(0, 10) : "";
  const [from, to] = value.includes("..")
    ? value.split("..", 2).map(datePart)
    : [datePart(value), ""];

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
