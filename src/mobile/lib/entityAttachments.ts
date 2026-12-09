import { supabase } from '@/integrations/supabase/client';
import {
  hasPdfMagicBytes,
  isPdfAttachment,
} from '@/mobile/lib/mobileAttachmentActions';
import { normalizeCanonicalMimeType } from '@/lib/attachmentPreparation';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';

export type MobileUploadEntityType = 'lead' | 'professional';

export interface MobileEntityAttachmentUploadResult {
  uploaded: number;
  failed: number;
}

export const ATTACHMENT_BUCKET = 'crm-attachments';

/**
 * The canonical MIME types the mobile uploader accepts.
 *
 * The list is identical to the Desktop allowlist, so a file uploaded on the
 * phone can always be previewed on the desktop.
 */
const MOBILE_UPLOAD_ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

/**
 * Turns an arbitrary picked file name into a safe Storage object name.
 *
 * The result never contains a path segment (`/`), never starts or ends with
 * a dot and never contains `..`, because the Storage RLS policy rejects any
 * name whose first two characters are `..`. A name that sanitizes to nothing
 * falls back to `file`.
 */
export function sanitizeAttachmentFileName(name: string): string {
  const cleaned = name
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120)
    .replace(/\.+$/g, '');
  return cleaned || 'file';
}

function createUniqueId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildEntityAttachmentPath(
  entityType: MobileUploadEntityType,
  entityId: string,
  file: Pick<File, 'name'>,
): string {
  const safeName = sanitizeAttachmentFileName(file.name);
  return `${entityType}/${entityId}/${createUniqueId()}-${safeName}`;
}

/**
 * The placeholder values a legacy row may still carry.
 *
 * They are not staff names, so a file may never be attributed to one of them
 * — INVARIANT-04 requires a canonical staff full name.
 */
const PLACEHOLDER_STAFF_NAMES = new Set([
  'system',
  'staff',
  'unknown',
  'none',
  'n/a',
  'na',
  '-',
  'undefined',
  'null',
]);

function isPlaceholderStaffName(value: string): boolean {
  return PLACEHOLDER_STAFF_NAMES.has(value.trim().toLowerCase());
}

async function getSafeCurrentStaffName(): Promise<string> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    throw new Error('Sign in with a staff profile before uploading attachments.');
  }
  const { data: profile, error: profileError } = await supabase
    .from('profiles').select('full_name').eq('id', authData.user.id).maybeSingle();
  if (profileError) throw profileError;
  const staffName = resolveSafeStaffName(null, profile?.full_name);
  if (!staffName || isPlaceholderStaffName(staffName)) {
    throw new Error('Your staff profile needs a valid full name before files can be uploaded.');
  }
  return staffName;
}

async function resolveUploadedBy(uploadedBy?: string): Promise<string> {
  if (uploadedBy !== undefined) {
    const safeName = resolveSafeStaffName(uploadedBy, null);
    if (!safeName || isPlaceholderStaffName(safeName)) {
      throw new Error('A valid staff full name is required to upload attachments.');
    }
    return safeName;
  }
  return getSafeCurrentStaffName();
}

export interface UploadMobileEntityAttachmentFileParams {
  entityType: MobileUploadEntityType;
  entityId: string;
  file: File;
  uploadedBy?: string;
}

/** Store one attachment and its row; cleanup never masks the original insert error. */
export async function uploadMobileEntityAttachmentFile({
  entityType, entityId, file, uploadedBy,
}: UploadMobileEntityAttachmentFileParams): Promise<void> {
  if (entityType !== 'lead' && entityType !== 'professional') {
    throw new Error('Only lead and professional attachments use this uploader.');
  }
  if (!entityId.trim()) {
    throw new Error('An entity ID is required to upload attachments.');
  }
  // An empty file can never be previewed or opened, so it is rejected before
  // anything is written to Storage.
  if (file.size <= 0) {
    throw new Error('This file is empty and cannot be uploaded.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Files must be 10 MB or smaller.');
  }
  // The stored MIME type is canonical — the shared normalizer turns the
  // Android "image/jpg" and an empty "application/octet-stream" into the same
  // value the Desktop preview gate expects, so the preview gate and the
  // Storage content type always agree with each other.
  const canonicalMime = normalizeCanonicalMimeType(file.type, file.name);
  if (!MOBILE_UPLOAD_ALLOWED_MIMES.has(canonicalMime)) {
    throw new Error('Unsupported file format.');
  }
  const staffName = await resolveUploadedBy(uploadedBy);
  // A file that claims to be a PDF — by MIME type *or* by extension — must
  // pass the "%PDF-" magic byte check before it is stored.
  if (isPdfAttachment(file) && !(await hasPdfMagicBytes(file))) {
    throw new Error('This is not a valid PDF document.');
  }

  const filePath = buildEntityAttachmentPath(entityType, entityId, file);
  const { error: uploadError } = await supabase.storage.from(ATTACHMENT_BUCKET).upload(filePath, file, {
    contentType: canonicalMime,
    upsert: false,
  });
  if (uploadError) throw uploadError;

  const { error: insertError } = await supabase.from('entity_attachments').insert({
    entity_type: entityType,
    entity_id: entityId,
    file_name: file.name,
    file_path: filePath,
    file_size: file.size,
    mime_type: canonicalMime,
    uploaded_by: staffName,
    storage_missing: false,
  });
  if (insertError) {
    try {
      await supabase.storage.from(ATTACHMENT_BUCKET).remove([filePath]);
    } catch {
      // Best-effort only; preserve the metadata insert error.
    }
    throw insertError;
  }
}

