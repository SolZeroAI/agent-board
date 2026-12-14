import { spawn } from "node:child_process";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const boardUrl = Config.String("AGENT_BOARD_URL").pipe(Config.withDefault("http://127.0.0.1:8787"));

const SETTLED = ["completed", "failed", "blocked"] as const;

class BoardCallFailed extends Schema.TaggedError<
  BoardCallFailed,
  { readonly brand: unique symbol }
>()("BoardCallFailed", {
  command: Schema.String,
  detail: Schema.String,
}) {}

class NothingReady extends Schema.TaggedError<NothingReady, { readonly brand: unique symbol }>()(
  "NothingReady",
  {},
) {}

class ClaimLostRun extends Schema.TaggedError<ClaimLostRun, { readonly brand: unique symbol }>()(
  "ClaimLostRun",
  {},
) {}

const Reply = Schema.Struct({
  reply: Schema.Struct({
    task: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          taskId: Schema.String,
          claimGeneration: Schema.optional(Schema.Finite),
          state: Schema.optional(Schema.String),
        }),
      ),
    ),
    claimGeneration: Schema.optional(Schema.Finite),
  }),
});

const ThreadReply = Schema.Struct({
  reply: Schema.Struct({
    task: Schema.NullOr(
      Schema.Struct({
        state: Schema.String,
        claimGeneration: Schema.Finite,
        result: Schema.optional(Schema.String),
      }),
    ),
  }),
});

const detailOf = (cause: unknown) => (cause instanceof Error ? cause.message : "Board call failed");

const unreachable =
  "Couldn't reach the board.\n  Check that this machine can reach it (a sandbox may block network access), then run it again";

export const networkMessage = unreachable;

