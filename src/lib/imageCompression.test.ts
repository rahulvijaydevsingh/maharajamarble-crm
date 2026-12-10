import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImageFile } from '@/lib/imageCompression';

type CanvasCall =
  | { type: 'fillStyle'; value: string }
  | { type: 'fillRect'; x: number; y: number; width: number; height: number }
  | { type: 'drawImage'; width: number; height: number };

let imageWidth = 100;
let imageHeight = 100;
let imageShouldFail = false;
let bytesPerPixel = 0.4;
let canvasCalls: CanvasCall[] = [];
let qualityCalls: number[] = [];
let dimensionsSeen: Array<{ width: number; height: number }> = [];
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let mockCanvas: HTMLCanvasElement;

function makeFile(name: string, content: string, type: string): File {
  return new File([content], name, { type, lastModified: 1_700_000_000_000 });
}

function installImageAndCanvasMocks() {
  canvasCalls = [];
  qualityCalls = [];
  dimensionsSeen = [];
  createObjectURL = vi.fn(() => 'blob:mock-image');
  revokeObjectURL = vi.fn();
  let currentFillStyle = '';

  const context = {
    set fillStyle(value: string) {
      currentFillStyle = value;
      canvasCalls.push({ type: 'fillStyle', value });
    },
    get fillStyle() {
      return currentFillStyle;
    },
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
      canvasCalls.push({ type: 'fillRect', x, y, width, height });
    }),
    drawImage: vi.fn((_image: CanvasImageSource, _x: number, _y: number, width: number, height: number) => {
      canvasCalls.push({ type: 'drawImage', width, height });
    }),
  };
  const mockContext = context as unknown as CanvasRenderingContext2D;

  mockCanvas = {
    width: 0,
    height: 0,
    getContext: vi.fn((kind: string) => kind === '2d' ? mockContext : null),
    toBlob: vi.fn((callback: BlobCallback, mimeType?: string, quality?: number) => {
      const actualQuality = quality ?? 0.8;
      const width = mockCanvas.width;
      const height = mockCanvas.height;
      qualityCalls.push(actualQuality);
      dimensionsSeen.push({ width, height });
      const size = Math.max(1, Math.ceil(width * height * actualQuality * bytesPerPixel));
      callback(new Blob([new Uint8Array(size)], { type: mimeType ?? 'image/jpeg' }));
    }),
  } as unknown as HTMLCanvasElement;

  class MockImage {
    naturalWidth = imageWidth;
    naturalHeight = imageHeight;
    onload: ((this: GlobalEventHandlers, ev: Event) => unknown) | null = null;
    onerror: OnErrorEventHandler = null;
    private source = '';

    set src(value: string) {
      this.source = value;
      queueMicrotask(() => {
        if (imageShouldFail) {
          if (typeof this.onerror === 'function') {
            this.onerror.call(this as unknown as GlobalEventHandlers, new Event('error'));
          }
        } else {
          this.onload?.call(this as unknown as GlobalEventHandlers, new Event('load'));
        }
      });
    }

    get src() {
      return this.source;
    }
  }

  vi.stubGlobal('Image', MockImage as unknown as typeof Image);
  vi.stubGlobal('document', {
    createElement: vi.fn((tagName: string) => {
      if (tagName !== 'canvas') throw new Error(`Unexpected element requested: ${tagName}`);
      return mockCanvas;
    }),
  });
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('compressImageFile', () => {
  it('paints transparent pixels white before drawing the source image', async () => {
    imageWidth = 320;
    imageHeight = 200;
    imageShouldFail = false;
    bytesPerPixel = 0.4;
    installImageAndCanvasMocks();

    await compressImageFile(makeFile('transparent.png', 'png-data', 'image/png'));

    const whiteIndex = canvasCalls.findIndex((call) => call.type === 'fillStyle' && call.value === '#ffffff');
    const fillIndex = canvasCalls.findIndex((call) => call.type === 'fillRect');
    const drawIndex = canvasCalls.findIndex((call) => call.type === 'drawImage');
    expect(canvasCalls[fillIndex]).toEqual({ type: 'fillRect', x: 0, y: 0, width: 320, height: 200 });
    expect(fillIndex).toBeGreaterThan(whiteIndex);
    expect(drawIndex).toBeGreaterThan(fillIndex);
  });

  it('uses standard 1024px / 200 KiB output and renames PNG and HEIC to JPG', async () => {
    imageWidth = 4000;
    imageHeight = 3000;
    imageShouldFail = false;
    bytesPerPixel = 0.4;
    installImageAndCanvasMocks();

    for (const [name, mime] of [['site.png', 'image/png'], ['site.heic', 'image/heic']] as const) {
      const result = await compressImageFile(makeFile(name, 'original', mime));
      expect(result.type).toBe('image/jpeg');
      expect(result.name).toBe(name.replace(/\.[^.]+$/, '.jpg'));
      expect(result.size).toBeLessThanOrEqual(200 * 1024);
    }
    expect(dimensionsSeen[0]).toEqual({ width: 1024, height: 768 });
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('uses whatsapp_media 1600px / 500 KiB output', async () => {
    imageWidth = 3200;
    imageHeight = 1600;
    imageShouldFail = false;
    bytesPerPixel = 0.4;
    installImageAndCanvasMocks();

    const result = await compressImageFile(makeFile('whatsapp.png', 'image', 'image/png'), {
      maxDimension: 1600,
      maxSizeBytes: 500 * 1024,
    });
    expect(dimensionsSeen[0]).toEqual({ width: 1600, height: 800 });
    expect(result.type).toBe('image/jpeg');
    expect(result.size).toBeLessThanOrEqual(500 * 1024);
  });

  it('retries lower quality and downscales dimensions while oversized', async () => {
    imageWidth = 1000;
    imageHeight = 500;
    imageShouldFail = false;
    bytesPerPixel = 0.3;
    installImageAndCanvasMocks();

    const result = await compressImageFile(makeFile('retry.png', 'image', 'image/png'), {
      maxDimension: 1000,
      maxSizeBytes: 50 * 1024,
      initialQuality: 0.8,
    });
    expect(qualityCalls).toContain(0.4);
    expect(qualityCalls.length).toBeGreaterThan(5);
    expect(new Set(dimensionsSeen.map((size) => size.width)).size).toBeGreaterThan(1);
    expect(result.size).toBeLessThanOrEqual(50 * 1024);
  });

  it('revokes object URLs exactly once on success and error', async () => {
    imageWidth = 20;
    imageHeight = 20;
    bytesPerPixel = 0.1;
    imageShouldFail = false;
    installImageAndCanvasMocks();

    await compressImageFile(makeFile('success.jpg', 'image', 'image/jpeg'));
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-image');

    imageShouldFail = true;
    installImageAndCanvasMocks();
    await compressImageFile(makeFile('error.jpg', 'image', 'image/jpeg'));
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-image');
  });

  it('returns the original file and logs the corrected warning on Image.onerror', async () => {
    imageWidth = 100;
    imageHeight = 100;
    imageShouldFail = true;
    installImageAndCanvasMocks();
    const original = makeFile('original.heic', 'original-image-bytes', 'image/heic');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await compressImageFile(original);

    expect(result).toBe(original);
    expect(warn).toHaveBeenCalledWith(
      'Image compression failed; using original image.',
      expect.any(Error),
    );
    expect(warn.mock.calls[0][0]).not.toContain('Attendance');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});
