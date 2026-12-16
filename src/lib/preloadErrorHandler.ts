export const PRELOAD_RELOAD_STORAGE_KEY = "mm_vite_preload_reload_at";
export const PRELOAD_RELOAD_COOLDOWN_MS = 10_000;

export interface PreloadErrorEventLike {
  payload?: unknown;
  preventDefault?: () => void;
}

export interface PreloadReloadEnvironment {
  isOnline: () => boolean;
  now: () => number;
  getLastReloadAt: () => string | null;
  setLastReloadAt: (value: string) => void;
  reload: () => void;
}

function defaultEnvironment(): PreloadReloadEnvironment {
  return {
    isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
    now: () => Date.now(),
    getLastReloadAt: () => window.sessionStorage.getItem(PRELOAD_RELOAD_STORAGE_KEY),
    setLastReloadAt: (value: string) => {
      window.sessionStorage.setItem(PRELOAD_RELOAD_STORAGE_KEY, value);
    },
    reload: () => window.location.reload(),
  };
}

/**
 * Handles Vite's `vite:preloadError` event after a new deployment invalidates
 * old hashed chunk filenames. Reloads at most once per 10 seconds when online
 * and `sessionStorage` is writable. If storage is blocked, offline, or a
 * reload already ran within 10s, it leaves `preventDefault()` uncalled so the
 * error surfaces cleanly to the caller/error boundary instead of looping.
 */
export function handleVitePreloadError(
  event: PreloadErrorEventLike,
  env: PreloadReloadEnvironment = defaultEnvironment(),
): boolean {
  if (!env.isOnline()) {
    return false;
  }

  const currentMs = env.now();
  try {
    const rawPrevious = env.getLastReloadAt();
    const previousMs = rawPrevious !== null ? Number(rawPrevious) : Number.NaN;
    if (Number.isFinite(previousMs) && currentMs - previousMs < PRELOAD_RELOAD_COOLDOWN_MS) {
      return false;
    }
    env.setLastReloadAt(String(currentMs));
  } catch {
    // Blocked sessionStorage (e.g., Safari Private Browsing / sandboxed iframe):
    // never risk an infinite reload loop.
    return false;
  }

  if (typeof event.preventDefault === "function") {
    event.preventDefault();
  }
  env.reload();
  return true;
}

export function registerVitePreloadErrorGuard(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", (event: Event) => {
    handleVitePreloadError(event as PreloadErrorEventLike);
  });
}
