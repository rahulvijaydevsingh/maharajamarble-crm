import React, { useCallback, useRef, useState } from 'react';
import { Camera, FileUp, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { compressImageFile } from '@/lib/imageCompression';
import { uploadLeadAttachmentFiles } from '@/mobile/lib/leadAttachments';
import {
  canAttemptMobileLeadAttachment,
  isConvertibleMobileLeadImage,
  isSupportedMobileLeadAttachment,
} from '@/mobile/lib/mobileAttachmentActions';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf';

interface MobileLeadAttachmentUploaderProps {
  leadId: string;
  onUploaded: () => void;
}

function describeFileCount(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

export function MobileLeadAttachmentUploader({
  leadId,
  onUploaded,
}: MobileLeadAttachmentUploaderProps) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');

  const resetInputs = useCallback(() => {
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const handleFiles = useCallback(
    async (filesLike: FileList | null) => {
      const selectedFiles = Array.from(filesLike ?? []);
      resetInputs();
      if (!selectedFiles.length || uploading) return;

      const uploadedBy = resolveSafeStaffName(null, profile?.full_name);
      if (!uploadedBy) {
        toast({
          title: 'Profile name required',
          description: 'Your staff profile needs a full name before files can be uploaded.',
          variant: 'destructive',
        });
        return;
      }

      const unsupported = selectedFiles.find((file) => !canAttemptMobileLeadAttachment(file));
      if (unsupported) {
        toast({
          title: 'Unsupported file',
          description: 'Choose a JPEG, PNG, WebP image, or PDF.',
          variant: 'destructive',
        });
        return;
      }

      setUploading(true);
      setProgressLabel(`Preparing ${describeFileCount(selectedFiles.length)}…`);
      try {
        const filesToUpload: File[] = [];
        for (const file of selectedFiles) {
          const shouldCompress =
            file.type.startsWith('image/') || isConvertibleMobileLeadImage(file);
          const prepared = shouldCompress ? await compressImageFile(file) : file;
          if (!isSupportedMobileLeadAttachment(prepared)) {
            toast({
              title: 'Unsupported photo format',
              description:
                'This HEIC photo could not be converted on your device. Please save it as JPG or PNG and try again.',
              variant: 'destructive',
            });
            continue;
          }
          if (prepared.size > MAX_FILE_BYTES) {
            toast({
              title: 'File too large',
              description: `${file.name} is larger than 10 MB.`,
              variant: 'destructive',
            });
            continue;
          }
          filesToUpload.push(prepared);
        }

        if (!filesToUpload.length) return;
        setProgressLabel(`Uploading ${describeFileCount(filesToUpload.length)}…`);
        const result = await uploadLeadAttachmentFiles(leadId, filesToUpload, uploadedBy);
        if (result.uploaded > 0) {
          onUploaded();
          toast({
            title: 'Files uploaded',
            description:
              result.failed > 0
                ? `${result.uploaded} uploaded; ${result.failed} could not be added.`
                : `${describeFileCount(result.uploaded)} added to this lead.`,
          });
        } else {
          toast({
            title: 'Upload failed',
            description: 'The files could not be added. Please try again.',
            variant: 'destructive',
          });
        }
      } finally {
        setProgressLabel('');
        setUploading(false);
      }
    },
    [leadId, onUploaded, profile?.full_name, resetInputs, toast, uploading],
  );

  return (
    <section className="border border-[#E2E8F0] rounded-[12px] bg-[#F8F9FA] p-3 space-y-2">
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        disabled={uploading}
        onChange={(event) => {
          void handleFiles(event.target.files);
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={FILE_ACCEPT}
        multiple
        className="hidden"
        disabled={uploading}
        onChange={(event) => {
          void handleFiles(event.target.files);
        }}
      />
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={uploading}
          onClick={() => cameraInputRef.current?.click()}
          className="min-h-[44px] rounded-[10px] bg-[#1A1A2E] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4 text-[#C9A84C]" />}
          <span>Take Photo</span>
        </button>
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] rounded-[10px] border border-[#1A1A2E] bg-white text-[#1A1A2E] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
          <span>Choose File</span>
        </button>
      </div>
      <p className="text-xs text-[#47464C]">
        {uploading ? progressLabel : 'Photos (JPG, PNG, WebP, HEIC) and PDFs up to 10 MB — automatically encrypted if converted to a customer.'}
      </p>
    </section>
  );
}