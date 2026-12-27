import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useToast } from "@/hooks/use-toast";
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
  type DesktopWindowState,
  type ViewportBounds,
} from "@/lib/desktopWindows";

export const DESKTOP_MIN_LAYOUT_WIDTH = 768;

const WINDOW_LIMIT_MESSAGE =
  "Maximum 6 profile windows open — close one before opening another.";

const FALLBACK_VIEWPORT: ViewportBounds = { width: 1280, height: 800 };

const HIGHER_LAYER_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="listbox"]',
  '[role="menu"]',
].join(", ");

function readViewport(): ViewportBounds {
  if (typeof window === "undefined") return { ...FALLBACK_VIEWPORT };
  return {
    width:
      window.innerWidth > 0 ? window.innerWidth : FALLBACK_VIEWPORT.width,
    height:
      window.innerHeight > 0 ? window.innerHeight : FALLBACK_VIEWPORT.height,
  };
}

export interface DesktopWindowContextValue {
  windows: DesktopWindowState[];
  viewport: ViewportBounds;
  hasOpenFloatingWindows: boolean;
  openProfileWindow: (request: DesktopWindowOpenRequest) => DesktopWindowOpenResult;
  focusWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  toggleMaximizeWindow: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, width: number, height: number) => void;
  updateWindowMeta: (id: string, patch: DesktopWindowMetaPatch) => void;
  closeWindow: (id: string) => void;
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
  const [windows, setWindows] = useState<DesktopWindowState[]>([]);
  const [viewport, setViewport] = useState<ViewportBounds>(() => readViewport());
  const windowsRef = useRef<DesktopWindowState[]>([]);
  const viewportRef = useRef<ViewportBounds>(viewport);

  const commitWindows = useCallback((next: DesktopWindowState[]) => {
    windowsRef.current = next;
    setWindows(next);
  }, []);

  const openProfileWindow = useCallback(
    (request: DesktopWindowOpenRequest): DesktopWindowOpenResult => {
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

      commitWindows(result.windows);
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

  const closeAllWindows = useCallback(() => {
    if (windowsRef.current.length === 0) return;
    commitWindows([]);
  }, [commitWindows]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleResize = () => {
      const nextViewport = readViewport();
      viewportRef.current = nextViewport;
      setViewport(nextViewport);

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

      // Leave Escape to higher-layer overlays such as ZLayer sub-modals,
      // Radix dialogs, select listboxes, dropdown menus and popovers.
      if (document.querySelector(HIGHER_LAYER_SELECTOR)) return;

      const topmostId = getTopmostVisibleWindowId(windowsRef.current);
      if (!topmostId) return;

      const topmostWindow = windowsRef.current.find(
        (windowState) => windowState.id === topmostId,
      );
      if (!topmostWindow || topmostWindow.hasUnsavedChanges) return;

      event.preventDefault();
      commitWindows(closeDesktopWindow(windowsRef.current, topmostId));
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [commitWindows]);

  const hasOpenFloatingWindows = windows.some(
    (windowState) => !windowState.isMinimized,
  );

  const value = useMemo<DesktopWindowContextValue>(
    () => ({
      windows,
      viewport,
      hasOpenFloatingWindows,
      openProfileWindow,
      focusWindow,
      minimizeWindow,
      toggleMaximizeWindow,
      moveWindow,
      resizeWindow,
      updateWindowMeta,
      closeWindow,
      closeAllWindows,
    }),
    [
      windows,
      viewport,
      hasOpenFloatingWindows,
      openProfileWindow,
      focusWindow,
      minimizeWindow,
      toggleMaximizeWindow,
      moveWindow,
      resizeWindow,
      updateWindowMeta,
      closeWindow,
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
