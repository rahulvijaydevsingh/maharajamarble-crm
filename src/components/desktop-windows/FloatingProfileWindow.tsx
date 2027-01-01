import React, { useEffect, useRef, useState } from "react";
import { Minus, Minimize2, Square, X } from "lucide-react";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import {
  DESKTOP_TASKBAR_HEIGHT,
  DESKTOP_WINDOW_ENTITY_LABELS,
  getTopmostVisibleWindowId,
  type DesktopWindowState,
} from "@/lib/desktopWindows";
import { cn } from "@/lib/utils";

type DragSession =
  | {
      kind: "move";
      pointerId: number;
      offsetX: number;
      offsetY: number;
    }
  | {
      kind: "resize";
      pointerId: number;
      startX: number;
      startY: number;
      startWidth: number;
      startHeight: number;
    };

interface FloatingProfileWindowProps {
  windowState: DesktopWindowState;
  children?: React.ReactNode;
  hidden?: boolean;
  ariaHidden?: boolean;
}

const TITLE_CONTROL_CLASS =
  "inline-flex h-7 w-7 items-center justify-center rounded text-primary-foreground/80 transition-colors hover:bg-primary-foreground/15 hover:text-primary-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

const KEYBOARD_MOVE_STEP = 16;

function capturePointer(event: React.PointerEvent<HTMLElement>): void {
  if (typeof event.currentTarget.setPointerCapture === "function") {
    event.currentTarget.setPointerCapture(event.pointerId);
  }
}

