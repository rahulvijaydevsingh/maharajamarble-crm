import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coordinatesToPlusCode, decodePlusCode, decodePlusCodeCenter, extractExifCapturedAt, extractGPSFromExif, getGoogleMapsUrlFromPlusCode, isValidPlusCodeFormat, parseExifDateTimeOriginal } from "./plusCode";

describe("decodePlusCode and Google Maps links", () => {
  it("round trips coordinates within grid precision", () => {
    const code = coordinatesToPlusCode(30.7046, 76.7179);
    const decoded = decodePlusCode(code);
    expect(decoded).not.toBeNull();
    expect(Math.abs((decoded?.lat ?? 0) - 30.7046)).toBeLessThan(0.001);
    expect(Math.abs((decoded?.lng ?? 0) - 76.7179)).toBeLessThan(0.001);
  });
  it("rejects short or malformed codes", () => {
    expect(decodePlusCode("PRP9+2V")).toBeNull();
    expect(decodePlusCode("invalid")).toBeNull();
    expect(decodePlusCode(null)).toBeNull();
  });
  it("formats Google Maps URL", () => {
    expect(getGoogleMapsUrlFromPlusCode("7JWRPRP9+2V")).toBe(
      "https://www.google.com/maps/search/?api=1&query=7JWRPRP9%2B2V",
    );
    expect(getGoogleMapsUrlFromPlusCode("short+2v")).toBeNull();
  });
});


describe("Plus Code utilities (Slice 1B)", () => {
  it("formats full and short Plus Code search URLs with optional locality text", () => {
    expect(getGoogleMapsUrlFromPlusCode("8J2QWV24+2W")).toBe(
      "https://www.google.com/maps/search/?api=1&query=8J2QWV24%2B2W",
    );
    expect(getGoogleMapsUrlFromPlusCode("VRF8+5Q Ludhiana, Punjab")).toBe(
      "https://www.google.com/maps/search/?api=1&query=VRF8%2B5Q%20Ludhiana%2C%20Punjab",
    );
    expect(getGoogleMapsUrlFromPlusCode("  ")).toBeNull();
    expect(getGoogleMapsUrlFromPlusCode(null)).toBeNull();
  });

  it("validates full and short Plus Code token formats", () => {
    expect(isValidPlusCodeFormat("8J2QWV24+2W")).toBe(true);
    expect(isValidPlusCodeFormat("VRF8+5Q Ludhiana")).toBe(true);
    expect(isValidPlusCodeFormat("invalid-code")).toBe(false);
    expect(isValidPlusCodeFormat("8J2QWV24+")).toBe(false);
    expect(isValidPlusCodeFormat("")).toBe(false);
  });

  it("decodes a full Plus Code for the Ludhiana coordinate area", () => {
    const decoded = decodePlusCodeCenter("8J2QWV24+2W");
    expect(decoded).not.toBeNull();
    expect(decoded!.lat).toBeGreaterThan(30.89);
    expect(decoded!.lat).toBeLessThan(30.91);
    expect(decoded!.lng).toBeGreaterThan(75.84);
    expect(decoded!.lng).toBeLessThan(75.87);
  });

  it("does not decode a short/local Plus Code without a reference area", () => {
    expect(decodePlusCodeCenter("VRF8+5Q")).toBeNull();
    expect(decodePlusCodeCenter("")).toBeNull();
  });

  it("decodes the earlier full token to its actual OLC coordinate range", () => {
    const decoded = decodePlusCodeCenter("8J2VVRF8+5Q");
    expect(decoded).not.toBeNull();
    expect(decoded!.lat).toBeGreaterThan(30.8);
    expect(decoded!.lat).toBeLessThan(31.0);
    expect(decoded!.lng).toBeGreaterThan(77.7);
    expect(decoded!.lng).toBeLessThan(77.9);
  });
});

/**
 * Node has no `FileReader`, so the browser reader is replaced by a minimal
 * stand-in that resolves the same ArrayBuffer.
 */
class FakeFileReader {
  result: ArrayBuffer | null = null;
  onload: ((event: { target: { result: ArrayBuffer } }) => void) | null = null;
  onerror: (() => void) | null = null;

  readAsArrayBuffer(file: Blob): void {
    void file.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onload?.({ target: { result: buffer } });
    });
  }
}

/**
 * Builds a minimal JPEG whose Exif APP1 segment carries a
 * `DateTimeOriginal` (0x9003) tag inside the Exif SubIFD.
 *
 * The layout is the real one: a little-endian TIFF header, an IFD0 that
 * points at the Exif SubIFD through 0x8769, and the ASCII date value stored
 * OUTSIDE the four inline bytes - so the reader has to resolve a TIFF
 * relative offset.
 */
