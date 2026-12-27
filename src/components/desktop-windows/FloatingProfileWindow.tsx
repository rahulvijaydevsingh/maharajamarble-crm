import React, { useEffect, useRef, useState } from "react";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import {
  DESKTOP_TASKBAR_HEIGHT,
  DESKTOP_WINDOW_ENTITY_LABELS,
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
  "inline-flex h-7 w-7 items-center justify-center rounded text-sm leading-none text-primary-foreground/90 transition-colors hover:bg-primary-foreground/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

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
  const keepEditingButtonRef = useRef<HTMLButtonElement | null>(null);
  const showDiscardConfirm = pendingCloseWindowId === windowState.id;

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

  const entityLabel =
    DESKTOP_WINDOW_ENTITY_LABELS[windowState.entityType];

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
    if (target instanceof HTMLElement && target.closest("button")) return;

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
    if (target instanceof HTMLElement && target.closest("button")) return;
    toggleMaximizeWindow(windowState.id);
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
      role="region"
      aria-label={`${entityLabel} window: ${windowState.title}`}
      data-window-id={windowState.id}
      data-maximized={windowState.isMaximized ? "true" : "false"}
      hidden={hidden}
      aria-hidden={ariaHidden || undefined}
      className={cn(
        "fixed flex-col overflow-hidden rounded-lg border border-primary/30 bg-card text-card-foreground shadow-2xl",
        hidden ? "hidden" : "flex",
      )}
      style={panelStyle}
      onPointerDownCapture={(event) => {
        const target = event.target;
        if (
          target instanceof HTMLElement &&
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
      <div
        className="flex shrink-0 cursor-move select-none items-center justify-between gap-2 border-b border-accent/60 bg-primary px-3 py-2 text-primary-foreground"
        onPointerDown={handleTitlePointerDown}
        onDoubleClick={handleTitleDoubleClick}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent-foreground">
            {entityLabel}
          </span>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold leading-4">
              {windowState.title}
            </div>
            {windowState.subtitle ? (
              <div className="truncate text-[11px] leading-4 text-primary-foreground/75">
                {windowState.subtitle}
              </div>
            ) : null}
          </div>
          {windowState.hasUnsavedChanges ? (
            <span
              role="status"
              aria-label="Unsaved changes"
              className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-accent"
            >
              Unsaved
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-window-control="true"
            aria-label="Minimize window"
            title="Minimize"
            className={TITLE_CONTROL_CLASS}
            onClick={() => minimizeWindow(windowState.id)}
          >
            —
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
            □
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
            ×
          </button>
        </div>
      </div>

      {showDiscardConfirm ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-foreground"
        >
          <span className="font-medium">
            Unsaved changes — Discard &amp; Close or Keep Editing
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="rounded bg-destructive px-2 py-1 text-xs font-medium text-destructive-foreground transition-colors hover:bg-destructive/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={handleDiscardAndClose}
            >
              Discard &amp; Close
            </button>
            <button
              ref={keepEditingButtonRef}
              type="button"
              className="rounded border border-border bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => cancelCloseRequest(windowState.id)}
            >
              Keep Editing
            </button>
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto bg-card p-4">
        {children}
      </div>

      {windowState.isMaximized ? null : (
        <div
          aria-hidden="true"
          data-resize-handle={windowState.id}
          className="absolute bottom-0 right-0 flex h-6 w-6 cursor-nwse-resize items-end justify-end p-1"
          onPointerDown={handleResizePointerDown}
        >
          <span className="block h-2 w-2 rounded-sm border-b-2 border-r-2 border-muted-foreground/60" />
        </div>
      )}
    </div>
  );
}
