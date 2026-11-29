import { describe, expect, it } from "vitest";

import {
  buildEntityProfileTaskUrl,
  readEntityProfileTaskId
} from "@/mobile/lib/entityProfileTaskRouting";

describe("entity profile task overlay routing", () => {
  it.each(["lead", "customer", "professional"] as const)(
    "opens and closes a task over a %s profile without leaving its path",
    (entityType) => {
      const profilePath = "/m/people/" + entityType + "/entity-1";
      const opened = buildEntityProfileTaskUrl(profilePath, "", "task-1");
      expect(opened).toBe(profilePath + "?task=task-1");
      expect(readEntityProfileTaskId("?task=task-1")).toBe("task-1");

      const closed = buildEntityProfileTaskUrl(profilePath, "?task=task-1", null);
      expect(closed).toBe(profilePath);
      expect(closed).not.toContain("/m/work");
    }
  );

  it("preserves unrelated profile query parameters when closing the task sheet", () => {
    expect(buildEntityProfileTaskUrl("/m/people/lead/l1", "?tab=tasks&task=t1", null))
      .toBe("/m/people/lead/l1?tab=tasks");
    expect(readEntityProfileTaskId("?tab=tasks")).toBeNull();
  });

  it("does not attach a task query to non-profile routes", () => {
    expect(buildEntityProfileTaskUrl("/m/work", "", "t1")).toBe("/m/work");
  });
});
