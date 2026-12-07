import React from 'react';
import { MobileEntityAttachmentUploader } from '@/mobile/components/MobileEntityAttachmentUploader';

export interface MobileLeadAttachmentUploaderProps {
  leadId: string;
  onUploaded: () => void;
}

/** Backwards-compatible lead-only wrapper for existing mobile callers. */
export function MobileLeadAttachmentUploader({leadId,onUploaded}:MobileLeadAttachmentUploaderProps) {
  return <MobileEntityAttachmentUploader entityType="lead" entityId={leadId} onUploaded={onUploaded} />;
}
