import { describe, expect, it } from 'vitest';

import {
  canAttemptMobileEntityAttachment,
  canAttemptMobileLeadAttachment,
  evaluateAttachmentDeleteAction,
  canMarkLeadLost,
  hasPdfMagicBytes,
  isConvertibleMobileLeadImage,
  isPdfAttachment,
  isSupportedMobileLeadAttachment,
  resolveAttachmentPreviewKind,
  resolveCanonicalUploadMimeType,
  resolveSafePreviewMimeType,
  resolveVerifiedPreviewPayload,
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

describe('stored XSS and MIME confusion guards', () => {
  it('never previews an active-content MIME type, whatever the filename says', () => {
    expect(resolveAttachmentPreviewKind('text/html', 'quote.pdf')).toBe('file');
    expect(resolveAttachmentPreviewKind('text/html; charset=utf-8', 'quote.pdf')).toBe('file');
    expect(resolveAttachmentPreviewKind('application/xhtml+xml', 'plan.jpg')).toBe('file');
    expect(resolveAttachmentPreviewKind('image/svg+xml', 'diagram.svg')).toBe('file');
    expect(resolveAttachmentPreviewKind('image/svg+xml', 'photo.jpg')).toBe('file');
    expect(resolveAttachmentPreviewKind('text/javascript', 'doc.pdf')).toBe('file');
  });

  it('downgrades when the downloaded bytes carry an active-content MIME type', () => {
    expect(resolveSafePreviewMimeType('application/pdf', 'quote.pdf', 'text/html')).toBe(
      'application/octet-stream',
    );
  });
});

describe('verified preview payload', () => {
  it('previews a real PDF whose stored MIME type is generic', async () => {
    const blob = new Blob(['%PDF-1.7\n%stub'], { type: 'application/octet-stream' });
    const verified = await resolveVerifiedPreviewPayload('vault-invoice.pdf', 'application/pdf', blob);

    expect(verified.kind).toBe('pdf');
    expect(verified.mimeType).toBe('application/pdf');
    expect(verified.blob.type).toBe('application/pdf');
  });

  it('previews a real PDF when no MIME type is stored', async () => {
    const blob = new Blob(['%PDF-1.4\n%stub'], { type: 'application/octet-stream' });
    const verified = await resolveVerifiedPreviewPayload('vault-invoice.pdf', null, blob);

    expect(verified.kind).toBe('pdf');
    expect(verified.mimeType).toBe('application/pdf');
  });

  it('refuses to render an HTML file disguised as a PDF', async () => {
    const blob = new Blob(['<html><script>alert(1)</script></html>'], {
      type: 'application/octet-stream',
    });
    const verified = await resolveVerifiedPreviewPayload('quote.pdf', 'application/pdf', blob);

    expect(verified.kind).toBe('file');
    expect(verified.mimeType).toBe('application/octet-stream');
    expect(verified.blob.type).toBe('application/octet-stream');
  });

  it('normalizes the Android image/jpg MIME type', async () => {
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])], {
      type: 'image/jpeg',
    });
    const verified = await resolveVerifiedPreviewPayload('photo.jpg', 'image/jpg', blob);

    expect(verified.kind).toBe('image');
    expect(verified.mimeType).toBe('image/jpeg');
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

  it('never offers Mark Lost for a deleted lead', () => {
    expect(canMarkLeadLost({ status: 'deleted', is_converted: false }, 'hidden')).toBe(false);
  });

  it('never offers Mark Lost for a converted lead whose conversion action is hidden', () => {
    expect(
      canMarkLeadLost(
        { status: 'won', is_converted: false, converted_to_customer_id: 'cust-1' },
        'hidden',
      ),
    ).toBe(false);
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

describe('upload-time PDF signature verification', () => {
  it('rejects HTML or text content disguised as a PDF', async () => {
    expect(await hasPdfMagicBytes(new Blob(['<html>fake</html>']))).toBe(false);
    expect(await hasPdfMagicBytes(new Blob(['plain text']))).toBe(false);
  });
  it('accepts a valid PDF header', async () => {
    expect(await hasPdfMagicBytes(new Blob(['%PDF-1.7\nbody']))).toBe(true);
  });
});

describe('shared mobile entity picker gate', () => {
  it('retains the lead helper as a backwards-compatible alias', () => {
    const pdf = { name:'document.pdf',type:'application/pdf' };
    expect(canAttemptMobileEntityAttachment(pdf)).toBe(true);
    expect(canAttemptMobileLeadAttachment(pdf)).toBe(true);
  });
});

describe('resolveCanonicalUploadMimeType', () => {
  it('normalizes the Android image/jpg MIME type', () => {
    expect(resolveCanonicalUploadMimeType({ name: 'IMG_001.jpg', type: 'image/jpg' })).toBe('image/jpeg');
  });

  it('infers the MIME type from the extension when the browser reports none', () => {
    expect(resolveCanonicalUploadMimeType({ name: 'statement.pdf', type: '' })).toBe('application/pdf');
    expect(resolveCanonicalUploadMimeType({ name: 'photo.jpg', type: '' })).toBe('image/jpeg');
  });

  it('infers the MIME type from the extension for a generic binary type', () => {
    expect(resolveCanonicalUploadMimeType({ name: 'photo.webp', type: 'application/octet-stream' })).toBe('image/webp');
  });

  it('rejects extensionless or malformed-dot names when the browser reports no MIME type', () => {
    expect(resolveCanonicalUploadMimeType({ name: 'pdf', type: '' })).toBeNull();
    expect(resolveCanonicalUploadMimeType({ name: 'jpg', type: 'application/octet-stream' })).toBeNull();
    expect(resolveCanonicalUploadMimeType({ name: '.pdf', type: '' })).toBeNull();
    expect(resolveCanonicalUploadMimeType({ name: 'photo.', type: '' })).toBeNull();
  });

  it('rejects every type that is not on the upload allowlist', () => {
    expect(resolveCanonicalUploadMimeType({ name: 'diagram.svg', type: 'image/svg+xml' })).toBeNull();
    expect(resolveCanonicalUploadMimeType({ name: 'page.html', type: 'text/html' })).toBeNull();
    expect(resolveCanonicalUploadMimeType({ name: 'notes.txt', type: '' })).toBeNull();
  });
});

describe('isPdfAttachment', () => {
  it('detects a PDF by MIME type and by extension', () => {
    expect(isPdfAttachment({ name: 'document.bin', type: 'application/pdf' })).toBe(true);
    expect(isPdfAttachment({ name: 'STATEMENT.PDF', type: '' })).toBe(true);
  });

  it('does not treat an image as a PDF', () => {
    expect(isPdfAttachment({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(false);
    expect(isPdfAttachment({ name: 'photo.png', type: '' })).toBe(false);
  });
});

describe('mobile upload MIME normalization', () => {
  it('accepts the Android image/jpg MIME type', () => {
    expect(isSupportedMobileLeadAttachment({ name: 'IMG_001.jpg', type: 'image/jpg' })).toBe(true);
  });

  it('allows an iOS HEIC photo to be attempted but never uploaded unconverted', () => {
    expect(canAttemptMobileLeadAttachment({ name: 'IMG_002.HEIC', type: 'image/heic' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'IMG_002.HEIC', type: 'image/heic' })).toBe(false);
    expect(isConvertibleMobileLeadImage({ name: 'IMG_002.HEIC', type: 'image/heic' })).toBe(true);
  });

  it('allows a HEIF photo with a missing MIME type but never uploads it raw', () => {
    expect(canAttemptMobileLeadAttachment({ name: 'IMG_003.heif', type: '' })).toBe(true);
    expect(isSupportedMobileLeadAttachment({ name: 'IMG_003.heif', type: '' })).toBe(false);
  });

  it('rejects a Word document at the picker gate', () => {
    expect(
      canAttemptMobileLeadAttachment({
        name: 'brief.docx',
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toBe(false);
  });
});

describe('evaluateAttachmentDeleteAction', () => {
  const base = {
    attachmentId: 'file-1',
    isDeleting: false,
    canDeleteEntityFiles: true,
    canDeleteVaultFiles: true,
    existingEntityIds: ['file-1'],
    existingVaultIds: ['file-1'],
  };

  it('returns busy for entity and vault deletion while another delete is running', () => {
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'entity', isDeleting: true })).toEqual({ action: 'busy' });
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'vault', isDeleting: true })).toEqual({ action: 'busy' });
  });

  it('fails closed when entity or vault delete permission is unavailable', () => {
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'entity', canDeleteEntityFiles: false })).toEqual({
      action: 'permission_unavailable',
      title: 'Delete unavailable',
      description: 'Your delete permission could not be confirmed. Reopen the file and try again.',
    });
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'vault', canDeleteVaultFiles: false })).toEqual({
      action: 'permission_unavailable',
      title: 'Delete unavailable',
      description: 'Your delete permission could not be confirmed. Reopen the file and try again.',
    });
  });

  it('reports stale entity and vault rows as not_found', () => {
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'entity', existingEntityIds: [] })).toEqual({
      action: 'not_found',
      title: 'Delete failed',
      description: 'This attachment is no longer in the list.',
    });
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'vault', existingVaultIds: [] })).toEqual({
      action: 'not_found',
      title: 'Delete failed',
      description: 'This attachment is no longer in the list.',
    });
  });

  it('proceeds only when permission and current row are both confirmed', () => {
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'entity' })).toEqual({ action: 'proceed' });
    expect(evaluateAttachmentDeleteAction({ ...base, kind: 'vault' })).toEqual({ action: 'proceed' });
  });
});
