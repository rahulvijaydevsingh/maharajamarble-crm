import React, { useEffect } from 'react';
import { Download, ExternalLink, FileText, Loader2, X } from 'lucide-react';
import { resolveAttachmentPreviewKind } from '@/mobile/lib/mobileAttachmentActions';

export interface MobileAttachmentPreviewModalProps {
  open: boolean;
  fileName: string;
  mimeType: string | null;
  blobUrl: string | null;
  loading: boolean;
  error: string | null;
  onDownload: () => void;
  onClose: () => void;
}

export function MobileAttachmentPreviewModal({
  open,
  fileName,
  mimeType,
  blobUrl,
  loading,
  error,
  onDownload,
  onClose,
}: MobileAttachmentPreviewModalProps) {
  const previewKind = resolveAttachmentPreviewKind(mimeType, fileName);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const canDownload = !loading && Boolean(blobUrl);

  return (
    <div
      className="fixed inset-0 z-50 flex h-[100dvh] flex-col bg-[#0F172A] text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Attachment preview"
    >
      <header className="flex min-h-[60px] shrink-0 items-center gap-2 bg-[#1A1A2E] px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{fileName}</p>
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
      ) : previewKind === 'image' ? (
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#0F172A] p-3">
          <img src={blobUrl} alt={fileName} className="max-h-full max-w-full rounded-lg object-contain" />
        </main>
      ) : previewKind === 'pdf' ? (
        <>
          <main className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
            <iframe
              src={blobUrl}
              title={fileName}
              className="min-h-[280px] w-full flex-1 rounded-lg bg-white"
            />
          </main>
          <footer className="flex shrink-0 gap-2 border-t border-white/10 bg-[#1A1A2E] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <a
              href={blobUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-[12px] border border-white/25 bg-white/10 px-3 text-sm font-semibold text-white"
            >
              <ExternalLink className="h-4 w-4" />
              <span>Open PDF</span>
            </a>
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
