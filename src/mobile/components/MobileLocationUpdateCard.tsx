import React, { useRef } from 'react';
import { CheckCircle2, Loader2, MapPin } from 'lucide-react';
import { isSamePlusCode } from '@/mobile/lib/mobileLocationCapture';

export interface MobileLocationUpdateCardProps {
  existingPlusCode: string;
  capturedPlusCode: string;
  accuracyM?: number;
  canReviewUpdate: boolean;
  saving?: boolean;
  error?: string | null;
  onConfirmUpdate: () => Promise<void> | void;
  onDismiss: () => void;
}

/** Protects saved locations and exposes an explicit review action to authorized roles. */
export function MobileLocationUpdateCard({
  existingPlusCode,
  capturedPlusCode,
  accuracyM,
  canReviewUpdate,
  saving = false,
  error,
  onConfirmUpdate,
  onDismiss,
}: MobileLocationUpdateCardProps) {
  const clickGuardRef = useRef(false);

  if (isSamePlusCode(existingPlusCode, capturedPlusCode)) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>Matches saved location · {existingPlusCode}</span>
      </div>
    );
  }

  if (!canReviewUpdate) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        Existing site location kept ({existingPlusCode}) — only Admin/Manager can update.
      </div>
    );
  }

  const confirm = async () => {
    if (clickGuardRef.current || saving) return;
    clickGuardRef.current = true;
    try {
      await onConfirmUpdate();
    } finally {
      clickGuardRef.current = false;
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-3 text-foreground">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <MapPin className="h-4 w-4" />
        Review site location
      </div>
      <div className="space-y-1 text-xs">
        <p><span className="font-semibold">Saved Location:</span> {existingPlusCode}</p>
        <p>
          <span className="font-semibold">Current GPS:</span> {capturedPlusCode}
          {accuracyM && accuracyM > 0 ? ` (±${accuracyM}m)` : ''}
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        Review before updating existing site location.
      </p>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      <div className="grid grid-cols-1 gap-2">
        <button
          type="button"
          onClick={() => void confirm()}
          disabled={saving}
          className="min-h-[44px] rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {saving ? <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> : null}
          Update location to current GPS
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={saving}
          className="min-h-[44px] rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground disabled:opacity-60"
        >
          Keep saved
        </button>
      </div>
    </section>
  );
}
