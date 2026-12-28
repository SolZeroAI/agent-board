import {
  Board,
  BoardId,
  CurrentActor,
  ReadActors,
  RenameChannel,
  UpdateFollowUp,
  type Actor,
} from "@agent-board/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { BoardAuthService } from "./Auth.ts";
import { resolveActor } from "./SessionLive.ts";

type Boards = Effect.Success<typeof Board>;

const RenameBody = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  boardId: Schema.optional(Schema.String),
});

const UpdateScheduleBody = Schema.Struct({
  every: Schema.Union([Schema.String, Schema.Finite]),
  boardId: Schema.optional(Schema.String),
});

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** Parse `{ every }` as milliseconds or a duration such as `20m`. */
export const everyMsOf = (every: string | number): number | undefined => {
  if (typeof every === "number") return Number.isFinite(every) ? every : undefined;
  const trimmed = every.trim();

  if (/^\d+$/u.test(trimmed)) return Number(trimmed);
  const match = /^(\d+)(ms|s|m|h|d|w)$/iu.exec(trimmed);

  if (match === null) return undefined;
  const unit = UNIT_MS[match[2]!.toLowerCase()];

  return unit === undefined ? undefined : Number(match[1]) * unit;
};

const statusOf = (error: { readonly _tag?: string; readonly httpApiStatus?: number }) => {
  if (typeof error.httpApiStatus === "number") return error.httpApiStatus;

  if (error._tag === "Unauthorized") return 401;
  if (error._tag === "Forbidden" || error._tag === "NotAuthor" || error._tag === "NotMember")
    return 403;
  if (
    error._tag === "ChannelNotFound" ||
    error._tag === "UnknownMessage" ||
    error._tag === "BoardClosed"
  ) {
    return 404;
  }
  if (
    error._tag === "ChannelExists" ||
    error._tag === "ChannelGranted" ||
    error._tag === "ScheduleEnded"
  ) {
    return 409;
  }
  if (error._tag === "InvalidSchedule") return 400;
  if (error._tag === "PayloadTooLarge") return 413;

  return 422;
};

const failure = (error: {
  readonly _tag?: string;
  readonly code?: string;
  readonly message?: string;
  readonly grantId?: string;
  readonly path?: string;
}) =>
  HttpServerResponse.json(
    {
      _tag: error._tag ?? "Error",
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(error.message === undefined ? {} : { message: error.message }),
      ...(error.grantId === undefined ? {} : { grantId: error.grantId }),
      ...(error.path === undefined ? {} : { path: error.path }),
    },
    { status: statusOf(error) },
  );

const boardOf = (request: { readonly url: string }, body?: { readonly boardId?: string }) => {
  const url = new URL(request.url, "http://localhost");

  return body?.boardId ?? url.searchParams.get("board") ?? "";
};

export const renameChannel = (boards: Boards, auth: BoardAuthService) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const actor = yield* resolveActor(auth, request.headers);
    const body = yield* request.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(RenameBody)));
    const boardId = boardOf(request, body);

    if (boardId === "") return yield* failure({ _tag: "InvalidWork" });

    const receipt = yield* boards
      .send(BoardId.make(boardId), new RenameChannel({ from: body.from, to: body.to }))
      .pipe(Effect.provideService(CurrentActor, actor));

    return yield* HttpServerResponse.json({ path: receipt.reply.path });
  }).pipe(Effect.catch((error) => failure(error)));

export const listActors = (boards: Boards, auth: BoardAuthService) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const actor: Actor = yield* resolveActor(auth, request.headers);
    const url = new URL(request.url, "http://localhost");
    const boardId = url.searchParams.get("board") ?? "";

    if (boardId === "") return yield* failure({ _tag: "InvalidWork" });

    const prefix = url.searchParams.get("prefix") ?? undefined;
    const bare = url.searchParams.getAll("bare");
    const after = url.searchParams.get("after") ?? undefined;
    const limit = url.searchParams.get("limit");
    const receipt = yield* boards
      .send(
        BoardId.make(boardId),
        new ReadActors({
          ...(prefix === undefined ? {} : { prefix }),
          ...(bare.length === 0 ? {} : { bare }),
          ...(after === undefined ? {} : { after }),
          ...(limit === null ? {} : { limit: Number(limit) }),
        }),
      )
      .pipe(Effect.provideService(CurrentActor, actor));

    return yield* HttpServerResponse.json(receipt.reply);
  }).pipe(Effect.catch((error) => failure(error)));

export const updateSchedule = (boards: Boards, auth: BoardAuthService, scheduleId: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const actor = yield* resolveActor(auth, request.headers);
    const body = yield* request.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(UpdateScheduleBody)),
    );
    const boardId = boardOf(request, body);
    const everyMs = everyMsOf(body.every);

    if (boardId === "" || scheduleId === "") return yield* failure({ _tag: "InvalidWork" });

    if (everyMs === undefined) {
      return yield* failure({ _tag: "InvalidSchedule" });
    }

    const receipt = yield* boards
      .send(BoardId.make(boardId), new UpdateFollowUp({ scheduleId, everyMs }))
      .pipe(Effect.provideService(CurrentActor, actor));

    return yield* HttpServerResponse.json({
      schedule: {
        id: receipt.reply.scheduleId,
        every: receipt.reply.everyMs,
        generation: receipt.reply.generation,
        arm: receipt.reply.arm,
      },
    });
  }).pipe(Effect.catch((error) => failure(error)));
