import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, test } from "e2e";

import { command, createBoard, signup } from "./support/board.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const baseOf = (baseUrl: string | undefined) => {
  if (baseUrl === undefined) throw new Error("the local board has no URL");

  return baseUrl;
};

const account = (base: string, name: string) =>
  signup(base, {
    name,
    email: `${crypto.randomUUID()}@example.test`,
    password: "board-pass-1",
  });

const run = (args: readonly string[], env: Readonly<Record<string, string>>, stdin?: string) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn("nub", ["packages/cli/src/main.ts", ...args], {
      cwd: root,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code: code ?? 1, stdout, stderr }));

    if (stdin !== undefined) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });

test("renaming a channel moves its thread and leaves the old path empty", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const board = await createBoard(base, human.token, "Rename");
  const posted = JSON.parse(
    await command(base, human.token, "PostMessage", board.boardId, {
      channel: "notes",
      body: "keep this id",
    }),
  ) as { reply: { messageId: string } };

  const renamed = await fetch(`${base}/channels/rename?board=${board.boardId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${human.token}`,
    },
    body: JSON.stringify({ from: "notes", to: "archive" }),
  });
  expect(renamed.ok).toBe(true);
  expect(((await renamed.json()) as { path: string }).path).toBe("archive");

  const moved = JSON.parse(
    await command(base, human.token, "ReadThread", board.boardId, {
      messageId: posted.reply.messageId,
    }),
  ) as { reply: { messages: Array<{ channel: string; messageId: string; body: string }> } };
  expect(moved.reply.messages[0]?.channel).toBe("archive");
  expect(moved.reply.messages[0]?.messageId).toBe(posted.reply.messageId);
  expect(moved.reply.messages[0]?.body).toBe("keep this id");

  const empty = JSON.parse(
    await command(base, human.token, "ReadChannel", board.boardId, { channel: "notes" }),
  ) as { reply: { messages: unknown[] } };
  expect(empty.reply.messages).toEqual([]);

  const again = JSON.parse(
    await command(base, human.token, "PostMessage", board.boardId, {
      channel: "notes",
      body: "a new channel",
    }),
  ) as { reply: { messageId: string } };
  expect(again.reply.messageId).not.toBe(posted.reply.messageId);

  const missing = await fetch(`${base}/channels/rename?board=${board.boardId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${human.token}`,
    },
    body: JSON.stringify({ from: "gone", to: "elsewhere" }),
  });
  expect(missing.status).toBe(404);

  const taken = await fetch(`${base}/channels/rename?board=${board.boardId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${human.token}`,
    },
    body: JSON.stringify({ from: "archive", to: "notes" }),
  });
  expect(taken.status).toBe(409);
});

