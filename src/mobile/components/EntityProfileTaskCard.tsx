import React from "react";
import { ChevronRight } from "lucide-react";

import { formatShortDateTime } from "@/mobile/lib/format";
import { getTaskUrgency } from "@/mobile/lib/tasks";
import { StatusBadge } from "@/mobile/shell/MobileShell";
import type { CrmTask } from "@/mobile/types/crmTypes";

export const EntityProfileTaskCard: React.FC<{
  task: CrmTask;
  canComplete: boolean;
  onOpen: () => void;
  onComplete: () => void;
}> = ({ task, canComplete, onOpen, onComplete }) => {
  const urgency = getTaskUrgency(task);
  const tone =
    urgency === "overdue" ? "overdue" :
    urgency === "due_today" ? "due_today" :
    urgency === "completed" ? "connected" : "neutral";
  const label =
    urgency === "overdue" ? "Overdue" :
    urgency === "due_today" ? "Due Today" :
    urgency === "upcoming" ? "Upcoming" :
    urgency === "completed" ? "Completed" : "Cancelled";

  return (
    <article className="bg-white border border-[#E2E8F0] rounded-[12px] p-3 shadow-[0_1px_3px_rgba(26,26,46,0.05)] space-y-2">
      <button
        type="button"
        onClick={onOpen}
        aria-label={"Open task " + task.title}
        className="w-full min-h-[44px] text-left rounded-[10px] space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A84C] active:bg-[#F8F9FA]"
      >
        <div className="flex items-center justify-between gap-2">
          <StatusBadge tone={tone} label={label} />
          <span className="font-utility text-xs text-[#47464C]">{formatShortDateTime(task.due_at)}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 break-words text-sm font-bold text-[#1A1A2E]">{task.title}</span>
          <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
        </div>
        {task.description ? <p className="text-xs text-[#47464C] leading-relaxed">{task.description}</p> : null}
        <div className="font-utility text-[11px] text-[#47464C]">
          {task.task_type || "Task"} · {task.assigned_to || "Unassigned"}
        </div>
      </button>
      {canComplete && task.status !== "Completed" && task.status !== "Cancelled" ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onComplete();
          }}
          className="w-full min-h-[44px] rounded-[10px] bg-[#ECFDF5] border border-[#A7F3D0] text-[#059669] text-xs font-semibold"
        >
          Mark Complete
        </button>
      ) : null}
    </article>
  );
};
