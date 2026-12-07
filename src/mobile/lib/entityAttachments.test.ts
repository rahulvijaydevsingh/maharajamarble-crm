import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  storageUpload: vi.fn(),
  storageRemove: vi.fn(),
  insert: vi.fn(),
  authGetUser: vi.fn(),
  profileMaybeSingle: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: mocks.authGetUser },
    storage: { from: vi.fn(() => ({ upload: mocks.storageUpload, remove: mocks.storageRemove })) },
    from: vi.fn((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: () => mocks.profileMaybeSingle() }),
          }),
        };
      }
      return { insert: mocks.insert };
    }),
  },
}));

import {
  buildMobileAttachmentBatchToast,
  buildEntityAttachmentPath,
  sanitizeAttachmentFileName,
  uploadMobileEntityAttachmentFile,
  uploadMobileEntityAttachmentFiles,
} from '@/mobile/lib/entityAttachments';

function makeFile(name: string, content: string, type: string): File {
  return Object.assign(new Blob([content], { type }), { name, lastModified: Date.now() }) as File;
}

describe('shared mobile entity attachment uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageUpload.mockResolvedValue({ error: null });
    mocks.storageRemove.mockResolvedValue({ error: null });
    mocks.insert.mockResolvedValue({ error: null });
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    mocks.profileMaybeSingle.mockResolvedValue({ data: { full_name: 'Mandeep singh' }, error: null });
  });

  it('builds separate lead and professional storage paths', () => {
    expect(buildEntityAttachmentPath('lead', 'lead-1', makeFile('site photo.jpg', 'x', 'image/jpeg')))
      .toMatch(/^lead\/lead-1\/[a-zA-Z0-9-]+-site-photo\.jpg$/);
    expect(buildEntityAttachmentPath('professional', 'pro-1', makeFile('portfolio.pdf', '%PDF-1.7', 'application/pdf')))
      .toMatch(/^professional\/pro-1\/[a-zA-Z0-9-]+-portfolio\.pdf$/);
  });

  it('writes common attachment columns with a safe staff name', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType: 'professional',
      entityId: 'pro-1',
      file: makeFile('photo.jpg', 'image-bytes', 'image/jpeg'),
      uploadedBy: 'Mandeep singh',
    });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      entity_type: 'professional', entity_id: 'pro-1', file_name: 'photo.jpg',
      mime_type: 'image/jpeg', file_size: 11, uploaded_by: 'Mandeep singh', storage_missing: false,
    }));
  });

  it('tries orphan cleanup best-effort and rethrows the original insert error', async () => {
    const insertError = new Error('metadata insert failed');
    mocks.insert.mockResolvedValue({ error: insertError });
    mocks.storageRemove.mockRejectedValue(new Error('admin-only Storage delete'));
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1', file: makeFile('site.jpg', 'image-bytes', 'image/jpeg'),
      uploadedBy: 'Mandeep singh',
    })).rejects.toBe(insertError);
    expect(mocks.storageRemove).toHaveBeenCalledWith([mocks.storageUpload.mock.calls[0][0]]);
  });

  it('continues a batch after one file fails', async () => {
    mocks.insert.mockResolvedValueOnce({ error: new Error('first insert failed') }).mockResolvedValueOnce({ error: null });
    const result = await uploadMobileEntityAttachmentFiles({
      entityType: 'lead', entityId: 'lead-1',
      files: [makeFile('first.jpg', 'first', 'image/jpeg'), makeFile('second.jpg', 'second', 'image/jpeg')],
      uploadedBy: 'Mandeep singh',
    });
    expect(result).toEqual({ uploaded: 1, failed: 1 });
    expect(mocks.storageUpload).toHaveBeenCalledTimes(2);
  });

  it('blocks a spoofed PDF before Storage upload', async () => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('spoof.pdf', '<html>not a pdf</html>', 'application/pdf'),
      uploadedBy: 'Mandeep singh',
    })).rejects.toThrow('This is not a valid PDF document.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });
});

