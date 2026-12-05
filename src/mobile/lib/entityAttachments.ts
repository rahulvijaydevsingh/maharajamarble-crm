import { supabase } from '@/integrations/supabase/client';
import { hasPdfMagicBytes } from '@/mobile/lib/mobileAttachmentActions';
import { resolveSafeStaffName } from '@/mobile/lib/staffAttribution';

export type MobileUploadEntityType = 'lead' | 'professional';
export interface MobileEntityAttachmentUploadResult { uploaded: number; failed: number }
export const ATTACHMENT_BUCKET = 'crm-attachments';

export function sanitizeAttachmentFileName(name: string): string {
  return name.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120) || 'file';
}

function createUniqueId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : \`\${Date.now()}-\${Math.random().toString(36).slice(2, 10)}\`;
}

export function buildEntityAttachmentPath(
  entityType: MobileUploadEntityType,
  entityId: string,
  file: Pick<File, 'name'>,
): string {
  return \`\${entityType}/\${entityId}/\${createUniqueId()}-\${sanitizeAttachmentFileName(file.name)}\`;
}

function isPdfAttachment(file: Pick<File, 'name' | 'type'>): boolean {
  const mimeType = file.type.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return mimeType === 'application/pdf' || file.name.trim().toLowerCase().endsWith('.pdf');
}

async function getSafeCurrentStaffName(): Promise<string> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) throw new Error('Sign in with a staff profile before uploading attachments.');
  const { data: profile, error: profileError } = await supabase
    .from('profiles').select('full_name').eq('id', authData.user.id).maybeSingle();
  if (profileError) throw profileError;
  const staffName = resolveSafeStaffName(null, profile?.full_name);
  if (!staffName) throw new Error('Your staff profile needs a valid full name before files can be uploaded.');
  return staffName;
}

async function resolveUploadedBy(uploadedBy?: string): Promise<string> {
  if (uploadedBy !== undefined) {
    const safeName = resolveSafeStaffName(uploadedBy, null);
    if (!safeName) throw new Error('A valid staff full name is required to upload attachments.');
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
  if (!entityId.trim()) throw new Error('An entity ID is required to upload attachments.');
  const staffName = await resolveUploadedBy(uploadedBy);
  if (isPdfAttachment(file) && !(await hasPdfMagicBytes(file))) {
    throw new Error('This is not a valid PDF document.');
  }

  const filePath = buildEntityAttachmentPath(entityType, entityId, file);
  const { error: uploadError } = await supabase.storage.from(ATTACHMENT_BUCKET).upload(filePath, file, {
    contentType: file.type || undefined,
    upsert: false,
  });
  if (uploadError) throw uploadError;

  const { error: insertError } = await supabase.from('entity_attachments').insert({
    entity_type: entityType,
    entity_id: entityId,
    file_name: file.name,
    file_path: filePath,
    file_size: file.size,
    mime_type: file.type || null,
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
