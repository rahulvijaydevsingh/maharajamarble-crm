import type { EntityProfileTab } from "@/mobile/types/crmTypes";

const ENTITY_PROFILE_PATH = /^\/m\/people\/(lead|customer|professional)\/[^/]+\/?$/;

function getParams(search: string): URLSearchParams {
  return new URLSearchParams(typeof search === "string" ? search.replace(/^\?/, "") : "");
}

export function buildEntityProfileTaskUrl(pathname: string, search: string, taskId: string | null): string {
  if (!ENTITY_PROFILE_PATH.test(pathname)) return pathname;
  const normalizedPathname = pathname.replace(/\/+$/, "");
  const params = getParams(search);
  if (taskId) params.set("task", taskId);
  else params.delete("task");
  const query = params.toString();
  return normalizedPathname + (query ? "?" + query : "");
}

export function readEntityProfileTaskId(search: string): string | null {
  const taskId = getParams(search).get("task");
  return taskId && taskId.trim() ? taskId.trim() : null;
}

export function resolveEntityProfileTab(currentTab: EntityProfileTab, openTaskId: string | null): EntityProfileTab {
  return openTaskId ? "tasks" : currentTab;
}