function buildJpegWithDateTimeOriginal(value: string, includeSubIfdNextOffset: boolean = true): File {
  const bytes: number[] = [];
  const pushByte = (byte: number) => bytes.push(byte & 0xff);
  const pushU16LE = (v: number) => {
    pushByte(v);
    pushByte(v >> 8);
  };
  const pushU32LE = (v: number) => {
    pushByte(v);
    pushByte(v >> 8);
    pushByte(v >> 16);
    pushByte(v >>> 24);
  };

  // SOI
  pushByte(0xff);
  pushByte(0xd8);
  // APP1 marker
  pushByte(0xff);
  pushByte(0xe1);
  // Segment length, filled in later (big endian).
  const lengthOffset = bytes.length;
  pushByte(0);
  pushByte(0);
  // "Exif\0\0"
  const exifMarker = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  exifMarker.forEach(pushByte);

  const tiffStart = bytes.length;
  // TIFF header: little endian, magic 42, offset of IFD0 = 8.
  pushByte(0x49);
  pushByte(0x49);
  pushU16LE(42);
  pushU32LE(8);

  // IFD0: one entry - the Exif SubIFD pointer (0x8769), type LONG.
  pushU16LE(1);
  pushU16LE(0x8769);
  pushU16LE(4);
  pushU32LE(1);
  pushU32LE(26); // SubIFD offset, relative to the TIFF header.
  pushU32LE(0); // no next IFD

  // Exif SubIFD: one entry - DateTimeOriginal (0x9003), type ASCII.
  pushU16LE(1);
  pushU16LE(0x9003);
  pushU16LE(2);
  const text = value + "\u0000";
  pushU32LE(text.length);
  pushU32LE(includeSubIfdNextOffset ? 44 : 40); // value offset, relative to the TIFF header.
  if (includeSubIfdNextOffset) pushU32LE(0); // no next IFD

  for (let i = 0; i < text.length; i += 1) pushByte(text.charCodeAt(i));

  const payloadLength = bytes.length - (lengthOffset + 2);
  const segmentLength = payloadLength + 2;
  bytes[lengthOffset] = (segmentLength >> 8) & 0xff;
  bytes[lengthOffset + 1] = segmentLength & 0xff;

  // EOI
  pushByte(0xff);
  pushByte(0xd9);

  return new File([new Uint8Array(bytes)], "visit.jpg", { type: "image/jpeg" });
}

function buildJpegWithGps(littleEndian: boolean, xmpFirst = false): File {
  const tiff = new Uint8Array(182);
  const view = new DataView(tiff.buffer);
  const writeU16 = (offset: number, value: number) => view.setUint16(offset, value, littleEndian);
  const writeU32 = (offset: number, value: number) => view.setUint32(offset, value, littleEndian);

  view.setUint8(0, littleEndian ? 0x49 : 0x4d);
  view.setUint8(1, littleEndian ? 0x49 : 0x4d);
  writeU16(2, 42);
  writeU32(4, 8);

  // IFD0 points to the Exif SubIFD and GPS IFD.
  writeU16(8, 2);
  writeU16(10, 0x8769); writeU16(12, 4); writeU32(14, 1); writeU32(18, 38);
  writeU16(22, 0x8825); writeU16(24, 4); writeU32(26, 1); writeU32(30, 80);
  writeU32(34, 0);

  // Exif SubIFD carries DateTimeOriginal, stored out-of-line.
  writeU16(38, 1);
  writeU16(40, 0x9003); writeU16(42, 2);
  const dateText = new TextEncoder().encode("2026:12:14 12:00:00\u0000");
  writeU32(44, dateText.length);
  writeU32(48, 56);
  writeU32(52, 0);
  tiff.set(dateText, 56);

  // GPS IFD: latitude/longitude refs and three unsigned rational values each.
  writeU16(80, 4);
  writeU16(82, 0x0001); writeU16(84, 2); writeU32(86, 2);
  view.setUint8(90, 0x4e); view.setUint8(91, 0);
  writeU16(94, 0x0002); writeU16(96, 5); writeU32(98, 3); writeU32(102, 134);
  writeU16(106, 0x0003); writeU16(108, 2); writeU32(110, 2);
  view.setUint8(114, 0x45); view.setUint8(115, 0);
  writeU16(118, 0x0004); writeU16(120, 5); writeU32(122, 3); writeU32(126, 158);
  writeU32(130, 0);

  const rationals = (offset: number, values: number[]) => {
    values.forEach((value, index) => {
      writeU32(offset + index * 8, value);
      writeU32(offset + index * 8 + 4, 1);
    });
  };
  rationals(134, [30, 42, 10]);
  rationals(158, [76, 43, 12]);

  const app1 = (payload: Uint8Array): number[] => {
    const length = payload.length + 2;
    return [0xff, 0xe1, (length >> 8) & 0xff, length & 0xff, ...payload];
  };
  const exifPayload = new Uint8Array(6 + tiff.length);
  exifPayload.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0);
  exifPayload.set(tiff, 6);
  const xmpPayload = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\u0000<x:xmpmeta/>");
  const bytes = [
    0xff, 0xd8,
    ...(xmpFirst ? app1(xmpPayload) : []),
    ...app1(exifPayload),
    0xff, 0xd9,
  ];
  return new File([new Uint8Array(bytes)], "gps.jpg", { type: "image/jpeg" });
}

