import React from "react";
import { describe, expect, it, vi } from "vitest";

import { EntityProfileTaskCard } from "@/mobile/components/EntityProfileTaskCard";
import { buildEntityProfileTaskUrl } from "@/mobile/lib/entityProfileTaskRouting";
import type { CrmTask } from "@/mobile/types/crmTypes";

const task: CrmTask = {
  id: "t1",
  title: "Call about kitchen countertop",
  description: "Check measurement",
  task_type: "Follow-up Call",
  due_at: "2099-11-30T10:00:00",
  status: "Pending",
  is_recurring: false,
  reminder_enabled: false,
  lead_id: null,
  customer_id: null,
  professional_id: null,
  assigned_to: "Staff",
  created_by: "staff-1",
  updated_by: "staff-1",
  created_at: "2099-11-28T10:00:00",
  updated_at: "2099-11-28T10:00:00",
};

type TestElement = React.ReactElement<Record<string, unknown>>;

function allElements(node: unknown): TestElement[] {
  if (!React.isValidElement(node)) return [];

  const element = node as TestElement;
  const children = element.props.children as React.ReactNode;

  return [
    element,
    ...React.Children.toArray(children).flatMap(allElements),
  ];
}

function button(
  card: React.ReactElement,
  predicate: (element: TestElement) => boolean,
): TestElement {
  const found = allElements(card).find(
    (element) => element.type === "button" && predicate(element),
  );

  if (!found) throw new Error("button not found");
  return found;
}

describe("profile task card", () => {
  it.each(["lead", "customer", "professional"] as const)(
    "opens task from %s profile",
    (kind) => {
      const navigate = vi.fn();
      const card = EntityProfileTaskCard({
        task: { ...task },
        canComplete: true,
        onOpen: () =>
          navigate(
            buildEntityProfileTaskUrl(
              "/m/people/" + kind + "/e1",
              "",
              task.id,
            ),
          ),
        onComplete: vi.fn(),
      }) as React.ReactElement;

      const openButton = button(
        card,
        (element) =>
          element.props["aria-label"] === "Open task " + task.title,
      );
      (openButton.props.onClick as () => void)();

      expect(navigate).toHaveBeenCalledWith(
        "/m/people/" + kind + "/e1?task=t1",
      );
    },
  );

  it("Mark Complete stops propagation and runs completion only", () => {
    const navigate = vi.fn();
    const complete = vi.fn();
    const stopPropagation = vi.fn();
    const card = EntityProfileTaskCard({
      task: { ...task },
      canComplete: true,
      onOpen: () => navigate("open"),
      onComplete: complete,
    }) as React.ReactElement;

    const completeButton = button(
      card,
      (element) =>
        React.Children.toArray(
          element.props.children as React.ReactNode,
        ).includes("Mark Complete"),
    );

    (
      completeButton.props.onClick as (event: {
        stopPropagation: () => void;
      }) => void
    )({ stopPropagation });

    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("only exposes open action without completion permission", () => {
    const card = EntityProfileTaskCard({
      task: { ...task },
      canComplete: false,
      onOpen: vi.fn(),
      onComplete: vi.fn(),
    }) as React.ReactElement;

    expect(allElements(card).filter((element) => element.type === "button"))
      .toHaveLength(1);
  });

  it.each(["Completed", "Cancelled"] as const)(
    "hides Mark Complete for %s tasks",
    (status) => {
      const card = EntityProfileTaskCard({
        task: { ...task, status },
        canComplete: true,
        onOpen: vi.fn(),
        onComplete: vi.fn(),
      }) as React.ReactElement;

      expect(
        allElements(card).filter((element) => element.type === "button"),
      ).toHaveLength(1);
    },
  );
});
