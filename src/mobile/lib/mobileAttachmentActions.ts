import type { LeadConversionState } from '@/lib/leadConversionEligibility';
import { isLeadConverted } from '@/lib/leadConversionEligibility';
import { normalizeCanonicalMimeType } from '@/lib/attachmentPreparation';

export type AttachmentPreviewKind = 'image' | 'pdf' | 'file';

export interface VerifiedAttachmentPreview {
  kind: AttachmentPreviewKind;
  mimeType: string;
  blob: Blob;
}

const SAFE_PREVIEW_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const EXTENSION_TO_SAFE_PREVIEW_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
};

const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const CONVERTIBLE_IMAGE_MIME_TYPES = new Set([
  'image/heic',
  'image/heif',
]);

const ALLOWED_UPLOAD_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'pdf']);
const CONVERTIBLE_IMAGE_EXTENSIONS = new Set(['heic', 'heif']);
const BLOCKED_DOCUMENT_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'csv']);

function extractValidatedFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
  return trimmed.slice(lastDot + 1);
}

/**
 * True when a file claims to be a PDF — by MIME type **or** by extension.
 *
 * Both signals are needed: a renamed file can carry a non-PDF MIME type while
 * a camera/gallery file can carry an empty one. Every caller that trusts this
 * flag must still verify the `%PDF-` magic bytes before trusting the content.
 */
export function isPdfAttachment(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = file.type.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return mime === 'application/pdf' || file.name.trim().toLowerCase().endsWith('.pdf');
}

/**
 * Resolves a canonical safe MIME type for the Storage `contentType` and the
 * `entity_attachments.mime_type` column.
 *
 * - `image/jpg` (emitted by some Android builds) is normalized to `image/jpeg`.
 * - An empty or generic `application/octet-stream` type is inferred from an
 *   allowlisted file extension.
 * - Every other type returns `null`, so the caller can fail closed.
 */
export function resolveCanonicalUploadMimeType(
  file: Pick<File, 'name' | 'type'>,
): string | null {
  // The SHARED normalizer owns the extension fallback, so the mobile
  // workspace, the Desktop uploaders and the WhatsApp surfaces all resolve a
  // picked file to the very same MIME type.
  const normalized = normalizeCanonicalMimeType(file.type, file.name);
  return ALLOWED_UPLOAD_MIME_TYPES.has(normalized) ? normalized : null;
}

function normalizeMimeType(mimeType: string | null | undefined): string {
  const base = mimeType?.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return base === 'image/jpg' ? 'image/jpeg' : base;
}

function isGenericOrMissingMime(mimeType: string): boolean {
  return !mimeType || mimeType === 'application/octet-stream';
}

function getFileExtension(fileName: string): string {
  const parts = fileName.split('.');
  if (parts.length < 2) return '';
  return parts.pop()?.trim().toLowerCase() ?? '';
}

function isSafePreviewMime(mimeType: string): boolean {
  return mimeType === 'application/pdf' || SAFE_PREVIEW_IMAGE_MIMES.has(mimeType);
}

/**
 * Resolves a fail-closed safe inline preview MIME type.
 * If EITHER declared or actual MIME is explicit/non-generic and NOT in the safe
 * raster-image/PDF allowlist (e.g. text/html, application/xhtml+xml, image/svg+xml),
 * returns 'application/octet-stream' (downgrading to download-only 'file').
 */
export function resolveSafePreviewMimeType(
  declaredMimeType: string | null | undefined,
  fileName: string,
  blobMimeType?: string | null,
): string {
  const declared = normalizeMimeType(declaredMimeType);
  const actual = normalizeMimeType(blobMimeType);

  if (!isGenericOrMissingMime(declared) && !isSafePreviewMime(declared)) {
    return 'application/octet-stream';
  }
  if (!isGenericOrMissingMime(actual) && !isSafePreviewMime(actual)) {
    return 'application/octet-stream';
  }

  if (!isGenericOrMissingMime(declared)) return declared;
  if (!isGenericOrMissingMime(actual)) return actual;

  const extension = getFileExtension(fileName);
  return EXTENSION_TO_SAFE_PREVIEW_MIME[extension] ?? 'application/octet-stream';
}

export function resolveAttachmentPreviewKind(
  mimeType: string | null | undefined,
  fileName: string,
  blobMimeType?: string | null,
): AttachmentPreviewKind {
  const safeMime = resolveSafePreviewMimeType(mimeType, fileName, blobMimeType);
  if (safeMime === 'application/pdf') return 'pdf';
  if (SAFE_PREVIEW_IMAGE_MIMES.has(safeMime)) return 'image';
  return 'file';
}

/** Verifies the first 5 bytes strictly match "%PDF-" to block HTML-as-PDF polyglots. */
export async function hasPdfMagicBytes(blob: Blob): Promise<boolean> {
  if (blob.size < 5) return false;
  const slice = blob.slice(0, 5);
  let buffer: ArrayBuffer;
  if (typeof slice.arrayBuffer === 'function') {
    buffer = await slice.arrayBuffer();
  } else {
    buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error('Could not read file header.'));
      reader.readAsArrayBuffer(slice);
    });
  }
  const bytes = new Uint8Array(buffer);
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

