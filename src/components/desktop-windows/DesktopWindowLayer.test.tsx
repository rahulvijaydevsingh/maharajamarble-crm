// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import {
  DesktopWindowProvider,
  useDesktopWindow,
} from "@/contexts/DesktopWindowContext";
import type {
  DesktopWindowOpenRequest,
  DesktopWindowState,
} from "@/lib/desktopWindows";
import { DesktopWindowLayer } from "./DesktopWindowLayer";

const authState = vi.hoisted(() => ({ user: { id: "user-1" } as { id: string } | null }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: authState.user }),
}));

const OPEN_REQUESTS: DesktopWindowOpenRequest[] = [
  {
    entityType: "lead",
    entityId: "lead-1",
    title: "Asha Mehta",
    subtitle: "Lead",
  },
  {
    entityType: "customer",
    entityId: "customer-1",
    title: "Marble House",
    subtitle: "Customer",
  },
  {
    entityType: "professional",
    entityId: "professional-1",
    title: "Ravi Stoneworks",
  },
  {
    entityType: "task",
    entityId: "task-1",
    title: "Follow up on quote",
  },
  {
    entityType: "lead",
    entityId: "lead-2",
    title: "Neha Sharma",
  },
  {
    entityType: "customer",
    entityId: "customer-2",
    title: "Granite Palace",
  },
  {
    entityType: "professional",
    entityId: "professional-2",
    title: "Suresh Marbles",
  },
];

const LIMIT_MESSAGE =
  "Maximum 6 profile windows open — close one before opening another.";

function TestWindowBody({
  windowState,
}: {
  windowState: DesktopWindowState;
}) {
  const { updateWindowMeta } = useDesktopWindow();
  const [note, setNote] = React.useState("");

  return (
    <div>
      <p>Body for {windowState.title}</p>
      <input
        aria-label={`Draft note for ${windowState.title}`}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <button
        type="button"
        onClick={() =>
          updateWindowMeta(windowState.id, { hasUnsavedChanges: true })
        }
      >
        Mark unsaved
      </button>
    </div>
  );
}

function TestHarness() {
  const { openProfileWindow } = useDesktopWindow();
  const navigate = useNavigate();

  return (
    <div>
      {OPEN_REQUESTS.map((request) => (
        <button
          key={`${request.entityType}:${request.entityId}`}
          type="button"
          onClick={() => openProfileWindow(request)}
        >
          Open {request.title}
        </button>
      ))}
      <button type="button" onClick={() => navigate("/m/today")}>
        Go to mobile route
      </button>
      <button type="button" onClick={() => navigate("/leads")}>
        Go to leads route
      </button>
      <DesktopWindowLayer
        renderWindowContent={(windowState) => (
          <TestWindowBody windowState={windowState} />
        )}
      />
    </div>
  );
}

function renderHarness() {
  return render(
    <>
      <Toaster />
      <MemoryRouter initialEntries={["/leads"]}>
        <DesktopWindowProvider>
          <TestHarness />
        </DesktopWindowProvider>
      </MemoryRouter>
    </>,
  );
}

function getWindowRegion(title: string): HTMLElement {
  return screen.getByRole("region", { name: new RegExp(title) });
}

function getAllWindows(): HTMLElement[] {
  return screen.getAllByRole("region", { name: /window:/ });
}

function getToolbar(): HTMLElement {
  return screen.getByRole("toolbar", { name: "Open profile windows" });
}

