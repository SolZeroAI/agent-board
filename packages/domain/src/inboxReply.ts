import type { State } from "./boardState.ts";
import { InboxSynced } from "./inbox.commands.ts";
import {
  eventsSince,
  followsOf,
  inboxOf,
  listInbox,
  publishItem,
  readerKey,
  type InboxQuery,
} from "./inboxLogic.ts";
import { ReadMarked } from "./parity.commands.ts";
import { actorFrom } from "./scope.ts";

const noteOf = (events: ReadonlyArray<{ readonly _tag: string }>) => {
  const found = events.find((event) => event._tag === "ReadMarked");

  // SAFETY: the tag check selects the ReadMarked event this command recorded.
  return found !== undefined && found._tag === "ReadMarked" ? (found as ReadMarked) : undefined;
};

const syncOf = (events: ReadonlyArray<{ readonly _tag: string }>) => {
  const found = [...events].reverse().find((event) => event._tag === "InboxSynced");

  // SAFETY: the tag check selects the InboxSynced event this command recorded.
  return found !== undefined && found._tag === "InboxSynced" ? (found as InboxSynced) : undefined;
};

const queryOf = (raw: string | undefined): InboxQuery => {
  if (raw === undefined || !raw.startsWith("{")) return {};

  // SAFETY: ReadMarked.queryJson is JSON.stringify of an InboxQuery written by this board.
  return JSON.parse(raw) as InboxQuery;
};

export const followTarget = (events: ReadonlyArray<{ readonly _tag: string }>) => {
  const note = noteOf(events);
  const query = queryOf(note?.queryJson);

  return { channel: query.before ?? null, thread: query.after ?? null };
};

const settled = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const actor = actorFrom(syncOf(events)?.actorJson ?? noteOf(events)?.actorJson ?? "");
  const synced = syncOf(events);

  if (actor === undefined || state._tag !== "Open") return undefined;

  const inbox = synced === undefined ? inboxOf(state, actor) : synced.inbox;

  return { state, actor, inbox, query: queryOf(noteOf(events)?.queryJson) };
};

const emptyPage = { items: [], cursor: "0", older: null, unread: 0 };

export const replyInbox = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const ready = settled(state, events);

  if (ready === undefined) return emptyPage;

  return listInbox(ready.state, ready.actor, ready.inbox, ready.query);
};

export const replyInboxEvents = (
  state: State,
  events: ReadonlyArray<{ readonly _tag: string }>,
) => {
  const ready = settled(state, events);

  if (ready === undefined) return { events: [], cursor: "0" };

  const after = Number(ready.query.after ?? noteOf(events)?.after ?? "0");
  const listed = eventsSince(
    ready.state,
    ready.actor,
    ready.inbox,
    Number.isNaN(after) ? 0 : after,
  ).map((event) => ({
    type: event.type,
    cursor: event.cursor,
    ...(event.change === undefined ? {} : { change: event.change }),
    ...(event.thread === undefined ? {} : { thread: event.thread }),
    ...(event.message === undefined || event.message === null ? {} : { message: event.message }),
    ...(event.reader === undefined ? {} : { reader: event.reader }),
    ...(event.version === undefined ? {} : { version: event.version }),
    ...(event.item === undefined ? {} : { item: event.item }),
  }));

  return { events: listed, cursor: String(Math.max(0, ready.inbox.nextVersion - 1)) };
};

export const replyFollows = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const ready = settled(state, events);

  if (ready === undefined) return { channels: [], threads: [], older: null };

  const page = followsOf(ready.state, ready.actor, ready.inbox);
  const before = ready.query.before === undefined ? undefined : Number(ready.query.before);
  const limit = Math.min(500, Math.max(1, ready.query.limit ?? 50));
  const threads = page.threads.filter((thread) => before === undefined || thread.order < before);
  const shown = threads.slice(0, limit);
  const last = shown.at(-1);

  return {
    channels: page.channels.map((channel) => ({
      channel: channel.channel,
      by: channel.by,
      at: channel.at,
    })),
    threads: shown.map((thread) => ({ thread: thread.thread, by: thread.by, at: thread.at })),
    older: last !== undefined && threads.length > shown.length ? String(last.order) : null,
  };
};

export const replyInboxItem = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const ready = settled(state, events);
  const messageId = noteOf(events)?.messageId;

  if (ready === undefined || messageId === undefined) return { item: null };

  const item = Object.values(ready.inbox.items).find(
    (entry) => entry.threadId === messageId || entry.messageId === messageId,
  );
  const view =
    item === undefined ? undefined : publishItem(ready.state, readerKey(ready.actor), item);

  return { item: view ?? null };
};
