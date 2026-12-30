import { describe, expect, it } from "vitest";
import {
  DESKTOP_WINDOW_Z_BASE,
  DESKTOP_WINDOW_Z_CEILING,
  MAX_DESKTOP_WINDOWS,
  MIN_VISIBLE_TITLEBAR_X,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  buildDesktopWindowId,
  clampWindowBounds,
  closeDesktopWindow,
  computeInitialWindowRect,
  focusDesktopWindow,
  getTopmostVisibleWindowId,
  minimizeDesktopWindow,
  moveDesktopWindow,
  normalizeWindowZIndices,
  openOrFocusDesktopWindow,
  resizeDesktopWindow,
  toggleMaximizeDesktopWindow,
  updateDesktopWindowMeta,
  type DesktopWindowOpenRequest,
  type DesktopWindowState,
  type ViewportBounds,
} from "./desktopWindows";

const VIEWPORT: ViewportBounds = { width: 1440, height: 900 };

function request(
  entityType: DesktopWindowOpenRequest["entityType"],
  entityId: string,
  title: string,
): DesktopWindowOpenRequest {
  return { entityType, entityId, title };
}

function openSixWindows(viewport: ViewportBounds = VIEWPORT): DesktopWindowState[] {
  let windows: DesktopWindowState[] = [];
  const requests: DesktopWindowOpenRequest[] = [
    request("lead", "lead-1", "Lead One"),
    request("customer", "customer-1", "Customer One"),
    request("professional", "professional-1", "Professional One"),
    request("task", "task-1", "Task One"),
    request("lead", "lead-2", "Lead Two"),
    request("customer", "customer-2", "Customer Two"),
  ];

  for (const nextRequest of requests) {
    const result = openOrFocusDesktopWindow(windows, nextRequest, viewport);
    expect(result.status).toBe("opened");
    windows = result.windows;
  }

  return windows;
}

