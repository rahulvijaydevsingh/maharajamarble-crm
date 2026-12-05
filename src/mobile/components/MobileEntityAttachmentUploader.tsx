import React, { useCallback, useRef, useState } from 'react';
import { Camera, FileUp, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { compressImageFile } from '@/lib/imageCompression';
import {
  uploadMobileEntityAttachmentFiles,
  type MobileUploadEntityType,
} from '@/mobile/lib/entityAttachments';
import {
  canAttemptMobileEntityAttachment,
  hasPdfMagicBytes,
  isConvertibleMobileLeadImage,
  isSupportedMobileLeadAttachment,
} from '@/mobile/lib/mobileAttachmentActions';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';

export interface MobileEntityAttachmentUploaderProps {
  entityType: MobileUploadEntityType;
  entityId: string;
  onUploaded: () => void;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf';

function describeFileCount(count: number): string {
  return count === 1 ? '1 file' : \`\${count} files\`;
}
function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = file.type.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return mime === 'application/pdf' || file.name.trim().toLowerCase().endsWith('.pdf');
}

export function MobileEntityAttachmentUploader({
  entityType, entityId, onUploaded,
}: MobileEntityAttachmentUploaderProps) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading,setUploading] = useState(false);
  const [progressLabel,setProgressLabel] = useState('');

  const resetInputs = useCallback(() => {
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
  },[]);

  const handleFiles = useCallback(async (filesLike: FileList | null) => {
    const selectedFiles = Array.from(filesLike ?? []);
    resetInputs();
    if (!selectedFiles.length || uploading) return;
    const uploadedBy = resolveSafeStaffName(null,profile?.full_name);
    if (!uploadedBy) {
      toast({
        title:'Profile name required',
        description:'Your staff profile needs a full name before files can be uploaded.',
        variant:'destructive',
      });
      return;
    }

    setUploading(true);
    setProgressLabel(\`Preparing \${describeFileCount(selectedFiles.length)}…\`);
    try {
      const validFiles: File[] = [];
      let skippedCount = 0;
      for (const file of selectedFiles) {
        if (!canAttemptMobileEntityAttachment(file)) {
          skippedCount += 1;
          toast({
            title:'Unsupported file',
            description:\`\${file.name} is not a supported JPEG, PNG, WebP image, or PDF.\`,
            variant:'destructive',
          });
          continue;
        }

        let prepared = file;
        const shouldCompress = file.type.startsWith('image/') || isConvertibleMobileLeadImage(file);
        if (shouldCompress) {
          try {
            prepared = await compressImageFile(file);
          } catch {
            skippedCount += 1;
            toast({
              title:'Unsupported photo format',
              description:'This photo could not be converted on your device. Please save it as JPG or PNG and try again.',
              variant:'destructive',
            });
            continue;
          }
        }
        if (!isSupportedMobileLeadAttachment(prepared)) {
          skippedCount += 1;
          toast({
            title:'Unsupported photo format',
            description:'This HEIC photo could not be converted on your device. Please save it as JPG or PNG and try again.',
            variant:'destructive',
          });
          continue;
        }
        if (prepared.size > MAX_FILE_BYTES) {
          skippedCount += 1;
          toast({
            title:'File too large',
            description:\`\${file.name} is larger than 10 MB.\`,
            variant:'destructive',
          });
          continue;
        }
        if (isPdfFile(prepared)) {
          let verified = false;
          try { verified = await hasPdfMagicBytes(prepared); } catch { verified = false; }
          if (!verified) {
            skippedCount += 1;
            toast({
              title:'Invalid PDF file',
              description:'This file is not a valid PDF document and was not uploaded.',
              variant:'destructive',
            });
            continue;
          }
        }
        validFiles.push(prepared);
      }

      if (validFiles.length === 0) return;
      setProgressLabel(\`Uploading \${describeFileCount(validFiles.length)}…\`);
      const result = await uploadMobileEntityAttachmentFiles({
        entityType, entityId, files:validFiles, uploadedBy,
      });
      if (result.uploaded > 0) {
        onUploaded();
        const detail = [
          \`\${result.uploaded} uploaded\`,
          result.failed > 0 ? \`\${result.failed} upload failed\` : '',
          skippedCount > 0 ? \`\${skippedCount} skipped\` : '',
        ].filter(Boolean);
        toast({title:'Files uploaded',description:detail.join('; ')+'.'});
      } else {
        toast({
          title:'Upload failed',
          description:skippedCount > 0
            ? \`No files were uploaded; \${skippedCount} file(s) were skipped and the remaining uploads failed.\`
            : 'The files could not be added. Please try again.',
          variant:'destructive',
        });
      }
    } catch (error) {
      toast({
        title:'Upload failed',
        description:error instanceof Error ? error.message : 'The files could not be added. Please try again.',
        variant:'destructive',
      });
    } finally {
      setProgressLabel('');
      setUploading(false);
    }
  },[entityId,entityType,onUploaded,profile?.full_name,resetInputs,toast,uploading]);

  const helperText = entityType === 'lead'
    ? 'Photos (JPG, PNG, WebP) and PDFs up to 10 MB — automatically encrypted if converted to a customer.'
    : 'Photos (JPG, PNG, WebP) and PDFs up to 10 MB.';

  return (
    <section className="border border-[#E2E8F0] rounded-[12px] bg-[#F8F9FA] p-3 space-y-2">
      <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden"
        disabled={uploading} onChange={event => { void handleFiles(event.target.files); }} />
      <input ref={fileInputRef} type="file" accept={FILE_ACCEPT} multiple className="hidden"
        disabled={uploading} onChange={event => { void handleFiles(event.target.files); }} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={uploading} onClick={() => cameraInputRef.current?.click()}
          className="min-h-[44px] rounded-[10px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60">
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4 text-[#C9A84C]" />}
          <span>Take Photo</span>
        </button>
        <button type="button" disabled={uploading} onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] rounded-[10px] border border-[#1A1A2E] bg-white text-[#1A1A2E] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60">
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
          <span>Choose File</span>
        </button>
      </div>
      <p className="text-xs text-[#47464C]">{uploading ? progressLabel : helperText}</p>
    </section>
  );
}
