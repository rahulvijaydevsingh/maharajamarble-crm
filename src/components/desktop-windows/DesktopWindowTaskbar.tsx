import React from "react";
import { X } from "lucide-react";
import { useDesktopWindow } from "@/contexts/DesktopWindowContext";
import {
  getTopmostVisibleWindowId,
  type DesktopWindowEntityType,
} from "@/lib/desktopWindows";
import { cn } from "@/lib/utils";

const TASKBAR_SHORT_TAGS: Record<DesktopWindowEntityType, string> = {
  lead: "LEAD",
  customer: "CUST",
  professional: "PRO",
  task: "TASK",
};

export function DesktopWindowTaskbar() {
  const { windows, focusWindow, minimizeWindow, requestCloseWindow } =
    useDesktopWindow();

  if (windows.length === 0) return null;

  const topmostId = getTopmostVisibleWindowId(windows);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[75] flex justify-center px-3">
      <div
        role="toolbar"
        aria-label="Open profile windows"
        className="pointer-events-auto flex max-w-[min(92vw,840px)] items-center gap-1.5 overflow-x-auto rounded-full border border-accent/40 bg-primary/95 px-2 py-1.5 text-primary-foreground shadow-[0_16px_32px_hsl(var(--foreground)/0.28)] backdrop-blur-md"
      >
        {windows.map((windowState) => {
          const isVisible = !windowState.isMinimized;
          const isTopmost = isVisible && topmostId === windowState.id;
          const shortTag = TASKBAR_SHORT_TAGS[windowState.entityType];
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

          return (
            <div
              key={windowState.id}
              data-active={isTopmost ? "true" : "false"}
              data-minimized={isVisible ? "false" : "true"}
              className={cn(
                "flex shrink-0 items-center gap-0.5 rounded-full p-0.5 transition-colors duration-150",
                isTopmost
                  ? "bg-primary-foreground/15 ring-1 ring-accent"
                  : isVisible
                    ? "bg-primary-foreground/5 hover:bg-primary-foreground/10"
                    : "bg-transparent hover:bg-primary-foreground/5",
              )}
            >
              <button
                type="button"
                aria-label={`${actionLabel} ${windowState.title}`}
                className="flex max-w-[210px] items-center gap-1.5 rounded-full py-1 pl-2.5 pr-1.5 text-xs font-medium text-primary-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={handlePillClick}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full",
                    isTopmost
                      ? "bg-accent"
                      : isVisible
                        ? "bg-primary-foreground/65"
                        : "border border-primary-foreground/60 bg-transparent",
                  )}
                />
                <span
                  className={cn(
                    "truncate",
                    isTopmost
                      ? "font-semibold text-primary-foreground"
                      : isVisible
                        ? "text-primary-foreground/90"
                        : "text-primary-foreground/75",
                  )}
                >
                  {windowState.title}
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wider",
                    isTopmost
                      ? "bg-accent text-accent-foreground"
                      : isVisible
                        ? "bg-primary-foreground/15 text-primary-foreground"
                        : "bg-primary-foreground/10 text-primary-foreground/85",
                  )}
                >
                  {shortTag}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Close ${windowState.title}`}
                className="inline-flex h-7 w-7 min-w-[28px] shrink-0 items-center justify-center rounded-full text-primary-foreground/75 transition-colors hover:bg-destructive hover:text-destructive-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={() => requestCloseWindow(windowState.id)}
              >
                <X
                  className="h-3.5 w-3.5 pointer-events-none"
                  aria-hidden="true"
                />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
