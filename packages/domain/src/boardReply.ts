import { MessageId, WorkItemId } from "./ids.ts";
import type { State } from "./boardState.ts";

export const taskReply = (
  state: State,
  events: ReadonlyArray<{ readonly _tag: string; readonly taskId?: string }>,
) => {
  const claimed = events.find((event) => event._tag === "TaskClaimed");

  if (claimed?.taskId === undefined || state._tag !== "Open") return null;

  return state.tasks[claimed.taskId] ?? null;
};

export const WorkItemIdFallback = () => WorkItemId.make("missing");

export const MessageIdFallback = () => MessageId.make("missing");

export const updateReply = (
  events: ReadonlyArray<{
    readonly _tag: string;
    readonly scheduleId?: string;
    readonly everyMs?: number;
    readonly generation?: number;
    readonly arm?: number;
  }>,
) => {
  const updated = events.find((event) => event._tag === "FollowUpUpdated");

  return {
    scheduleId: updated?.scheduleId ?? "",
    everyMs: updated?.everyMs ?? 0,
    generation: updated?.generation ?? 0,
    arm: updated?.arm ?? 0,
  };
};
