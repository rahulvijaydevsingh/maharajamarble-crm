export const MAX_DESKTOP_WINDOWS = 6;

/** Floating windows occupy z-index 60..74. The taskbar dock sits at 75. */
export const DESKTOP_WINDOW_Z_BASE = 60;
export const DESKTOP_WINDOW_Z_CEILING = 74;
export const DESKTOP_TASKBAR_Z_INDEX = 75;
/** ZLayerContext sub-modals start at 80; Radix portals use 220. */
export const DESKTOP_SUBMODAL_Z_BASE = 80;
export const DESKTOP_PORTAL_Z_INDEX = 220;

export const MIN_WINDOW_WIDTH = 480;
export const MIN_WINDOW_HEIGHT = 420;
export const DEFAULT_WINDOW_WIDTH = 1060;
export const DEFAULT_WINDOW_HEIGHT = 680;
export const MIN_VISIBLE_TITLEBAR_X = 160;

export const DESKTOP_TASKBAR_HEIGHT = 64;

const MIN_VISIBLE_TITLEBAR_Y = 40;
const CASCADE_STEP_X = 32;
const CASCADE_STEP_Y = 28;
const FALLBACK_VIEWPORT_WIDTH = 1280;
const FALLBACK_VIEWPORT_HEIGHT = 800;

export type DesktopWindowEntityType = "lead" | "customer" | "professional" | "task";

export type DesktopWindowMode = "view" | "edit";

export interface DesktopWindowOpenRequest {
  entityType: DesktopWindowEntityType;
  entityId: string;
  title?: string;
  subtitle?: string;
  mode?: DesktopWindowMode;
  initialTab?: string;
  isArchived?: boolean;
}

export interface DesktopWindowState {
  id: string;
  entityType: DesktopWindowEntityType;
  entityId: string;
  title: string;
  subtitle?: string;
  mode: DesktopWindowMode;
  initialTab?: string;
  isArchived?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  isMinimized: boolean;
  isMaximized: boolean;
  hasUnsavedChanges: boolean;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

export interface DesktopWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DesktopWindowMetaPatch = Partial<
  Pick<
    DesktopWindowState,
    "title" | "subtitle" | "mode" | "initialTab" | "isArchived" | "hasUnsavedChanges"
  >
>;

export type DesktopWindowOpenStatus =
  | "opened"
  | "focused"
  | "limit_reached"
  | "invalid";

export interface DesktopWindowOpenResult {
  windows: DesktopWindowState[];
  status: DesktopWindowOpenStatus;
  windowId: string | null;
}

export const DESKTOP_WINDOW_ENTITY_LABELS: Record<DesktopWindowEntityType, string> = {
  lead: "Lead",
  customer: "Customer",
  professional: "Professional",
  task: "Task",
};

function toFiniteNumber(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function normalizeViewport(viewport: ViewportBounds): ViewportBounds {
  return {
    width: Math.max(1, Math.floor(toFiniteNumber(viewport.width, FALLBACK_VIEWPORT_WIDTH))),
    height: Math.max(1, Math.floor(toFiniteNumber(viewport.height, FALLBACK_VIEWPORT_HEIGHT))),
  };
}

function getWorkAreaHeight(viewport: ViewportBounds): number {
  return Math.max(1, viewport.height - DESKTOP_TASKBAR_HEIGHT);
}

function wrapIntoRange(value: number, max: number): number {
  if (max <= 0) return 0;
  const rounded = Math.floor(value);
  if (rounded >= 0 && rounded <= max) return rounded;
  const span = max + 1;
  return ((rounded % span) + span) % span;
}

function getHighestZIndex(windows: readonly DesktopWindowState[]): number {
  return windows.reduce(
    (highest, windowState) => Math.max(highest, windowState.zIndex),
    DESKTOP_WINDOW_Z_BASE - 1,
  );
}

function applyMetaPatch(
  target: DesktopWindowState,
  patch: DesktopWindowMetaPatch,
): DesktopWindowState {
  return {
    ...target,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
    ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
    ...(patch.initialTab !== undefined ? { initialTab: patch.initialTab } : {}),
    ...(patch.isArchived !== undefined ? { isArchived: patch.isArchived } : {}),
    ...(patch.hasUnsavedChanges !== undefined
      ? { hasUnsavedChanges: patch.hasUnsavedChanges }
      : {}),
  };
}

export function buildDesktopWindowId(
  entityType: DesktopWindowEntityType,
  entityId: string,
): string {
  return `${entityType}:${entityId}`;
}

export function clampWindowBounds(
  rect: DesktopWindowRect,
  viewport: ViewportBounds,
): DesktopWindowRect {
  const safeViewport = normalizeViewport(viewport);
  const workAreaHeight = getWorkAreaHeight(safeViewport);

  const maxWidth = Math.max(1, safeViewport.width);
  const minWidth = Math.min(MIN_WINDOW_WIDTH, maxWidth);
  const width = clamp(
    toFiniteNumber(rect.width, DEFAULT_WINDOW_WIDTH),
    minWidth,
    maxWidth,
  );

  const maxHeight = Math.max(1, workAreaHeight);
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, maxHeight);
  const height = clamp(
    toFiniteNumber(rect.height, DEFAULT_WINDOW_HEIGHT),
    minHeight,
    maxHeight,
  );

  const minX = Math.min(0, MIN_VISIBLE_TITLEBAR_X - width);
  const maxX = Math.max(minX, safeViewport.width - MIN_VISIBLE_TITLEBAR_X);
  const x = clamp(toFiniteNumber(rect.x, 0), minX, maxX);

  const maxY = Math.max(
    0,
    safeViewport.height - DESKTOP_TASKBAR_HEIGHT - MIN_VISIBLE_TITLEBAR_Y,
  );
  const y = clamp(toFiniteNumber(rect.y, 0), 0, maxY);

  return { x, y, width, height };
}

export function computeInitialWindowRect(
  existingCount: number,
  viewport: ViewportBounds,
): DesktopWindowRect {
  const safeViewport = normalizeViewport(viewport);
  const count = Math.max(0, Math.floor(toFiniteNumber(existingCount, 0)));
  const workAreaHeight = getWorkAreaHeight(safeViewport);

  const maxWidth = Math.max(1, safeViewport.width);
  const minWidth = Math.min(MIN_WINDOW_WIDTH, maxWidth);
  const targetWidth = Math.min(
    DEFAULT_WINDOW_WIDTH,
    Math.max(1, Math.floor(safeViewport.width * 0.9)),
  );
  const width = clamp(targetWidth, minWidth, maxWidth);

  const maxHeight = Math.max(1, workAreaHeight);
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, maxHeight);
  const targetHeight = Math.min(
    DEFAULT_WINDOW_HEIGHT,
    Math.max(1, Math.floor(safeViewport.height * 0.85)),
  );
  const height = clamp(targetHeight, minHeight, maxHeight);