describe("EXIF capture time parsing", () => {
  beforeEach(() => {
    vi.stubGlobal("FileReader", FakeFileReader);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the EXIF timestamp as DEVICE LOCAL time", () => {
    const expected = new Date(2026, 11, 10, 10, 0, 0).getTime();
    expect(parseExifDateTimeOriginal("2026:12:10 10:00:00")).toBe(expected);
  });

  it("rejects an impossible calendar date instead of rolling it over", () => {
    // 30 February would silently become 2 March in JavaScript.
    expect(parseExifDateTimeOriginal("2026:02:30 10:00:00")).toBeNull();
    expect(parseExifDateTimeOriginal("2026:13:01 10:00:00")).toBeNull();
    expect(parseExifDateTimeOriginal("not-a-date")).toBeNull();
    expect(parseExifDateTimeOriginal("")).toBeNull();
  });

  it("reads DateTimeOriginal out of the Exif SubIFD of a JPEG", async () => {
    const file = buildJpegWithDateTimeOriginal("2026:12:10 10:00:00");
    const capturedAt = await extractExifCapturedAt(file);
    expect(capturedAt).not.toBeNull();
    expect(capturedAt).toBe(new Date(2026, 11, 10, 10, 0, 0).getTime());
  });

  it("reads DateTimeOriginal when the Exif SubIFD ends exactly at tiffEnd", async () => {
    const file = buildJpegWithDateTimeOriginal("2026:12:10 10:00:00", false);
    await expect(extractExifCapturedAt(file)).resolves.toBe(new Date(2026, 11, 10, 10, 0, 0).getTime());
  });

  it("returns null for a photo without any EXIF block", async () => {
    const plain = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "plain.jpg", { type: "image/jpeg" });
    await expect(extractExifCapturedAt(plain)).resolves.toBeNull();
    await expect(extractGPSFromExif(plain)).resolves.toBeNull();
  });

  it.each([true, false])("reads GPS and DateTimeOriginal in %s byte order", async (littleEndian) => {
    const file = buildJpegWithGps(littleEndian);
    const gps = await extractGPSFromExif(file);
    expect(gps).not.toBeNull();
    expect(gps?.latitude).toBeCloseTo(30 + 42 / 60 + 10 / 3600, 8);
    expect(gps?.longitude).toBeCloseTo(76 + 43 / 60 + 12 / 3600, 8);
    await expect(extractExifCapturedAt(file)).resolves.toBe(new Date(2026, 11, 14, 12, 0, 0).getTime());
  });

  it("skips an XMP-first APP1 segment and continues to the following EXIF APP1", async () => {
    const file = buildJpegWithGps(true, true);
    await expect(extractGPSFromExif(file)).resolves.toMatchObject({ latitude: expect.any(Number), longitude: expect.any(Number) });
    await expect(extractExifCapturedAt(file)).resolves.toBe(new Date(2026, 11, 14, 12, 0, 0).getTime());
  });

  it("returns null for zero-byte and truncated APP1 JPEGs without throwing", async () => {
    const empty = new File([], "empty.jpg", { type: "image/jpeg" });
    const truncated = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x80, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00])], "truncated.jpg", { type: "image/jpeg" });
    await expect(extractGPSFromExif(empty)).resolves.toBeNull();
    await expect(extractExifCapturedAt(empty)).resolves.toBeNull();
    await expect(extractGPSFromExif(truncated)).resolves.toBeNull();
    await expect(extractExifCapturedAt(truncated)).resolves.toBeNull();
  });

  it("fails closed after 5s when the FileReader never fires, and detaches its handlers", async () => {
    // An Android WebView glitch can leave `readAsArrayBuffer` hanging with no
    // onload/onerror/onabort. The EXIF walker must give up after its timeout
    // instead of leaving the visit flow pending forever.
    class HungFileReader {
      result: ArrayBuffer | null = null;
      aborted = false;
      abort(): void {
        this.aborted = true;
      }
      onload: ((event: unknown) => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      readAsArrayBuffer(_file: Blob): void {
        // Intentionally fires no event.
      }
    }
    const createdReaders: HungFileReader[] = [];
    class TrackedHungFileReader extends HungFileReader {
      constructor() {
        super();
        createdReaders.push(this);
      }
    }

    vi.useFakeTimers();
    vi.stubGlobal("FileReader", TrackedHungFileReader);
    try {
      const plain = new File([new Uint8Array([0xff, 0xd8])], "hung.jpg", { type: "image/jpeg" });
      const pending = extractGPSFromExif(plain);
      let settled = false;
      void Promise.resolve(pending).finally(() => { settled = true; });

      // Just before the 5s timeout the promise is still pending.
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).toBe(false);

      // The 5000ms tick resolves fail-closed with no GPS fix.
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeNull();
      expect(settled).toBe(true);

      // The timer cleanup detached every handler, so a late reader event can
      // never re-resolve the already-settled promise.
      expect(createdReaders.length).toBeGreaterThan(0);
      for (const reader of createdReaders) {
        expect(reader.aborted).toBe(true);
        expect(reader.onload).toBeNull();
        expect(reader.onerror).toBeNull();
        expect(reader.onabort).toBeNull();
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
