import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router-dom";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  clampWindowBounds,
  closeDesktopWindow,
  focusDesktopWindow,
  getTopmostVisibleWindowId,
  minimizeDesktopWindow,
  moveDesktopWindow,
  normalizeWindowZIndices,
  openOrFocusDesktopWindow,
  resizeDesktopWindow,
  toggleMaximizeDesktopWindow,
  updateDesktopWindowMeta,
  type DesktopWindowMetaPatch,
  type DesktopWindowOpenRequest,
  type DesktopWindowOpenResult,
  type DesktopWindowRect,
  type DesktopWindowState,
  type ViewportBounds,
} from "@/lib/desktopWindows";

export const DESKTOP_MIN_LAYOUT_WIDTH = 768;

const WINDOW_LIMIT_MESSAGE =
  "Maximum 6 profile windows open — close one before opening another.";

const FALLBACK_VIEWPORT: ViewportBounds = { width: 1280, height: 800 };

const HIGHER_LAYER_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
].join(", ");

const POPPER_SELECTOR = "[data-radix-popper-content-wrapper]";

function isMobilePathname(pathname: string): boolean {
  return pathname === "/m" || pathname.startsWith("/m/");
}

// Escape inside an external page input (including Global Search) must stay with
// the page control. Inputs inside a floating window keep window Escape behavior.
function isEditableElementOutsideWindow(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-window-id]")) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function readViewport(): ViewportBounds {
  if (typeof window === "undefined") return { ...FALLBACK_VIEWPORT };
  return {
    width:
      window.innerWidth > 0 ? window.innerWidth : FALLBACK_VIEWPORT.width,
    height:
      window.innerHeight > 0 ? window.innerHeight : FALLBACK_VIEWPORT.height,
  };
}

function parseZIndex(value: string): number | null {
  if (!value || value === "auto") return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function getEffectiveZIndex(element: Element): number | null {
  if (typeof window === "undefined") return null;
  const ownZIndex = parseZIndex(window.getComputedStyle(element).zIndex);
  if (ownZIndex !== null) return ownZIndex;

  let ancestor: Element | null = element.parentElement;
  while (
    ancestor &&
    ancestor !== document.body &&
    ancestor !== document.documentElement
  ) {
    const ancestorZIndex = parseZIndex(
      window.getComputedStyle(ancestor).zIndex,
    );
    if (ancestorZIndex !== null) return ancestorZIndex;
    ancestor = ancestor.parentElement;
  }
  return null;
}

function isOpenLayerElement(element: Element): boolean {
  const state = element.getAttribute("data-state");
  if (state !== null && state !== "open") return false;
  if (element.hasAttribute("hidden")) return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  return true;
}

function hasHigherLayerAbove(zIndex: number): boolean {
  if (typeof document === "undefined") return false;

  const candidates = document.querySelectorAll(HIGHER_LAYER_SELECTOR);
  for (const candidate of Array.from(candidates)) {
    if (!isOpenLayerElement(candidate)) continue;
    const layerZIndex = getEffectiveZIndex(candidate);
    if (layerZIndex !== null && layerZIndex > zIndex) return true;
  }

  const poppers = document.querySelectorAll(POPPER_SELECTOR);
  for (const popper of Array.from(poppers)) {
    const child = popper.firstElementChild;
    const layerZIndex =
      getEffectiveZIndex(popper) ??
      (child ? getEffectiveZIndex(child) : null);
    if (layerZIndex !== null && layerZIndex > zIndex) return true;
  }

  return false;
}

export interface DesktopWindowContextValue {
  windows: DesktopWindowState[];
  viewport: ViewportBounds;
  hasOpenFloatingWindows: boolean;
  /** Monotonic counter of open/focus events, used by forms to yield to newer windows. */
  windowOpenSeq: number;
  pendingCloseWindowId: string | null;
  openProfileWindow: (request: DesktopWindowOpenRequest) => DesktopWindowOpenResult;
  focusWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  toggleMaximizeWindow: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, width: number, height: number) => void;
  updateWindowMeta: (id: string, patch: DesktopWindowMetaPatch) => void;
  closeWindow: (id: string) => void;
  requestCloseWindow: (id: string) => void;
  cancelCloseRequest: (id?: string) => void;
  closeAllWindows: () => void;
}

const DesktopWindowContext = createContext<DesktopWindowContextValue | null>(
  null,
);

