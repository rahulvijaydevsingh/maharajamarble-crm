import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  compressImageFile: vi.fn(),
}));

vi.mock('@/lib/imageCompression', () => ({
  compressImageFile: mocks.compressImageFile,
}));

import {
  isPreparedAttachment,
  normalizeCanonicalMimeType,
  prepareAttachmentFile,
} from '@/lib/attachmentPreparation';

function makeFile(name: string, content: string, type: string): File {
  return new File([content], name, { type, lastModified: 1_700_000_000_000 });
}

/** The encoder always answers with a JPEG. */
function compressedJpeg(name = 'photo.jpg', content = 'compressed-bytes'): File {
  return new File([content], name, { type: 'image/jpeg', lastModified: 1_700_000_000_000 });
}

describe('normalizeCanonicalMimeType', () => {
  it('normalizes the Android image/jpg type', () => {
    expect(normalizeCanonicalMimeType('image/jpg')).toBe('image/jpeg');
  });

  it('strips a charset parameter and lowercases the type', () => {
    expect(normalizeCanonicalMimeType('IMAGE/JPEG; charset=binary')).toBe('image/jpeg');
  });

  it('resolves a missing type from the extension', () => {
    expect(normalizeCanonicalMimeType('', 'site.JPG')).toBe('image/jpeg');
    expect(normalizeCanonicalMimeType(undefined, 'photo.png')).toBe('image/png');
    expect(normalizeCanonicalMimeType('application/octet-stream', 'statement.pdf')).toBe('application/pdf');
    expect(normalizeCanonicalMimeType('application/octet-stream', 'photo.heic')).toBe('image/heic');
  });

  it('keeps an unknown type when there is no usable extension', () => {
    expect(normalizeCanonicalMimeType('text/html', 'page.html')).toBe('text/html');
    expect(normalizeCanonicalMimeType('', 'noextension')).toBe('');
  });
});