/**
 * Produces a MIME-clamped Blob safe for in-app preview.
 * - PDFs must pass strict "%PDF-" header verification or downgrade to 'file'.
 * - Non-previewable files are forced to 'application/octet-stream'.
 */
export async function resolveVerifiedPreviewPayload(
  fileName: string,
  declaredMimeType: string | null | undefined,
  blob: Blob,
): Promise<VerifiedAttachmentPreview> {
  const safeMime = resolveSafePreviewMimeType(declaredMimeType, fileName, blob.type);

  if (safeMime === 'application/pdf') {
    const isRealPdf = await hasPdfMagicBytes(blob);
    if (!isRealPdf) {
      return {
        kind: 'file',
        mimeType: 'application/octet-stream',
        blob: new Blob([blob], { type: 'application/octet-stream' }),
      };
    }
    const typedBlob =
      blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
    return { kind: 'pdf', mimeType: 'application/pdf', blob: typedBlob };
  }

  if (SAFE_PREVIEW_IMAGE_MIMES.has(safeMime)) {
    const typedBlob =
      normalizeMimeType(blob.type) === safeMime ? blob : new Blob([blob], { type: safeMime });
    return { kind: 'image', mimeType: safeMime, blob: typedBlob };
  }

  return {
    kind: 'file',
    mimeType: 'application/octet-stream',
    blob: new Blob([blob], { type: 'application/octet-stream' }),
  };
}

/** Final post-compression check matching server-side encrypted import allowlist (JPEG/PNG/WebP/PDF). */
export function isSupportedMobileLeadAttachment(
  file: Pick<File, 'name' | 'type'>,
): boolean {
  const extension = getFileExtension(file.name);
  const mimeType = normalizeMimeType(file.type);

  if (BLOCKED_DOCUMENT_EXTENSIONS.has(extension)) return false;
  if (ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) return true;
  return isGenericOrMissingMime(mimeType) && ALLOWED_UPLOAD_EXTENSIONS.has(extension);
}

/** Identifies iOS HEIC/HEIF photos that may be transcoded to JPEG via compressImageFile. */
export function isConvertibleMobileLeadImage(
  file: Pick<File, 'name' | 'type'>,
): boolean {
  const extension = getFileExtension(file.name);
  const mimeType = normalizeMimeType(file.type);

  if (CONVERTIBLE_IMAGE_MIME_TYPES.has(mimeType)) return true;
  return isGenericOrMissingMime(mimeType) && CONVERTIBLE_IMAGE_EXTENSIONS.has(extension);
}

/** Pre-compression picker gate: allows final supported formats plus convertible HEIC/HEIF photos. */
export function canAttemptMobileEntityAttachment(
  file: Pick<File, 'name' | 'type'>,
): boolean {
  return isSupportedMobileLeadAttachment(file) || isConvertibleMobileLeadImage(file);
}

/** Backwards-compatible name used by older lead-only call sites. */
export const canAttemptMobileLeadAttachment = canAttemptMobileEntityAttachment;

export function canMarkLeadLost(
  lead: LeadConversionState | null | undefined,
  conversionAction: 'parent' | 'fallback' | 'converted' | 'hidden',
): boolean {
  if (!lead) return false;
  return (
    lead.status !== 'lost' &&
    lead.status !== 'pending_lost' &&
    lead.status !== 'deleted' &&
    !isLeadConverted(lead) &&
    conversionAction !== 'converted'
  );
}

export type PendingAttachmentDeleteKind = 'entity' | 'vault';

export type AttachmentDeleteDecision =
  | { action: 'proceed' }
  | { action: 'busy' }
  | { action: 'permission_unavailable'; title: string; description: string }
  | { action: 'not_found'; title: string; description: string };

export function evaluateAttachmentDeleteAction(params: {
  kind: PendingAttachmentDeleteKind;
  attachmentId: string;
  isDeleting: boolean;
  canDeleteEntityFiles: boolean;
  canDeleteVaultFiles: boolean;
  existingEntityIds?: readonly string[];
  existingVaultIds?: readonly string[];
}): AttachmentDeleteDecision {
  if (params.isDeleting) {
    return { action: 'busy' };
  }
  const permitted =
    params.kind === 'vault' ? params.canDeleteVaultFiles : params.canDeleteEntityFiles;
  if (!permitted) {
    return {
      action: 'permission_unavailable',
      title: 'Delete unavailable',
      description: 'Your delete permission could not be confirmed. Reopen the file and try again.',
    };
  }
  const list = params.kind === 'vault' ? params.existingVaultIds : params.existingEntityIds;
  if (list && !list.includes(params.attachmentId)) {
    return {
      action: 'not_found',
      title: 'Delete failed',
      description: 'This attachment is no longer in the list.',
    };
  }
  return { action: 'proceed' };
}
