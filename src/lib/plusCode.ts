// Plus Code (Open Location Code) conversion utility
// Uses Google's Open Location Code algorithm

/**
 * Converts GPS coordinates (latitude, longitude) to a Plus Code
 * @param latitude - Latitude in decimal degrees
 * @param longitude - Longitude in decimal degrees
 * @param codeLength - Length of the plus code (default: 10 for ~14m precision)
 * @returns Plus Code string
 */
export function coordinatesToPlusCode(latitude: number, longitude: number, codeLength: number = 10): string {
  // Implementation of Google's Open Location Code algorithm
  const ALPHABET = "23456789CFGHJMPQRVWX";
  const CODE_PRECISION = [20, 1, 0.05, 0.0025, 0.000125];
  const PAIR_CODE_LENGTH = 10;
  const SEPARATOR = "+";
  const SEPARATOR_POSITION = 8;
  
  // Validate inputs
  if (latitude < -90 || latitude > 90) {
    throw new Error("Invalid latitude");
  }
  if (longitude < -180 || longitude > 180) {
    throw new Error("Invalid longitude");
  }

  // Normalize latitude and longitude
  let normalizedLatitude = Math.min(latitude, 90);
  let normalizedLongitude = longitude;
  
  // Normalize longitude to be in the range [-180, 180)
  while (normalizedLongitude < -180) {
    normalizedLongitude += 360;
  }
  while (normalizedLongitude >= 180) {
    normalizedLongitude -= 360;
  }

  // Shift latitude and longitude to positive values
  normalizedLatitude += 90;
  normalizedLongitude += 180;

  let code = "";
  
  // Generate the first 10 characters (pair code)
  let latPrecision = CODE_PRECISION[0];
  let lngPrecision = CODE_PRECISION[0];
  
  for (let i = 0; i < PAIR_CODE_LENGTH; i += 2) {
    if (i === SEPARATOR_POSITION) {
      code += SEPARATOR;
    }
    
    // Latitude
    const latDigit = Math.floor(normalizedLatitude / latPrecision);
    normalizedLatitude -= latDigit * latPrecision;
    latPrecision = latPrecision / 20;
    code += ALPHABET[latDigit];
    
    // Longitude
    const lngDigit = Math.floor(normalizedLongitude / lngPrecision);
    normalizedLongitude -= lngDigit * lngPrecision;
    lngPrecision = lngPrecision / 20;
    code += ALPHABET[lngDigit];
  }

  // Pad if needed
  if (code.length < codeLength + 1) {
    code += SEPARATOR;
  }

  return code;
}

/**
 * Extracts GPS coordinates from image EXIF data
 * @param file - The image file
 * @returns Promise with latitude and longitude, or null if not found
 */
export function extractGPSFromExif(file: File): Promise<{ latitude: number; longitude: number } | null> {
  return readExifMetadata(file).then((metadata) => metadata.gps);
}

/**
 * Parses an EXIF `DateTimeOriginal` value ("YYYY:MM:DD HH:MM:SS").
 *
 * The EXIF timestamp is written in DEVICE LOCAL time and carries no timezone,
 * so it is read as local time. A camera in Asia/Kolkata must not be shifted
 * by five and a half hours — that would move a fresh capture hours into the
 * past or into the future.
 *
 * Returns `null` when the value is absent or unparseable.
 */
export function parseExifDateTimeOriginal(value: string): number | null {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const timestamp = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  ).getTime();
  if (!Number.isFinite(timestamp)) return null;
  // Reject an impossible calendar date that JavaScript silently rolled over.
  const date = new Date(timestamp);
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) {
    return null;
  }
  return timestamp;
}

/** EXIF tag ids used by the shared, bounds-checked APP1 parser. */
const EXIF_TAG_DATETIME = 0x0132;
const EXIF_TAG_DATETIME_ORIGINAL = 0x9003;
const EXIF_TAG_DATETIME_DIGITIZED = 0x9004;
const EXIF_TAG_EXIF_IFD = 0x8769;
const EXIF_TAG_GPS_IFD = 0x8825;

interface ParsedExifMetadata {
  gps: { latitude: number; longitude: number } | null;
  capturedAt: number | null;
}

interface TiffIfdEntry {
  tag: number;
  type: number;
  count: number;
  offset: number;
}

function emptyExifMetadata(): ParsedExifMetadata {
  return { gps: null, capturedAt: null };
}

