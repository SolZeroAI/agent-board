import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Actor } from "./Actor.ts";
import type { State } from "./boardState.ts";
import { AgentId, BoardId } from "./ids.ts";
import {
  addInbox,
  askThread,
  followChannel,
  inboxChanged,
  inboxOf,
  inboxViewKey,
  listInbox,
  markInbox,
  readerKey,
  removeInbox,
  snoozeInbox,
  syncInbox,
  unfollowChannel,
  unfollowThread,
  type InboxQuery,
} from "./inboxLogic.ts";
import { InboxItemViewSchema, ReaderInboxSchema } from "./inboxSchema.ts";
import { ReadMarked } from "./parity.commands.ts";
import {
  Forbidden,
  InvalidChannel,
  InvalidCursor,
  NotInInbox,
  ThreadFeedCursor,
  NotMember,
  UnknownMessage,
  BoardClosed,
} from "./rejections.ts";
import { actorIdFromCursor } from "./actorsPage.ts";
import { decideRead } from "./decideReads.ts";
import { resolveMessage } from "./resolveMessage.ts";
import { CurrentActor } from "./CurrentActor.ts";
import { asOpen, onBoard, snapshot } from "./scope.ts";
import { can } from "./grants.ts";
import { validChannel } from "./text.ts";
import { Session } from "./Session.ts";

const session = [Session];

const InboxEventSchema = Schema.Struct({
  type: Schema.Literals(["inbox.item", "inbox.removed"]),
  cursor: Schema.String,
  change: Schema.optional(Schema.String),
  thread: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  reader: Schema.optional(Schema.String),
  version: Schema.optional(Schema.Finite),
  item: Schema.optional(InboxItemViewSchema),
});

const FollowView = Schema.Struct({
  channel: Schema.optional(Schema.String),
  thread: Schema.optional(Schema.String),
  by: Schema.Literals(["asked", "posted", "mentioned"]),
  at: Schema.String,
});

export class InboxSynced extends Domain.Event("InboxSynced", {
  reader: Schema.String,
  viewKey: Schema.optional(AgentId),
  actorJson: Schema.String,
  inbox: ReaderInboxSchema,
  items: Schema.Array(InboxItemViewSchema),
  unread: Schema.Finite,
  cursor: Schema.String,
}) {}

const rejects = [
  BoardClosed,
  NotMember,
  Forbidden,
  InvalidChannel,
  UnknownMessage,
  NotInInbox,
  InvalidCursor,
] as const;

const inboxReply = {
  items: Schema.Array(InboxItemViewSchema),
  cursor: Schema.String,
  older: Schema.NullOr(Schema.String),
  unread: Schema.Finite,
};

export class ReadInbox extends Domain.Command("ReadInbox", {
  target: BoardId,
  middleware: session,
  input: {
    unread: Schema.optional(Schema.Boolean),
    read: Schema.optional(Schema.Boolean),
    snoozed: Schema.optional(Schema.Boolean),
    label: Schema.optional(Schema.Array(Schema.String)),
    before: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Finite),
  },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: inboxReply,
}) {}

export class ReadInboxEvents extends Domain.Command("ReadInboxEvents", {
  target: BoardId,
  middleware: session,
  input: { after: Schema.optional(Schema.String) },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { events: Schema.Array(InboxEventSchema), cursor: Schema.String },
}) {}

export class FollowInbox extends Domain.Command("FollowInbox", {
  target: BoardId,
  middleware: session,
  input: {
    channel: Schema.optional(Schema.String),
    messageId: Schema.optional(Schema.String),
  },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { channel: Schema.NullOr(Schema.String), thread: Schema.NullOr(Schema.String) },
}) {}

export class UnfollowInbox extends Domain.Command("UnfollowInbox", {
  target: BoardId,
  middleware: session,
  input: {
    channel: Schema.optional(Schema.String),
    messageId: Schema.optional(Schema.String),
  },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { channel: Schema.NullOr(Schema.String), thread: Schema.NullOr(Schema.String) },
}) {}

export class AddInboxItem extends Domain.Command("AddInboxItem", {
  target: BoardId,
  middleware: session,
  input: { messageId: Schema.String },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { item: Schema.NullOr(InboxItemViewSchema) },
}) {}

export class RemoveInboxItem extends Domain.Command("RemoveInboxItem", {
  target: BoardId,
  middleware: session,
  input: { messageId: Schema.String },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { messageId: Schema.String },
}) {}

export class MarkInbox extends Domain.Command("MarkInbox", {
  target: BoardId,
  middleware: session,
  input: { messageId: Schema.String, unread: Schema.optional(Schema.Boolean) },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { item: Schema.NullOr(InboxItemViewSchema) },
}) {}

export class SnoozeInbox extends Domain.Command("SnoozeInbox", {
  target: BoardId,
  middleware: session,
  input: { messageId: Schema.String, until: Schema.NullOr(Schema.Finite) },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: { item: Schema.NullOr(InboxItemViewSchema) },
}) {}

