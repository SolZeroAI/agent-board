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