/**
 * Reads GPS and capture time through one JPEG APP1 walker. XMP APP1 segments
 * are skipped, and every marker, TIFF offset, IFD entry and value is bounded
 * by the containing segment before a DataView read is attempted.
 *
 * A FileReader that never fires (an Android WebView glitch can leave
 * `readAsArrayBuffer` hanging with no onload/onerror/onabort) would otherwise
 * keep this promise pending forever and stall the visit flow: the walker
 * fails closed after EXIF_READ_TIMEOUT_MS and the timer is always cleared.
 */
const EXIF_READ_TIMEOUT_MS = 5000;

function readExifMetadata(file: File): Promise<ParsedExifMetadata> {
  return new Promise((resolve) => {
    if (typeof FileReader === "undefined") {
      resolve(emptyExifMetadata());
      return;
    }

    const reader = new FileReader();
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: ParsedExifMetadata) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      // Detach the handlers so a late reader event can never re-resolve.
      reader.onload = null;
      reader.onerror = null;
      reader.onabort = null;
      resolve(result);
    };
    const finishEmpty = () => finish(emptyExifMetadata());

    reader.onload = () => {
      try {
        const buffer = reader.result;
        if (!(buffer instanceof ArrayBuffer)) {
          finishEmpty();
          return;
        }
        finish(parseJpegExifMetadata(new DataView(buffer)));
      } catch {
        finishEmpty();
      }
    };
    reader.onerror = finishEmpty;
    reader.onabort = finishEmpty;

    timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      timeoutId = null;
      reader.onload = null;
      reader.onerror = null;
      reader.onabort = null;
      try {
        if (typeof reader.abort === "function") {
          reader.abort();
        }
      } catch {
        // Ignore abort errors from detached or unsupported WebView readers.
      }
      resolve(emptyExifMetadata());
    }, EXIF_READ_TIMEOUT_MS);

    try {
      reader.readAsArrayBuffer(file);
    } catch {
      finishEmpty();
    }
  });
}

/**
 * Returns the epoch milliseconds of the DEVICE LOCAL EXIF capture timestamp,
 * or null when the JPEG has no valid capture timestamp.
 */
export function extractExifCapturedAt(file: File): Promise<number | null> {
  return readExifMetadata(file).then((metadata) => metadata.capturedAt);
}

function parseJpegExifMetadata(view: DataView): ParsedExifMetadata {
  const result = emptyExifMetadata();
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xFFD8) return result;

  let offset = 2;
  while (offset < view.byteLength) {
    // Skip stray bytes and JPEG fill bytes while looking for the next marker.
    while (offset < view.byteLength && view.getUint8(offset) !== 0xFF) offset += 1;
    while (offset < view.byteLength && view.getUint8(offset) === 0xFF) offset += 1;
    if (offset >= view.byteLength) break;

    const marker = view.getUint8(offset);
    offset += 1;

    // Start of scan and end of image terminate the header segment walk.
    if (marker === 0xDA || marker === 0xD9) break;
    // TEM and restart markers carry no length field.
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x00) continue;
    if (offset + 2 > view.byteLength) break;

    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2) break;
    const segmentEnd = offset + segmentLength;
    if (segmentEnd > view.byteLength) break;

    if (marker === 0xE1) {
      const parsed = parseExifApp1Segment(view, offset + 2, segmentEnd);
      if (result.gps === null && parsed.gps !== null) result.gps = parsed.gps;
      if (result.capturedAt === null && parsed.capturedAt !== null) result.capturedAt = parsed.capturedAt;
      if (result.gps !== null && result.capturedAt !== null) break;
    }

    offset = segmentEnd;
  }

  return result;
}