describe('the customer vault isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageUpload.mockResolvedValue({ error: null });
    mocks.storageRemove.mockResolvedValue({ error: null });
    mocks.insert.mockResolvedValue({ error: null });
  });

  it('refuses a customer attachment at runtime', async () => {
    const customerFile = makeFile('photo.jpg', 'image-bytes', 'image/jpeg');

    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'customer' as unknown as 'lead',
      entityId: 'customer-1',
      file: customerFile,
      uploadedBy: 'Mandeep singh',
    })).rejects.toThrow('Only lead and professional attachments use this uploader.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });

  it('fails the whole batch for a customer without touching Storage', async () => {
    const result = await uploadMobileEntityAttachmentFiles({
      entityType: 'customer' as unknown as 'lead',
      entityId: 'customer-1',
      files: [makeFile('photo.jpg', 'image-bytes', 'image/jpeg')],
      uploadedBy: 'Mandeep singh',
    });
    expect(result).toEqual({ uploaded: 0, failed: 1 });
    expect(mocks.storageUpload).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe('INVARIANT-04 staff attribution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageUpload.mockResolvedValue({ error: null });
    mocks.storageRemove.mockResolvedValue({ error: null });
    mocks.insert.mockResolvedValue({ error: null });
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    mocks.profileMaybeSingle.mockResolvedValue({ data: { full_name: 'Mandeep singh' }, error: null });
  });

  it.each([
    'System',
    'Staff',
    'Unknown',
    'mandeep@example.com',
    '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  ])('refuses the unsafe attribution "%s" before any Storage upload', async (unsafeName) => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead',
      entityId: 'lead-1',
      file: makeFile('photo.jpg', 'image-bytes', 'image/jpeg'),
      uploadedBy: unsafeName,
    })).rejects.toThrow('A valid staff full name is required to upload attachments.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('resolves the attribution from the staff profile when it is not supplied', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType: 'lead',
      entityId: 'lead-1',
      file: makeFile('photo.jpg', 'image-bytes', 'image/jpeg'),
    });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      uploaded_by: 'Mandeep singh',
    }));
  });

  it('fails closed when the staff profile has no usable full name', async () => {
    mocks.profileMaybeSingle.mockResolvedValue({ data: { full_name: null }, error: null });
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead',
      entityId: 'lead-1',
      file: makeFile('photo.jpg', 'image-bytes', 'image/jpeg'),
    })).rejects.toThrow('Your staff profile needs a valid full name before files can be uploaded.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });
});

describe('the canonical upload MIME type', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageUpload.mockResolvedValue({ error: null });
    mocks.storageRemove.mockResolvedValue({ error: null });
    mocks.insert.mockResolvedValue({ error: null });
  });

  it('normalizes the Android image/jpg type on the object and on the row', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('IMG_001.jpg', 'image-bytes', 'image/jpg'),
      uploadedBy: 'Mandeep singh',
    });
    expect(mocks.storageUpload).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ contentType: 'image/jpeg' }),
    );
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ mime_type: 'image/jpeg' }));
  });

  it('infers the type from the extension when the browser reports none', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('statement.pdf', '%PDF-1.7\nbody', ''),
      uploadedBy: 'Mandeep singh',
    });
    expect(mocks.storageUpload).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ contentType: 'application/pdf' }),
    );
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ mime_type: 'application/pdf' }));
  });

  it('infers the type from the extension for a generic binary type', async () => {
    await uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('photo.jpg', 'image-bytes', 'application/octet-stream'),
      uploadedBy: 'Mandeep singh',
    });
    expect(mocks.storageUpload).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ contentType: 'image/jpeg' }),
    );
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ mime_type: 'image/jpeg' }));
  });

  it('rejects a type that is not on the upload allowlist', async () => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('page.html', '<html></html>', 'text/html'),
      uploadedBy: 'Mandeep singh',
    })).rejects.toThrow('Unsupported file format.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });

  it('rejects an empty file before any Storage upload', async () => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('empty.jpg', '', 'image/jpeg'),
      uploadedBy: 'Mandeep singh',
    })).rejects.toThrow('This file is empty and cannot be uploaded.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('rejects a renamed PDF that carries an image MIME type', async () => {
    await expect(uploadMobileEntityAttachmentFile({
      entityType: 'lead', entityId: 'lead-1',
      file: makeFile('spoof.pdf', '<html>not a pdf</html>', 'image/jpeg'),
      uploadedBy: 'Mandeep singh',
    })).rejects.toThrow('This is not a valid PDF document.');
    expect(mocks.storageUpload).not.toHaveBeenCalled();
  });
});

