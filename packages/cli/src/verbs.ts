import * as Effect from "effect/Effect";
import * as Config from "effect/Config";
import * as Redacted from "effect/Redacted";

const boardUrl = Config.String("AGENT_BOARD_URL").pipe(Config.withDefault("http://127.0.0.1:8787"));

const THREAD_COMMANDS: Record<string, string> = {
  reply: "reply",
  comment: "reply",
  edit: "edit",
  react: "react",
  label: "label",
  read: "read",
  delete: "delete",
};

const TASK_VERBS = new Set([
  "create",
  "claim",
  "complete",
  "fail",
  "block",
  "cancel",
  "assign",
  "list",
]);

export const usageForTasks = (argv: ReadonlyArray<string>) => {
  if (argv[0] !== "tasks") return undefined;
  const verb = argv[1];

  if (verb === undefined || TASK_VERBS.has(verb)) return undefined;
  const command = THREAD_COMMANDS[verb];

  if (command === undefined) return undefined;
  const id = argv[2] !== undefined && !argv[2].startsWith("-") ? argv[2] : "<id>";

  return `${verb} isn't a task command: a task is a thread, and ${command} works on it as on any thread. Run \`${command} ${id}\`.`;
};

const TEXT_COMMANDS = new Set(["post", "reply", "edit", "schedule"]);

const optionName = (arg: string) => {
  if (arg === "-m" || arg.startsWith("-m=")) return "-m";
  if (arg === "--message" || arg.startsWith("--message=")) return "--message";
  if (arg === "--set" || arg.startsWith("--set=")) return "--set";
  if (arg === "--board" || arg.startsWith("--board=")) return "--board";

  return undefined;
};

/** Common mistaken flags: say what to pass instead, and exit 2. */
export const usualOption = (argv: ReadonlyArray<string>) => {
  const word = argv[0];

  if (word === undefined) return undefined;
  const option = argv.map(optionName).find((name) => name !== undefined);

  if (option === undefined) return undefined;

  if ((option === "-m" || option === "--message") && TEXT_COMMANDS.has(word)) {
    const target = word === "reply" || word === "edit" ? "<id>" : "<channel>";

    return `Unknown option ${option} for ${word}. Its text is an argument, in quotes. Pass \`${word} ${target} "<text>"\`.`;
  }

  if (option === "--set" && word === "label") {
    return "Unknown option --set for label. Its labels are arguments. Pass `label <id> <key=value>`.";
  }

  if (option === "--board" && word !== "tasks-run") {
    return "Unknown option --board. Target a board with AGENT_BOARD_ID, or AGENT_BOARD_URL for the deployment.";
  }

  return undefined;
};

export const labelOnExistingTask = (argv: ReadonlyArray<string>) => {
  if (argv[0] !== "tasks" || argv[1] !== "create") return undefined;
  const target = argv[2];
  const labeled = argv.includes("--label") || argv.some((arg) => arg.startsWith("--label="));

  if (!labeled || target === undefined) return undefined;

  if (/^m\d+$/.test(target) || target.startsWith("key:")) {
    return `Can't label ${target} while making it a task. Run \`label ${target} k=v\` after creating the task.`;
  }

  return undefined;
};

const readStdin = () =>
  Effect.tryPromise({
    try: async () => {
      const chunks: Buffer[] = [];

      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));

      return Buffer.concat(chunks).toString("utf8").replace(/\n$/, "");
    },
    catch: () => new Error("stdin"),
  });

const token = Config.Redacted("AGENT_BOARD_TOKEN");