  const maxX = Math.max(0, safeViewport.width - width);
  const maxY = Math.max(0, workAreaHeight - height);
  const baseX = Math.floor(maxX / 2);
  const baseY = Math.floor(maxY / 2);

  const desiredX = baseX + count * CASCADE_STEP_X;
  const desiredY = baseY + count * CASCADE_STEP_Y;
  const x = wrapIntoRange(desiredX, maxX);
  const y = wrapIntoRange(desiredY, maxY);

  return clampWindowBounds({ x, y, width, height }, safeViewport);
}

export function normalizeWindowZIndices(
  windows: readonly DesktopWindowState[],
): DesktopWindowState[] {
  const sorted = windows
    .map((windowState, index) => ({ windowState, index }))
    .sort(
      (a, b) =>
        a.windowState.zIndex - b.windowState.zIndex || a.index - b.index,
    );

  const zIndexById = new Map<string, number>();
  sorted.forEach((entry, position) => {
    zIndexById.set(entry.windowState.id, DESKTOP_WINDOW_Z_BASE + position);
  });

  return windows.map((windowState) => ({
    ...windowState,
    zIndex: zIndexById.get(windowState.id) ?? DESKTOP_WINDOW_Z_BASE,
  }));
}

export function openOrFocusDesktopWindow(
  windows: readonly DesktopWindowState[],
  request: DesktopWindowOpenRequest,
  viewport: ViewportBounds,
): DesktopWindowOpenResult {
  const entityId = request.entityId.trim();
  if (entityId.length === 0) {
    return {
      windows: normalizeWindowZIndices(windows),
      status: "invalid",
      windowId: null,
    };
  }
  const id = buildDesktopWindowId(request.entityType, entityId);
  const existing = windows.find((windowState) => windowState.id === id);
  const highestZ = getHighestZIndex(windows);

  if (existing) {
    const preserveDirtyEditMode =
      existing.mode === "edit" && existing.hasUnsavedChanges;
    const trimmedTitle = request.title?.trim();
    const patch: DesktopWindowMetaPatch = {
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
      ...(request.subtitle !== undefined ? { subtitle: request.subtitle } : {}),
      ...(!preserveDirtyEditMode && request.mode !== undefined
        ? { mode: request.mode }
        : {}),
      ...(request.initialTab !== undefined
        ? { initialTab: request.initialTab }
        : {}),
      ...(request.isArchived !== undefined
        ? { isArchived: request.isArchived }
        : {}),
    };

    const focused = windows.map((windowState) =>
      windowState.id === id
        ? applyMetaPatch(
            { ...windowState, isMinimized: false, zIndex: highestZ + 1 },
            patch,
          )
        : windowState,
    );

    return {
      windows: normalizeWindowZIndices(focused),
      status: "focused",
      windowId: id,
    };
  }

  if (windows.length >= MAX_DESKTOP_WINDOWS) {
    return {
      windows: normalizeWindowZIndices(windows),
      status: "limit_reached",
      windowId: null,
    };
  }

  const rect = computeInitialWindowRect(windows.length, viewport);
  const trimmedTitle = request.title?.trim();
  const newWindow: DesktopWindowState = {
    id,
    entityType: request.entityType,
    entityId,
    title:
      trimmedTitle ||
      `${DESKTOP_WINDOW_ENTITY_LABELS[request.entityType]} ${entityId.slice(0, 8)}`,
    ...(request.subtitle !== undefined ? { subtitle: request.subtitle } : {}),
    mode: request.mode ?? "view",
    ...(request.initialTab !== undefined
      ? { initialTab: request.initialTab }
      : {}),
    ...(request.isArchived !== undefined
      ? { isArchived: request.isArchived }
      : {}),
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    zIndex: highestZ + 1,
    isMinimized: false,
    isMaximized: false,
    hasUnsavedChanges: false,
  };

  return {
    windows: normalizeWindowZIndices([...windows, newWindow]),
    status: "opened",
    windowId: id,
  };
}

