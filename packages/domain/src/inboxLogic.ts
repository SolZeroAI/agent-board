import type { Actor } from "./Actor.ts";
import { actorId } from "./Actor.ts";
import type { FeedEntry, Message, Open, Task } from "./boardState.ts";
import { can } from "./grants.ts";
import {
  emptyInbox,
  type InboxChange,
  type InboxItem,
  type InboxItemView,
  type InboxMessageView,
  type InboxReason,
  type InboxTaskNews,
  type ReaderInbox,
} from "./inboxSchema.ts";
import { subtree } from "./text.ts";

const REASONS: readonly InboxReason[] = ["mention", "task", "thread", "channel", "added"];
const UNREAD_MAX = 1000;
const LOG_MAX = 400;
export const INBOX_PAGE = 50;
export const INBOX_PAGE_MAX = 500;

export const readerKey = (actor: Actor) => {
  if (actor._tag === "Agent") {
    return actor.profile === undefined ? actor.agentId : `${actor.agentId}/${actor.profile}`;
  }

  return actor.profile === undefined
    ? `user:${actor.accountId}`
    : `user:${actor.accountId}/${actor.profile}`;
};

/** The inbox view is keyed by the agent id. A profile's inbox is its own reader, not that view. */
export const inboxViewKey = (actor: Actor) =>
  actor._tag === "Agent" && actor.profile === undefined ? actor.agentId : undefined;

const termsOf = (actor: Actor) => {
  const terms = new Set<string>([actorId(actor), actor.name.toLowerCase()]);

  if (actor._tag === "Human") terms.add(actor.email.toLowerCase());

  if (actor.profile !== undefined) {
    terms.add(actor.profile.toLowerCase());
    terms.add(`${actor.name.toLowerCase()}/${actor.profile.toLowerCase()}`);
  }

  return terms;
};

const sameActor = (actor: Actor, entry: { readonly actorId: string; readonly profile?: string }) =>
  entry.actorId === actorId(actor) &&
  (actor.profile === undefined || entry.profile === actor.profile);

const assignedTo = (actor: Actor, assignee: string | undefined) => {
  if (assignee === undefined || assignee === "") return false;

  if (actor.profile !== undefined && actor.profile === assignee) return true;

  return actor.name === assignee || actorId(actor) === assignee;
};

const readable = (open: Open, actor: Actor, channel: string) =>
  can(open.grants, actor, channel, "read");

const itemKey = (threadId: string, messageId: string | null) =>
  messageId === null ? `t:${threadId}` : `m:${messageId}`;

const withReasons = (reasons: ReadonlyArray<InboxReason>, more: ReadonlyArray<InboxReason>) =>
  REASONS.filter((reason) => reasons.includes(reason) || more.includes(reason));

const covers = (followed: string, channel: string) => subtree(followed, channel);

const channelBrings = (inbox: ReaderInbox, threadId: string, channel: string) =>
  (inbox.threads[threadId] !== undefined || inbox.left[threadId] !== true) &&
  Object.keys(inbox.channels).some((followed) => covers(followed, channel));

const stamp = (
  inbox: ReaderInbox,
  item: InboxItem,
  change: InboxChange,
  came?: InboxItem["came"],
): ReaderInbox => {
  const version = inbox.nextVersion;
  const next: InboxItem = { ...item, version, change, ...(came === undefined ? {} : { came }) };
  const log = [
    ...inbox.log,
    { version, change, threadId: item.threadId, messageId: item.messageId, channel: item.channel },
  ].slice(-LOG_MAX);

  return {
    ...inbox,
    items: { ...inbox.items, [itemKey(item.threadId, item.messageId)]: next },
    log,
    nextVersion: version + 1,
  };
};

