import type { LeadConversionState } from '@/lib/leadConversionEligibility';
import { isLeadConverted } from '@/lib/leadConversionEligibility';

export type AttachmentPreviewKind = 'image' | 'pdf' | 'file';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
const ALLOWED_ATTACHMENT_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'pdf']);
const BLOCKED_DOCUMENT_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'csv']);

export function resolveAttachmentPreviewKind(
  mimeType: string | null | undefined,
  fileName: string,
): AttachmentPreviewKind {
  const normalizedMimeType = mimeType?.trim().toLowerCase() ?? '';
  const extension = fileName.split('.').pop()?.trim().toLowerCase() ?? '';

  if (normalizedMimeType.startsWith('image/')) return 'image';
  if (normalizedMimeType === 'application/pdf') return 'pdf';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (extension === 'pdf') return 'pdf';
  return 'file';
}

export function isSupportedMobileLeadAttachment(
  file: Pick<File, 'name' | 'type'>,
): boolean {
  const extension = file.name.split('.').pop()?.trim().toLowerCase() ?? '';
  const mimeType = file.type.trim().toLowerCase();

  if (BLOCKED_DOCUMENT_EXTENSIONS.has(extension)) return false;
  if (ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType)) return true;
  return (!mimeType || mimeType === 'application/octet-stream') &&
    ALLOWED_ATTACHMENT_EXTENSIONS.has(extension);
}

export function canMarkLeadLost(
  lead: LeadConversionState | null | undefined,
  conversionAction: 'parent' | 'fallback' | 'converted' | 'hidden',
): boolean {
  if (!lead) return false;
  return lead.status !== 'lost' &&
    lead.status !== 'pending_lost' &&
    !isLeadConverted(lead) &&
    conversionAction !== 'converted';
}