export function FloatingProfileWindow({
  windowState,
  children,
  hidden = false,
  ariaHidden,
}: FloatingProfileWindowProps) {
  const {
    windows,
    focusWindow,
    minimizeWindow,
    toggleMaximizeWindow,
    moveWindow,
    resizeWindow,
    closeWindow,
    requestCloseWindow,
    cancelCloseRequest,
    pendingCloseWindowId,
  } = useDesktopWindow();

  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const keepEditingButtonRef = useRef<HTMLButtonElement | null>(null);
  const showDiscardConfirm = pendingCloseWindowId === windowState.id;
  const topmostId = getTopmostVisibleWindowId(windows);
  const isActive = !windowState.isMinimized && topmostId === windowState.id;

  useEffect(() => {
    if (!dragSession || typeof window === "undefined") return;

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerId !== dragSession.pointerId) return;

      if (event.buttons === 0) {
        setDragSession(null);
        return;
      }

      if (dragSession.kind === "move") {
        moveWindow(
          windowState.id,
          event.clientX - dragSession.offsetX,
          event.clientY - dragSession.offsetY,
        );
        return;
      }

      resizeWindow(
        windowState.id,
        dragSession.startWidth + (event.clientX - dragSession.startX),
        dragSession.startHeight + (event.clientY - dragSession.startY),
      );
    };

    const handlePointerEnd = (event: PointerEvent) => {
      if (event.pointerId !== dragSession.pointerId) return;
      setDragSession(null);
    };

    const handleLostPointerCapture = (event: PointerEvent) => {
      if (event.pointerId !== dragSession.pointerId) return;
      setDragSession(null);
    };

    const handleBlur = () => {
      setDragSession(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("lostpointercapture", handleLostPointerCapture, true);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener(
        "lostpointercapture",
        handleLostPointerCapture,
        true,
      );
    };
  }, [dragSession, moveWindow, resizeWindow, windowState.id]);

  useEffect(() => {
    if (windowState.isMinimized || windowState.isMaximized) {
      setDragSession(null);
    }
  }, [windowState.isMaximized, windowState.isMinimized]);

  useEffect(() => {
    const node = rootRef.current;
    if (node && typeof node.focus === "function") {
      node.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    if (showDiscardConfirm) {
      keepEditingButtonRef.current?.focus();
    }
  }, [showDiscardConfirm]);

  useEffect(() => {
    if (!windowState.hasUnsavedChanges && showDiscardConfirm) {
      cancelCloseRequest(windowState.id);
    }
  }, [
    cancelCloseRequest,
    showDiscardConfirm,
    windowState.hasUnsavedChanges,
    windowState.id,
  ]);

  const entityLabel = DESKTOP_WINDOW_ENTITY_LABELS[windowState.entityType];

  const panelStyle: React.CSSProperties = windowState.isMaximized
    ? {
        position: "fixed",
        top: 8,
        left: 8,
        width: "calc(100vw - 16px)",
        height: `calc(100vh - ${DESKTOP_TASKBAR_HEIGHT + 16}px)`,
        zIndex: windowState.zIndex,
      }
    : {
        position: "fixed",
        top: windowState.y,
        left: windowState.x,
        width: windowState.width,
        height: windowState.height,
        zIndex: windowState.zIndex,
      };

  const handleTitlePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (windowState.isMaximized || event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button")) return;

    event.preventDefault();
    capturePointer(event);
    setDragSession({
      kind: "move",
      pointerId: event.pointerId,
      offsetX: event.clientX - windowState.x,
      offsetY: event.clientY - windowState.y,
    });
  };

  const handleTitleDoubleClick = (
    event: React.MouseEvent<HTMLDivElement>,
  ) => {
    const target = event.target;
    if (target instanceof Element && target.closest("button")) return;
    toggleMaximizeWindow(windowState.id);
  };

  const handleTitleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (windowState.isMaximized) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button")) return;
    let deltaX = 0;
    let deltaY = 0;
    switch (event.key) {
      case "ArrowLeft":
        deltaX = -KEYBOARD_MOVE_STEP;
        break;
      case "ArrowRight":
        deltaX = KEYBOARD_MOVE_STEP;
        break;
      case "ArrowUp":
        deltaY = -KEYBOARD_MOVE_STEP;
        break;
      case "ArrowDown":
        deltaY = KEYBOARD_MOVE_STEP;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    moveWindow(
      windowState.id,
      windowState.x + deltaX,
      windowState.y + deltaY,
    );
  };

  const handleResizePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (windowState.isMaximized || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    capturePointer(event);
    setDragSession({
      kind: "resize",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: windowState.width,
      startHeight: windowState.height,
    });
  };

  const handleDiscardAndClose = () => {
    closeWindow(windowState.id);
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={`${entityLabel} window: ${windowState.title}`}
      data-window-id={windowState.id}
      data-active={isActive ? "true" : "false"}
      data-maximized={windowState.isMaximized ? "true" : "false"}
      hidden={hidden}
      aria-hidden={ariaHidden || undefined}
      className={cn(
        "fixed flex-col overflow-hidden rounded-[10px] border bg-card text-card-foreground transition-shadow duration-200",
        isActive
          ? "border-border border-t-2 border-t-accent shadow-[0_2px_6px_hsl(var(--foreground)/0.12),0_24px_48px_hsl(var(--foreground)/0.22)]"
          : "border-border/80 shadow-[0_10px_24px_hsl(var(--foreground)/0.10)]",
        hidden ? "hidden" : "flex",
      )}
      style={panelStyle}
      onPointerDownCapture={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('[data-window-control="true"]')
        ) {
          return;
        }
        focusWindow(windowState.id);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && showDiscardConfirm) {
          event.preventDefault();
          event.stopPropagation();
          cancelCloseRequest(windowState.id);
        }
      }}
    >
      {/* Single 40px native-OS title bar */}
      <div
        tabIndex={0}
        aria-label={`Move ${entityLabel} window`}
        className={cn(
          "flex min-h-[40px] shrink-0 cursor-move select-none items-center justify-between gap-3 px-3.5 py-1.5 text-primary-foreground transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset",
          isActive ? "bg-primary" : "bg-primary/80",
        )}
        onPointerDown={handleTitlePointerDown}
        onDoubleClick={handleTitleDoubleClick}
        onKeyDown={handleTitleKeyDown}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider",
              isActive
                ? "bg-accent text-accent-foreground"
                : "bg-primary-foreground/15 text-primary-foreground",
            )}
          >
            {entityLabel}
          </span>
          <span className="truncate text-sm font-semibold leading-tight">
            {windowState.title}
          </span>
          {windowState.subtitle ? (
            <span className="hidden truncate text-xs tabular-nums text-primary-foreground/75 sm:inline">
              {windowState.subtitle}
            </span>
          ) : null}
          {windowState.hasUnsavedChanges ? (
            <span
              role="status"
              aria-label="Unsaved changes"
              className="shrink-0 rounded-full bg-primary-foreground/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary-foreground ring-1 ring-accent/70"
            >
              Unsaved
            </span>
          ) : null}
        </div>

        <div
          className="flex shrink-0 items-center gap-1"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            data-window-control="true"
            aria-label="Minimize window"
            title="Minimize"
            className={TITLE_CONTROL_CLASS}
            onClick={() => minimizeWindow(windowState.id)}
          >
            <Minus
              className="h-3.5 w-3.5 pointer-events-none"
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            data-window-control="true"
            aria-label={
              windowState.isMaximized ? "Restore window" : "Maximize window"
            }
            title={windowState.isMaximized ? "Restore" : "Maximize"}
            className={TITLE_CONTROL_CLASS}
            onClick={() => toggleMaximizeWindow(windowState.id)}
          >
            {windowState.isMaximized ? (
              <Minimize2
                className="h-3.5 w-3.5 pointer-events-none"
                aria-hidden="true"
              />
            ) : (
              <Square
                className="h-3.5 w-3.5 pointer-events-none"
                aria-hidden="true"
              />
            )}
          </button>
          <button
            type="button"
            data-window-control="true"
            aria-label="Close window"
            title="Close"
            className={cn(
              TITLE_CONTROL_CLASS,
              "hover:bg-destructive hover:text-destructive-foreground",
            )}
            onClick={() => requestCloseWindow(windowState.id)}
          >
            <X
              className="h-3.5 w-3.5 pointer-events-none"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {showDiscardConfirm ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-foreground"
        >
          <span className="font-medium">
            Unsaved changes — Discard &amp; Close or Keep Editing
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="rounded bg-destructive px-2.5 py-1 text-xs font-medium text-destructive-foreground transition-colors hover:bg-destructive/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={handleDiscardAndClose}
            >
              Discard &amp; Close
            </button>
            <button
              ref={keepEditingButtonRef}
              type="button"
              className="rounded border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => cancelCloseRequest(windowState.id)}
            >
              Keep Editing
            </button>
          </div>
        </div>
      ) : null}

      {/* Edge-to-edge body (no nested modal-in-a-box padding) */}
      <div className="min-h-0 flex-1 overflow-auto bg-card">{children}</div>

      {/* Tactile 24x24px bottom-right diagonal resize grip */}
      {windowState.isMaximized ? null : (
        <div
          aria-hidden="true"
          data-resize-handle={windowState.id}
          className="absolute bottom-0 right-0 flex h-6 w-6 cursor-nwse-resize items-end justify-end p-1 text-muted-foreground/70 hover:text-foreground"
          onPointerDown={handleResizePointerDown}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 14 14"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M13 5L5 13M13 9L9 13M13 1L1 13"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          </svg>
        </div>
      )}
    </div>
  );
}