const wake = (inbox: ReaderInbox, now: number): ReaderInbox => {
  let next = inbox;

  for (const item of Object.values(inbox.items)) {
    if (item.snoozedUntil === null || item.snoozedUntil > now) continue;

    const awake: InboxItem = {
      ...item,
      snoozedUntil: null,
      at: now,
      order: next.nextOrder,
    };

    next = stamp({ ...next, nextOrder: next.nextOrder + 1 }, awake, "woke", {
      version: next.nextVersion,
      change: "woke",
    });
  }

  return next;
};

const startTaken = (open: Open, actor: Actor) => {
  const terms = termsOf(actor);
  let earliest = Number.POSITIVE_INFINITY;

  for (const message of Object.values(open.threads)) {
    const mine =
      message.authorId === actorId(actor) &&
      (actor.profile === undefined || message.profile === actor.profile);
    const named = message.mentions.some(
      (mention) => terms.has(mention) || terms.has(mention.toLowerCase()),
    );

    if (mine || named) earliest = Math.min(earliest, message.seq);
  }

  for (const entry of open.feed) {
    if (
      (entry.type === "task.created" || entry.type === "task.assigned") &&
      assignedTo(actor, entry.assignee)
    ) {
      earliest = Math.min(earliest, entry.seq);
    }
  }

  const head = open.feed.at(-1)?.seq ?? 0;

  return earliest === Number.POSITIVE_INFINITY ? head : earliest - 1;
};

const arrive = (
  inbox: ReaderInbox,
  input: {
    readonly threadId: string;
    readonly messageId: string | null;
    readonly channel: string;
    readonly seq: number;
    readonly at: number;
    readonly reasons: ReadonlyArray<InboxReason>;
    readonly task?: InboxTaskNews;
  },
): ReaderInbox => {
  const key = itemKey(input.threadId, input.messageId);
  const found = inbox.items[key];
  const base: InboxItem = found ?? {
    threadId: input.threadId,
    messageId: input.messageId,
    channel: input.channel,
    reasons: [],
    readThrough: input.seq - 1,
    unreadSeqs: [],
    unreadTask: null,
    taskAt: null,
    snoozedUntil: null,
    at: input.at,
    order: inbox.nextOrder,
    version: 0,
    change: "arrived",
    came: null,
  };
  const unreadSeqs =
    input.task === undefined && input.seq > base.readThrough && !base.unreadSeqs.includes(input.seq)
      ? [...base.unreadSeqs, input.seq].slice(-UNREAD_MAX)
      : base.unreadSeqs;
  const item: InboxItem = {
    ...base,
    channel: input.channel,
    reasons: withReasons(base.reasons, input.reasons),
    unreadSeqs,
    unreadTask: input.task ?? base.unreadTask,
    taskAt: input.task === undefined ? base.taskAt : input.seq,
    snoozedUntil: null,
    at: input.at,
    order: inbox.nextOrder,
  };

  return stamp({ ...inbox, nextOrder: inbox.nextOrder + 1 }, item, "arrived", {
    version: inbox.nextVersion,
    change: "arrived",
  });
};

const rememberThread = (
  inbox: ReaderInbox,
  threadId: string,
  by: "posted" | "mentioned" | "asked",
  at: number,
): ReaderInbox => {
  const left = { ...inbox.left };

  delete left[threadId];

  return {
    ...inbox,
    left,
    threads: {
      ...inbox.threads,
      [threadId]: { by, at, order: inbox.nextOrder },
    },
    nextOrder: inbox.nextOrder + 1,
  };
};

const readThrough = (inbox: ReaderInbox, threadId: string, seq: number): ReaderInbox => {
  const item = inbox.items[itemKey(threadId, null)];

  if (item === undefined || item.readThrough >= seq) return inbox;

  const next: InboxItem = {
    ...item,
    readThrough: seq,
    unreadSeqs: item.unreadSeqs.filter((unread) => unread > seq),
    unreadTask: item.taskAt !== null && item.taskAt <= seq ? null : item.unreadTask,
  };

  return stamp(inbox, next, "read", undefined);
};

