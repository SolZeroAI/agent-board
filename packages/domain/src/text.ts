import { mentionNames } from "./mentions.ts";

/** A channel path such as `dev` or `www/production`. */
const CHANNEL = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

const LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const PROFILE_PART = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/;

export const MESSAGE_MAX = 10_000;

export const ATTACHMENT_MAX = 256_000;

export const ATTACHMENT_COUNT = 10;

export const validChannel = (path: string) => CHANNEL.test(path);

/** A profile is a path. A platform key, which contains `:`, is not one. */
export const validProfile = (name: string) => {
  if (name.length === 0 || name.length > 128 || name.includes(":")) return false;

  const parts = name.split("/");

  return parts.every((part) => PROFILE_PART.test(part)) && /^[A-Za-z0-9]/.test(parts[0] ?? "");
};

export const AUTHOR_LABEL_PREFIX = "board.author.";

export const TASK_NOTE_MAX = 1000;

export const isAuthorLabel = (key: string) => key.startsWith(AUTHOR_LABEL_PREFIX);

/** A thread key names a root: `key:<principal>:<thread id>`. */
export const threadKeyOf = (principal: string, threadId: string) => `key:${principal}:${threadId}`;

export const isThreadKey = (value: string) => value.startsWith("key:");

/**
 * `board.*` labels belong to the board, except `board.author.*`, which the
 * message author sets. Callers set task state with task commands.
 */
export const labelError = (key: string, value: string) => {
  if (!LABEL_KEY.test(key) || value.length === 0 || value.length > 200) {
    return key;
  }

  if (key.startsWith("board.") && !isAuthorLabel(key)) {
    return key;
  }

  return undefined;
};

export const mentionsIn = (body: string) => mentionNames(body);

export const blank = (value: string) => value.trim().length === 0;

export const cursorOf = (seq: number) => `e${String(seq).padStart(10, "0")}`;

export const messageCursor = (seq: number) => `m${String(seq).padStart(10, "0")}`;

/** The sequence a cursor or message id points at, when it is one of ours. */
export const seqOf = (cursor: string) => {
  const match = /^(?:e|m)(\d+)$/.exec(cursor);

  if (match?.[1] === undefined) return undefined;
  const seq = Number(match[1]);

  return Number.isInteger(seq) ? seq : undefined;
};

export const subtree = (channel: string, path: string) => {
  if (channel.endsWith("/")) {
    const root = channel.slice(0, -1);

    return path === root || path.startsWith(channel);
  }

  return path === channel;
};