describe('sanitizeAttachmentFileName', () => {
  it('never produces a name the Storage policy rejects', () => {
    expect(sanitizeAttachmentFileName('...')).toBe('file');
    expect(sanitizeAttachmentFileName('foo..bar.pdf')).toBe('foo.bar.pdf');
    expect(sanitizeAttachmentFileName('🔥🔥🔥')).toBe('file');
  });

  it('keeps a normal name intact', () => {
    expect(sanitizeAttachmentFileName('site photo.jpg')).toBe('site-photo.jpg');
  });

  it('truncates a long name without leaving a trailing dot', () => {
    const sanitized = sanitizeAttachmentFileName(`${'a'.repeat(119)}.pdf`);
    expect(sanitized.length).toBeLessThanOrEqual(120);
    expect(sanitized.endsWith('.')).toBe(false);
  });
});

describe('buildMobileAttachmentBatchToast', () => {
  it('summarises a successful batch', () => {
    const toast = buildMobileAttachmentBatchToast({ uploaded: 2, failed: 0, skipped: [] });
    expect(toast.title).toBe('Files uploaded');
    expect(toast.description).toBe('2 uploaded.');
    expect(toast.variant).toBe('default');
  });

  it('reports the skipped files next to the uploaded ones', () => {
    const toast = buildMobileAttachmentBatchToast({
      uploaded: 1,
      failed: 0,
      skipped: [{
        name: 'empty.jpg',
        reason: 'empty file',
        message: 'This file is empty and cannot be uploaded.',
      }],
    });
    expect(toast.description).toBe('1 uploaded; 1 skipped.');
  });

  it('keeps the exact message when a single file was skipped', () => {
    const toast = buildMobileAttachmentBatchToast({
      uploaded: 0,
      failed: 0,
      skipped: [{
        name: 'brief.docx',
        reason: 'unsupported format',
        message: 'brief.docx is not a supported JPEG, PNG, WebP image, or PDF.',
      }],
    });
    expect(toast.title).toBe('No files uploaded');
    expect(toast.description).toBe('brief.docx is not a supported JPEG, PNG, WebP image, or PDF.');
    expect(toast.variant).toBe('destructive');
  });

  it('aggregates several skipped files into one short reason summary', () => {
    const toast = buildMobileAttachmentBatchToast({
      uploaded: 0,
      failed: 0,
      skipped: [
        { name: 'a.docx', reason: 'unsupported format', message: 'a' },
        { name: 'b.docx', reason: 'unsupported format', message: 'b' },
        { name: 'c.jpg', reason: 'empty file', message: 'c' },
      ],
    });
    expect(toast.description).toBe('3 files were skipped: unsupported format (2), empty file.');
    expect(toast.variant).toBe('destructive');
  });

  it('is destructive when nothing could be uploaded', () => {
    const toast = buildMobileAttachmentBatchToast({ uploaded: 0, failed: 2, skipped: [] });
    expect(toast.title).toBe('Upload failed');
    expect(toast.description).toBe('2 files could not be uploaded.');
    expect(toast.variant).toBe('destructive');
  });
});