describe("desktopWindows engine", () => {
  it("builds deterministic window ids from entity type and id", () => {
    expect(buildDesktopWindowId("lead", "abc-123")).toBe("lead:abc-123");
    expect(buildDesktopWindowId("task", "t-9")).toBe("task:t-9");
  });

  it("deduplicates re-open, restores minimized windows, and refreshes metadata", () => {
    const opened = openOrFocusDesktopWindow(
      [],
      request("lead", "lead-1", "Asha Mehta"),
      VIEWPORT,
    );
    expect(opened.status).toBe("opened");
    expect(opened.windowId).toBe("lead:lead-1");
    expect(opened.windows).toHaveLength(1);
    expect(opened.windows[0].zIndex).toBe(DESKTOP_WINDOW_Z_BASE);

    const minimized = minimizeDesktopWindow(opened.windows, "lead:lead-1");
    expect(minimized[0].isMinimized).toBe(true);

    const reopened = openOrFocusDesktopWindow(
      minimized,
      {
        entityType: "lead",
        entityId: "lead-1",
        title: "Asha Mehta Updated",
        subtitle: "Mumbai",
        mode: "edit",
        initialTab: "tasks",
      },
      VIEWPORT,
    );

    expect(reopened.status).toBe("focused");
    expect(reopened.windowId).toBe("lead:lead-1");
    expect(reopened.windows).toHaveLength(1);
    expect(reopened.windows[0].isMinimized).toBe(false);
    expect(reopened.windows[0].title).toBe("Asha Mehta Updated");
    expect(reopened.windows[0].subtitle).toBe("Mumbai");
    expect(reopened.windows[0].mode).toBe("edit");
    expect(reopened.windows[0].initialTab).toBe("tasks");
    expect(reopened.windows[0].zIndex).toBe(DESKTOP_WINDOW_Z_BASE);
    expect(reopened.windows.every((windowState) => !windowState.isMinimized)).toBe(true);
  });

  it("rejects blank or whitespace entity ids without mutating the window list", () => {
    const opened = openOrFocusDesktopWindow(
      [],
      request("lead", "lead-1", "Lead One"),
      VIEWPORT,
    );

    const whitespace = openOrFocusDesktopWindow(
      opened.windows,
      request("lead", "   ", "Whitespace"),
      VIEWPORT,
    );
    expect(whitespace.status).toBe("invalid");
    expect(whitespace.windowId).toBeNull();
    expect(whitespace.windows).toHaveLength(1);
    expect(whitespace.windows[0].id).toBe("lead:lead-1");

    const empty = openOrFocusDesktopWindow(
      [],
      request("customer", "", "Empty"),
      VIEWPORT,
    );
    expect(empty.status).toBe("invalid");
    expect(empty.windowId).toBeNull();
    expect(empty.windows).toHaveLength(0);
  });

  it("preserves dirty edit mode when an open window is re-requested in view mode", () => {
    const opened = openOrFocusDesktopWindow(
      [],
      {
        entityType: "lead",
        entityId: "lead-1",
        title: "Asha Mehta",
        mode: "edit",
      },
      VIEWPORT,
    );
    const dirty = updateDesktopWindowMeta(opened.windows, "lead:lead-1", {
      hasUnsavedChanges: true,
    });

    const refocused = openOrFocusDesktopWindow(
      dirty,
      {
        entityType: "lead",
        entityId: "lead-1",
        mode: "view",
      },
      VIEWPORT,
    );
    expect(refocused.status).toBe("focused");
    expect(refocused.windows[0].mode).toBe("edit");
    expect(refocused.windows[0].hasUnsavedChanges).toBe(true);

    const clean = updateDesktopWindowMeta(dirty, "lead:lead-1", {
      hasUnsavedChanges: false,
    });
    const switched = openOrFocusDesktopWindow(
      clean,
      {
        entityType: "lead",
        entityId: "lead-1",
        mode: "view",
      },
      VIEWPORT,
    );
    expect(switched.windows[0].mode).toBe("view");
  });

  it("caps distinct windows at six and returns limit_reached for the seventh", () => {
    const windows = openSixWindows();
    expect(windows).toHaveLength(MAX_DESKTOP_WINDOWS);

    const seventh = openOrFocusDesktopWindow(
      windows,
      request("professional", "professional-2", "Professional Two"),
      VIEWPORT,
    );

    expect(seventh.status).toBe("limit_reached");
    expect(seventh.windowId).toBeNull();
    expect(seventh.windows).toHaveLength(MAX_DESKTOP_WINDOWS);
    expect(seventh.windows.map((windowState) => windowState.id)).not.toContain(
      "professional:professional-2",
    );
    expect(
      seventh.windows.every(
        (windowState) => windowState.zIndex >= DESKTOP_WINDOW_Z_BASE,
      ),
    ).toBe(true);
    expect(
      seventh.windows.every(
        (windowState) => windowState.zIndex <= DESKTOP_WINDOW_Z_CEILING,
      ),
    ).toBe(true);

    const existingWhenFull = openOrFocusDesktopWindow(
      seventh.windows,
      request("lead", "lead-1", "Lead One"),
      VIEWPORT,
    );
    expect(existingWhenFull.status).toBe("focused");
    expect(existingWhenFull.windows).toHaveLength(MAX_DESKTOP_WINDOWS);
  });

  it("clamps window bounds to minimum size, vertical top, and visible title bar x", () => {
    const clamped = clampWindowBounds(
      { x: -5000, y: -100, width: 100, height: 100 },
      VIEWPORT,
    );
    expect(clamped.width).toBe(MIN_WINDOW_WIDTH);
    expect(clamped.height).toBe(MIN_WINDOW_HEIGHT);
    expect(clamped.y).toBe(0);
    expect(clamped.x).toBe(MIN_VISIBLE_TITLEBAR_X - MIN_WINDOW_WIDTH);
    expect(clamped.x + clamped.width).toBe(MIN_VISIBLE_TITLEBAR_X);

    const smallViewport = { width: 1024, height: 768 };
    const oversized = clampWindowBounds(
      { x: 5000, y: 5000, width: 2000, height: 2000 },
      smallViewport,
    );
    expect(oversized.width).toBe(1024);
    expect(oversized.height).toBe(768 - 64);
    expect(oversized.y).toBeGreaterThanOrEqual(0);
    expect(oversized.x).toBe(smallViewport.width - MIN_VISIBLE_TITLEBAR_X);
    expect(smallViewport.width - oversized.x).toBe(MIN_VISIBLE_TITLEBAR_X);
  });

  it("centers the first window and cascades subsequent windows inside the viewport", () => {
    const first = computeInitialWindowRect(0, VIEWPORT);
    expect(first.width).toBe(1060);
    expect(first.height).toBe(680);
    expect(first.x).toBe(Math.floor((VIEWPORT.width - first.width) / 2));
    expect(first.y).toBe(
      Math.floor((VIEWPORT.height - 64 - first.height) / 2),
    );

    const second = computeInitialWindowRect(1, VIEWPORT);
    expect(second.x).toBe(first.x + 32);
    expect(second.y).toBe(first.y + 28);

    const third = computeInitialWindowRect(2, VIEWPORT);
    expect(third.x).toBe(first.x + 64);
    expect(third.y).toBe(first.y + 56);

    const narrowViewport = { width: 1024, height: 768 };
    for (let count = 0; count < MAX_DESKTOP_WINDOWS; count += 1) {
      const rect = computeInitialWindowRect(count, narrowViewport);
      expect(rect.width).toBeGreaterThanOrEqual(MIN_WINDOW_WIDTH);
      expect(rect.height).toBeGreaterThanOrEqual(MIN_WINDOW_HEIGHT);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(narrowViewport.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(
        narrowViewport.height - 64,
      );
    }
  });

  it("normalizes z-indices into 60..74 across 1000 focus swaps", () => {
    let windows = openSixWindows();
    const ids = windows.map((windowState) => windowState.id);

    for (let step = 0; step < 1000; step += 1) {
      const targetId = ids[step % ids.length];
      windows = focusDesktopWindow(windows, targetId);
      const zIndices = windows.map((windowState) => windowState.zIndex);
      expect(new Set(zIndices).size).toBe(windows.length);
      expect(Math.min(...zIndices)).toBe(DESKTOP_WINDOW_Z_BASE);
      expect(Math.max(...zIndices)).toBeLessThanOrEqual(
        DESKTOP_WINDOW_Z_CEILING,
      );
    }

    const focusedId = ids[999 % ids.length];
    const focusedWindow = windows.find(
      (windowState) => windowState.id === focusedId,
    );
    expect(focusedWindow?.zIndex).toBe(
      DESKTOP_WINDOW_Z_BASE + windows.length - 1,
    );

    const packed = normalizeWindowZIndices(
      windows.map((windowState, index) => ({
        ...windowState,
        zIndex: 500 + index * 40,
      })),
    );
    expect(
      packed
        .map((windowState) => windowState.zIndex)
        .sort((a, b) => a - b),
    ).toEqual([60, 61, 62, 63, 64, 65]);
  });

  it("keeps z-indices packed after closing a middle window", () => {
    const windows = openSixWindows();
    const closed = closeDesktopWindow(windows, "professional:professional-1");
    expect(closed).toHaveLength(5);
    expect(
      closed
        .map((windowState) => windowState.zIndex)
        .sort((a, b) => a - b),
    ).toEqual([60, 61, 62, 63, 64]);
    expect(closed.every((windowState) => windowState.id !== "professional:professional-1")).toBe(true);

    const unchanged = closeDesktopWindow(closed, "missing:id");
    expect(unchanged).toHaveLength(5);
  });

  it("moves and resizes unmaximized windows with clamping, and ignores maximized windows", () => {
    const opened = openOrFocusDesktopWindow(
      [],
      request("lead", "lead-1", "Lead One"),
      VIEWPORT,
    );
    const id = "lead:lead-1";

    const moved = moveDesktopWindow(
      opened.windows,
      id,
      -10000,
      -500,
      VIEWPORT,
    );
    expect(moved[0].x).toBe(MIN_VISIBLE_TITLEBAR_X - opened.windows[0].width);
    expect(moved[0].y).toBe(0);

    const resized = resizeDesktopWindow(moved, id, 10, 10, VIEWPORT);
    expect(resized[0].width).toBe(MIN_WINDOW_WIDTH);
    expect(resized[0].height).toBe(MIN_WINDOW_HEIGHT);

    const maximized = toggleMaximizeDesktopWindow(resized, id);
    expect(maximized[0].isMaximized).toBe(true);
    const blockedMove = moveDesktopWindow(maximized, id, 20, 20, VIEWPORT);
    expect(blockedMove[0].x).toBe(resized[0].x);
    expect(blockedMove[0].y).toBe(resized[0].y);
    const blockedResize = resizeDesktopWindow(maximized, id, 600, 500, VIEWPORT);
    expect(blockedResize[0].width).toBe(resized[0].width);
    expect(blockedResize[0].height).toBe(resized[0].height);
  });

  it("updates metadata patches and toggles maximize state", () => {
    const opened = openOrFocusDesktopWindow(
      [],
      request("task", "task-1", "Task One"),
      VIEWPORT,
    );
    const id = "task:task-1";

    const patched = updateDesktopWindowMeta(opened.windows, id, {
      hasUnsavedChanges: true,
      title: "Task One Edited",
      initialTab: "activity",
    });
    expect(patched[0].hasUnsavedChanges).toBe(true);
    expect(patched[0].title).toBe("Task One Edited");
    expect(patched[0].initialTab).toBe("activity");
    expect(patched[0].subtitle).toBeUndefined();

    const toggledOn = toggleMaximizeDesktopWindow(patched, id);
    const toggledOff = toggleMaximizeDesktopWindow(toggledOn, id);
    expect(toggledOn[0].isMaximized).toBe(true);
    expect(toggledOff[0].isMaximized).toBe(false);
  });

  it("picks the topmost visible window and ignores minimized windows", () => {
    let windows = openSixWindows();

    expect(getTopmostVisibleWindowId(windows)).toBe("customer:customer-2");

    windows = minimizeDesktopWindow(windows, "customer:customer-2");
    expect(getTopmostVisibleWindowId(windows)).toBe("lead:lead-2");

    windows = focusDesktopWindow(windows, "lead:lead-1");
    expect(getTopmostVisibleWindowId(windows)).toBe("lead:lead-1");

    windows = windows.map((windowState) => ({
      ...windowState,
      isMinimized: true,
    }));
    expect(getTopmostVisibleWindowId(windows)).toBeNull();
    expect(getTopmostVisibleWindowId([])).toBeNull();
  });
});
