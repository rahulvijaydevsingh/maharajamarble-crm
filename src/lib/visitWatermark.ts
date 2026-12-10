import { compressImageFile } from "@/lib/imageCompression";

export interface VisitWatermarkStamp {
  plusCode: string;
  staffName: string;
  capturedAt: Date;
  accuracyM?: number;
}

export interface VisitWatermarkResult {
  /** The photo to store. */
  file: File;
  /**
   * True when the IST stamp, the Plus Code and the staff name were burned
   * into the pixels. False means the canvas failed and the shared compressor
   * produced an un-stamped fallback — the caller must not claim that the
   * photo was watermarked.
   */
  watermarked: boolean;
}

export function formatIstVisitStamp(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The captured photo could not be decoded."));
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The visit watermark image could not be encoded."));
    }, "image/jpeg", quality);
  });
}

/** Compresses a fresh visit photo and burns its IST time, Plus Code and canonical staff name into the pixels. */
export async function compressAndWatermarkVisitPhotoWithStatus(
  rawFile: File,
  stamp: VisitWatermarkStamp,
): Promise<VisitWatermarkResult> {
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(rawFile);
    const image = await loadImage(objectUrl);
    const maxDimension = 1024;
    const longestEdge = Math.max(image.naturalWidth, image.naturalHeight);
    const scale = longestEdge > maxDimension ? maxDimension / longestEdge : 1;
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is not available for the visit watermark.");

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const barHeight = Math.max(58, Math.round(height * 0.15));
    const barTop = height - barHeight;
    context.fillStyle = "rgba(26, 26, 46, 0.78)";
    context.fillRect(0, barTop, width, barHeight);
    context.fillStyle = "#ffffff";
    context.textBaseline = "middle";
    context.font = "600 " + Math.max(12, Math.round(width * 0.026)) + "px sans-serif";
    context.fillText(formatIstVisitStamp(stamp.capturedAt) + " · " + stamp.plusCode, 16, barTop + barHeight * 0.34, width - 32);
    const accuracy = Number.isFinite(stamp.accuracyM) ? " ±" + Math.round(stamp.accuracyM as number) + "m" : "";
    context.font = "500 " + Math.max(11, Math.round(width * 0.022)) + "px sans-serif";
    context.fillText("Logged by " + stamp.staffName + accuracy, 16, barTop + barHeight * 0.72, width - 32);

    let output: Blob | null = null;
    for (const quality of [0.8, 0.7, 0.6, 0.5, 0.4]) {
      output = await canvasToBlob(canvas, quality);
      if (output.size <= 200 * 1024) break;
    }
    if (!output) throw new Error("The visit photo could not be encoded.");
    let watermarked = new File([output], rawFile.name.replace(/\.[^.]+$/, "") + "-visit.jpg", {
      type: "image/jpeg",
      lastModified: stamp.capturedAt.getTime(),
    });
    if (watermarked.size > 200 * 1024) {
      watermarked = await compressImageFile(watermarked, {
        maxDimension: 1024,
        maxSizeBytes: 200 * 1024,
        initialQuality: 0.4,
      });
    }
    return { file: watermarked, watermarked: true };
  } catch (error) {
    console.warn("[site visit] Watermark canvas failed; using the shared image compressor.", error);
    const fallback = await compressImageFile(rawFile, {
      maxDimension: 1024,
      maxSizeBytes: 200 * 1024,
      initialQuality: 0.8,
    });
    return { file: fallback, watermarked: false };
  } finally {
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Object URL cleanup must not hide the photo result.
      }
    }
  }
}

/**
 * Backwards-compatible wrapper around {@link compressAndWatermarkVisitPhotoWithStatus}.
 */
export async function compressAndWatermarkVisitPhoto(
  rawFile: File,
  stamp: VisitWatermarkStamp,
): Promise<File> {
  const result = await compressAndWatermarkVisitPhotoWithStatus(rawFile, stamp);
  return result.file;
}