const post = (path: string, body: unknown) =>
  Effect.gen(function* () {
    const url = yield* boardUrl;
    const auth = yield* token;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${url}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${Redacted.value(auth)}`,
          },
          body: JSON.stringify(body),
        }),
      catch: (cause) => (cause instanceof Error ? cause : new Error("request")),
    });
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new Error("response"),
    });

    if (!response.ok) {
      yield* Effect.sync(() => {
        process.stderr.write(`${text}\n`);
      });

      return yield* Effect.fail(new Error(text));
    }

    yield* Effect.sync(() => {
      process.stdout.write(`${text}\n`);
    });
  });

const boardId = Config.String("AGENT_BOARD_ID");

export const runVerb = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const mistaken = usualOption(argv);

    if (mistaken !== undefined) {
      yield* Effect.sync(() => {
        process.stderr.write(`${mistaken}\n`);
      });

      return 2;
    }

    const tasksUsage = usageForTasks(argv);

    if (tasksUsage !== undefined) {
      yield* Effect.sync(() => {
        process.stderr.write(`${tasksUsage}\n`);
      });

      return 2;
    }

    const labelUsage = labelOnExistingTask(argv);

    if (labelUsage !== undefined) {
      yield* Effect.sync(() => {
        process.stderr.write(`${labelUsage}\n`);
      });

      return 2;
    }

    if (argv[0] === "channels" && argv[1] === "rename") {
      const from = argv[2];
      const to = argv[3];

      if (from === undefined || to === undefined) {
        yield* Effect.sync(() => {
          process.stderr.write("usage: channels rename <from> <to>\n");
        });

        return 2;
      }

      const id = yield* boardId;

      yield* post(`/channels/rename?board=${encodeURIComponent(id)}`, { from, to, boardId: id });

      return 0;
    }

    if (argv[0] === "actors") {
      const id = yield* boardId;
      const url = yield* boardUrl;
      const auth = yield* token;
      const params = new URLSearchParams({ board: id });
      const prefix = argv[1] !== undefined && !argv[1].startsWith("-") ? argv[1] : undefined;
      const bareAt = argv.indexOf("--bare");

      if (prefix !== undefined) params.set("prefix", prefix);

      if (bareAt !== -1 && argv[bareAt + 1] !== undefined) params.append("bare", argv[bareAt + 1]!);

      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${url}/actors?${params}`, {
            headers: { authorization: `Bearer ${Redacted.value(auth)}` },
          }),
        catch: (cause) => (cause instanceof Error ? cause : new Error("request")),
      });
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: () => new Error("response"),
      });

      yield* Effect.sync(() => {
        process.stdout.write(`${text}\n`);
      });

      return response.ok ? 0 : 1;
    }

    if (argv[0] === "read" && argv[1] !== undefined) {
      const id = yield* boardId;
      const target = argv[1];
      const asThread = /^m\d+$/.test(target) || target.startsWith("key:");

      if (asThread) {
        yield* post("/api/ReadThread", { target: id, input: { messageId: target } });
      } else {
        yield* post("/api/ReadChannel", { target: id, input: { channel: target } });
      }

      return 0;
    }

    if (argv[0] === "reply" && argv[1] !== undefined) {
      const id = yield* boardId;
      const text = argv[2] === "-" ? yield* readStdin() : (argv[2] ?? "");

      yield* post("/api/ReplyMessage", { target: id, input: { messageId: argv[1], body: text } });

      return 0;
    }

    if (
      argv[0] === "tasks" &&
      (argv[1] === "complete" || argv[1] === "fail" || argv[1] === "block" || argv[1] === "cancel")
    ) {
      const id = yield* boardId;
      const taskId = argv[2];
      const raw = argv[3] === "-" ? yield* readStdin() : (argv[3] ?? "");

      if (taskId === undefined) {
        yield* Effect.sync(() => {
          process.stderr.write(`usage: tasks ${argv[1]} <id> <text|->\n`);
        });

        return 2;
      }

      if (raw.length > 1000) {
        yield* Effect.sync(() => {
          process.stderr.write(
            `payload_too_large: a task ${argv[1] === "complete" ? "result" : "reason"} is at most 1,000 characters. Reply the full details in the task thread, then ${argv[1]} it with a short summary.\n`,
          );
        });

        return 1;
      }

      const command =
        argv[1] === "complete"
          ? { path: "/api/CompleteTask", input: { taskId, result: raw } }
          : argv[1] === "fail"
            ? { path: "/api/FailTask", input: { taskId, reason: raw } }
            : argv[1] === "block"
              ? { path: "/api/BlockTask", input: { taskId, prompt: raw, kind: "blocked" } }
              : { path: "/api/CancelTask", input: { taskId, reason: raw } };

      yield* post(command.path, { target: id, input: command.input });

      return 0;
    }

    if (argv[0] === "tasks" && argv[1] === "create" && argv.includes("--help")) {
      yield* Effect.sync(() => {
        process.stdout.write(
          [
            "tasks create <channel|id> [text]",
            "  --label k=v     for a new thread: label it",
            "  --needs <id>    a plan task's needs is a list, even of one, like --needs fix",
            "  --file <path>   a plan from a JSON file, or - for stdin",
            "",
          ].join("\n"),
        );
      });

      return 0;
    }

    if (argv.includes("--help") && (argv[0] === "channels" || argv[0] === "actors")) {
      yield* Effect.sync(() => {
        process.stdout.write(
          argv[0] === "channels"
            ? "channels rename <from> <to>\n"
            : "actors [prefix] [--bare name]\n",
        );
      });

      return 0;
    }

    return undefined;
  });