/** Batch failures are isolated per file and reflected in the result counts. */
export async function uploadMobileEntityAttachmentFiles({
  entityType, entityId, files, uploadedBy,
}: {
  entityType: MobileUploadEntityType;
  entityId: string;
  files: File[];
  uploadedBy?: string;
}): Promise<MobileEntityAttachmentUploadResult> {
  const result: MobileEntityAttachmentUploadResult = { uploaded: 0, failed: 0 };
  if (!entityId.trim() || !Array.isArray(files) || files.length === 0) return result;
  if (entityType !== 'lead' && entityType !== 'professional') {
    result.failed = files.length;
    return result;
  }

  let staffName: string;
  try {
    staffName = await resolveUploadedBy(uploadedBy);
  } catch {
    result.failed = files.length;
    return result;
  }

  for (const file of files) {
    try {
      await uploadMobileEntityAttachmentFile({ entityType, entityId, file, uploadedBy: staffName });
      result.uploaded += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Batch summary                                                               */
/* -------------------------------------------------------------------------- */

/** One file that never reached the upload, with the reason why. */
export interface MobileAttachmentSkip {
  /** The picked file name. */
  name: string;
  /** A short, stable label used when several skips are aggregated. */
  reason: string;
  /** The full sentence shown when exactly one file was skipped. */
  message: string;
}

/** The toast payload for a whole picker batch. */
export interface MobileAttachmentBatchToast {
  title: string;
  description: string;
  variant: 'default' | 'destructive';
}

/**
 * Builds the single summary toast for a picker batch.
 *
 * A batch never produces one toast per file: the uploader collects every
 * skipped file first and then reports them together, so a ten-file pick can
 * never bury the screen under ten stacked toasts.
 */
export function buildMobileAttachmentBatchToast(input: {
  uploaded: number;
  failed: number;
  skipped: MobileAttachmentSkip[];
}): MobileAttachmentBatchToast {
  const { uploaded, failed, skipped } = input;

  if (uploaded > 0) {
    const parts = [`${uploaded} uploaded`];
    if (failed > 0) parts.push(`${failed} upload failed`);
    if (skipped.length > 0) parts.push(`${skipped.length} skipped`);
    return {
      title: 'Files uploaded',
      description: `${parts.join('; ')}.`,
      variant: 'default',
    };
  }

  const sentences: string[] = [];
  if (skipped.length === 1) {
    sentences.push(skipped[0].message);
  } else if (skipped.length > 1) {
    sentences.push(
      `${skipped.length} files were skipped: ${summarizeSkipReasons(skipped)}.`,
    );
  }
  if (failed > 0) {
    sentences.push(`${failed} file${failed === 1 ? '' : 's'} could not be uploaded.`);
  }
  if (sentences.length === 0) {
    sentences.push('The files could not be added. Please try again.');
  }

  return {
    title: failed > 0 ? 'Upload failed' : 'No files uploaded',
    description: sentences.join(' '),
    variant: 'destructive',
  };
}

/** Groups the skipped files by reason so the summary stays short. */
function summarizeSkipReasons(skipped: MobileAttachmentSkip[]): string {
  const counts = new Map<string, number>();
  skipped.forEach((entry) => {
    counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + 1);
  });
  return Array.from(counts.entries())
    .map(([reason, count]) => (count > 1 ? `${reason} (${count})` : reason))
    .join(', ');
}