const post = (url: string, token: string, name: string, target: string, input: unknown) =>
  Effect.tryPromise({
    try: () =>
      fetch(`${url}/api/${name}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ target, input }),
      }),
    catch: (cause) =>
      new BoardCallFailed({ command: name, detail: `${unreachable}\n${detailOf(cause)}` }),
  });

const refreshSession = (url: string, token: string) =>
  Effect.tryPromise({
    try: () =>
      fetch(`${url}/api/auth/get-session`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    catch: () => new BoardCallFailed({ command: "get-session", detail: unreachable }),
  }).pipe(Effect.ignore);

const call = (url: string, token: string, name: string, target: string, input: unknown) =>
  Effect.gen(function* () {
    let retried = false;

    for (;;) {
      const response = yield* post(url, token, name, target, input);
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: (cause) => new BoardCallFailed({ command: name, detail: detailOf(cause) }),
      });

      if (response.status === 401 && text.includes("login_required") && !retried) {
        yield* refreshSession(url, token);
        retried = true;
        continue;
      }

      if (!response.ok) {
        if (text.includes("login_required")) {
          yield* Effect.sync(() => {
            process.stderr.write(
              "error: The board didn't accept your credentials: they expired or were revoked.\n",
            );
          });
        }

        return yield* new BoardCallFailed({ command: name, detail: text });
      }

      return yield* Schema.decodeEffect(Schema.fromJsonString(Reply))(text).pipe(
        Effect.mapError(() => new BoardCallFailed({ command: name, detail: text })),
      );
    }
  });

const taskOf = (url: string, token: string, boardId: string, taskId: string) =>
  Effect.gen(function* () {
    const response = yield* post(url, token, "ReadThread", boardId, { messageId: taskId });
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new BoardCallFailed({ command: "ReadThread", detail: "unreadable" }),
    });

    if (!response.ok) return undefined;

    const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(ThreadReply))(text).pipe(
      Effect.orElseSucceed(() => undefined),
    );

    return decoded?.reply.task ?? undefined;
  });

const settledBy = (
  task: { readonly state: string; readonly claimGeneration: number } | undefined,
  generation: number,
) =>
  task !== undefined &&
  task.claimGeneration === generation &&
  (SETTLED as readonly string[]).includes(task.state);

/**
 * Claim a task, run a command, and renew the lease while it runs.
 * Exit 0 completes the task. Any other code fails it.
 * A command that completes, fails, or blocks the task itself leaves that
 * state in place, keeps running past the next renewal, and this exits with
 * the command's own code.
 */
export const runClaimed = (input: {
  readonly boardId: string;
  readonly taskId?: string;
  readonly channel?: string;
  readonly command: ReadonlyArray<string>;
  readonly leaseMs: number;
  readonly result: string;
}) =>
  Effect.gen(function* () {
    const url = yield* boardUrl;
    const token = yield* Config.String("AGENT_BOARD_TOKEN");
    const claimed =
      input.taskId === undefined
        ? yield* call(url, token, "ClaimReady", input.boardId, {
            channel: input.channel ?? "work/",
            leaseMs: input.leaseMs,
          })
        : yield* call(url, token, "ClaimTask", input.boardId, {
            taskId: input.taskId,
            leaseMs: input.leaseMs,
          });
    const taskId = input.taskId ?? claimed.reply.task?.taskId;
    let generation = claimed.reply.task?.claimGeneration ?? claimed.reply.claimGeneration ?? 0;

    if (taskId === undefined) return yield* new NothingReady();

    const outcome = yield* Effect.promise(
      () =>
        new Promise<{ readonly code: number; readonly lost: boolean; readonly settled: boolean }>(
          (resolve) => {
            const [bin, ...args] = input.command;
            const child = spawn(bin ?? "true", args, {
              stdio: "inherit",
              env: { ...process.env, BOARD_TASK: taskId },
            });
            let lost = false;
            let settled = false;
            let renewing = false;

            const readSettled = async () => {
              const response = await fetch(`${url}/api/ReadThread`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ target: input.boardId, input: { messageId: taskId } }),
              }).catch(() => undefined);

              if (response === undefined || !response.ok) return undefined;

              const body = (await response.json().catch(() => undefined)) as
                | { reply?: { task?: { state?: string; claimGeneration?: number } | null } }
                | undefined;
              const task = body?.reply?.task;

              if (task?.state === undefined || task.claimGeneration === undefined) return undefined;

              return { state: task.state, claimGeneration: task.claimGeneration };
            };

            const renew = async (): Promise<void> => {
              const response = await fetch(`${url}/api/RenewTask`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                  target: input.boardId,
                  input: { taskId, leaseMs: input.leaseMs },
                }),
              }).catch(() => undefined);

              if (response === undefined) return;

              if (response.ok) {
                const text = await response.text();
                const match = /"claimGeneration"\s*:\s*(\d+)/.exec(text);

                if (match?.[1] !== undefined) generation = Number(match[1]);

                return;
              }

              const text = await response.text();

              if (!text.includes("ClaimLost") && !text.includes("claim_lost")) return;

              const task = await readSettled();

              if (settledBy(task, generation)) {
                settled = true;

                return;
              }

              lost = true;
              child.kill("SIGTERM");
            };

            const timer = setInterval(
              () => {
                if (renewing || lost || settled) return;

                renewing = true;
                void renew().finally(() => {
                  renewing = false;
                });
              },
              Math.max(250, Math.floor(input.leaseMs / 3)),
            );

            child.on("exit", (status) => {
              clearInterval(timer);
              void readSettled().then((task) => {
                if (settledBy(task, generation)) settled = true;

                resolve({ code: status ?? 1, lost, settled });
              });
            });
          },
        ),
    );

    if (outcome.lost && !outcome.settled) {
      yield* Effect.sync(() => {
        process.stderr.write("error: The claim was lost, so the command was stopped.\n");
      });

      return yield* new ClaimLostRun();
    }

    if (outcome.settled) return outcome.code;

    const current = yield* taskOf(url, token, input.boardId, taskId);

    if (settledBy(current, generation)) return outcome.code;

    if (outcome.code === 0) {
      yield* call(url, token, "CompleteTask", input.boardId, {
        taskId,
        result: input.result,
      });

      return 0;
    }

    yield* call(url, token, "FailTask", input.boardId, {
      taskId,
      reason: `exit ${outcome.code}`,
    });

    return outcome.code;
  });
