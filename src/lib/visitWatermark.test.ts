import { afterEach, describe, expect, it, vi } from "vitest";
import { formatIstVisitStamp, compressAndWatermarkVisitPhoto } from "@/lib/visitWatermark";

/**
 * The suite runs in the default Node environment, so there is no DOM. The
 * canvas factory is stubbed instead of the global `document` — the same
 * pattern the image-compression suite uses.
 */
function stubCanvas(canvas: unknown) {
  vi.stubGlobal("document", {
    createElement: vi.fn((name: string) => {
      if (name !== "canvas") throw new Error(`Unexpected element requested: ${name}`);
      return canvas;
    }),
  });
}

class FakeImage {
  naturalWidth = 1200;
  naturalHeight = 800;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) { queueMicrotask(() => this.onload?.()); }
}

describe("visit watermark", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("formats a fixed UTC instant using the explicit Asia/Kolkata zone", () => {
    const result = formatIstVisitStamp(new Date("2026-12-10T10:30:00.000Z"));
    expect(result).toContain("10");
    expect(result).toContain("Dec");
    expect(result).toContain("2026");
    expect(result).toContain("04:00");
    expect(result).toMatch(/PM/i);
  });

  it("draws the watermark and revokes its object URL even on success", async () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const fillText = vi.fn();
    const context = { fillStyle: "", textBaseline: "", font: "", fillRect, drawImage, fillText };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: (callback: BlobCallback) => callback(new Blob(["jpeg"], { type: "image/jpeg" })),
    };
    stubCanvas(canvas);

    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:visit-photo"), revokeObjectURL });
    vi.stubGlobal("Image", FakeImage);

    const photo = new File(["raw"], "site.jpg", { type: "image/jpeg" });
    const result = await compressAndWatermarkVisitPhoto(photo, {
      plusCode: "8FVC9G8F+6X",
      staffName: "Meera",
      capturedAt: new Date("2026-12-10T10:30:00.000Z"),
      accuracyM: 18,
    });
    expect(result.type).toBe("image/jpeg");
    expect(result.size).toBeLessThanOrEqual(200 * 1024);
    expect(fillRect).toHaveBeenCalled();
    expect(drawImage).toHaveBeenCalled();
    expect(fillText).toHaveBeenCalledWith(expect.stringContaining("8FVC9G8F+6X"), 16, expect.any(Number), expect.any(Number));
    expect(fillText).toHaveBeenCalledWith(expect.stringContaining("Logged by Meera"), 16, expect.any(Number), expect.any(Number));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:visit-photo");
  });

  it("revokes its object URL even when the watermark canvas fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:visit-photo"), revokeObjectURL });
    vi.stubGlobal("Image", FakeImage);
    // A canvas that cannot hand out a 2d context makes the watermark step fail.
    stubCanvas({ getContext: vi.fn(() => null) });

    const photo = new File(["raw"], "site.jpg", { type: "image/jpeg" });
    const result = await compressAndWatermarkVisitPhoto(photo, {
      plusCode: "8FVC9G8F+6X",
      staffName: "Meera",
      capturedAt: new Date("2026-12-10T10:30:00.000Z"),
      accuracyM: 18,
    });

    // The fallback compressor returns the original photo instead of throwing.
    expect(result.type).toBe("image/jpeg");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:visit-photo");
  });
});