export function DesktopWindowProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const location = useLocation();
  const [windows, setWindows] = useState<DesktopWindowState[]>([]);
  const [viewport, setViewport] = useState<ViewportBounds>(() => readViewport());
  const [pendingCloseWindowId, setPendingCloseWindowId] = useState<
    string | null
  >(null);
  const [windowOpenSeq, setWindowOpenSeq] = useState<number>(0);
  const windowsRef = useRef<DesktopWindowState[]>([]);
  const viewportRef = useRef<ViewportBounds>(viewport);
  const pathnameRef = useRef<string>(location.pathname);
  pathnameRef.current = location.pathname;
  const pendingCloseWindowIdRef = useRef<string | null>(null);
  const wasNarrowRef = useRef<boolean>(
    viewport.width < DESKTOP_MIN_LAYOUT_WIDTH,
  );
  const preNarrowRectsRef = useRef<Map<string, DesktopWindowRect>>(new Map());

  const setPendingClose = useCallback((id: string | null) => {
    pendingCloseWindowIdRef.current = id;
    setPendingCloseWindowId(id);
  }, []);

  const commitWindows = useCallback((next: DesktopWindowState[]) => {
    windowsRef.current = next;
    setWindows(next);

    const pendingId = pendingCloseWindowIdRef.current;
    if (
      pendingId !== null &&
      !next.some((windowState) => windowState.id === pendingId)
    ) {
      pendingCloseWindowIdRef.current = null;
      setPendingCloseWindowId(null);
    }
  }, []);

  const openProfileWindow = useCallback(
    (request: DesktopWindowOpenRequest): DesktopWindowOpenResult => {
      if (
        isMobilePathname(pathnameRef.current) ||
        viewportRef.current.width < DESKTOP_MIN_LAYOUT_WIDTH
      ) {
        return {
          windows: normalizeWindowZIndices(windowsRef.current),
          status: "invalid",
          windowId: null,
        };
      }

      const result = openOrFocusDesktopWindow(
        windowsRef.current,
        request,
        viewportRef.current,
      );

      if (result.status === "limit_reached") {
        toast({
          title: "Window limit reached",
          description: WINDOW_LIMIT_MESSAGE,
        });
        return result;
      }

      if (result.status === "invalid") {
        return result;
      }

      commitWindows(result.windows);

      if (result.status === "opened" || result.status === "focused") {
        setWindowOpenSeq((previous) => previous + 1);
      }

      return result;
    },
    [commitWindows, toast],
  );

  const focusWindow = useCallback(
    (id: string) => {
      if (!windowsRef.current.some((windowState) => windowState.id === id)) {
        return;
      }
      commitWindows(focusDesktopWindow(windowsRef.current, id));
    },
    [commitWindows],
  );

  const minimizeWindow = useCallback(
    (id: string) => {
      if (!windowsRef.current.some((windowState) => windowState.id === id)) {
        return;
      }
      commitWindows(minimizeDesktopWindow(windowsRef.current, id));
    },
    [commitWindows],
  );

  const toggleMaximizeWindow = useCallback(
    (id: string) => {
      const current = windowsRef.current;
      const target = current.find((windowState) => windowState.id === id);
      if (!target) return;

      const toggled = toggleMaximizeDesktopWindow(current, id);

      if (target.isMaximized) {
        // Restoring from maximized: keep stored geometry inside the viewport.
        const restored = toggled.map((windowState) =>
          windowState.id === id
            ? {
                ...windowState,
                ...clampWindowBounds(windowState, viewportRef.current),
              }
            : windowState,
        );
        commitWindows(restored);
        return;
      }

      commitWindows(toggled);
    },
    [commitWindows],
  );

  const moveWindow = useCallback(
    (id: string, x: number, y: number) => {
      if (!windowsRef.current.some((windowState) => windowState.id === id)) {
        return;
      }
      commitWindows(
        moveDesktopWindow(windowsRef.current, id, x, y, viewportRef.current),
      );
    },
    [commitWindows],
  );

  const resizeWindow = useCallback(
    (id: string, width: number, height: number) => {
      if (!windowsRef.current.some((windowState) => windowState.id === id)) {
        return;
      }
      commitWindows(
        resizeDesktopWindow(
          windowsRef.current,
          id,
          width,
          height,
          viewportRef.current,
        ),
      );
    },
    [commitWindows],
  );

  const updateWindowMeta = useCallback(
    (id: string, patch: DesktopWindowMetaPatch) => {
      if (!windowsRef.current.some((windowState) => windowState.id === id)) {
        return;
      }
      commitWindows(updateDesktopWindowMeta(windowsRef.current, id, patch));
    },
    [commitWindows],
  );

  const closeWindow = useCallback(
    (id: string) => {
      const next = closeDesktopWindow(windowsRef.current, id);
      if (next.length === windowsRef.current.length) return;
      commitWindows(next);
    },
    [commitWindows],
  );

  const requestCloseWindow = useCallback(
    (id: string) => {
      const current = windowsRef.current;
      const target = current.find((windowState) => windowState.id === id);
      if (!target) return;

      if (!target.hasUnsavedChanges) {
        setPendingClose(null);
        const next = closeDesktopWindow(current, id);
        if (next.length === current.length) return;
        commitWindows(next);
        return;
      }

      commitWindows(focusDesktopWindow(current, id));
      setPendingClose(id);
    },
    [commitWindows, setPendingClose],
  );

  const cancelCloseRequest = useCallback(
    (id?: string) => {
      if (id !== undefined && pendingCloseWindowIdRef.current !== id) return;
      setPendingClose(null);
    },
    [setPendingClose],
  );

  const closeAllWindows = useCallback(() => {
    if (windowsRef.current.length === 0) return;
    setPendingClose(null);
    commitWindows([]);
  }, [commitWindows, setPendingClose]);

  // Shared showroom PCs: signing out or switching staff must never leave the
  // previous user's floating profile windows visible on /auth or the next login.
  useEffect(() => {
    closeAllWindows();
  }, [user?.id, closeAllWindows]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleResize = () => {
      const nextViewport = readViewport();
      viewportRef.current = nextViewport;
      setViewport(nextViewport);

      const nextIsNarrow = nextViewport.width < DESKTOP_MIN_LAYOUT_WIDTH;
      const wasNarrow = wasNarrowRef.current;

      if (nextIsNarrow && !wasNarrow) {
        const snapshot = new Map<string, DesktopWindowRect>();
        for (const windowState of windowsRef.current) {
          if (windowState.isMaximized) continue;
          snapshot.set(windowState.id, {
            x: windowState.x,
            y: windowState.y,
            width: windowState.width,
            height: windowState.height,
          });
        }
        preNarrowRectsRef.current = snapshot;
      } else if (!nextIsNarrow && wasNarrow) {
        const snapshot = preNarrowRectsRef.current;
        preNarrowRectsRef.current = new Map();
        wasNarrowRef.current = nextIsNarrow;

        const restored = windowsRef.current.map((windowState) => {
          if (windowState.isMaximized) return windowState;
          const savedRect = snapshot.get(windowState.id);
          const rect = savedRect ?? windowState;
          return {
            ...windowState,
            ...clampWindowBounds(rect, nextViewport),
          };
        });
        commitWindows(normalizeWindowZIndices(restored));
        return;
      }

      wasNarrowRef.current = nextIsNarrow;

      if (windowsRef.current.length === 0) return;

      const clamped = windowsRef.current.map((windowState) => {
        if (windowState.isMaximized) return windowState;
        return {
          ...windowState,
          ...clampWindowBounds(windowState, nextViewport),
        };
      });
      commitWindows(normalizeWindowZIndices(clamped));
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [commitWindows]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing
      ) {
        return;
      }

      if (isEditableElementOutsideWindow(event.target)) {
        return;
      }

      if (
        isMobilePathname(pathnameRef.current) ||
        viewportRef.current.width < DESKTOP_MIN_LAYOUT_WIDTH
      ) {
        return;
      }

      const topmostId = getTopmostVisibleWindowId(windowsRef.current);
      if (!topmostId) return;

      const topmostWindow = windowsRef.current.find(
        (windowState) => windowState.id === topmostId,
      );
      if (!topmostWindow) return;

      // Leave Escape to higher-layer overlays such as ZLayer sub-modals,
      // Radix dialogs, select listboxes, dropdown menus and popovers that
      // stack above the topmost floating window.
      if (hasHigherLayerAbove(topmostWindow.zIndex)) return;

      if (pendingCloseWindowIdRef.current === topmostId) {
        event.preventDefault();
        setPendingClose(null);
        return;
      }

      event.preventDefault();

      if (topmostWindow.hasUnsavedChanges) {
        commitWindows(focusDesktopWindow(windowsRef.current, topmostId));
        setPendingClose(topmostId);
        return;
      }

      commitWindows(closeDesktopWindow(windowsRef.current, topmostId));
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [commitWindows, setPendingClose]);

  const hasOpenFloatingWindows =
    viewport.width >= DESKTOP_MIN_LAYOUT_WIDTH &&
    windows.some((windowState) => !windowState.isMinimized);

  const value = useMemo<DesktopWindowContextValue>(
    () => ({
      windows,
      viewport,
      hasOpenFloatingWindows,
      windowOpenSeq,
      pendingCloseWindowId,
      openProfileWindow,
      focusWindow,
      minimizeWindow,
      toggleMaximizeWindow,
      moveWindow,
      resizeWindow,
      updateWindowMeta,
      closeWindow,
      requestCloseWindow,
      cancelCloseRequest,
      closeAllWindows,
    }),
    [
      windows,
      viewport,
      hasOpenFloatingWindows,
      windowOpenSeq,
      pendingCloseWindowId,
      openProfileWindow,
      focusWindow,
      minimizeWindow,
      toggleMaximizeWindow,
      moveWindow,
      resizeWindow,
      updateWindowMeta,
      closeWindow,
      requestCloseWindow,
      cancelCloseRequest,
      closeAllWindows,
    ],
  );

  return (
    <DesktopWindowContext.Provider value={value}>
      {children}
    </DesktopWindowContext.Provider>
  );
}

export function useDesktopWindow(): DesktopWindowContextValue {
  const context = useContext(DesktopWindowContext);
  if (!context) {
    throw new Error(
      "useDesktopWindow must be used inside a DesktopWindowProvider.",
    );
  }
  return context;
}
