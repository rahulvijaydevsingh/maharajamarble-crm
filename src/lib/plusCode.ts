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
  return new Promise((resolve) => {
    const reader = new FileReader();
    
    reader.onload = (e) => {
      const view = new DataView(e.target?.result as ArrayBuffer);
      
      // Check for JPEG SOI marker
      if (view.getUint16(0, false) !== 0xFFD8) {
        resolve(null);
        return;
      }

      const length = view.byteLength;
      let offset = 2;

      while (offset < length) {
        if (view.getUint16(offset, false) === 0xFFE1) {
          const exifLength = view.getUint16(offset + 2, false);
          const exifData = extractExifGPS(view, offset + 4, exifLength);
          resolve(exifData);
          return;
        }
        offset += 2 + view.getUint16(offset + 2, false);
      }
      
      resolve(null);
    };

    reader.onerror = () => resolve(null);
    reader.readAsArrayBuffer(file);
  });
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

/** EXIF tag ids carrying the capture timestamp. */
const EXIF_TAG_DATETIME = 0x0132;
const EXIF_TAG_DATETIME_ORIGINAL = 0x9003;
const EXIF_TAG_DATETIME_DIGITIZED = 0x9004;
/** The Exif SubIFD pointer of IFD0. */
const EXIF_TAG_EXIF_IFD = 0x8769;

/**
 * Reads the capture timestamp of a photo out of its EXIF block.
 *
 * Returns the epoch milliseconds of the DEVICE LOCAL capture time, or
 * `null` when the file has no EXIF timestamp (a PNG, a PDF or a JPEG
 * without EXIF). The value is only a hint: the caller still has to decide
 * whether the photo is fresh enough.
 */
export function extractExifCapturedAt(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        const view = new DataView(e.target?.result as ArrayBuffer);
        resolve(readExifCapturedAt(view));
      } catch {
        resolve(null);
      }
    };

    reader.onerror = () => resolve(null);
    reader.readAsArrayBuffer(file);
  });
}

/** Walks the JPEG segments and reads the EXIF capture timestamp. */
function readExifCapturedAt(view: DataView): number | null {
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xFFD8) return null;
  const length = view.byteLength;
  let offset = 2;

  while (offset + 4 <= length) {
    if (view.getUint16(offset, false) === 0xFFE1) {
      return readExifCapturedAtFromSegment(view, offset + 4, view.getUint16(offset + 2, false));
    }
    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2) return null;
    offset += 2 + segmentLength;
  }
  return null;
}

/** Reads the timestamp out of the Exif APP1 segment. */
function readExifCapturedAtFromSegment(view: DataView, start: number, _length: number): number | null {
  if (start + 6 > view.byteLength) return null;
  const exifMarker = String.fromCharCode(
    view.getUint8(start),
    view.getUint8(start + 1),
    view.getUint8(start + 2),
    view.getUint8(start + 3),
  );
  if (exifMarker !== "Exif") return null;

  const tiffStart = start + 6;
  if (tiffStart + 8 > view.byteLength) return null;
  const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
  const ifd0Start = tiffStart + view.getUint32(tiffStart + 4, littleEndian);

  // DateTime (0x0132) lives in IFD0, DateTimeOriginal (0x9003) in the Exif
  // SubIFD. Both are accepted, Original first because it is the capture time.
  const subIfdStart = findExifSubIfdStart(view, tiffStart, ifd0Start, littleEndian);
  if (subIfdStart !== null) {
    const original = readExifDateTimeTag(view, tiffStart, subIfdStart, littleEndian, EXIF_TAG_DATETIME_ORIGINAL);
    if (original !== null) return original;
    const digitized = readExifDateTimeTag(view, tiffStart, subIfdStart, littleEndian, EXIF_TAG_DATETIME_DIGITIZED);
    if (digitized !== null) return digitized;
  }
  return readExifDateTimeTag(view, tiffStart, ifd0Start, littleEndian, EXIF_TAG_DATETIME);
}

/** Absolute start offset of the Exif SubIFD, or null when there is none. */
function findExifSubIfdStart(view: DataView, tiffStart: number, ifd0Start: number, littleEndian: boolean): number | null {
  const entries = view.getUint16(ifd0Start, littleEndian);
  for (let i = 0; i < entries; i++) {
    const entryOffset = ifd0Start + 2 + (i * 12);
    if (entryOffset + 12 > view.byteLength) return null;
    if (view.getUint16(entryOffset, littleEndian) !== EXIF_TAG_EXIF_IFD) continue;
    return tiffStart + view.getUint32(entryOffset + 8, littleEndian);
  }
  return null;
}