const selfReadied = (feed: ReadonlyArray<FeedEntry>, entry: FeedEntry, actor: Actor) => {
  const index = feed.findIndex((item) => item.seq === entry.seq && item.type === entry.type);
  const before = index > 0 ? feed[index - 1] : undefined;

  if (before === undefined || before.messageId !== entry.messageId) return false;

  return (
    (before.type === "task.created" ||
      before.type === "task.needs_changed" ||
      before.type === "task.unblocked") &&
    sameActor(actor, before)
  );
};

const take = (
  open: Open,
  actor: Actor,
  inbox: ReaderInbox,
  entry: FeedEntry,
  assigneeOf: Map<string, string | undefined>,
): ReaderInbox => {
  if (entry.type === "task.created" || entry.type === "task.assigned") {
    const taskId = entry.messageId;

    if (taskId === undefined) return inbox;

    assigneeOf.set(taskId, entry.assignee);

    if (!assignedTo(actor, entry.assignee) || sameActor(actor, entry)) return inbox;

    const task = open.tasks[taskId];
    const channel = entry.channel ?? task?.channel;

    if (channel === undefined || !readable(open, actor, channel)) return inbox;

    return arrive(inbox, {
      threadId: taskId,
      messageId: null,
      channel,
      seq: entry.seq,
      at: entry.createdAt,
      reasons: ["task"],
      task: "assigned",
    });
  }

  if (entry.type === "task.ready") {
    const taskId = entry.messageId;

    if (taskId === undefined) return inbox;

    const task = open.tasks[taskId];
    const channel = entry.channel ?? task?.channel;

    if (channel === undefined) return inbox;

    const reasons = withReasons(
      [],
      [
        ...(assignedTo(actor, assigneeOf.get(taskId)) ? (["task"] as const) : []),
        ...(inbox.threads[taskId] !== undefined ? (["thread"] as const) : []),
        ...(channelBrings(inbox, taskId, channel) ? (["channel"] as const) : []),
      ],
    );

    if (reasons.length === 0 || selfReadied(open.feed, entry, actor)) return inbox;

    if (!readable(open, actor, channel)) return inbox;

    return arrive(inbox, {
      threadId: taskId,
      messageId: null,
      channel,
      seq: entry.seq,
      at: entry.createdAt,
      reasons,
      task: "ready",
    });
  }

  if (entry.type !== "message.posted" || entry.messageId === undefined) return inbox;

  const message = open.threads[entry.messageId];

  if (message === undefined) return inbox;

  const root = message.threadId;

  if (
    sameActor(actor, {
      actorId: message.authorId,
      ...(message.profile === undefined ? {} : { profile: message.profile }),
    })
  ) {
    const followed = rememberThread(inbox, root, "posted", message.createdAt);

    return readThrough(followed, root, message.seq);
  }

  const terms = termsOf(actor);
  const mentioned = message.mentions.some(
    (mention) => terms.has(mention) || terms.has(mention.toLowerCase()),
  );
  const reasons = withReasons(
    [],
    [
      ...(mentioned ? (["mention"] as const) : []),
      ...(inbox.threads[root] !== undefined ? (["thread"] as const) : []),
      ...(channelBrings(inbox, root, message.channel) ? (["channel"] as const) : []),
    ],
  );

  if (reasons.length === 0 || !readable(open, actor, message.channel)) return inbox;

  const arrived = arrive(inbox, {
    threadId: root,
    messageId: null,
    channel: message.channel,
    seq: message.seq,
    at: message.createdAt,
    reasons,
  });

  return mentioned ? rememberThread(arrived, root, "mentioned", message.createdAt) : arrived;
};

