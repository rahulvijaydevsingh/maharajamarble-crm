import type {
  DesktopWindowOpenRequest,
  DesktopWindowOpenResult,
} from "@/lib/desktopWindows";

export function openProfileWindowOrFallback(
  openProfileWindow: (request: DesktopWindowOpenRequest) => DesktopWindowOpenResult,
  request: DesktopWindowOpenRequest,
  fallbackUrl: string,
  openFallback: (url: string) => void = (url) => {
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
): DesktopWindowOpenResult {
  const result = openProfileWindow(request);
  if (result.status === "invalid" && fallbackUrl) {
    openFallback(fallbackUrl);
  }
  return result;
}
