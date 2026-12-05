/** Backwards-compatible lead-only facade over the shared attachment engine. */
import {
  buildEntityAttachmentPath,
  uploadMobileEntityAttachmentFiles,
  sanitizeAttachmentFileName,
  ATTACHMENT_BUCKET,
  type MobileUploadEntityType,
  type MobileEntityAttachmentUploadResult,
} from '@/mobile/lib/entityAttachments';

export { ATTACHMENT_BUCKET, sanitizeAttachmentFileName };
export const LEAD_ATTACHMENT_PREFIX = 'lead';
export type LeadAttachmentUploadResult = MobileEntityAttachmentUploadResult;

export function buildAttachmentPath(
  entityType: MobileUploadEntityType,
  entityId: string,
  file: File,
): string {
  return buildEntityAttachmentPath(entityType, entityId, file);
}

/** Never throws; older callers may omit uploadedBy and the helper resolves the signed-in full name. */
export async function uploadLeadAttachmentFiles(
  leadId:string,files:File[],uploadedBy?:string,
):Promise<LeadAttachmentUploadResult> {
  return uploadMobileEntityAttachmentFiles({entityType:'lead',entityId:leadId,files,uploadedBy});
}
