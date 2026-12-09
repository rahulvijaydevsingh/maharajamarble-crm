import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Upload, X, FileText, Image as ImageIcon, Paperclip } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import {
  isRejectedAttachment,
  normalizeCanonicalMimeType,
  prepareAttachmentFile,
} from '@/lib/attachmentPreparation';

export interface UploadedFile { id: string; name: string; size: number; type: string; file?: File; file_path?: string; }
interface Props { attachments: UploadedFile[]; onChange: (attachments: UploadedFile[]) => void; maxSize?: number; }

/** The canonical MIME types a quotation attachment may use. */
const QUOTATION_ATTACHMENT_ALLOWED_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

/** The extensions a quotation attachment may use. */
const QUOTATION_ATTACHMENT_ALLOWED_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp'] as const;

export function QuotationAttachments({ attachments, onChange, maxSize = 10 }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [isPreparing, setIsPreparing] = useState(false);
  const { toast } = useToast();
  const processFiles = async (files: FileList | null) => {
    if (!files) return;
    setIsPreparing(true);
    try {
      const skipped: string[] = [];
      const next: UploadedFile[] = [];

      for (const file of Array.from(files)) {
      // The 10 MiB cap and the PDF/JPG/PNG/WebP allowlist are preserved, and a
      // raster image is compressed through the shared preparation path so the
      // quotation never carries a multi-megabyte photo.
      const prepared = await prepareAttachmentFile(file, {
        allowedMimes: QUOTATION_ATTACHMENT_ALLOWED_MIMES,
        allowedExtensions: QUOTATION_ATTACHMENT_ALLOWED_EXTENSIONS,
        maxBytes: maxSize * 1024 * 1024,
        compressionPreset: 'standard',
        verifyPdfMagicBytes: true,
      });
      if (isRejectedAttachment(prepared)) {
        skipped.push(`${file.name}: ${prepared.message}`);
        continue;
      }
      next.push({
        id: `file-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: prepared.file.name,
        size: prepared.file.size,
        type: prepared.canonicalMime || normalizeCanonicalMimeType(file.type, file.name),
        file: prepared.file,
      });
    }

    if (skipped.length > 0) {
      toast({
        title: skipped.length === 1 ? 'A file was skipped' : `${skipped.length} files were skipped`,
        description: skipped.join(' · '),
        variant: 'destructive',
      });
    }
      if (next.length > 0) {
        const merged = [...attachmentsRef.current, ...next];
        attachmentsRef.current = merged;
        onChange(merged);
      }
    } finally {
      setIsPreparing(false);
    }
  };
  const remove = (id: string) => {
    const updated = attachmentsRef.current.filter((attachment) => attachment.id !== id);
    attachmentsRef.current = updated;
    onChange(updated);
  };
  const size = (n: number) => n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return <section className="rounded-lg border bg-muted/10 p-3">
    <div className="flex items-center justify-between gap-3">
      <div><h3 className="text-sm font-semibold">Attachments</h3><p className="text-xs text-muted-foreground">PDF, JPG or PNG · up to {maxSize} MB each</p></div>
      <><input ref={inputRef} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/heic,image/heif" className="hidden" disabled={isPreparing} onChange={e => { void processFiles(e.target.files); e.currentTarget.value = ''; }} /><Button type="button" variant="outline" size="sm" disabled={isPreparing} onClick={() => inputRef.current?.click()}><Upload className="mr-1.5 h-3.5 w-3.5" />Attach</Button></>
    </div>
    {attachments.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{attachments.map(file => <div key={file.id} className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs"><span className="flex h-6 w-6 items-center justify-center rounded bg-muted">{file.type.startsWith('image/') ? <ImageIcon className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}</span><span className="max-w-44 truncate">{file.name}</span><span className="text-muted-foreground">{size(file.size)}</span><Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => remove(file.id)}><X className="h-3.5 w-3.5" /></Button></div>)}</div>}
    {attachments.length === 0 && <button type="button" disabled={isPreparing} onClick={() => inputRef.current?.click()} className="mt-2 flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/40 disabled:opacity-50"><Paperclip className="h-3.5 w-3.5" />No files attached</button>}
  </section>;
}