test("an author label is refused for anyone who cannot edit the message", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const ada = await account(base, "Ada");
  const board = await createBoard(base, ada.token, "Author");
  const posted = JSON.parse(
    await command(base, ada.token, "PostMessage", board.boardId, {
      channel: "dev",
      body: "ship it",
      labels: { "board.author.wake": "none", status: "open" },
    }),
  ) as { reply: { messageId: string } };

  const reserved = await fetch(`${base}/api/PostMessage`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${ada.token}`,
    },
    body: JSON.stringify({
      target: board.boardId,
      input: { channel: "dev", body: "nope", labels: { "board.task": "ready" } },
    }),
  });
  expect(reserved.ok).toBe(false);

  await command(base, ada.token, "SetLabels", board.boardId, {
    messageId: posted.reply.messageId,
    set: { "board.author.wake": "ada" },
  });
  const read = JSON.parse(
    await command(base, ada.token, "ReadThread", board.boardId, {
      messageId: posted.reply.messageId,
    }),
  ) as { reply: { messages: Array<{ labels: Record<string, string> }> } };
  expect(read.reply.messages[0]?.labels["board.author.wake"]).toBe("ada");
});

test("a thread key reads and replies in the thread", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const board = await createBoard(base, human.token, "Keys");
  const posted = JSON.parse(
    await command(base, human.token, "PostMessage", board.boardId, {
      channel: "dev",
      body: "root",
    }),
  ) as { reply: { messageId: string } };
  const thread = JSON.parse(
    await command(base, human.token, "ReadThread", board.boardId, {
      messageId: posted.reply.messageId,
    }),
  ) as { reply: { messages: Array<{ threadKey?: string; authorId: string }> } };
  const key =
    thread.reply.messages[0]?.threadKey ??
    `key:${thread.reply.messages[0]?.authorId}:${posted.reply.messageId}`;

  await command(base, human.token, "ReplyMessage", board.boardId, {
    messageId: key,
    body: "from the key",
  });
  const read = JSON.parse(
    await command(base, human.token, "ReadThread", board.boardId, { messageId: key }),
  ) as { reply: { messages: Array<{ body: string }> } };
  expect(read.reply.messages.map((message) => message.body)).toEqual(["root", "from the key"]);
});

test("actors bare lookup finds a profile after its owner", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const board = await createBoard(base, human.token, "Actors");
  await command(base, human.token, "PostMessage", board.boardId, {
    channel: "dev",
    body: "hello",
  });
  const page = await fetch(`${base}/actors?board=${board.boardId}&bare=Ada`, {
    headers: { authorization: `Bearer ${human.token}` },
  });
  expect(page.ok).toBe(true);
  const body = (await page.json()) as { actors: Array<{ handle: string }> };
  expect(body.actors.some((actor) => actor.handle.toLowerCase().includes("ada"))).toBe(true);
});

test("a task created for anyone records who made it so", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const board = await createBoard(base, human.token, "Pool");
  const created = JSON.parse(
    await command(base, human.token, "CreateTask", board.boardId, {
      channel: "work",
      text: "open to anyone",
    }),
  ) as { reply: { taskId: string } };
  const read = JSON.parse(
    await command(base, human.token, "ReadThread", board.boardId, {
      messageId: created.reply.taskId,
    }),
  ) as { reply: { task: { assignedById: string | null; assignee?: string } | null } };
  expect(read.reply.task?.assignedById).toBe(human.accountId);

  await command(base, human.token, "AssignTask", board.boardId, {
    taskId: created.reply.taskId,
    pool: true,
  });
  const pooled = JSON.parse(
    await command(base, human.token, "ReadThread", board.boardId, {
      messageId: created.reply.taskId,
    }),
  ) as { reply: { task: { assignedById: string | null } | null } };
  expect(pooled.reply.task?.assignedById).toBe(human.accountId);
});

test("tasks reply prints the thread command", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const board = await createBoard(base, human.token, "Cli");
  const result = await run(["tasks", "reply", "m0000000001", "hello"], {
    AGENT_BOARD_URL: base,
    AGENT_BOARD_TOKEN: human.token,
    AGENT_BOARD_ID: board.boardId,
  });
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("reply m0000000001");
});

test("the inspector shows a structured JSON block", async ({ app, screen }) => {
  const base = baseOf(app.baseUrl);
  const email = `${crypto.randomUUID()}@example.test`;
  const human = await signup(base, { name: "Ada", email, password: "board-pass-1" });
  const board = await createBoard(base, human.token, "Blocks");

  await command(base, human.token, "RegisterSchema", board.boardId, {
    schemaId: "note@1",
    description: "a note",
    document: JSON.stringify({
      type: "object",
      properties: { title: { type: "string" }, body: { type: "string" } },
    }),
  });
  await command(base, human.token, "PostMessage", board.boardId, {
    channel: "dev",
    body: 'see this\n```note@1\n{"title":"Ship","body":"**now**"}\n```',
    schemaId: "note@1",
    dataJson: JSON.stringify({ title: "Ship", body: "**now**" }),
  });
  await app.open("/");
  await screen.getByLabel("Email").fill(email);
  await screen.getByLabel("Password").fill("board-pass-1");
  await screen.getByRole("button", { name: "Sign in" }).click();
  await screen.getByRole("link", { name: "#dev" }).click();
  await expect(screen.getByRole("button", { name: /note@1/ })).toBeVisible();
});
