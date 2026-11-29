import React from "react";
import { describe, expect, it, vi } from "vitest";

import { EntityProfileTaskCard } from "@/mobile/components/EntityProfileTaskCard";
import { buildEntityProfileTaskUrl } from "@/mobile/lib/entityProfileTaskRouting";
import type { CrmTask } from "@/mobile/types/crmTypes";

const task: CrmTask = {
  id: "task-1",
  title: "Call about kitchen countertop",
  description: "Check the countertop measurement",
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
  updated_at: "2099-11-28T10:00:00"
};

function cardButtons(element: React.ReactElement): React.ReactElement[] {
  return element.props.children as React.ReactElement[];
}

describe("EntityProfilePage task card interactions", () => {
  it.each(["lead", "customer", "professional"] as const)(
    "opens the task query over a %s profile when the task card is tapped",
    (entityType) => {
      const navigate = vi.fn();
      const openTask = () => navigate(
        buildEntityProfileTaskUrl("/m/people/" + entityType + "/entity-1", "", task.id)
      );
      const element = EntityProfileTaskCard({
        task,
        canComplete: true,
        onOpen: openTask,
        onComplete: vi.fn()
      });

      const [openButton] = cardButtons(element);
      openButton.props.onClick();
      expect(navigate).toHaveBeenCalledWith(
        "/m/people/" + entityType + "/entity-1?task=task-1"
      );
    }
  );

  it("stops Mark Complete from opening the task detail sheet", () => {
    const navigate = vi.fn();
    const complete = vi.fn();
    const element = EntityProfileTaskCard({
      task,
      canComplete: true,
      onOpen: () => navigate("/m/people/lead/entity-1?task=task-1"),
      onComplete: complete
    }) as React.ReactElement;
    const [, completeButton] = cardButtons(element);
    const stopPropagation = vi.fn();

    completeButton.props.onClick({ stopPropagation });

    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });
});
