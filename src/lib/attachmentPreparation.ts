import { compressImageFile } from '@/lib/imageCompression';

/**
 * Shared, fail-closed preparation for every attachment upload surface.
 *
 * The helper owns three jobs that used to be re-implemented (slightly
 * differently) per screen:
 *
 *   1. a canonical MIME type — `image/jpg` (some Android builds),
 *      `image/jpeg; charset=binary` and a missing or generic
 *      `application/octet-stream` all resolve to one stable value;
 *   2. client-side compression of raster images, so a 12 MP phone photo never
 *      travels as a multi-megabyte upload;
 *   3. the hard gates — empty file, unsupported type, HEIC that could not be
 *      decoded, a PDF that is not really a PDF and an oversized file.
 *
 * Every gate fails CLOSED: the caller receives a machine readable code plus a
 * sentence it can show to the user, and the rejected file is never uploaded.
 */

/** The compression profile applied to an upload. */
export type UploadCompressionPreset = 'standard' | 'whatsapp_media';

export interface PrepareAttachmentOptions {
  /** The canonical MIME types this surface accepts. */
  allowedMimes: readonly string[];
  /**
   * The file extensions this surface accepts.
   *
   * They are only used for NON-image documents (Office files and CSV): an
   * image always has to match `allowedMimes` so a renamed executable can
   * never slip through on the extension alone.
   */
  allowedExtensions?: readonly string[];
  /** The maximum size of the PREPARED file, in bytes. */
  maxBytes: number;
  /** The compression profile. Defaults to `standard`. */
  compressionPreset?: UploadCompressionPreset;
  /** Verifies the `%PDF-` magic bytes of a PDF. Defaults to `true`. */
  verifyPdfMagicBytes?: boolean;
}

export type PrepareAttachmentResult =
  | { ok: true; file: File; canonicalMime: string; wasCompressed: boolean }
  | {
      ok: false;
      code:
        | 'EMPTY_FILE'
        | 'UNSUPPORTED_TYPE'
        | 'HEIC_CONVERSION_FAILED'
        | 'INVALID_PDF'
        | 'TOO_LARGE';
      message: string;
    };

/**
 * The prepared (accepted) result.
 *
 * The repository compiles without `strictNullChecks`, and TypeScript only
 * narrows a discriminated union when that flag is on. The two guards below
 * therefore carry the narrowing explicitly, so every caller can read
 * `result.file` or `result.message` without a cast.
 */
export type PreparedAttachment = Extract<PrepareAttachmentResult, { ok: true }>;
export type RejectedAttachment = Extract<PrepareAttachmentResult, { ok: false }>;

/** True when the file was accepted and prepared for upload. */
export function isPreparedAttachment(
  result: PrepareAttachmentResult,
): result is PreparedAttachment {
  return result.ok === true;
}

/** True when the file was rejected and must never be uploaded. */
export function isRejectedAttachment(
  result: PrepareAttachmentResult,
): result is RejectedAttachment {
  return result.ok === false;
}

/**
 * The locked compression presets.
 *
 * - `standard` — CRM attachments: 1024px longest edge, 200 KiB target.
 * - `whatsapp_media` — WhatsApp media: 1600px longest edge, 500 KiB target,
 *   so the veining of a marble slab stays crisp in the sent photo.
 */
const PRESET_CONFIG: Record<
  UploadCompressionPreset,
  { maxDimension: number; maxSizeBytes: number }
> = {
  standard: { maxDimension: 1024, maxSizeBytes: 200 * 1024 },
  whatsapp_media: { maxDimension: 1600, maxSizeBytes: 500 * 1024 },
};

/** The canonical MIME type each known extension maps to. */
const CANONICAL_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

/** The file extension used when a prepared file is re-wrapped. */
const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};

/** The raster types that are compressed. */
const RASTER_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

/**
 * True when the canonical MIME type is a raster image.
 *
 * A surface that only wants to compress its photos uses this to leave every
 * other document untouched.
 */
export function isRasterImageMime(canonicalMime: string): boolean {
  return RASTER_IMAGE_MIMES.has(canonicalMime);
}

/** The HEIC family — a decode failure must fail closed. */
const HEIC_MIMES = new Set(['image/heic', 'image/heif']);

/** The MIME types that carry no information and are resolved by extension. */
const GENERIC_MIMES = new Set(['', 'application/octet-stream']);

/** The validated, lower-cased extension of a file name ("" when there is none). */
export function extractFileExtension(fileName?: string | null): string {
  if (!fileName) return '';
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
  return trimmed.slice(lastDot + 1);
}

/**
 * Resolves the canonical MIME type of a file.
 *
 * - `image/jpg` becomes `image/jpeg`.
 * - A `; charset=…` parameter is stripped.
 * - An empty or generic type is resolved from the file extension.
 */