/** Fill the inbox from the board log, from where this reader last looked. */
export const syncInbox = (
  open: Open,
  actor: Actor,
  inbox: ReaderInbox,
  now: number,
): ReaderInbox => {
  let next = wake(inbox, now);

  if (!next.seen) next = { ...next, taken: startTaken(open, actor), seen: true };

  const head = open.feed.at(-1)?.seq ?? 0;

  if (next.taken >= head) return { ...next, taken: head };

  const assigneeOf = new Map<string, string | undefined>();

  for (const entry of open.feed) {
    if (entry.seq > next.taken) break;

    if (
      (entry.type === "task.created" || entry.type === "task.assigned") &&
      entry.messageId !== undefined
    ) {
      assigneeOf.set(entry.messageId, entry.assignee);
    }
  }

  for (const entry of open.feed) {
    if (entry.seq <= next.taken) continue;

    next = take(open, actor, next, entry, assigneeOf);
  }

  return { ...next, taken: head };
};

const changed = (before: ReaderInbox, after: ReaderInbox) =>
  JSON.stringify(before) !== JSON.stringify(after);

export const inboxOf = (open: Open, actor: Actor) => open.inboxes[readerKey(actor)] ?? emptyInbox();

const messageView = (
  message: Message,
  task: Task | undefined,
  root: boolean,
): InboxMessageView => ({
  messageId: message.messageId,
  channel: message.channel,
  body: message.deleted ? "" : message.body,
  authorId: message.authorId,
  authorName:
    message.profile === undefined
      ? message.authorName
      : `${message.profile} via ${message.authorName}`,
  profile: message.profile ?? null,
  seq: message.seq,
  createdAt: message.createdAt,
  task:
    !root || task === undefined
      ? null
      : {
          state: task.state,
          assignee: task.assignee ?? null,
          assignedById: task.assignedById ?? null,
          assignedByProfile: task.assignedByProfile ?? null,
          needsById: task.needsById ?? null,
          needsByProfile: task.needsByProfile ?? null,
        },
});

const threadMessages = (open: Open, threadId: string) =>
  Object.values(open.threads)
    .filter((message) => message.threadId === threadId)
    .sort((left, right) => left.seq - right.seq);

export const publishItem = (
  open: Open,
  reader: string,
  item: InboxItem,
): InboxItemView | undefined => {
  const messages = threadMessages(open, item.threadId);
  const root = messages[0];

  if (root === undefined) return undefined;

  const alone = item.messageId === null ? undefined : open.threads[item.messageId];
  const last = item.messageId === null ? (messages.at(-1) ?? root) : alone;

  if (last === undefined) return undefined;

  const unreadFrom = item.unreadSeqs
    .map((seq) => messages.find((message) => message.seq === seq)?.messageId)
    .find((id) => id !== undefined);

  return {
    thread: item.threadId,
    message: item.messageId,
    reader,
    first: messageView(root, open.tasks[item.threadId], true),
    last: messageView(last, undefined, false),
    unread: item.unreadSeqs.length,
    unreadFrom: unreadFrom ?? null,
    unreadTask: item.unreadTask,
    reasons: [...item.reasons],
    snoozed: item.snoozedUntil === null ? null : new Date(item.snoozedUntil).toISOString(),
    at: new Date(item.at).toISOString(),
    version: item.version,
  };
};

const isUnread = (item: InboxItem) => item.unreadSeqs.length > 0 || item.unreadTask !== null;

const labelOk = (open: Open, item: InboxItem, labels: ReadonlyArray<string>) => {
  if (labels.length === 0) return true;

  const root = open.threads[item.threadId];

  return labels.every((label) => {
    const eq = label.indexOf("=");

    if (eq === -1) return root?.labels[label] !== undefined;

    return root?.labels[label.slice(0, eq)] === label.slice(eq + 1);
  });
};

export interface InboxQuery {
  readonly unread?: boolean;
  readonly read?: boolean;
  readonly snoozed?: boolean;
  readonly label?: ReadonlyArray<string>;
  readonly before?: string;
  readonly limit?: number;
  readonly after?: string;
}

