import React from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import {
  DESKTOP_MIN_LAYOUT_WIDTH,
  useDesktopWindow,
} from "@/contexts/DesktopWindowContext";
import {
  DESKTOP_WINDOW_ENTITY_LABELS,
  type DesktopWindowState,
} from "@/lib/desktopWindows";
import { FloatingProfileWindow } from "./FloatingProfileWindow";
import { DesktopWindowTaskbar } from "./DesktopWindowTaskbar";

export type DesktopWindowContentRenderer = (
  windowState: DesktopWindowState,
) => React.ReactNode;

function DefaultWindowContent({
  windowState,
}: {
  windowState: DesktopWindowState;
}) {
  const entityLabel =
    DESKTOP_WINDOW_ENTITY_LABELS[windowState.entityType];

  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {entityLabel} profile
        </p>
        <h2 className="text-lg font-semibold text-foreground">
          {windowState.title}
        </h2>
        {windowState.subtitle ? (
          <p className="text-sm text-muted-foreground">
            {windowState.subtitle}
          </p>
        ) : null}
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">Entity type</dt>
          <dd className="font-medium text-foreground">{entityLabel}</dd>
        </div>
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">Record ID</dt>
          <dd className="break-all font-mono text-xs text-foreground">
            {windowState.entityId}
          </dd>
        </div>
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">Mode</dt>
          <dd className="font-medium capitalize text-foreground">
            {windowState.mode}
          </dd>
        </div>
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2">
          <dt className="text-xs text-muted-foreground">Initial tab</dt>
          <dd className="font-medium text-foreground">
            {windowState.initialTab ?? "Overview"}
          </dd>
        </div>
      </dl>
      {windowState.isArchived ? (
        <p className="rounded-md border border-accent/50 bg-accent/15 px-3 py-2 text-xs text-foreground">
          This record is archived.
        </p>
      ) : null}
    </div>
  );
}

interface DesktopWindowLayerProps {
  renderWindowContent?: DesktopWindowContentRenderer;
}

export function DesktopWindowLayer({
  renderWindowContent,
}: DesktopWindowLayerProps) {
  const { windows, viewport } = useDesktopWindow();
  const location = useLocation();
  const isMobileRoute =
    location.pathname === "/m" || location.pathname.startsWith("/m/");
  const isNarrowViewport = viewport.width < DESKTOP_MIN_LAYOUT_WIDTH;

  if (
    typeof document === "undefined" ||
    isMobileRoute ||
    windows.length === 0
  ) {
    return null;
  }

  const renderContent: DesktopWindowContentRenderer =
    renderWindowContent ??
    ((windowState) => <DefaultWindowContent windowState={windowState} />);

  return createPortal(
    <div
      hidden={isNarrowViewport}
      aria-hidden={isNarrowViewport || undefined}
    >
      {windows.map((windowState) => (
        <FloatingProfileWindow
          key={windowState.id}
          windowState={windowState}
          hidden={windowState.isMinimized}
          ariaHidden={windowState.isMinimized || undefined}
        >
          {renderContent(windowState)}
        </FloatingProfileWindow>
      ))}
      <DesktopWindowTaskbar />
    </div>,
    document.body,
  );
}
