import { afterEach, describe, expect, it, vi } from "vitest";
import { formatIstVisitStamp, compressAndWatermarkVisitPhoto } from "@/lib/visitWatermark";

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
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((name: string) =>
      name === "canvas" ? canvas as unknown as HTMLCanvasElement : originalCreateElement(name)) as typeof document.createElement);

    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:visit-photo"), revokeObjectURL });
    class FakeImage {
      naturalWidth = 1200;
      naturalHeight = 800;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    }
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
});
