import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchLeadActionAttempts,
  formatAttemptTimestampIst,
  type LeadActionAttemptRecord,
} from "@/lib/leadActionAttempts";

interface LeadAttemptsPanelProps {
  leadId: string;
  canViewAttempts: boolean;
  showToggle?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  refreshKey?: number;
  onCountChange?: (count: number) => void;
}

function outcomeLabel(attempt: LeadActionAttemptRecord): string {
  if (attempt.attempt_type === "duplicate_phone_lookup") return "Lookup Only";
  const labels: Record<string, string> = {
    succeeded: "Succeeded",
    abandoned: "Abandoned",
    gps_failed: "GPS Failed",
    photo_rejected: "Photo Rejected",
    submit_failed: "Submit Failed",
    opened: "Opened",
    matched: "Matched",
    gps_locked: "GPS Locked",
  };
  return labels[attempt.outcome] || attempt.outcome;
}

function outcomeVariant(outcome: string): "default" | "secondary" | "destructive" | "outline" {
  if (outcome === "succeeded") return "default";
  if (outcome === "submit_failed" || outcome === "gps_failed" || outcome === "photo_rejected") return "destructive";
  if (outcome === "abandoned") return "secondary";
  return "outline";
}

export function LeadAttemptsPanel({
  leadId,
  canViewAttempts,
  showToggle = true,
  expanded,
  onExpandedChange,
  refreshKey = 0,
  onCountChange,
}: LeadAttemptsPanelProps) {
  const [attemptState, setAttemptState] = useState<{ leadId: string; rows: LeadActionAttemptRecord[] }>({ leadId, rows: [] });
  const [internalExpanded, setInternalExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const isExpanded = expanded ?? internalExpanded;
  const attempts = attemptState.leadId === leadId ? attemptState.rows : [];

  useEffect(() => {
    setInternalExpanded(false);
  }, [leadId]);

  useEffect(() => {
    let active = true;
    setAttemptState({ leadId, rows: [] });
    setLoading(false);
    onCountChange?.(0);
    if (!canViewAttempts || !leadId) return () => { active = false; };

    setLoading(true);
    void fetchLeadActionAttempts(leadId)
      .then((rows) => {
        if (active) {
          setAttemptState({ leadId, rows });
          onCountChange?.(rows.length);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [canViewAttempts, leadId, refreshKey, onCountChange]);

  if (!canViewAttempts) return null;
  const handleExpandedChange = () => {
    const nextExpanded = !isExpanded;
    if (onExpandedChange) onExpandedChange(nextExpanded);
    else setInternalExpanded(nextExpanded);
  };

  return (
    <div className={showToggle ? "space-y-3" : "w-full"}>
      {showToggle ? (
        <Button type="button" variant="outline" size="sm" aria-expanded={isExpanded} onClick={handleExpandedChange}>
          Attempts ({attempts.length})
        </Button>
      ) : null}
      {isExpanded ? (
        <Card className="w-full">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Lead Action Attempts</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {loading ? <p className="text-sm text-muted-foreground">Loading attempts…</p> : null}
            {!loading && attempts.length === 0 ? <p className="text-sm text-muted-foreground">No recorded attempts for this lead.</p> : null}
            {attempts.map((attempt) => (
              <article key={attempt.id} className="rounded-md border border-border p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">{formatAttemptTimestampIst(attempt.created_at)} IST</p>
                  <Badge variant={outcomeVariant(attempt.outcome)}>{outcomeLabel(attempt)}</Badge>
                </div>
                <div className="flex flex-wrap gap-1">
                  {attempt.blind_drop ? <Badge variant="secondary">Cross-owner</Badge> : null}
                  {attempt.attempt_type === "duplicate_phone_lookup" ? <Badge variant="outline">Phone Duplicate Lookup</Badge> : null}
                  {attempt.match_scope === "lost" ? <Badge variant="outline">Lost Lead</Badge> : null}
                  {attempt.matched_on === "alternate_phone" ? <Badge variant="outline">Alternate Phone</Badge> : null}
                  {attempt.matched_on === "additional_contacts" ? <Badge variant="outline">Additional Contact</Badge> : null}
                </div>
                <p className="text-sm font-medium">{attempt.actor_name}</p>
                <p className="text-xs text-muted-foreground">
                  {attempt.attempt_type.replace(/_/g, " ")} · {attempt.entry_source.replace(/_/g, " ")}
                  {attempt.activity_type ? ` · ${attempt.activity_type.replace(/_/g, " ")}` : ""}
                </p>
                {attempt.gps_plus_code ? <p className="text-xs">GPS Plus Code: <span className="font-medium">{attempt.gps_plus_code}</span>{attempt.gps_accuracy_m !== null ? ` · ±${attempt.gps_accuracy_m} m` : ""}</p> : null}
                {attempt.failure_message ? <p className="text-xs text-destructive">{attempt.failure_code ? `${attempt.failure_code}: ` : ""}{attempt.failure_message}</p> : null}
                {attempt.stage_events.length > 0 ? (
                  <details className="rounded-md bg-muted/50 px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium">Stage trail ({attempt.stage_events.length})</summary>
                    <ol className="mt-2 space-y-2">
                      {attempt.stage_events.map((event, index) => (
                        <li key={`${attempt.id}-${index}`} className="text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{event.outcome}</span>
                          {event.ts ? ` · ${formatAttemptTimestampIst(event.ts)} IST` : ""}
                          {event.code ? ` · ${event.code}` : ""}
                          {event.message ? ` · ${event.message}` : ""}
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
              </article>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
