import { FULL_CRM_TARGETS } from "@/mobile/routing/handoffHelper";
import { mapDesktopPathToMobile } from "@/mobile/routing/workspacePreference";

const FALLBACK = "/m/today";
const BASE = "https://mobile-search.invalid";

export type MobileSearchDestination =
  | { kind: "mobile"; path: string }
  | { kind: "desktop_handoff"; targetCode: string };

function safeId(value: string | null): boolean {
  return (
    value === null ||
    (value.length > 0 &&
      value !== "." &&
      value !== ".." &&
      !value.includes("/") &&
      !value.includes("\\") &&
      !Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      }))
  );
}

function unsafeSegments(path: string): boolean {
  return path.split("/").some((segment) => {
    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }

    return (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      Array.from(decoded).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    );
  });
}

export function resolveMobileSearchDestination(
  desktopPath: string,
): MobileSearchDestination {
  const fallback: MobileSearchDestination = {
    kind: "mobile",
    path: FALLBACK,
  };

  if (
    typeof desktopPath !== "string" ||
    !desktopPath.startsWith("/") ||
    desktopPath.startsWith("//") ||
    desktopPath.includes("\\")
  ) {
    return fallback;
  }

  const rawPath = desktopPath.split(/[?#]/, 1)[0];

  if (unsafeSegments(rawPath)) return fallback;

  let url: URL;

  try {
    url = new URL(desktopPath, BASE);
  } catch {
    return fallback;
  }

  if (url.origin !== BASE || !url.pathname.startsWith("/")) {
    return fallback;
  }

  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(url.search);
  const nativePath = mapDesktopPathToMobile(pathname, url.search);

  if (!safeId(params.get("view"))) return fallback;

  if (
    pathname === "/leads" &&
    params.get("archive") === "true" &&
    !safeId(params.get("leadId"))
  ) {
    return fallback;
  }

  if (
    pathname === "/leads" &&
    params.get("archive") === "true" &&
    params.get("leadId")
  ) {
    return {
      kind: "mobile",
      path:
        "/m/people/lead/" +
        encodeURIComponent(params.get("leadId") as string),
    };
  }

  if (nativePath) {
    return { kind: "mobile", path: nativePath };
  }

  const entry = Object.entries(FULL_CRM_TARGETS).find(
    ([key, target]) =>
      key !== "workspace" && target.path === pathname,
  );

  if (!entry) return fallback;

  const targetCode = entry[0].replace(
    /[A-Z]/g,
    (letter) => "-" + letter.toLowerCase(),
  );

  return { kind: "desktop_handoff", targetCode };
}