export class ReadFollows extends Domain.Command("ReadFollows", {
  target: BoardId,
  middleware: session,
  input: { before: Schema.optional(Schema.String), limit: Schema.optional(Schema.Finite) },
  events: [ReadMarked, InboxSynced],
  rejects: [...rejects],
  reply: {
    channels: Schema.Array(FollowView),
    threads: Schema.Array(FollowView),
    older: Schema.NullOr(Schema.String),
  },
}) {}

const marked = (
  kind: "inbox" | "inbox-events" | "follows",
  actor: Actor,
  query: InboxQuery,
  messageId?: string,
) =>
  new ReadMarked({
    kind,
    includeBookkeeping: false,
    actorJson: snapshot(actor),
    queryJson: JSON.stringify(query),
    ...(messageId === undefined ? {} : { messageId }),
  });

const synced = (
  open: Extract<State, { _tag: "Open" }>,
  actor: Actor,
  inbox: ReturnType<typeof inboxOf>,
) => {
  const viewKey = inboxViewKey(actor);
  const page = listInbox(open, actor, inbox, {});

  return new InboxSynced({
    reader: readerKey(actor),
    actorJson: snapshot(actor),
    inbox,
    items: [...page.items],
    unread: page.unread,
    cursor: page.cursor,
    ...(viewKey === undefined ? {} : { viewKey: AgentId.make(viewKey) }),
  });
};

const queryOf = (value: InboxQuery): InboxQuery => ({
  ...(value.unread === undefined ? {} : { unread: value.unread }),
  ...(value.read === undefined ? {} : { read: value.read }),
  ...(value.snoozed === undefined ? {} : { snoozed: value.snoozed }),
  ...(value.label === undefined ? {} : { label: value.label }),
  ...(value.before === undefined ? {} : { before: value.before }),
  ...(value.limit === undefined ? {} : { limit: value.limit }),
  ...(value.after === undefined ? {} : { after: value.after }),
});

const channelName = (channel: string) => channel.replace(/\/$/, "");

type Open = Extract<State, { _tag: "Open" }>;

type InboxResult =
  | ReturnType<typeof inboxOf>
  | NotInInbox
  | UnknownMessage
  | Forbidden
  | InvalidChannel;

/**
 * Catch the reader's inbox up, then apply `change`. A read that finds nothing
 * new records only who asked, so a wait can poll without growing the inbox log.
 */
export const prepareInbox = (
  state: State,
  boardId: string,
  now: number,
  kind: "inbox" | "inbox-events" | "follows",
  query: InboxQuery,
  change?: (open: Open, actor: Actor, inbox: ReturnType<typeof inboxOf>) => InboxResult,
  messageId?: string,
) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor;
    const open = asOpen(state);

    if (open._tag !== "Open") return yield* open;

    const member = onBoard(open, actor, boardId);

    if (member !== undefined) return yield* member;

    const before = inboxOf(open, actor);
    let inbox = syncInbox(open, actor, before, now);

    if (change !== undefined) {
      const changedInbox = change(open, actor, inbox);

      if ("_tag" in changedInbox) return yield* changedInbox;

      inbox = changedInbox;
    }

    const note = marked(kind, actor, queryOf(query), messageId);

    if (!inboxChanged(before, inbox)) return [note];

    return [note, synced(open, actor, inbox)];
  });

export const changeFollow = (
  open: Open,
  actor: Actor,
  inbox: ReturnType<typeof inboxOf>,
  input: { readonly channel?: string; readonly messageId?: string },
  follow: boolean,
  now: number,
): InboxResult => {
  if (input.channel !== undefined) {
    const named = channelName(input.channel);

    if (!validChannel(named)) return new InvalidChannel();

    if (!can(open.grants, actor, named, "read")) return new Forbidden({ action: "read" });

    return follow
      ? followChannel(inbox, input.channel, now)
      : unfollowChannel(inbox, input.channel);
  }

  if (input.messageId === undefined) return new UnknownMessage();

  const message = open.threads[input.messageId];

  if (message === undefined) return new UnknownMessage();

  if (!can(open.grants, actor, message.channel, "read")) return new Forbidden({ action: "read" });

  return follow ? askThread(inbox, message.threadId, now) : unfollowThread(inbox, message.threadId);
};

export const changeAdd = (
  open: Open,
  actor: Actor,
  inbox: ReturnType<typeof inboxOf>,
  messageId: string,
  now: number,
) => {
  const next = addInbox(open, actor, inbox, messageId, now);

  if (next === undefined)
    return open.threads[messageId] === undefined
      ? new UnknownMessage()
      : new Forbidden({ action: "read" });

  return next;
};

export const changeMark = (
  open: Open,
  inbox: ReturnType<typeof inboxOf>,
  messageId: string,
  unread: boolean,
) => markInbox(open, inbox, messageId, unread) ?? new NotInInbox();

export const changeSnooze = (
  open: Open,
  inbox: ReturnType<typeof inboxOf>,
  messageId: string,
  until: number | null,
) => snoozeInbox(open, inbox, messageId, until) ?? new NotInInbox();

export const changeRemove = (open: Open, inbox: ReturnType<typeof inboxOf>, messageId: string) =>
  removeInbox(open, inbox, messageId) ?? new NotInInbox();

