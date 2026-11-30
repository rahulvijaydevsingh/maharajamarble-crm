import { describe, expect, it } from "vitest";
import { createMemoryRouter } from "react-router-dom";

import {
  buildEntityProfileTaskUrl,
  readEntityProfileTaskId,
  resolveEntityProfileTab,
} from "@/mobile/lib/entityProfileTaskRouting";

describe("profile task URL helpers", () => {
  it.each(["lead", "customer", "professional"] as const)(
    "opens and closes task overlays for %s",
    (kind) => {
      const path = "/m/people/" + kind + "/e1";

      expect(buildEntityProfileTaskUrl(path, "", "t1")).toBe(
        path + "?task=t1",
      );
      expect(readEntityProfileTaskId("?task=t1")).toBe("t1");
      expect(buildEntityProfileTaskUrl(path, "?task=t1", null)).toBe(path);
    },
  );

  it("normalizes trailing slash and trims task ID", () => {
    expect(
      buildEntityProfileTaskUrl(
        "/m/people/lead/l1/",
        "?tab=tasks",
        "t1",
      ),
    ).toBe("/m/people/lead/l1?tab=tasks&task=t1");
    expect(readEntityProfileTaskId("?task=%20t1%20")).toBe("t1");
  });

  it("preserves other query values and rejects non-profile paths", () => {
    expect(
      buildEntityProfileTaskUrl(
        "/m/people/lead/l1",
        "?tab=tasks&task=t1",
        null,
      ),
    ).toBe("/m/people/lead/l1?tab=tasks");
    expect(buildEntityProfileTaskUrl("/m/work", "", "t1")).toBe("/m/work");
  });

  it("pushes overlay state and pops it so one Back exits profile", async () => {
    const router = createMemoryRouter(
      [{ path: "*", element: null }],
      {
        initialEntries: ["/m/today", "/m/people/lead/l1"],
        initialIndex: 1,
      },
    );

    await router.navigate(
      buildEntityProfileTaskUrl(
        router.state.location.pathname,
        router.state.location.search,
        "t1",
      ),
      { state: { taskOverlay: true } },
    );

    expect(router.state.location.search).toBe("?task=t1");
    expect(router.state.location.state).toEqual({ taskOverlay: true });

    await router.navigate(-1);

    expect(router.state.location.pathname).toBe("/m/people/lead/l1");
    expect(router.state.location.search).toBe("");

    await router.navigate(-1);

    expect(router.state.location.pathname).toBe("/m/today");
  });

  it("cold deep-link close replaces query instead of preserving it in history", async () => {
    const router = createMemoryRouter(
      [{ path: "*", element: null }],
      {
        initialEntries: [
          "/m/today",
          "/m/people/lead/l1?task=t1",
        ],
        initialIndex: 1,
      },
    );

    await router.navigate(
      buildEntityProfileTaskUrl(
        router.state.location.pathname,
        router.state.location.search,
        null,
      ),
      { replace: true },
    );

    expect(router.state.location.search).toBe("");

    await router.navigate(-1);

    expect(router.state.location.pathname).toBe("/m/today");
  });

  it("Convert/Lost from task overlay does not resurrect task query on Back", async () => {
    const router = createMemoryRouter(
      [{ path: "*", element: null }],
      {
        initialEntries: ["/m/today", "/m/people/lead/l1"],
        initialIndex: 1,
      },
    );

    await router.navigate("/m/people/lead/l1?task=t1", {
      state: { taskOverlay: true },
    });
    await router.navigate(-1);

    expect(router.state.location.pathname).toBe("/m/people/lead/l1");
    expect(router.state.location.search).toBe("");

    await router.navigate(-1);

    expect(router.state.location.pathname).toBe("/m/today");
  });

  it("retains Tasks tab after close", () => {
    const tab = resolveEntityProfileTab("overview", "t1");

    expect(tab).toBe("tasks");
    expect(resolveEntityProfileTab(tab, null)).toBe("tasks");
  });
});
