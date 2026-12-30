import React from "react";
import { AlertTriangle, Clock, FileText, Link2, User, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  formatCollaboratorExpiryIst,
  parseCrmShareMessageMetadata,
  type CrmShareCardItem,
} from "@/lib/crmShare";

export interface CrmShareMessageCardProps {
  metadata: unknown;
  onOpenItem: (item: CrmShareCardItem) => void;
}

export function CrmShareMessageCard({ metadata, onOpenItem }: CrmShareMessageCardProps) {
  const payload = parseCrmShareMessageMetadata(metadata);
  if (!payload) return null;

  const expiryLabel = payload.expiresAt ? formatCollaboratorExpiryIst(payload.expiresAt) : null;
  const accessLabel = payload.accessGranted
    ? expiryLabel ?? "Permanent access"
    : "Notify & chat only";

  return (
    <div className="space-y-2.5 text-left">
      <div className="flex flex-wrap items-center gap-1.5">
        {payload.isUrgent ? (
          <Badge className="gap-1 bg-destructive text-destructive-foreground hover:bg-destructive/90">
            <AlertTriangle className="h-3 w-3" />
            Special Attention
          </Badge>
        ) : null}
        <Badge variant="secondary" className="gap-1">
          <Users className="h-3 w-3" />
          Shared {payload.items.length > 1 ? `${payload.items.length} items` : payload.entityType}
        </Badge>
        <Badge variant="outline" className="gap-1">
          <Clock className="h-3 w-3" />
          {accessLabel}
        </Badge>
      </div>

      {payload.sharedByName ? (
        <div className="flex items-center gap-1.5 text-xs opacity-80">
          <User className="h-3 w-3" />
          <span>Shared by {payload.sharedByName}</span>
        </div>
      ) : null}

      {payload.note ? (
        <p className="text-sm whitespace-pre-wrap break-words rounded-md bg-background/60 border border-border px-2.5 py-2">
          {payload.note}
        </p>
      ) : null}

      <div className="space-y-1">
        {payload.items.map((item) => {
          const itemExpiry = item.expiresAt ? formatCollaboratorExpiryIst(item.expiresAt) : null;
          const itemAccess = item.accessGranted
            ? itemExpiry ?? "Permanent access"
            : "Notify & chat only";
          return (
            <button
              key={`${item.entityType}:${item.entityId}`}
              type="button"
              onClick={() => onOpenItem(item)}
              className="w-full min-h-[44px] rounded-md border border-border bg-background/80 px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-background transition-colors"
            >
              <span className="flex items-center gap-2 min-w-0">
                {item.entityType === "lead" ? (
                  <FileText className="h-4 w-4 shrink-0" />
                ) : (
                  <Link2 className="h-4 w-4 shrink-0" />
                )}
                <span className="min-w-0">
                  <span className="block text-sm font-medium truncate">{item.label}</span>
                  <span className="block text-[11px] opacity-75">{itemAccess}</span>
                </span>
              </span>
              <span className="text-[11px] font-semibold shrink-0">Open</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