function parseExifApp1Segment(
  view: DataView,
  payloadStart: number,
  segmentEnd: number,
): ParsedExifMetadata {
  const result = emptyExifMetadata();
  // The XMP APP1 signature is not EXIF. Returning null data lets the outer
  // walker continue to a later EXIF APP1 segment.
  if (payloadStart + 6 > segmentEnd || segmentEnd > view.byteLength) return result;
  const signature = String.fromCharCode(
    view.getUint8(payloadStart),
    view.getUint8(payloadStart + 1),
    view.getUint8(payloadStart + 2),
    view.getUint8(payloadStart + 3),
    view.getUint8(payloadStart + 4),
    view.getUint8(payloadStart + 5),
  );
  if (signature !== "Exif\0\0") return result;

  const tiffStart = payloadStart + 6;
  const tiffEnd = segmentEnd;
  if (tiffStart + 8 > tiffEnd) return result;

  const orderA = view.getUint8(tiffStart);
  const orderB = view.getUint8(tiffStart + 1);
  const littleEndian = orderA === 0x49 && orderB === 0x49;
  const bigEndian = orderA === 0x4D && orderB === 0x4D;
  if (!littleEndian && !bigEndian) return result;
  if (view.getUint16(tiffStart + 2, littleEndian) !== 42) return result;

  const readU16 = (absoluteOffset: number): number | null => {
    if (absoluteOffset < tiffStart || absoluteOffset + 2 > tiffEnd) return null;
    return view.getUint16(absoluteOffset, littleEndian);
  };
  const readU32 = (absoluteOffset: number): number | null => {
    if (absoluteOffset < tiffStart || absoluteOffset + 4 > tiffEnd) return null;
    return view.getUint32(absoluteOffset, littleEndian);
  };
  const readIfd = (relativeOffset: number): TiffIfdEntry[] | null => {
    if (!Number.isSafeInteger(relativeOffset) || relativeOffset < 8) return null;
    const ifdStart = tiffStart + relativeOffset;
    const entryCount = readU16(ifdStart);
    if (entryCount === null || entryCount > 512) return null;
    const entriesEnd = ifdStart + 2 + entryCount * 12;
    if (entriesEnd > tiffEnd) return null;

    const entries: TiffIfdEntry[] = [];
    for (let index = 0; index < entryCount; index += 1) {
      const entryOffset = ifdStart + 2 + index * 12;
      const tag = readU16(entryOffset);
      const type = readU16(entryOffset + 2);
      const count = readU32(entryOffset + 4);
      if (tag === null || type === null || count === null) return null;
      entries.push({ tag, type, count, offset: entryOffset });
    }
    return entries;
  };
  const findPointer = (entries: TiffIfdEntry[] | null, tag: number): number | null => {
    const entry = entries?.find((candidate) => candidate.tag === tag);
    if (!entry || entry.type !== 4 || entry.count !== 1) return null;
    return readU32(entry.offset + 8);
  };
  const readAscii = (entry: TiffIfdEntry | undefined): string | null => {
    if (!entry || entry.type !== 2 || entry.count < 1 || entry.count > 128) return null;
    const valueOffset = entry.count <= 4
      ? entry.offset + 8
      : (() => {
          const relative = readU32(entry.offset + 8);
          return relative === null ? -1 : tiffStart + relative;
        })();
    if (valueOffset < tiffStart || valueOffset + entry.count > tiffEnd) return null;
    let value = "";
    for (let index = 0; index < entry.count; index += 1) {
      const code = view.getUint8(valueOffset + index);
      if (code === 0) break;
      value += String.fromCharCode(code);
    }
    return value;
  };
  const readCoordinate = (entry: TiffIfdEntry | undefined): number[] | null => {
    if (!entry || entry.type !== 5 || entry.count !== 3) return null;
    const relative = readU32(entry.offset + 8);
    if (relative === null) return null;
    const valueOffset = tiffStart + relative;
    if (valueOffset < tiffStart || valueOffset + 24 > tiffEnd) return null;
    const components: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const numerator = readU32(valueOffset + index * 8);
      const denominator = readU32(valueOffset + index * 8 + 4);
      if (numerator === null || denominator === null || denominator === 0) return null;
      const component = numerator / denominator;
      if (!Number.isFinite(component) || component < 0 || component >= 60 && index > 0) return null;
      components.push(component);
    }
    return components;
  };

  const firstIfdOffset = readU32(tiffStart + 4);
  if (firstIfdOffset === null) return result;
  const ifd0 = readIfd(firstIfdOffset);
  if (!ifd0) return result;

  const exifIfdOffset = findPointer(ifd0, EXIF_TAG_EXIF_IFD);
  const exifIfd = exifIfdOffset === null ? null : readIfd(exifIfdOffset);
  const original = readAscii(exifIfd?.find((entry) => entry.tag === EXIF_TAG_DATETIME_ORIGINAL));
  const digitized = readAscii(exifIfd?.find((entry) => entry.tag === EXIF_TAG_DATETIME_DIGITIZED));
  const ifdDate = readAscii(ifd0.find((entry) => entry.tag === EXIF_TAG_DATETIME));
  result.capturedAt =
    (original ? parseExifDateTimeOriginal(original) : null) ??
    (digitized ? parseExifDateTimeOriginal(digitized) : null) ??
    (ifdDate ? parseExifDateTimeOriginal(ifdDate) : null);

  const gpsIfdOffset = findPointer(ifd0, EXIF_TAG_GPS_IFD);
  const gpsIfd = gpsIfdOffset === null ? null : readIfd(gpsIfdOffset);
  if (!gpsIfd) return result;

  const latitudeRef = readAscii(gpsIfd.find((entry) => entry.tag === 0x0001))?.toUpperCase();
  const latitude = readCoordinate(gpsIfd.find((entry) => entry.tag === 0x0002));
  const longitudeRef = readAscii(gpsIfd.find((entry) => entry.tag === 0x0003))?.toUpperCase();
  const longitude = readCoordinate(gpsIfd.find((entry) => entry.tag === 0x0004));
  if (!latitude || !longitude) return result;
  if (latitudeRef !== "N" && latitudeRef !== "S") return result;
  if (longitudeRef !== "E" && longitudeRef !== "W") return result;

  let lat = latitude[0] + latitude[1] / 60 + latitude[2] / 3600;
  let lng = longitude[0] + longitude[1] / 60 + longitude[2] / 3600;
  if (latitudeRef === "S") lat = -lat;
  if (longitudeRef === "W") lng = -lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return result;
  result.gps = { latitude: lat, longitude: lng };
  return result;
}

