import React from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import {
  DESKTOP_MIN_LAYOUT_WIDTH,
  useDesktopWindow,
} from "@/contexts/DesktopWindowContext";
import { type DesktopWindowState } from "@/lib/desktopWindows";
import { FloatingProfileWindow } from "./FloatingProfileWindow";
import { DesktopWindowTaskbar } from "./DesktopWindowTaskbar";
import { DesktopProfileWindowBody } from "./DesktopProfileWindowBody";

export type DesktopWindowContentRenderer = (
  windowState: DesktopWindowState,
) => React.ReactNode;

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
    ((windowState) => (
      <DesktopProfileWindowBody windowState={windowState} />
    ));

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