function fireIconPointerDown(target: Element, pointerId = 1): void {
  const event = new MouseEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 12,
    clientY: 12,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(target, event);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DesktopWindowLayer", () => {
  it("opens two distinct windows, deduplicates re-open, and restores focus", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    await user.click(screen.getByRole("button", { name: "Open Marble House" }));

    expect(getAllWindows()).toHaveLength(2);
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
    expect(getWindowRegion("Marble House")).toBeTruthy();

    const toolbar = getToolbar();
    expect(
      within(toolbar).getAllByRole("button", {
        name: /^(Focus|Restore|Minimize) /,
      }),
    ).toHaveLength(2);

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Minimize window",
      }),
    );
    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    expect(getAllWindows()).toHaveLength(2);
    expect(getWindowRegion("Asha Mehta").style.zIndex).toBe("61");
    expect(getWindowRegion("Marble House").style.zIndex).toBe("60");
    expect(
      within(getToolbar()).getAllByRole("button", {
        name: /^(Focus|Restore|Minimize) /,
      }),
    ).toHaveLength(2);
  });

  it("hides a minimized window while keeping its taskbar pill, and restores it from the pill", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Minimize window",
      }),
    );

    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();

    // The minimized root must carry the `hidden` class and must not keep
    // `flex`, otherwise Tailwind's `.flex { display: flex }` wins over the
    // native [hidden] rule and the window stays visible in real browsers.
    const minimizedRoot = document.querySelector<HTMLElement>(
      "[data-window-id]",
    );
    expect(minimizedRoot).not.toBeNull();
    expect(minimizedRoot!.hidden).toBe(true);
    expect(minimizedRoot!.classList.contains("hidden")).toBe(true);
    expect(minimizedRoot!.classList.contains("flex")).toBe(false);

    const toolbar = getToolbar();
    const restorePill = within(toolbar).getByRole("button", {
      name: "Restore Asha Mehta",
    });
    expect(restorePill).toBeTruthy();

    await user.click(restorePill);

    const restoredRoot = document.querySelector<HTMLElement>(
      "[data-window-id]",
    );
    expect(restoredRoot).not.toBeNull();
    expect(restoredRoot!.hidden).toBe(false);
    expect(restoredRoot!.classList.contains("flex")).toBe(true);
    expect(restoredRoot!.classList.contains("hidden")).toBe(false);

    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
    expect(
      within(getToolbar()).getByRole("button", {
        name: "Minimize Asha Mehta",
      }),
    ).toBeTruthy();
  });

  it("preserves child input state when a window is minimized and restored", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    const input = within(getWindowRegion("Asha Mehta")).getByLabelText(
      "Draft note for Asha Mehta",
    ) as HTMLInputElement;
    await user.type(input, "keep this draft");

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Minimize window",
      }),
    );
    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();

    await user.click(
      within(getToolbar()).getByRole("button", {
        name: "Restore Asha Mehta",
      }),
    );

    const restoredInput = within(
      getWindowRegion("Asha Mehta"),
    ).getByLabelText("Draft note for Asha Mehta") as HTMLInputElement;
    expect(restoredInput.value).toBe("keep this draft");
  });

  it("toggles maximize and closes only the topmost visible window on Escape", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    await user.click(screen.getByRole("button", { name: "Open Marble House" }));

    await user.click(
      within(getWindowRegion("Marble House")).getByRole("button", {
        name: "Maximize window",
      }),
    );
    expect(getWindowRegion("Marble House").getAttribute("data-maximized")).toBe(
      "true",
    );
    expect(
      within(getWindowRegion("Marble House")).getByRole("button", {
        name: "Restore window",
      }),
    ).toBeTruthy();

    await user.click(
      within(getWindowRegion("Marble House")).getByRole("button", {
        name: "Restore window",
      }),
    );
    expect(getWindowRegion("Marble House").getAttribute("data-maximized")).toBe(
      "false",
    );

    await user.click(
      within(getWindowRegion("Marble House")).getByRole("button", {
        name: "Maximize window",
      }),
    );
    await user.keyboard("{Escape}");

    expect(getAllWindows()).toHaveLength(1);
    expect(screen.queryByRole("region", { name: /Marble House/ })).toBeNull();
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
  });

  it("keeps the window count at 6 and shows the limit toast on a seventh open", async () => {
    const user = userEvent.setup();
    renderHarness();

    for (const request of OPEN_REQUESTS.slice(0, 6)) {
      await user.click(
        screen.getByRole("button", { name: `Open ${request.title}` }),
      );
    }
    expect(getAllWindows()).toHaveLength(6);

    await user.click(
      screen.getByRole("button", {
        name: `Open ${OPEN_REQUESTS[6].title}`,
      }),
    );

    expect(getAllWindows()).toHaveLength(6);
    expect(await screen.findByText(LIMIT_MESSAGE)).toBeTruthy();
  });

  it("shows an in-app discard confirmation for unsaved changes without calling window.confirm", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm");
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Mark unsaved",
      }),
    );
    expect(
      within(getWindowRegion("Asha Mehta")).getByLabelText("Unsaved changes"),
    ).toBeTruthy();

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Close window",
      }),
    );

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Discard & Close" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep Editing" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Keep Editing" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();

    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Close window",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Discard & Close" }));

    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("toolbar", { name: "Open profile windows" }),
    ).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("routes taskbar close and Escape on a dirty window through the discard bar with focus on Keep Editing", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    await user.click(
      within(getWindowRegion("Asha Mehta")).getByRole("button", {
        name: "Mark unsaved",
      }),
    );

    await user.click(
      within(getToolbar()).getByRole("button", { name: "Close Asha Mehta" }),
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Keep Editing" }),
    );

    await user.click(screen.getByRole("button", { name: "Keep Editing" }));
    expect(screen.queryByRole("alert")).toBeNull();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Keep Editing" }),
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
  });

  it("closes a higher floating window when only a lower z-50 dialog is open, and stops for a higher z-220 overlay", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    expect(getWindowRegion("Asha Mehta").style.zIndex).toBe("60");

    const lowerDialog = document.createElement("div");
    lowerDialog.setAttribute("role", "dialog");
    lowerDialog.setAttribute("data-state", "open");
    lowerDialog.style.zIndex = "50";
    document.body.appendChild(lowerDialog);

    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();
    lowerDialog.remove();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    const higherDialog = document.createElement("div");
    higherDialog.setAttribute("role", "dialog");
    higherDialog.setAttribute("data-state", "open");
    higherDialog.style.zIndex = "220";
    document.body.appendChild(higherDialog);

    await user.keyboard("{Escape}");
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
    higherDialog.remove();

    const popper = document.createElement("div");
    popper.setAttribute("data-radix-popper-content-wrapper", "");
    const popperContent = document.createElement("div");
    popperContent.style.zIndex = "220";
    popper.appendChild(popperContent);
    document.body.appendChild(popper);

    await user.keyboard("{Escape}");
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
    popper.remove();
  });

  it("lets Minimize, Maximize and Close clicks that land on the lucide SVG icons work without starting a title-bar drag", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));

    const region = getWindowRegion("Asha Mehta");
    const titleBar = region.querySelector<HTMLElement>(".cursor-move");
    expect(titleBar).not.toBeNull();
    const setPointerCapture = vi.fn();
    titleBar!.setPointerCapture = setPointerCapture;

    const maximizeSvg = within(region)
      .getByRole("button", { name: "Maximize window" })
      .querySelector("svg");
    expect(maximizeSvg).not.toBeNull();
    expect(maximizeSvg!.classList.contains("pointer-events-none")).toBe(true);
    fireIconPointerDown(maximizeSvg!);
    fireEvent.click(maximizeSvg!);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(getWindowRegion("Asha Mehta").getAttribute("data-maximized")).toBe(
      "true",
    );

    const restoreSvg = within(getWindowRegion("Asha Mehta"))
      .getByRole("button", { name: "Restore window" })
      .querySelector("svg");
    expect(restoreSvg).not.toBeNull();
    fireIconPointerDown(restoreSvg!);
    fireEvent.click(restoreSvg!);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(getWindowRegion("Asha Mehta").getAttribute("data-maximized")).toBe(
      "false",
    );

    const minimizeSvg = within(getWindowRegion("Asha Mehta"))
      .getByRole("button", { name: "Minimize window" })
      .querySelector("svg");
    expect(minimizeSvg).not.toBeNull();
    fireIconPointerDown(minimizeSvg!);
    fireEvent.click(minimizeSvg!);
    expect(setPointerCapture).not.toHaveBeenCalled();
    const minimizedRoot = document.querySelector<HTMLElement>(
      "[data-window-id]",
    );
    expect(minimizedRoot).not.toBeNull();
    expect(minimizedRoot!.hidden).toBe(true);
    expect(minimizedRoot!.classList.contains("hidden")).toBe(true);
    expect(minimizedRoot!.classList.contains("flex")).toBe(false);

    await user.click(
      within(getToolbar()).getByRole("button", { name: "Restore Asha Mehta" }),
    );

    const closeSvg = within(getWindowRegion("Asha Mehta"))
      .getByRole("button", { name: "Close window" })
      .querySelector("svg");
    expect(closeSvg).not.toBeNull();
    fireIconPointerDown(closeSvg!);
    fireEvent.click(closeSvg!);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("toolbar", { name: "Open profile windows" }),
    ).toBeNull();
  });

  it("marks the topmost window active and swaps focus state when a background window is clicked", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    await user.click(screen.getByRole("button", { name: "Open Marble House" }));

    const asha = getWindowRegion("Asha Mehta");
    const marble = getWindowRegion("Marble House");

    expect(marble.getAttribute("data-active")).toBe("true");
    expect(asha.getAttribute("data-active")).toBe("false");
    expect(marble.className).toContain("border-t-accent");
    expect(asha.className).toContain("border-border/80");
    expect(marble.querySelector(".cursor-move")?.classList.contains("bg-primary")).toBe(
      true,
    );
    expect(
      asha.querySelector(".cursor-move")?.classList.contains("bg-primary/80"),
    ).toBe(true);

    await user.click(within(asha).getByText("Body for Asha Mehta"));

    expect(asha.getAttribute("data-active")).toBe("true");
    expect(marble.getAttribute("data-active")).toBe("false");
    expect(asha.className).toContain("border-t-accent");
    expect(marble.className).toContain("border-border/80");
  });

  it("suppresses Escape on the /m route so hidden windows survive", async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(screen.getByRole("button", { name: "Open Asha Mehta" }));
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Go to mobile route" }),
    );
    expect(
      screen.queryByRole("region", { name: /Asha Mehta/ }),
    ).toBeNull();

    await user.keyboard("{Escape}");

    await user.click(
      screen.getByRole("button", { name: "Go to leads route" }),
    );
    expect(getWindowRegion("Asha Mehta")).toBeTruthy();
  });
});
