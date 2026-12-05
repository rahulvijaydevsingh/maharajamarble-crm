import { describe, expect, it } from 'vitest';

import {
  canMarkLeadLost,
  isSupportedMobileLeadAttachment,
  resolveAttachmentPreviewKind,
} from '@/mobile/lib/mobileAttachmentActions';

describe('resolveAttachmentPreviewKind', () => {
  it('classifies image MIME types and image extension fallbacks', () => {
    expect(resolveAttachmentPreviewKind('image/jpeg', 'photo.bin')).toBe('image');
    expect(resolveAttachmentPreviewKind(null, 'photo.JPG')).toBe('image');
    expect(resolveAttachmentPreviewKind('application/octet-stream', 'scan.webp')).toBe('image');
  });

  it('classifies PDFs by MIME type and by filename when MIME is missing or generic', () => {
    expect(resolveAttachmentPreviewKind('application/pdf', 'document.bin')).toBe('pdf');
    expect(resolveAttachmentPreviewKind(null, 'statement.pdf')).toBe('pdf');
    expect(resolveAttachmentPreviewKind('application/octet-stream', 'statement.pdf')).toBe('pdf');
  });

  it('keeps unrecognized attachment types as downloadable files', () => {
    expect(resolveAttachmentPreviewKind('application/zip', 'archive.zip')).toBe('file');
    expect(resolveAttachmentPreviewKind(null, 'unknown')).toBe('file');
  });
});

describe('canMarkLeadLost', () => {
  it('does not offer Mark Lost for a converted lead when conversion is hidden by permissions', () => {
    expect(
      canMarkLeadLost({
        status: 'won',
        is_converted: true,
        converted_to_customer_id: 'customer-1',
      }, 'hidden'),
    ).toBe(false);
  });

  it('preserves existing Mark Lost eligibility for an unconverted lead with a hidden conversion action', () => {
    expect(canMarkLeadLost({ status: 'new', is_converted: false }, 'hidden')).toBe(true);
  });
});

describe('isSupportedMobileLeadAttachment', () => {
  it('accepts only the encrypted-import image and PDF formats', () => {
    expect(isSupportedMobileLeadAttachment({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'photo.png', type: 'image/png' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'photo.webp', type: 'image/webp' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'invoice.pdf', type: 'application/pdf' })).toBe(true);
  });

  it('uses the extension fallback only when MIME metadata is missing or generic', () => {
    expect(isSupportedMobileLeadAttachment({ name: 'photo.jpg', type: '' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'statement.pdf', type: 'application/octet-stream' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'mislabelled.jpg', type: 'image/svg+xml' })).toBe(false);
  });

  it('rejects Word, Excel and CSV extensions', () => {
    expect(isSupportedMobileLeadAttachment({ name: 'brief.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBe(false);
    expect(isSupportedMobileLeadAttachment({ name: 'sheet.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })).toBe(false);
    expect(isSupportedMobileLeadAttachment({ name: 'data.csv', type: 'text/csv' })).toBe(false);
  });
});
