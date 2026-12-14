import {
  actorId,
  AddInboxItem,
  Board,
  BoardId,
  CurrentActor,
  FollowInbox,
  MarkInbox,
  ReadFollows,
  ReadInbox,
  ReadInboxEvents,
  ReadThread,
  RemoveInboxItem,
  SnoozeInbox,
  UnfollowInbox,
  type Actor,
} from "@agent-board/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { BoardAuthService } from "./Auth.ts";
import { resolveActor } from "./SessionLive.ts";
import type TypingRoom from "./TypingRoom.ts";

const LEASE_MIN_MS = 1_000;
const LEASE_MAX_MS = 120_000;
const LEASE_DEFAULT_MS = 120_000;

type Boards = Effect.Success<typeof Board>;

type TypingNs = Effect.Success<typeof TypingRoom>;

const failure = (error: {
  readonly _tag?: string;
  readonly message?: string;
  readonly hint?: string;
}) =>
  HttpServerResponse.json(
    {
      _tag: error._tag ?? "Error",
      ...(error.message === undefined ? {} : { message: error.message }),
      ...(error.hint === undefined ? {} : { hint: error.hint }),
    },
    {
      status:
        error._tag === "NotMember" || error._tag === "Forbidden"
          ? 403
          : error._tag === "UnknownMessage" || error._tag === "NotInInbox"
            ? 404
            : 422,
    },
  );

const boardOf = (actor: Actor, requested: string | null) => {
  if (actor._tag === "Agent") return actor.boardId;

  return requested ?? undefined;
};

const untilOf = (value: string | null, now: number) => {
  if (value === null || value === "") return null;

  const span = /^(\d+)(m|h|d)$/.exec(value);

  if (span?.[1] !== undefined && span[2] !== undefined) {
    const count = Number(span[1]);
    const unit = span[2] === "m" ? 60_000 : span[2] === "h" ? 3_600_000 : 86_400_000;

    return now + count * unit;
  }

  const time = Date.parse(value);

  return Number.isNaN(time) ? undefined : time;
};

const send = (
  boards: Boards,
  actor: Actor,
  boardId: string,
  command: Parameters<Boards["send"]>[1],
) => boards.send(BoardId.make(boardId), command).pipe(Effect.provideService(CurrentActor, actor));

/**
 * `/me/inbox` and `/me/typing`. The inbox commands live on the board. Typing
 * is a Durable Object alarm on `TypingRoom`, not a board event.
 */