/**
 * Decodes a full Open Location Code into the center latitude/longitude.
 * Short, relative, malformed, and unsupported codes return null.
 */
export function decodePlusCode(fullCode: string | null | undefined): { lat: number; lng: number } | null {
  if (typeof fullCode !== "string") return null;
  const trimmed = fullCode.trim().toUpperCase();
  if (!/^[23456789CFGHJMPQRVWX]{8}\+[23456789CFGHJMPQRVWX]{2,}$/.test(trimmed)) return null;
  const alphabet = "23456789CFGHJMPQRVWX";
  const clean = trimmed.replace("+", "");
  let lat = -90;
  let lng = -180;
  let latPlace = 400;
  let lngPlace = 400;
  for (let i = 0; i < 10; i += 2) {
    latPlace /= 20;
    lngPlace /= 20;
    const latDigit = alphabet.indexOf(clean[i]);
    const lngDigit = alphabet.indexOf(clean[i + 1]);
    if (latDigit < 0 || lngDigit < 0) return null;
    lat += latDigit * latPlace;
    lng += lngDigit * lngPlace;
  }
  for (let i = 10; i < Math.min(clean.length, 15); i++) {
    latPlace /= 5;
    lngPlace /= 4;
    const digit = alphabet.indexOf(clean[i]);
    if (digit < 0) return null;
    lat += Math.floor(digit / 4) * latPlace;
    lng += (digit % 4) * lngPlace;
  }
  return { lat: Number((lat + latPlace / 2).toFixed(6)), lng: Number((lng + lngPlace / 2).toFixed(6)) };
}

/**
 * Returns a Google Maps search URL for a valid full Plus Code.
 */
export function getGoogleMapsUrlFromPlusCode(plusCode: string | null | undefined): string | null {
  const cleaned = cleanPlusCodeInput(plusCode);
  if (!cleaned) return null;
  const token = cleaned.split(/\s+/)[0].toUpperCase();
  if (!isValidPlusCodeFormat(token)) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleaned)}`;
}


/**
 * Trims a stored Plus Code without changing its case or any locality suffix.
 */
export function cleanPlusCodeInput(raw: string | null | undefined): string {
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Accepts full and short/local Open Location Code tokens, optionally followed
 * by a locality label. A token is validated independently of that label.
 */
export function isValidPlusCodeFormat(raw: string | null | undefined): boolean {
  const cleaned = cleanPlusCodeInput(raw);
  if (!cleaned) return false;
  const token = cleaned.split(/\s+/)[0].toUpperCase();
  const separatorIndex = token.indexOf("+");
  if (token.length - separatorIndex - 1 < 2) return false;
  if (
    separatorIndex < 2 ||
    separatorIndex > 8 ||
    separatorIndex % 2 !== 0 ||
    token.indexOf("+", separatorIndex + 1) !== -1
  ) return false;

  const code = token.replace("+", "");
  if (code.length < 4 || code.length > 15) return false;
  if (code.length % 2 !== 0 && code.length <= 10) return false;
  return [...code].every((character) => "23456789CFGHJMPQRVWX".includes(character));
}

/**
 * Named alias used by WhatsApp location-pin flows. Only full Plus Codes decode;
 * short/local codes need a reference location and therefore return null.
 */
export function decodePlusCodeCenter(
  fullCode: string | null | undefined,
): { lat: number; lng: number } | null {
  return decodePlusCode(fullCode);
}