export const listInbox = (open: Open, actor: Actor, inbox: ReaderInbox, query: InboxQuery) => {
  const before = query.before === undefined ? undefined : Number(query.before);
  const limit = Math.min(INBOX_PAGE_MAX, Math.max(1, query.limit ?? INBOX_PAGE));
  const reader = readerKey(actor);
  const ordered = Object.values(inbox.items)
    .filter((item) => readable(open, actor, item.channel))
    .sort((left, right) => right.order - left.order);
  const unread = ordered.filter((item) => item.snoozedUntil === null && isUnread(item)).length;
  const matched = ordered.filter((item) => {
    const snoozed = item.snoozedUntil !== null;

    if ((query.snoozed === true) !== snoozed) return false;

    if (query.unread === true && !isUnread(item)) return false;

    if (query.read === true && isUnread(item)) return false;

    if (before !== undefined && (Number.isNaN(before) || item.order >= before)) return false;

    return labelOk(open, item, query.label ?? []);
  });
  const page = matched.slice(0, limit);
  const items = page.flatMap((item) => {
    const view = publishItem(open, reader, item);

    return view === undefined ? [] : [view];
  });
  const last = page.at(-1);
  const older = last !== undefined && matched.length > page.length ? String(last.order) : null;

  return { items, unread, older, cursor: String(Math.max(0, inbox.nextVersion - 1)) };
};

const findItem = (open: Open, inbox: ReaderInbox, messageId: string) => {
  const message = open.threads[messageId];

  if (message === undefined) return undefined;

  const own = inbox.items[itemKey(message.threadId, message.messageId)];

  if (own !== undefined) return own;

  return inbox.items[itemKey(message.threadId, null)];
};

export const markInbox = (
  open: Open,
  inbox: ReaderInbox,
  messageId: string,
  unread: boolean,
): ReaderInbox | undefined => {
  const message = open.threads[messageId];
  const item = findItem(open, inbox, messageId);

  if (message === undefined || item === undefined) return undefined;

  const messages = threadMessages(open, item.threadId);
  const through =
    message.threadId === message.messageId ? (messages.at(-1)?.seq ?? message.seq) : message.seq;

  if (!unread) {
    const next: InboxItem = {
      ...item,
      readThrough: Math.max(item.readThrough, through),
      unreadSeqs: item.unreadSeqs.filter((seq) => seq > through),
      unreadTask:
        message.threadId === message.messageId || (item.taskAt !== null && item.taskAt <= through)
          ? null
          : item.unreadTask,
    };

    return stamp(inbox, next, "read", undefined);
  }

  const from = message.seq;
  const next: InboxItem = {
    ...item,
    readThrough: from - 1,
    unreadSeqs: messages
      .map((entry) => entry.seq)
      .filter((seq) => seq >= from)
      .slice(-UNREAD_MAX),
  };

  return stamp(inbox, next, "unread", undefined);
};

export const snoozeInbox = (
  open: Open,
  inbox: ReaderInbox,
  messageId: string,
  until: number | null,
): ReaderInbox | undefined => {
  const item = findItem(open, inbox, messageId);

  if (item === undefined) return undefined;

  const next: InboxItem = { ...item, snoozedUntil: until };

  return stamp(inbox, next, until === null ? "woke" : "snoozed", undefined);
};

export const removeInbox = (
  open: Open,
  inbox: ReaderInbox,
  messageId: string,
): ReaderInbox | undefined => {
  const item = findItem(open, inbox, messageId);

  if (item === undefined) return undefined;

  const key = itemKey(item.threadId, item.messageId);
  const items = { ...inbox.items };

  delete items[key];

  const version = inbox.nextVersion;

  return {
    ...inbox,
    items,
    log: [
      ...inbox.log,
      {
        version,
        change: "removed" as const,
        threadId: item.threadId,
        messageId: item.messageId,
        channel: item.channel,
      },
    ].slice(-LOG_MAX),
    nextVersion: version + 1,
  };
};