/** Reads one ASCII date tag out of an IFD. */
function readExifDateTimeTag(
  view: DataView,
  tiffStart: number,
  ifdStart: number,
  littleEndian: boolean,
  tag: number,
): number | null {
  const entries = view.getUint16(ifdStart, littleEndian);
  for (let i = 0; i < entries; i++) {
    const entryOffset = ifdStart + 2 + (i * 12);
    if (entryOffset + 12 > view.byteLength) return null;
    if (view.getUint16(entryOffset, littleEndian) !== tag) continue;
    // Type 2 is ASCII; anything else is not a date string.
    if (view.getUint16(entryOffset + 2, littleEndian) !== 2) continue;
    const count = view.getUint32(entryOffset + 4, littleEndian);
    if (count < 1) continue;
    let valueOffset = entryOffset + 8;
    if (count > 4) {
      // A value that does not fit into the four inline bytes is stored as an
      // offset RELATIVE TO THE TIFF HEADER, not to the start of the file.
      valueOffset = tiffStart + view.getUint32(entryOffset + 8, littleEndian);
    }
    if (valueOffset + count > view.byteLength) return null;
    let text = "";
    for (let c = 0; c < count; c++) {
      const code = view.getUint8(valueOffset + c);
      if (code === 0) break;
      text += String.fromCharCode(code);
    }
    return parseExifDateTimeOriginal(text);
  }
  return null;
}

function extractExifGPS(view: DataView, start: number, length: number): { latitude: number; longitude: number } | null {
  // Check for "Exif\0\0" marker
  const exifMarker = String.fromCharCode(
    view.getUint8(start),
    view.getUint8(start + 1),
    view.getUint8(start + 2),
    view.getUint8(start + 3)
  );
  
  if (exifMarker !== "Exif") {
    return null;
  }

  const tiffStart = start + 6;
  const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
  
  // Find IFD0
  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  
  try {
    // Parse IFD0 to find GPS IFD pointer
    const gpsIFDPointer = findGPSIFD(view, tiffStart, tiffStart + ifd0Offset, littleEndian);
    
    if (gpsIFDPointer === null) {
      return null;
    }

    // Parse GPS IFD
    return parseGPSIFD(view, tiffStart, gpsIFDPointer, littleEndian);
  } catch {
    return null;
  }
}

function findGPSIFD(view: DataView, tiffStart: number, ifdStart: number, littleEndian: boolean): number | null {
  const entries = view.getUint16(ifdStart, littleEndian);
  
  for (let i = 0; i < entries; i++) {
    const entryOffset = ifdStart + 2 + (i * 12);
    const tag = view.getUint16(entryOffset, littleEndian);
    
    // GPS IFD Pointer tag is 0x8825
    if (tag === 0x8825) {
      return tiffStart + view.getUint32(entryOffset + 8, littleEndian);
    }
  }
  
  return null;
}

function parseGPSIFD(view: DataView, tiffStart: number, gpsStart: number, littleEndian: boolean): { latitude: number; longitude: number } | null {
  const entries = view.getUint16(gpsStart, littleEndian);
  
  let latRef = "N";
  let lonRef = "E";
  let latitude: number[] | null = null;
  let longitude: number[] | null = null;

  for (let i = 0; i < entries; i++) {
    const entryOffset = gpsStart + 2 + (i * 12);
    const tag = view.getUint16(entryOffset, littleEndian);
    
    switch (tag) {
      case 0x0001: // GPSLatitudeRef
        latRef = String.fromCharCode(view.getUint8(entryOffset + 8));
        break;
      case 0x0002: // GPSLatitude
        latitude = readGPSCoordinate(view, tiffStart, entryOffset, littleEndian);
        break;
      case 0x0003: // GPSLongitudeRef
        lonRef = String.fromCharCode(view.getUint8(entryOffset + 8));
        break;
      case 0x0004: // GPSLongitude
        longitude = readGPSCoordinate(view, tiffStart, entryOffset, littleEndian);
        break;
    }
  }

  if (latitude && longitude) {
    let lat = latitude[0] + latitude[1] / 60 + latitude[2] / 3600;
    let lon = longitude[0] + longitude[1] / 60 + longitude[2] / 3600;
    
    if (latRef === "S") lat = -lat;
    if (lonRef === "W") lon = -lon;
    
    return { latitude: lat, longitude: lon };
  }

  return null;
}

function readGPSCoordinate(view: DataView, tiffStart: number, entryOffset: number, littleEndian: boolean): number[] | null {
  const valueOffset = tiffStart + view.getUint32(entryOffset + 8, littleEndian);
  
  try {
    const degrees = view.getUint32(valueOffset, littleEndian) / view.getUint32(valueOffset + 4, littleEndian);
    const minutes = view.getUint32(valueOffset + 8, littleEndian) / view.getUint32(valueOffset + 12, littleEndian);
    const seconds = view.getUint32(valueOffset + 16, littleEndian) / view.getUint32(valueOffset + 20, littleEndian);
    
    return [degrees, minutes, seconds];
  } catch {
    return null;
  }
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