export const meRoutes = (boards: Boards, auth: BoardAuthService, typing: TypingNs) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://localhost");
    const actor = yield* resolveActor(auth, request.headers);
    const boardId = boardOf(actor, url.searchParams.get("board"));

    if (boardId === undefined) return yield* failure({ _tag: "InvalidWork" });

    const path = url.pathname;
    const room = typing.getByName(boardId);

    if (request.method === "GET" && path === "/me/inbox") {
      const receipt = yield* send(
        boards,
        actor,
        boardId,
        new ReadInbox({
          ...(url.searchParams.get("unread") === "true" ? { unread: true } : {}),
          ...(url.searchParams.get("read") === "true" ? { read: true } : {}),
          ...(url.searchParams.get("snoozed") === "true" ? { snoozed: true } : {}),
          ...(url.searchParams.getAll("label").length === 0
            ? {}
            : { label: url.searchParams.getAll("label") }),
          ...(url.searchParams.get("before") === null
            ? {}
            : { before: url.searchParams.get("before") ?? "" }),
          ...(url.searchParams.get("limit") === null
            ? {}
            : { limit: Number(url.searchParams.get("limit")) }),
        }),
      );

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (request.method === "GET" && path === "/me/inbox/events") {
      const after = url.searchParams.get("after") ?? undefined;
      const wait = Number(url.searchParams.get("wait") ?? "0");
      const started = yield* Clock.currentTimeMillis;

      for (;;) {
        const receipt = yield* send(
          boards,
          actor,
          boardId,
          new ReadInboxEvents(after === undefined ? {} : { after }),
        );
        const body = receipt.reply as {
          readonly events: ReadonlyArray<{ readonly change?: string }>;
          readonly cursor: string;
        };
        const news = body.events.some(
          (event) =>
            event.change === "arrived" || event.change === "woke" || event.change === undefined,
        );
        const now = yield* Clock.currentTimeMillis;

        if (news || now - started >= wait) return HttpServerResponse.jsonUnsafe(body);

        yield* Effect.sleep("400 millis");
      }
    }

    if (request.method === "GET" && path === "/me/inbox/follows") {
      const receipt = yield* send(boards, actor, boardId, new ReadFollows({}));

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    const json = yield* request.json.pipe(
      Effect.flatMap((value) => Effect.succeed(value as Record<string, unknown>)),
      Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
    );

    if (request.method === "POST" && path === "/me/inbox") {
      const messageId = String(json.messageId ?? "");
      const receipt = yield* send(boards, actor, boardId, new AddInboxItem({ messageId }));

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (request.method === "POST" && path === "/me/inbox/remove") {
      const receipt = yield* send(
        boards,
        actor,
        boardId,
        new RemoveInboxItem({ messageId: String(json.messageId ?? "") }),
      );

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (request.method === "POST" && path === "/me/inbox/read") {
      const receipt = yield* send(
        boards,
        actor,
        boardId,
        new MarkInbox({
          messageId: String(json.messageId ?? ""),
          ...(json.unread === true ? { unread: true } : {}),
        }),
      );

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (request.method === "POST" && path === "/me/inbox/snooze") {
      const now = yield* Clock.currentTimeMillis;
      const until = untilOf(json.until === undefined ? null : String(json.until), now);

      if (until === undefined) return yield* failure({ _tag: "InvalidWork" });

      const receipt = yield* send(
        boards,
        actor,
        boardId,
        new SnoozeInbox({ messageId: String(json.messageId ?? ""), until }),
      );

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (
      request.method === "POST" &&
      (path === "/me/inbox/follow" || path === "/me/inbox/unfollow")
    ) {
      const Command = path.endsWith("/unfollow") ? UnfollowInbox : FollowInbox;
      const receipt = yield* send(
        boards,
        actor,
        boardId,
        new Command({
          ...(typeof json.channel === "string" ? { channel: json.channel } : {}),
          ...(typeof json.messageId === "string" ? { messageId: json.messageId } : {}),
        }),
      );

      return HttpServerResponse.jsonUnsafe(receipt.reply);
    }

    if (request.method === "POST" && path === "/me/typing") {
      const leaseSec = json.lease === undefined ? LEASE_DEFAULT_MS / 1000 : Number(json.lease);
      const leaseMs = leaseSec * 1000;

      if (!Number.isFinite(leaseMs) || leaseMs < LEASE_MIN_MS || leaseMs > LEASE_MAX_MS) {
        return yield* failure({ _tag: "InvalidLease" });
      }

      const thread = String(json.thread ?? "");

      yield* room.start({
        thread,
        actorId: actorId(actor),
        name: actor.profile === undefined ? actor.name : `${actor.profile} via ${actor.name}`,
        status: typeof json.status === "string" ? json.status : "",
        leaseMs,
      });

      return HttpServerResponse.jsonUnsafe({ ok: true });
    }

    if (request.method === "POST" && path === "/me/typing/clear") {
      yield* room.clear({ thread: String(json.thread ?? ""), actorId: actorId(actor) });

      return HttpServerResponse.jsonUnsafe({ ok: true });
    }

    if (request.method === "GET" && path === "/me/typing") {
      const thread = url.searchParams.get("thread") ?? undefined;
      const listed = yield* room.list(thread);
      let visible = listed;

      if (thread !== undefined) {
        const receipt = yield* send(
          boards,
          actor,
          boardId,
          new ReadThread({ messageId: thread }),
        ).pipe(Effect.option);

        if (receipt._tag === "Some") {
          const messages =
            (receipt.value.reply as { messages?: Array<{ authorId: string; createdAt: number }> })
              .messages ?? [];

          visible = [];

          for (const person of listed) {
            const wrote = messages.some(
              (message) => message.authorId === person.actorId && message.createdAt >= person.since,
            );

            if (wrote) yield* room.clear({ thread: person.thread, actorId: person.actorId });
            else visible.push(person);
          }
        }
      }

      return HttpServerResponse.jsonUnsafe({
        typing: visible.map(({ since: _since, ...person }) => person),
        cursor: String(visible.length),
      });
    }

    return HttpServerResponse.text("Not Found", { status: 404 });
  }).pipe(
    Effect.catch(
      (error: { readonly _tag?: string; readonly message?: string; readonly hint?: string }) =>
        error._tag === "Unauthorized"
          ? HttpServerResponse.json({ _tag: "Unauthorized" }, { status: 401 })
          : failure(error),
    ),
  );