export const addInbox = (
  open: Open,
  actor: Actor,
  inbox: ReaderInbox,
  messageId: string,
  now: number,
) => {
  const message = open.threads[messageId];

  if (message === undefined || !readable(open, actor, message.channel)) return undefined;

  const own = message.messageId !== message.threadId;
  const key = itemKey(message.threadId, own ? message.messageId : null);
  const found = inbox.items[key];

  if (found !== undefined) {
    return stamp(
      inbox,
      { ...found, reasons: withReasons(found.reasons, ["added"]) },
      "added",
      undefined,
    );
  }

  const item: InboxItem = {
    threadId: message.threadId,
    messageId: own ? message.messageId : null,
    channel: message.channel,
    reasons: ["added"],
    readThrough: message.seq - 1,
    unreadSeqs: [message.seq],
    unreadTask: null,
    taskAt: null,
    snoozedUntil: null,
    at: now,
    order: inbox.nextOrder,
    version: 0,
    change: "added",
    came: null,
  };

  return stamp({ ...inbox, nextOrder: inbox.nextOrder + 1 }, item, "added", undefined);
};

export const followChannel = (inbox: ReaderInbox, channel: string, now: number): ReaderInbox => ({
  ...inbox,
  channels: { ...inbox.channels, [channel]: { by: "asked", at: now, order: inbox.nextOrder } },
  nextOrder: inbox.nextOrder + 1,
});

export const unfollowChannel = (inbox: ReaderInbox, channel: string): ReaderInbox => {
  const channels = { ...inbox.channels };

  delete channels[channel];

  return { ...inbox, channels };
};

export const askThread = (inbox: ReaderInbox, threadId: string, now: number) =>
  rememberThread(inbox, threadId, "asked", now);

export const unfollowThread = (inbox: ReaderInbox, threadId: string): ReaderInbox => {
  const threads = { ...inbox.threads };
  const left = { ...inbox.left };

  delete threads[threadId];
  left[threadId] = true;

  return { ...inbox, threads, left };
};

export const followsOf = (open: Open, actor: Actor, inbox: ReaderInbox) => {
  const channels = Object.entries(inbox.channels)
    .filter(([channel]) => readable(open, actor, channel.replace(/\/$/, "")))
    .map(([channel, follow]) => ({
      channel,
      by: follow.by,
      at: new Date(follow.at).toISOString(),
      order: follow.order,
    }));
  const threads = Object.entries(inbox.threads)
    .map(([thread, follow]) => ({
      thread,
      by: follow.by,
      at: new Date(follow.at).toISOString(),
      order: follow.order,
    }))
    .sort((left, right) => right.order - left.order);

  return { channels, threads };
};

export interface InboxEventView {
  readonly type: "inbox.item" | "inbox.removed";
  readonly cursor: string;
  readonly change?: InboxChange;
  readonly item?: InboxItemView;
  readonly version?: number;
  readonly thread?: string;
  readonly message?: string | null;
  readonly reader?: string;
}

export const eventsSince = (
  open: Open,
  actor: Actor,
  inbox: ReaderInbox,
  after: number,
): InboxEventView[] => {
  const reader = readerKey(actor);
  const window = inbox.log.filter((entry) => entry.version > after);
  const last = new Map<string, (typeof window)[number]>();

  for (const entry of window) last.set(itemKey(entry.threadId, entry.messageId), entry);

  const events: InboxEventView[] = [];

  for (const entry of last.values()) {
    const item = inbox.items[itemKey(entry.threadId, entry.messageId)];

    if (item === undefined) {
      if (entry.change === "removed" && readable(open, actor, entry.channel)) {
        events.push({
          type: "inbox.removed",
          cursor: String(entry.version),
          version: entry.version,
          thread: entry.threadId,
          message: entry.messageId,
          reader,
        });
      }

      continue;
    }

    if (!readable(open, actor, item.channel)) continue;

    const view = publishItem(open, reader, item);

    if (view === undefined) continue;

    const came = item.came !== null && item.came.version > after ? item.came : undefined;

    events.push({
      type: "inbox.item",
      cursor: String(came?.version ?? entry.version),
      change: came?.change ?? item.change,
      item: view,
    });
  }

  return events.sort((left, right) => Number(left.cursor) - Number(right.cursor));
};

export const inboxChanged = changed;