export function focusDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
): DesktopWindowState[] {
  const target = windows.find((windowState) => windowState.id === id);
  if (!target) return normalizeWindowZIndices(windows);

  const highestZ = getHighestZIndex(windows);
  const isAlreadyTopmost =
    !target.isMinimized &&
    windows.every(
      (windowState) =>
        windowState.id === id || windowState.zIndex < target.zIndex,
    );

  if (isAlreadyTopmost) {
    return normalizeWindowZIndices(windows);
  }

  const bumped = windows.map((windowState) =>
    windowState.id === id
      ? { ...windowState, isMinimized: false, zIndex: highestZ + 1 }
      : windowState,
  );

  return normalizeWindowZIndices(bumped);
}

export function minimizeDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
): DesktopWindowState[] {
  return windows.map((windowState) =>
    windowState.id === id
      ? { ...windowState, isMinimized: true }
      : windowState,
  );
}

export function toggleMaximizeDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
): DesktopWindowState[] {
  return windows.map((windowState) =>
    windowState.id === id
      ? { ...windowState, isMaximized: !windowState.isMaximized }
      : windowState,
  );
}

export function moveDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
  x: number,
  y: number,
  viewport: ViewportBounds,
): DesktopWindowState[] {
  const target = windows.find((windowState) => windowState.id === id);
  if (!target || target.isMaximized) return [...windows];

  const bounds = clampWindowBounds(
    { x, y, width: target.width, height: target.height },
    viewport,
  );

  return windows.map((windowState) =>
    windowState.id === id
      ? {
          ...windowState,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        }
      : windowState,
  );
}

export function resizeDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
  width: number,
  height: number,
  viewport: ViewportBounds,
): DesktopWindowState[] {
  const target = windows.find((windowState) => windowState.id === id);
  if (!target || target.isMaximized) return [...windows];

  const bounds = clampWindowBounds(
    { x: target.x, y: target.y, width, height },
    viewport,
  );

  return windows.map((windowState) =>
    windowState.id === id
      ? {
          ...windowState,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        }
      : windowState,
  );
}

export function updateDesktopWindowMeta(
  windows: readonly DesktopWindowState[],
  id: string,
  patch: DesktopWindowMetaPatch,
): DesktopWindowState[] {
  const target = windows.find((windowState) => windowState.id === id);
  if (!target) return [...windows];

  return windows.map((windowState) =>
    windowState.id === id
      ? applyMetaPatch(windowState, patch)
      : windowState,
  );
}

export function closeDesktopWindow(
  windows: readonly DesktopWindowState[],
  id: string,
): DesktopWindowState[] {
  const remaining = windows.filter((windowState) => windowState.id !== id);
  if (remaining.length === windows.length) {
    return normalizeWindowZIndices(windows);
  }
  return normalizeWindowZIndices(remaining);
}

export function getTopmostVisibleWindowId(
  windows: readonly DesktopWindowState[],
): string | null {
  let topmost: DesktopWindowState | null = null;

  for (const windowState of windows) {
    if (windowState.isMinimized) continue;
    if (!topmost || windowState.zIndex >= topmost.zIndex) {
      topmost = windowState;
    }
  }

  return topmost ? topmost.id : null;
}
