// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

function RtlSmoke(): React.JSX.Element {
  const [isOpen, setIsOpen] = React.useState(false);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      setIsOpen(false);
    }
  };

  return (
    <div onKeyDown={handleKeyDown}>
      <button
        type="button"
        aria-controls="rtl-smoke-panel"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
      >
        Toggle panel
      </button>
      {isOpen ? (
        <section
          id="rtl-smoke-panel"
          role="dialog"
          aria-label="Smoke test dialog"
        >
          DOM event stack is available.
        </section>
      ) : null}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("jsdom and React Testing Library smoke test", () => {
  it("opens the dialog on click and closes it with Escape", async () => {
    const user = userEvent.setup();
    render(<RtlSmoke />);

    await user.click(screen.getByRole("button", { name: "Toggle panel" }));
    expect(screen.getByRole("dialog", { name: "Smoke test dialog" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Smoke test dialog" })).toBeNull();
  });
});
