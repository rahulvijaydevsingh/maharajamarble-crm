import { buildHandoffRoute, FULL_CRM_TARGETS } from "@/mobile/routing/handoffHelper";
import { buildMobilePath, mapDesktopPathToMobile } from "@/mobile/routing/workspacePreference";

const MOBILE_SEARCH_FALLBACK = "/m/today";
const INTERNAL_URL_BASE = "https://mobile-search.invalid";

const DESKTOP_ONLY_TARGET_CODES: Record<string, string> = {
  [FULL_CRM_TARGETS.quotations.path]: "quotations",
  [FULL_CRM_TARGETS.calendar.path]: "calendar",
  [FULL_CRM_TARGETS.todoLists.path]: "todo-lists",
  [FULL_CRM_TARGETS.settings.path]: "settings",
  [FULL_CRM_TARGETS.automation.path]: "automation",
  [FULL_CRM_TARGETS.attendance.path]: "attendance",
  [FULL_CRM_TARGETS.performance.path]: "performance",
  [FULL_CRM_TARGETS.apiDocs.path]: "api-docs"
};

function isSafeRecordId(value: string | null): boolean {
  return value === null || (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function containsUnsafeSegments(rawPathname: string): boolean {
  return rawPathname.split("/").some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\");
  });
}

/** Resolves Desktop Global Search destinations without accepting arbitrary URLs. */
export function resolveMobileSearchDestination(desktopPath: string): string {
  if (
    typeof desktopPath !== "string" ||
    !desktopPath.startsWith("/") ||
    desktopPath.startsWith("//") ||
    desktopPath.includes("\\")
  ) {
    return MOBILE_SEARCH_FALLBACK;
  }

  const rawPathname = desktopPath.split(/[?#]/, 1)[0];
  if (containsUnsafeSegments(rawPathname)) return MOBILE_SEARCH_FALLBACK;

  let parsed: URL;
  try {
    parsed = new URL(desktopPath, INTERNAL_URL_BASE);
  } catch {
    return MOBILE_SEARCH_FALLBACK;
  }

  if (parsed.origin !== INTERNAL_URL_BASE || !parsed.pathname.startsWith("/")) {
    return MOBILE_SEARCH_FALLBACK;
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "") || "/";
  const nativePath = mapDesktopPathToMobile(normalizedPath, parsed.search);
  const params = new URLSearchParams(parsed.search);

  // IDs become URL path segments in the native mapper. Reject dot segments,
  // slashes and control characters before using any mapped destination.
  if (!isSafeRecordId(params.get("view"))) return MOBILE_SEARCH_FALLBACK;
  if (normalizedPath === "/leads" && params.get("archive") === "true" &&
      !isSafeRecordId(params.get("leadId"))) return MOBILE_SEARCH_FALLBACK;

  // The Desktop search links lost leads through the archive query; preserve
  // their selected-record destination on the native mobile profile.
  if (normalizedPath === "/leads" && params.get("archive") === "true" && params.get("leadId")) {
    return "/m/people/lead/" + encodeURIComponent(params.get("leadId") as string);
  }

  if (nativePath) return nativePath;

  const targetCode = DESKTOP_ONLY_TARGET_CODES[normalizedPath];
  if (!targetCode) return MOBILE_SEARCH_FALLBACK;

  return buildMobilePath(buildHandoffRoute(targetCode));
}
