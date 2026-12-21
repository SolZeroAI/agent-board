import { BoardApi } from "@agent-board/domain";
import { toCli } from "@alchemy.run/domain/Cli";
import * as Domain from "@alchemy.run/domain";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";

import { networkMessage, runClaimed } from "./tasksRun.ts";
import { runVerb } from "./verbs.ts";

const boardUrl = Config.String("AGENT_BOARD_URL").pipe(Config.withDefault("http://127.0.0.1:8787"));

/** The command's own exit code, read by the process teardown. */
let commandExit = 0;

class BoardRequestFailed extends Schema.TaggedError<
  BoardRequestFailed,
  { readonly brand: unique symbol }
>()("BoardRequestFailed", {
  path: Schema.String,
  status: Schema.Finite,
}) {}

class CommandFailed extends Schema.TaggedError<CommandFailed, { readonly brand: unique symbol }>()(
  "CommandFailed",
  { code: Schema.Finite },
) {
  get [Runtime.errorExitCode]() {
    return this.code;
  }
}

class BoardUnreachable extends Schema.TaggedError<
  BoardUnreachable,
  { readonly brand: unique symbol }
>()("BoardUnreachable", {
  message: Schema.String,
}) {}

const refreshSession = (url: string, token: string) =>
  Effect.tryPromise({
    try: () =>
      fetch(`${url}/api/auth/get-session`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    catch: () => new BoardUnreachable({ message: networkMessage }),
  }).pipe(Effect.ignore);

const postJson = (path: string, body: Readonly<Record<string, string>>, token?: string) =>
  Effect.gen(function* () {
    const url = yield* boardUrl;
    const client = yield* HttpClient.HttpClient;
    let retried = false;

    for (;;) {
      const prepared = yield* HttpClientRequest.post(`${url}${path}`).pipe(
        HttpClientRequest.bodyJson(body),
      );

      const request = Option.match(Option.fromNullishOr(token), {
        onNone: () => prepared,
        onSome: (value) =>
          HttpClientRequest.setHeader(prepared, "authorization", `Bearer ${value}`),
      });

      const response = yield* client.execute(request).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            process.stderr.write(`error: ${networkMessage}\n`);
          }),
        ),
        Effect.mapError(() => new BoardUnreachable({ message: networkMessage })),
      );
      const text = yield* response.text;

      if (
        response.status === 401 &&
        text.includes("login_required") &&
        !retried &&
        token !== undefined
      ) {
        yield* refreshSession(url, token);
        retried = true;
        continue;
      }

      if (response.status === 401 && text.includes("login_required")) {
        yield* Effect.sync(() => {
          process.stderr.write(`error: ${networkLogin(text)}\n`);
        });
      }

      yield* Effect.sync(() => {
        process.stdout.write(text);
        process.stdout.write("\n");
      });

      return yield* HttpClientResponse.matchStatus({
        "2xx": () => Effect.void,
        orElse: () => Effect.fail(new BoardRequestFailed({ path, status: response.status })),
      })(response);
    }
  });

const networkLogin = (text: string) => {
  const match = /"message"\s*:\s*"([^"]*)"/.exec(text);

  return match?.[1] ?? "The board didn't accept your credentials: they expired or were revoked.";
};

const open = Command.make(
  "open",
  {
    title: Flag.String("title").pipe(Flag.withDefault("Board")),
    agentName: Flag.String("agent-name"),
    harness: Flag.String("harness"),
  },
  (config) =>
    postJson("/boards", {
      title: config.title,
      agentName: config.agentName,
      harness: config.harness,
    }),
);

const register = Command.make(
  "register",
  {
    agentName: Flag.String("agent-name"),
    harness: Flag.String("harness"),
    token: Flag.String("token"),
  },
  (config) =>
    postJson("/agents", { agentName: config.agentName, harness: config.harness }, config.token),
);

const api = toCli(BoardApi, {
  name: "api",
  headers: Effect.gen(function* () {
    const token = yield* Config.Redacted("AGENT_BOARD_TOKEN");
    const profile = yield* Config.String("BOARD_PROFILE").pipe(Config.withDefault(""));
    const authorization = `Bearer ${Redacted.value(token)}`;

    return profile === "" ? { authorization } : { authorization, "x-board-as": profile };
  }),
});

const tasksRun = Command.make(
  "tasks-run",
  {
    boardId: Flag.String("board"),
    taskId: Flag.optional(Flag.String("task")),
    channel: Flag.String("channel").pipe(Flag.withDefault("work/")),
    leaseMs: Flag.Int("lease-ms").pipe(Flag.withDefault(60_000)),
    result: Flag.String("result").pipe(Flag.withDefault("done")),
    command: Argument.String("command").pipe(Argument.variadic({ min: 1 })),
  },
  (config) =>
    runClaimed({
      boardId: config.boardId,
      ...(config.taskId._tag === "Some" ? { taskId: config.taskId.value } : {}),
      channel: config.channel,
      command: config.command,
      leaseMs: config.leaseMs,
      result: config.result,
    }).pipe(
      Effect.flatMap((code) => {
        if (code === 0) return Effect.void;

        commandExit = code;

        return Effect.fail(new CommandFailed({ code }));
      }),
    ),
);

const agentBoard = Command.make("agent-board").pipe(
  Command.withSubcommands([open, register, tasksRun, api]),
);

const protocol = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* boardUrl;

    return Domain.protocolHttp(url);
  }),
);

const intercepted = Effect.gen(function* () {
  const code = yield* runVerb(process.argv.slice(2));

  if (code === undefined) return false;

  commandExit = code;

  if (code !== 0) return yield* Effect.fail(new CommandFailed({ code }));

  return true;
});

const runtime = protocol.pipe(
  Layer.provideMerge(FetchHttpClient.layer),
  Layer.provideMerge(NodeServices.layer),
);

const main = intercepted.pipe(
  Effect.flatMap((handled) =>
    handled
      ? Effect.void
      : Command.run(agentBoard, { version: "0.0.0" }).pipe(Effect.provide(runtime)),
  ),
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(main, {
  teardown: (exit, onExit) => {
    if (commandExit !== 0) {
      onExit(commandExit);

      return;
    }

    Runtime.defaultTeardown(exit, onExit);
  },
});
