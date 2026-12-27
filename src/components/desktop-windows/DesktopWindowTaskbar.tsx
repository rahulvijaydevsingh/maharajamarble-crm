import React from "react";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import {
  DESKTOP_WINDOW_ENTITY_LABELS,
  getTopmostVisibleWindowId,
} from "@/lib/desktopWindows";
import { cn } from "@/lib/utils";

export function DesktopWindowTaskbar() {
  const { windows, focusWindow, minimizeWindow, closeWindow } =
    useDesktopWindow();

  if (windows.length === 0) return null;

  const topmostId = getTopmostVisibleWindowId(windows);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-[75] flex justify-center px-3">
      <div
        role="toolbar"
        aria-label="Open profile windows"
        className="pointer-events-auto flex max-w-[min(92vw,760px)] items-center gap-1.5 overflow-x-auto rounded-full border border-accent/40 bg-primary/95 px-2 py-1.5 text-primary-foreground shadow-xl backdrop-blur"
      >
        {windows.map((windowState) => {
          const isVisible = !windowState.isMinimized;
          const isTopmost = isVisible && topmostId === windowState.id;
          const entityLabel =
            DESKTOP_WINDOW_ENTITY_LABELS[windowState.entityType];
          const actionLabel = !isVisible
            ? "Restore"
            : isTopmost
              ? "Minimize"
              : "Focus";

          const handlePillClick = () => {
            if (!isVisible) {
              focusWindow(windowState.id);
              return;
            }
            if (isTopmost) {
              minimizeWindow(windowState.id);
              return;
            }
            focusWindow(windowState.id);
          };

          const handleCloseClick = () => {
            if (windowState.hasUnsavedChanges) {
              focusWindow(windowState.id);
              return;
            }
            closeWindow(windowState.id);
          };

          return (
            <div
              key={windowState.id}
              data-active={isTopmost ? "true" : "false"}
              data-minimized={isVisible ? "false" : "true"}
              className={cn(
                "flex shrink-0 items-center overflow-hidden rounded-full border border-transparent bg-primary-foreground/10",
                isTopmost && "border-accent bg-accent/20",
              )}
            >
              <button
                type="button"
                aria-label={`${actionLabel} ${windowState.title}`}
                className="flex max-w-[190px] items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary-foreground/10 focus:outline-none focus:ring-2 focus:ring-accent"
                onClick={handlePillClick}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    isVisible ? "bg-accent" : "bg-muted-foreground/70",
                  )}
                />
                <span
                  className={cn(
                    "truncate",
                    !isVisible && "opacity-60",
                  )}
                >
                  {windowState.title}
                </span>
                <span className="shrink-0 text-[10px] uppercase tracking-wide text-primary-foreground/60">
                  {entityLabel}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Close ${windowState.title}`}
                className="h-7 px-2 text-sm leading-none text-primary-foreground/75 transition-colors hover:bg-destructive hover:text-destructive-foreground focus:outline-none focus:ring-2 focus:ring-accent"
                onClick={handleCloseClick}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
