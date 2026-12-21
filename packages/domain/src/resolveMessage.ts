import type { Message, Open } from "./boardState.ts";
import { isThreadKey } from "./text.ts";

/**
 * A message id, a thread id, or a thread key (`key:<principal>:…`) names the
 * message. A thread key names the thread's root.
 */
export const resolveMessage = (open: Open, id: string): Message | undefined => {
  const direct = open.threads[id];

  if (direct !== undefined) return direct;

  if (!isThreadKey(id)) return undefined;

  for (const message of Object.values(open.threads)) {
    if (message.threadKey === id) {
      return open.threads[message.threadId] ?? message;
    }
  }

  const tail = id.slice(id.lastIndexOf(":") + 1);
  const named = open.threads[tail];

  if (named !== undefined) return open.threads[named.threadId] ?? named;

  return undefined;
};

export const resolveMessageId = (open: Open, id: string) => resolveMessage(open, id)?.messageId;
