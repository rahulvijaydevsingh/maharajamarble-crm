const ENTITY_PROFILE_PATH = /^\/m\/people\/(lead|customer|professional)\/[^/]+$/;

function getParams(search: string): URLSearchParams {
  return new URLSearchParams(typeof search === "string" ? search.replace(/^\?/, "") : "");
}

/** Adds/removes only the task overlay query while retaining the profile URL. */
export function buildEntityProfileTaskUrl(pathname: string, search: string, taskId: string | null): string {
  if (!ENTITY_PROFILE_PATH.test(pathname)) return pathname;

  const params = getParams(search);
  if (taskId) params.set("task", taskId);
  else params.delete("task");

  const query = params.toString();
  return pathname + (query ? "?" + query : "");
}

export function readEntityProfileTaskId(search: string): string | null {
  const taskId = getParams(search).get("task");
  return taskId && taskId.trim() ? taskId : null;
}