describe('prepareAttachmentFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The default mock mimics the encoder falling back to the original file.
    mocks.compressImageFile.mockImplementation(async (file: File) => file);
  });

  it('compresses a JPEG with the standard preset', async () => {
    mocks.compressImageFile.mockResolvedValueOnce(compressedJpeg());
    const result = await prepareAttachmentFile(makeFile('site.jpg', 'raw', 'image/jpeg'), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 10 * 1024 * 1024,
      compressionPreset: 'standard',
    });

    expect(mocks.compressImageFile).toHaveBeenCalledTimes(1);
    expect(mocks.compressImageFile).toHaveBeenCalledWith(
      expect.anything(),
      { maxDimension: 1024, maxSizeBytes: 200 * 1024 },
    );
    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.canonicalMime).toBe('image/jpeg');
    expect(result.wasCompressed).toBe(true);
    expect(result.file.type).toBe('image/jpeg');
  });

  it('compresses a PNG with the whatsapp_media preset', async () => {
    mocks.compressImageFile.mockResolvedValueOnce(compressedJpeg('site.jpg'));
    const result = await prepareAttachmentFile(makeFile('site.png', 'raw', 'image/png'), {
      allowedMimes: ['image/jpeg', 'image/png'],
      maxBytes: 10 * 1024 * 1024,
      compressionPreset: 'whatsapp_media',
    });

    expect(mocks.compressImageFile).toHaveBeenCalledWith(
      expect.anything(),
      { maxDimension: 1600, maxSizeBytes: 500 * 1024 },
    );
    expect(result.ok).toBe(true);
  });

  it('compresses a WebP with the standard preset', async () => {
    mocks.compressImageFile.mockResolvedValueOnce(compressedJpeg());
    const result = await prepareAttachmentFile(makeFile('site.webp', 'raw', 'image/webp'), {
      allowedMimes: ['image/jpeg', 'image/webp'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(mocks.compressImageFile).toHaveBeenCalledWith(
      expect.anything(),
      { maxDimension: 1024, maxSizeBytes: 200 * 1024 },
    );
    expect(result.ok).toBe(true);
  });

  it('never re-encodes a GIF, so the animation survives', async () => {
    const result = await prepareAttachmentFile(makeFile('loop.gif', 'raw', 'image/gif'), {
      allowedMimes: ['image/gif'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(mocks.compressImageFile).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.canonicalMime).toBe('image/gif');
    expect(result.wasCompressed).toBe(false);
  });

  it('normalizes the Android image/jpg type even when the encoder falls back', async () => {
    const result = await prepareAttachmentFile(makeFile('IMG_001.jpg', 'raw', 'image/jpg'), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.canonicalMime).toBe('image/jpeg');
    expect(result.file.type).toBe('image/jpeg');
    expect(result.file.name).toBe('IMG_001.jpg');
  });

  it('resolves a missing or generic type from the extension', async () => {
    const withoutType = await prepareAttachmentFile(makeFile('site.png', 'raw', ''), {
      allowedMimes: ['image/png'],
      maxBytes: 10 * 1024 * 1024,
    });
    expect(withoutType.ok).toBe(true);
    if (withoutType.ok) expect(withoutType.canonicalMime).toBe('image/png');

    const generic = await prepareAttachmentFile(
      makeFile('site.png', 'raw', 'application/octet-stream'),
      { allowedMimes: ['image/png'], maxBytes: 10 * 1024 * 1024 },
    );
    expect(generic.ok).toBe(true);
    if (generic.ok) expect(generic.canonicalMime).toBe('image/png');
  });

  it('accepts a converted HEIC photo as a JPEG', async () => {
    mocks.compressImageFile.mockResolvedValueOnce(compressedJpeg('IMG_0001.jpg'));
    const result = await prepareAttachmentFile(makeFile('IMG_0001.heic', 'heic-bytes', 'image/heic'), {
      allowedMimes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      maxBytes: 10 * 1024 * 1024,
      compressionPreset: 'standard',
    });

    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.canonicalMime).toBe('image/jpeg');
    expect(result.file.type).toBe('image/jpeg');
    expect(result.file.name).toBe('IMG_0001.jpg');
  });

  it('fails closed when a HEIC photo cannot be decoded', async () => {
    const result = await prepareAttachmentFile(makeFile('IMG_0001.heic', 'heic-bytes', 'image/heic'), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('HEIC_CONVERSION_FAILED');
    expect(result.message).toContain('could not be converted');
  });

  it('fails closed when a HEIC file only carries the extension', async () => {
    const result = await prepareAttachmentFile(makeFile('IMG_0001.heic', 'heic-bytes', ''), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('HEIC_CONVERSION_FAILED');
  });

  it('rejects a prepared file that is still larger than the limit', async () => {
    mocks.compressImageFile.mockResolvedValueOnce(
      new File([new Uint8Array(64 * 1024)], 'photo.jpg', { type: 'image/jpeg' }),
    );
    const result = await prepareAttachmentFile(makeFile('photo.jpg', 'raw', 'image/jpeg'), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 32 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('TOO_LARGE');
    expect(result.message).toContain('32 KB');
  });

  it('rejects an empty file before anything else', async () => {
    const result = await prepareAttachmentFile(makeFile('empty.jpg', '', 'image/jpeg'), {
      allowedMimes: ['image/jpeg'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('EMPTY_FILE');
    expect(mocks.compressImageFile).not.toHaveBeenCalled();
  });

  it('passes a real PDF through unchanged', async () => {
    const pdf = makeFile('quotation.pdf', '%PDF-1.7\nbody', 'application/pdf');
    const result = await prepareAttachmentFile(pdf, {
      allowedMimes: ['application/pdf'],
      maxBytes: 10 * 1024 * 1024,
      verifyPdfMagicBytes: true,
    });

    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.wasCompressed).toBe(false);
    expect(result.canonicalMime).toBe('application/pdf');
    expect(result.file).toBe(pdf);
    expect(mocks.compressImageFile).not.toHaveBeenCalled();
  });

  it('rejects a spoofed PDF', async () => {
    const result = await prepareAttachmentFile(
      makeFile('spoof.pdf', '<html>not a pdf</html>', 'application/pdf'),
      {
        allowedMimes: ['application/pdf'],
        maxBytes: 10 * 1024 * 1024,
        verifyPdfMagicBytes: true,
      },
    );

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('INVALID_PDF');
  });

  it('rejects a type that is not on the allowlist', async () => {
    const result = await prepareAttachmentFile(makeFile('page.html', '<html></html>', 'text/html'), {
      allowedMimes: ['image/jpeg', 'application/pdf'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('UNSUPPORTED_TYPE');
  });

  it('accepts a non-image document on its extension', async () => {
    const result = await prepareAttachmentFile(makeFile('quote.xlsx', 'sheet-bytes', ''), {
      allowedMimes: ['image/jpeg', 'application/pdf'],
      allowedExtensions: ['xlsx', 'pdf'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(true);
    if (!isPreparedAttachment(result)) return;
    expect(result.canonicalMime).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });

  it('never accepts an image on its extension alone', async () => {
    const result = await prepareAttachmentFile(makeFile('payload.jpg', 'raw', 'text/html'), {
      allowedMimes: ['image/jpeg'],
      allowedExtensions: ['jpg'],
      maxBytes: 10 * 1024 * 1024,
    });

    expect(result.ok).toBe(false);
    if (isPreparedAttachment(result)) return;
    expect(result.code).toBe('UNSUPPORTED_TYPE');
  });
});
