import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, FileUp, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { compressImageFile } from '@/lib/imageCompression';
import {
  buildMobileAttachmentBatchToast,
  uploadMobileEntityAttachmentFiles,
  type MobileAttachmentSkip,
  type MobileUploadEntityType,
} from '@/mobile/lib/entityAttachments';
import {
  canAttemptMobileEntityAttachment,
  hasPdfMagicBytes,
  isConvertibleMobileLeadImage,
  isPdfAttachment,
  isSupportedMobileLeadAttachment,
} from '@/mobile/lib/mobileAttachmentActions';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';
import { MobileLocationUpdateCard } from '@/mobile/components/MobileLocationUpdateCard';
import {
  captureCurrentSiteLocation,
  fillBlankLeadSitePlusCode,
  isSitePhotoImageFile,
  overwriteLeadSitePlusCode,
  type LeadLocationUpdateResult,
  type MobileGpsCaptureResult,
} from '@/mobile/lib/mobileLocationCapture';

export interface MobileEntityAttachmentUploaderProps {
  entityType: MobileUploadEntityType;
  entityId: string;
  onUploaded: () => void;
  currentSitePlusCode?: string | null;
  canReviewLocationUpdate?: boolean;
  staffFullName?: string | null;
  onLocationUpdated?: () => void | Promise<void>;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf';

function describeFileCount(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

/**
 * The copy shown when a photo could not be prepared on the device.
 *
 * Only a HEIC/HEIF photo gets the "save it as JPG or PNG" advice — every
 * other format failed for a different reason and must not be mislabelled.
 */
function describePreparationFailure(file: Pick<File, 'name' | 'type'>): {
  reason: string;
  message: string;
} {
  if (isConvertibleMobileLeadImage(file)) {
    return {
      reason: 'photo conversion failed',
      message:
        'This photo could not be converted on your device. Please save it as JPG or PNG and try again.',
    };
  }
  return {
    reason: 'unsupported format',
    message:
      'This file could not be prepared on your device. Please save it as JPG, PNG, WebP or PDF and try again.',
  };
}

export function MobileEntityAttachmentUploader({
  entityType,
  entityId,
  onUploaded,
  currentSitePlusCode = null,
  canReviewLocationUpdate = false,
  staffFullName,
  onLocationUpdated,
}: MobileEntityAttachmentUploaderProps) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  // Two distinct failure surfaces: gpsError is a device/DB failure on the
  // capture path and owns the amber Retry Location banner; locationReviewError
  // is a failure of the explicit overwrite action and must never resurrect
  // that banner (it surfaces inside the review card only).
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [locationReviewError, setLocationReviewError] = useState<string | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [pendingLocation, setPendingLocation] = useState<{
    plusCode: string; lat: number; lng: number; accuracyM: number; existingPlusCode: string;
  } | null>(null);
  const [savingLocation, setSavingLocation] = useState(false);
  const locationRequestIdRef = useRef(0);
  const mountedRef = useRef(false);
  const overwriteInFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      locationRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    locationRequestIdRef.current += 1;
    setPendingLocation(null);
    setGpsError(null);
    setLocationReviewError(null);
    setLocationMessage(null);
  }, [entityId]);

  const resetInputs = useCallback(() => {
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const captureLocationForSitePhoto = useCallback(async () => {
    if (entityType !== 'lead') return;
    const requestId = ++locationRequestIdRef.current;
    setGpsError(null);
    setLocationReviewError(null);
    setLocationMessage(null);
    let result: MobileGpsCaptureResult;
    try {
      result = await captureCurrentSiteLocation();
    } catch {
      if (mountedRef.current && locationRequestIdRef.current === requestId) {
        setGpsError('Could not detect GPS location. Check that Location is turned on and retry.');
      }
      return;
    }
    if (!mountedRef.current || locationRequestIdRef.current !== requestId) return;
    // `ok === false` (not truthiness): with strictNullChecks off, a truthiness
    // check does not narrow this discriminated union to its failure member.
    if (result.ok === false) {
      setGpsError(result.message);
      return;
    }

    const existing = currentSitePlusCode?.trim() ?? '';
    if (existing) {
      setPendingLocation({ ...result, existingPlusCode: existing });
      return;
    }

    let update: LeadLocationUpdateResult;
    try {
      update = await fillBlankLeadSitePlusCode(
        entityId,
        result.plusCode,
        staffFullName ?? profile?.full_name,
      );
    } catch (error) {
      if (mountedRef.current && locationRequestIdRef.current === requestId) {
        setGpsError(error instanceof Error ? error.message : 'Could not save site location.');
      }
      return;
    }
    if (!mountedRef.current || locationRequestIdRef.current !== requestId) return;
    if (update.status === 'updated') {
      setLocationMessage(`Site location added · ${update.plusCode}`);
      try {
        await onLocationUpdated?.();
      } catch {
        setGpsError('Site location was saved, but the profile could not refresh. Refresh the profile to see it.');
      }
    } else if (update.status === 'already_filled') {
      setPendingLocation({ ...result, existingPlusCode: update.existingPlusCode });
      try {
        await onLocationUpdated?.();
      } catch {
        setGpsError('The existing site location was found, but the profile could not refresh.');
      }
    } else {
      setGpsError(update.message);
    }
  }, [currentSitePlusCode, entityId, entityType, onLocationUpdated, profile?.full_name, staffFullName]);

  const confirmLocationOverwrite = useCallback(async () => {
    const pending = pendingLocation;
    if (!pending || !canReviewLocationUpdate || overwriteInFlightRef.current) return;
    overwriteInFlightRef.current = true;
    setSavingLocation(true);
    setLocationReviewError(null);
    try {
      const update = await overwriteLeadSitePlusCode(
        entityId,
        pending.plusCode,
        staffFullName ?? profile?.full_name,
      );
      if (update.status !== 'updated') {
        setLocationReviewError(update.message);
        return;
      }
      setPendingLocation(null);
      setLocationMessage(`Site location updated · ${update.plusCode}`);
      await onLocationUpdated?.();
    } catch (error) {
      setLocationReviewError(error instanceof Error ? error.message : 'Could not update site location.');
    } finally {
      overwriteInFlightRef.current = false;
      setSavingLocation(false);
    }
  }, [canReviewLocationUpdate, entityId, onLocationUpdated, pendingLocation, profile?.full_name, staffFullName]);

  const handleFiles = useCallback(
    async (filesLike: FileList | null) => {
      const selectedFiles = Array.from(filesLike ?? []);
      resetInputs();
      if (!selectedFiles.length || uploading) return;

      const uploadedBy = resolveSafeStaffName(null, profile?.full_name);
      if (!uploadedBy) {
        toast({
          title: 'Profile name required',
          description:
            'Your staff profile needs a full name before files can be uploaded.',
          variant: 'destructive',
        });
        return;
      }

      setUploading(true);
      setProgressLabel(`Preparing ${describeFileCount(selectedFiles.length)}…`);
      try {
        const validFiles: File[] = [];
        // Every file that never reaches the upload is collected here, so the
        // whole batch reports once instead of stacking one toast per file.
        const skipped: MobileAttachmentSkip[] = [];

        for (const file of selectedFiles) {
          if (!canAttemptMobileEntityAttachment(file)) {
            skipped.push({
              name: file.name,
              reason: 'unsupported format',
              message: `${file.name} is not a supported JPEG, PNG, WebP image, or PDF.`,
            });
            continue;
          }

          if (file.size <= 0) {
            skipped.push({
              name: file.name,
              reason: 'empty file',
              message: 'This file is empty and cannot be uploaded.',
            });
            continue;
          }

          let prepared = file;
          const shouldCompress =
            file.type.startsWith('image/') || isConvertibleMobileLeadImage(file);
          if (shouldCompress) {
            try {
              prepared = await compressImageFile(file);
            } catch {
              const failure = describePreparationFailure(file);
              skipped.push({ name: file.name, ...failure });
              continue;
            }
          }

          if (!isSupportedMobileLeadAttachment(prepared)) {
            const failure = describePreparationFailure(file);
            skipped.push({ name: file.name, ...failure });
            continue;
          }

          if (prepared.size <= 0) {
            skipped.push({
              name: file.name,
              reason: 'empty file',
              message: 'This file is empty and cannot be uploaded.',
            });
            continue;
          }

          if (prepared.size > MAX_FILE_BYTES) {
            skipped.push({
              name: file.name,
              reason: 'file too large',
              message: `${file.name} is larger than 10 MB.`,
            });
            continue;
          }

          if (isPdfAttachment(prepared)) {
            let verified = false;
            try {
              verified = await hasPdfMagicBytes(prepared);
            } catch {
              verified = false;
            }
            if (!verified) {
              skipped.push({
                name: file.name,
                reason: 'invalid PDF',
                message: 'This file is not a valid PDF document and was not uploaded.',
              });
              continue;
            }
          }

          validFiles.push(prepared);
        }

        if (validFiles.length === 0) {
          const summary = buildMobileAttachmentBatchToast({ uploaded: 0, failed: 0, skipped });
          toast({
            title: summary.title,
            description: summary.description,
            variant: summary.variant,
          });
          return;
        }

        setProgressLabel(`Uploading ${describeFileCount(validFiles.length)}…`);
        // Separate the Lead photo batch so a successfully uploaded PDF cannot
        // accidentally trigger GPS when every selected image failed to upload.
        const sitePhotoFiles = entityType === 'lead'
          ? validFiles.filter((file) => isSitePhotoImageFile(file))
          : [];
        const otherFiles = validFiles.filter((file) => !sitePhotoFiles.includes(file));
        const photoResult = sitePhotoFiles.length > 0
          ? await uploadMobileEntityAttachmentFiles({
              entityType,
              entityId,
              files: sitePhotoFiles,
              uploadedBy,
            })
          : { uploaded: 0, failed: 0 };
        const otherResult = otherFiles.length > 0
          ? await uploadMobileEntityAttachmentFiles({
              entityType,
              entityId,
              files: otherFiles,
              uploadedBy,
            })
          : { uploaded: 0, failed: 0 };
        const result = {
          uploaded: photoResult.uploaded + otherResult.uploaded,
          failed: photoResult.failed + otherResult.failed,
        };
        if (result.uploaded > 0) onUploaded();
        // Only a successfully uploaded Lead image triggers GPS. PDF-only uploads,
        // Customers, and Professionals never capture or update a site location.
        if (entityType === 'lead' && photoResult.uploaded > 0) {
          void captureLocationForSitePhoto();
        }

        const summary = buildMobileAttachmentBatchToast({
          uploaded: result.uploaded,
          failed: result.failed,
          skipped,
        });
        toast({
          title: summary.title,
          description: summary.description,
          variant: summary.variant,
        });
      } catch (error) {
        toast({
          title: 'Upload failed',
          description:
            error instanceof Error
              ? error.message
              : 'The files could not be added. Please try again.',
          variant: 'destructive',
        });
      } finally {
        setProgressLabel('');
        setUploading(false);
      }
    },
    [captureLocationForSitePhoto, entityId, entityType, onUploaded, profile?.full_name, resetInputs, toast, uploading],
  );

  const helperText =
    entityType === 'lead'
      ? 'Photos (JPG, PNG, WebP) and PDFs up to 10 MB — automatically encrypted if converted to a customer.'
      : 'Photos (JPG, PNG, WebP) and PDFs up to 10 MB.';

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
          {uploading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Camera className="w-4 h-4 text-[#C9A84C]" />
          )}
          <span>Take Photo</span>
        </button>
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] rounded-[10px] border border-[#1A1A2E] bg-white text-[#1A1A2E] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {uploading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <FileUp className="w-4 h-4" />
          )}
          <span>Choose File</span>
        </button>
      </div>
      <p className="text-xs text-[#47464C]">{uploading ? progressLabel : helperText}</p>
      {gpsError ? (
        <div role="alert" className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs text-foreground">
          <p>{gpsError}</p>
          <button
            type="button"
            onClick={() => void captureLocationForSitePhoto()}
            className="min-h-[44px] rounded-md border border-border bg-card px-3 font-semibold text-foreground"
          >
            Retry Location
          </button>
        </div>
      ) : null}
      {locationMessage ? (
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          {locationMessage}
        </p>
      ) : null}
      {pendingLocation ? (
        <MobileLocationUpdateCard
          existingPlusCode={pendingLocation.existingPlusCode}
          capturedPlusCode={pendingLocation.plusCode}
          accuracyM={pendingLocation.accuracyM}
          canReviewUpdate={canReviewLocationUpdate}
          saving={savingLocation}
          error={locationReviewError}
          onConfirmUpdate={confirmLocationOverwrite}
          onDismiss={() => { setPendingLocation(null); setGpsError(null); setLocationReviewError(null); }}
        />
      ) : null}
    </section>
  );
}
