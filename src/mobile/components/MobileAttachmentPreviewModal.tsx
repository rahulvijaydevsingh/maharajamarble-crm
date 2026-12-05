import React, { useEffect, useRef } from 'react';
import { Download, ExternalLink, FileText, Loader2, X } from 'lucide-react';
import {
  resolveAttachmentPreviewKind,
  type AttachmentPreviewKind,
} from '@/mobile/lib/mobileAttachmentActions';

export interface MobileAttachmentPreviewModalProps {
  open: boolean;
  fileName: string;
  mimeType: string | null;
  blobUrl: string | null;
  loading: boolean;
  error: string | null;
  /**
   * The preview kind verified by the caller. When omitted the kind is derived
   * from the MIME type and filename; a caller that already verified the bytes
   * MUST pass the verified kind so a downgraded file never renders inline.
   */
  previewKind?: AttachmentPreviewKind;
  onDownload: () => void;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function MobileAttachmentPreviewModal({
  open,
  fileName,
  mimeType,
  blobUrl,
  loading,
  error,
  previewKind,
  onDownload,
  onClose,
}: MobileAttachmentPreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const activePreviewKind = previewKind ?? resolveAttachmentPreviewKind(mimeType, fileName);
  /** Only a verified application/pdf blob may be opened in a new tab. */
  const isVerifiedPdf = activePreviewKind === 'pdf' && mimeType === 'application/pdf';

  // The sheet covers the whole viewport, so the page behind it must not scroll.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Initial focus, Escape handling, a Tab focus trap and focus restoration to
  // the control that opened the preview.
  useEffect(() => {
    if (!open) return;
    openerRef.current = (document.activeElement as HTMLElement | null) ?? null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !container.contains(active))) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && (active === last || !container.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const opener = openerRef.current;
      if (opener && typeof opener.focus === 'function') {
        opener.focus();
      }
      openerRef.current = null;
    };
  }, [open, onClose]);

  if (!open) return null;

  const canDownload = !loading && Boolean(blobUrl);

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-50 flex h-[100dvh] flex-col bg-[#0F172A] text-white"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-attachment-preview-title"
    >
      <header className="flex min-h-[60px] shrink-0 items-center gap-2 bg-[#1A1A2E] px-3 py-2">
        <div className="min-w-0 flex-1">
          <p id="mobile-attachment-preview-title" className="truncate text-sm font-semibold">{fileName}</p>
          <p className="text-[11px] text-white/65">Secure attachment preview</p>
        </div>
        <button
          type="button"
          onClick={onDownload}
          disabled={!canDownload}
          aria-label="Download attachment"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-[10px] bg-[#C9A84C] px-2 text-xs font-bold text-[#1A1A2E] disabled:opacity-40"
        >
          <Download className="h-4 w-4" />
          <span>Download</span>
        </button>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] bg-white/10 text-white"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      {loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#C9A84C]" />
          <p className="text-sm font-semibold">Loading file securely...</p>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <FileText className="h-10 w-10 text-white/60" />
          <p className="max-w-sm text-sm text-white">{error}</p>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[48px] rounded-[12px] bg-[#C9A84C] px-6 text-sm font-bold text-[#1A1A2E]"
          >
            Close
          </button>
        </div>
      ) : !blobUrl ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-white/75">
          This file is not available to preview.
        </div>
      ) : activePreviewKind === 'image' ? (
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#0F172A] p-3">
          <img src={blobUrl} alt={fileName} className="max-h-full max-w-full rounded-lg object-contain" />
        </main>
      ) : activePreviewKind === 'pdf' && isVerifiedPdf ? (
        <>
          <main className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
            <iframe
              src={blobUrl}
              title={fileName}
              className="min-h-[280px] w-full flex-1 rounded-lg bg-white"
            />
          </main>
          <footer className="flex shrink-0 gap-2 border-t border-white/10 bg-[#1A1A2E] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            {isVerifiedPdf ? (
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-[12px] border border-white/25 bg-white/10 px-3 text-sm font-semibold text-white"
              >
                <ExternalLink className="h-4 w-4" />
                <span>Open PDF</span>
              </a>
            ) : null}
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-[12px] bg-[#C9A84C] px-3 text-sm font-bold text-[#1A1A2E]"
            >
              <Download className="h-4 w-4" />
              <span>Download PDF</span>
            </button>
          </footer>
        </>
      ) : (
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-[20px] bg-white/10">
            <FileText className="h-10 w-10 text-[#C9A84C]" />
          </div>
          <div className="max-w-sm space-y-1">
            <h2 className="break-all text-base font-bold">{fileName}</h2>
            <p className="text-xs text-white/65">This file type cannot be previewed in the app.</p>
          </div>
          <button
            type="button"
            onClick={onDownload}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-[12px] bg-[#C9A84C] px-6 text-sm font-bold text-[#1A1A2E]"
          >
            <Download className="h-4 w-4" />
            <span>Download File</span>
          </button>
        </main>
      )}
    </div>
  );
}