const now = () => Clock.currentTimeMillis;

export const decideReadThread = (
  state: State,
  cmd: { readonly messageId: string; readonly after?: string },
  boardId: string,
) =>
  Effect.gen(function* () {
    if (cmd.after !== undefined && /^e\d+$/.test(cmd.after)) {
      return yield* new ThreadFeedCursor({
        after: cmd.after,
        message: `${cmd.after} is a cursor, and on one thread after takes one of its messages: the id of the last one you read.`,
        hint: "Read the thread whole, or wait on the thread with this cursor as after.",
      });
    }

    const resolved =
      state._tag === "Open"
        ? (resolveMessage(state, cmd.messageId)?.messageId ?? cmd.messageId)
        : cmd.messageId;

    if (cmd.after !== undefined && state._tag === "Open") {
      const root = resolveMessage(state, cmd.messageId);
      const target = resolveMessage(state, cmd.after);

      if (root === undefined || target === undefined || target.threadId !== root.threadId) {
        return yield* new UnknownMessage();
      }
    }

    return yield* decideRead(state, boardId, "thread", { ...cmd, messageId: resolved });
  });

export const decideReadActors = (
  state: State,
  cmd: {
    readonly prefix?: string;
    readonly bare?: ReadonlyArray<string>;
    readonly limit?: number;
    readonly after?: string;
  },
  boardId: string,
) =>
  Effect.gen(function* () {
    if (cmd.after !== undefined && actorIdFromCursor(cmd.after) === undefined) {
      return yield* new InvalidCursor();
    }

    if (cmd.after !== undefined && state._tag === "Open") {
      const id = actorIdFromCursor(cmd.after) ?? "";
      const known =
        state.humans[id] !== undefined ||
        state.agents[id] !== undefined ||
        Object.values(state.threads).some(
          (message) =>
            message.profile !== undefined && `${message.authorId}+${message.profile}` === id,
        );

      if (!known) return yield* new InvalidCursor();
    }

    return yield* decideRead(state, boardId, "actors", {
      ...(cmd.prefix === undefined ? {} : { prefix: cmd.prefix }),
      ...(cmd.bare === undefined ? {} : { bare: cmd.bare }),
      ...(cmd.limit === undefined ? {} : { limit: cmd.limit }),
      ...(cmd.after === undefined ? {} : { after: cmd.after }),
    });
  });

export const decideReadInbox = (state: State, cmd: InboxQuery, boardId: string) =>
  Effect.gen(function* () {
    return yield* prepareInbox(state, boardId, yield* now(), "inbox", cmd);
  });

export const decideReadInboxEvents = (state: State, after: string | undefined, boardId: string) =>
  Effect.gen(function* () {
    if (after !== undefined && !/^\d{1,15}$/.test(after)) return yield* new InvalidCursor();

    return yield* prepareInbox(state, boardId, yield* now(), "inbox-events", { after });
  });

export const decideFollow = (
  state: State,
  cmd: { readonly channel?: string; readonly messageId?: string },
  boardId: string,
  follow: boolean,
) =>
  Effect.gen(function* () {
    const at = yield* now();

    return yield* prepareInbox(
      state,
      boardId,
      at,
      "follows",
      {
        ...(cmd.channel === undefined ? {} : { before: cmd.channel }),
        ...(cmd.messageId === undefined ? {} : { after: cmd.messageId }),
      },
      (open, actor, inbox) => changeFollow(open, actor, inbox, cmd, follow, at),
    );
  });

export const decideAddInbox = (state: State, messageId: string, boardId: string) =>
  Effect.gen(function* () {
    const at = yield* now();

    return yield* prepareInbox(
      state,
      boardId,
      at,
      "inbox",
      {},
      (open, actor, inbox) => changeAdd(open, actor, inbox, messageId, at),
      messageId,
    );
  });

export const decideRemoveInbox = (state: State, messageId: string, boardId: string) =>
  Effect.gen(function* () {
    return yield* prepareInbox(
      state,
      boardId,
      yield* now(),
      "inbox",
      {},
      (open, _actor, inbox) => changeRemove(open, inbox, messageId),
      messageId,
    );
  });

export const decideMarkInbox = (
  state: State,
  messageId: string,
  unread: boolean,
  boardId: string,
) =>
  Effect.gen(function* () {
    return yield* prepareInbox(
      state,
      boardId,
      yield* now(),
      "inbox",
      {},
      (open, _actor, inbox) => changeMark(open, inbox, messageId, unread),
      messageId,
    );
  });

export const decideSnoozeInbox = (
  state: State,
  messageId: string,
  until: number | null,
  boardId: string,
) =>
  Effect.gen(function* () {
    return yield* prepareInbox(
      state,
      boardId,
      yield* now(),
      "inbox",
      {},
      (open, _actor, inbox) => changeSnooze(open, inbox, messageId, until),
      messageId,
    );
  });

export const decideReadFollows = (state: State, cmd: InboxQuery, boardId: string) =>
  Effect.gen(function* () {
    return yield* prepareInbox(state, boardId, yield* now(), "follows", cmd);
  });