export function normalizeCanonicalMimeType(
  rawMime: string | null | undefined,
  fileName?: string,
): string {
  const base = (rawMime ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (base === 'image/jpg') return 'image/jpeg';
  if (!GENERIC_MIMES.has(base)) return base;
  const byExtension = CANONICAL_MIME_BY_EXTENSION[extractFileExtension(fileName)];
  return byExtension ?? base;
}

/** Human readable size limit, e.g. "10 MB" or "512 KB". */
function formatSizeLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const megabytes = bytes / (1024 * 1024);
    return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Verifies the first 5 bytes strictly match "%PDF-". */
async function hasPdfMagicBytes(file: Blob): Promise<boolean> {
  if (file.size < 5) return false;
  const bytes = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

/** Replaces the extension of a file name so it matches the canonical MIME. */
function normalizedFileName(name: string, canonicalMime: string): string {
  const extension = EXTENSION_BY_MIME[canonicalMime];
  if (!extension) return name;
  const current = extractFileExtension(name);
  const base = current ? name.slice(0, name.length - current.length - 1) : name;
  return `${base}${extension}`;
}

/** The document types that may pass on their extension alone. */
const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
]);

/**
 * True when a non-image document may pass on its extension alone.
 *
 * Only a real document type qualifies: an image always has to match
 * `allowedMimes`, and a file that declares an unrelated type (for example
 * `text/html` on a `.jpg` name) is never accepted because of its name.
 */
function isExtensionAllowed(
  canonicalMime: string,
  extension: string,
  allowedExtensions: readonly string[],
): boolean {
  if (!extension) return false;
  if (!DOCUMENT_MIMES.has(canonicalMime)) return false;
  const normalized = allowedExtensions.map((value) =>
    value.trim().replace(/^\./, '').toLowerCase(),
  );
  return normalized.includes(extension);
}

/**
 * Prepares one file for upload.
 *
 * The returned file is safe to hand to Storage or to an Edge Function: it has
 * a canonical MIME type, a size within the caller's limit and — for images —
 * a compressed payload.
 */
export async function prepareAttachmentFile(
  file: File,
  options: PrepareAttachmentOptions,
): Promise<PrepareAttachmentResult> {
  if (!file || typeof file.size !== 'number' || file.size <= 0) {
    return {
      ok: false,
      code: 'EMPTY_FILE',
      message: 'This file is empty (0 bytes) and cannot be uploaded.',
    };
  }

  const preset = PRESET_CONFIG[options.compressionPreset ?? 'standard'] ?? PRESET_CONFIG.standard;
  const inputMime = normalizeCanonicalMimeType(file.type, file.name);
  const inputWasHeic = HEIC_MIMES.has(inputMime);
  const isRaster = RASTER_IMAGE_MIMES.has(inputMime);
  // A GIF is never re-encoded: the canvas round-trip would drop the animation.
  const isGif = inputMime === 'image/gif';

  let prepared: File = file;
  let wasCompressed = false;

  if (isRaster && !isGif) {
    prepared = await compressImageFile(file, {
      maxDimension: preset.maxDimension,
      maxSizeBytes: preset.maxSizeBytes,
    });
    wasCompressed = prepared !== file;
  }

  // The MIME type is re-resolved AFTER the compression: the encoder always
  // returns a JPEG, and a fallback keeps the original (possibly empty) type.
  const canonicalMime = normalizeCanonicalMimeType(prepared.type, prepared.name);

  if (inputWasHeic && HEIC_MIMES.has(canonicalMime)) {
    return {
      ok: false,
      code: 'HEIC_CONVERSION_FAILED',
      message:
        'This HEIC/HEIF photo could not be converted on this device. Please save or share it as JPG or PNG and try again.',
    };
  }

  if (prepared.type !== canonicalMime) {
    prepared = new File([prepared], normalizedFileName(prepared.name, canonicalMime), {
      type: canonicalMime,
      lastModified: prepared.lastModified,
    });
  }

  if (canonicalMime === 'application/pdf' && options.verifyPdfMagicBytes !== false) {
    if (!(await hasPdfMagicBytes(prepared))) {
      return {
        ok: false,
        code: 'INVALID_PDF',
        message: 'This file is not a valid PDF document.',
      };
    }
  }

  const allowedMimes = options.allowedMimes ?? [];
  const mimeAllowed = allowedMimes.includes(canonicalMime);
  const extensionAllowed = isExtensionAllowed(
    canonicalMime,
    extractFileExtension(prepared.name),
    options.allowedExtensions ?? [],
  );
  if (!mimeAllowed && !extensionAllowed) {
    return {
      ok: false,
      code: 'UNSUPPORTED_TYPE',
      message: canonicalMime
        ? `Unsupported file type (${canonicalMime}). Allowed types: ${allowedMimes.join(', ')}.`
        : `Unsupported file type. Allowed types: ${allowedMimes.join(', ')}.`,
    };
  }

  const maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0
    ? options.maxBytes
    : Number.MAX_SAFE_INTEGER;
  if (prepared.size > maxBytes) {
    return {
      ok: false,
      code: 'TOO_LARGE',
      message: `This file is larger than the ${formatSizeLimit(maxBytes)} limit.`,
    };
  }

  return { ok: true, file: prepared, canonicalMime, wasCompressed };
}
