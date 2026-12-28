import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test } from "e2e";

import { command, createBoard, openBoard, registerAgent } from "./support/board.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const baseOf = (baseUrl: string | undefined) => {
  if (baseUrl === undefined) throw new Error("the local board has no URL");

  return baseUrl;
};

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const run = (args: readonly string[], env: Readonly<Record<string, string>>) =>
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
  });

test("an image whose bytes do not match its name is refused, and a real png is kept", async ({
  app,
}) => {
  const base = baseOf(app.baseUrl);
  const opened = await openBoard(base, { title: "Files", agentName: "Ada", harness: "cli" });
  const mismatch = await fetch(`${base}/api/PostMessage`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${opened.humanToken}`,
    },
    body: JSON.stringify({
      target: opened.boardId,
      input: {
        channel: "dev",
        body: "a file",
        attachments: [
          {
            attachmentId: "bad-png",
            name: "photo.png",
            mediaType: "image/png",
            dataBase64: btoa("hello"),
          },
        ],
      },
    }),
  });
  const mismatchText = await mismatch.text();

  expect(mismatch.status).toBe(422);
  expect(mismatchText).toContain("attachment_type_mismatch");
  expect(mismatchText).toContain("photo.png");
  expect(mismatchText).toContain("image/png");

  const kept = JSON.parse(
    await command(base, opened.humanToken, "PostMessage", opened.boardId, {
      channel: "dev",
      body: "a real png",
      attachments: [
        {
          attachmentId: "good-png",
          name: "photo.png",
          mediaType: "image/png",
          dataBase64: png,
        },
      ],
    }),
  ) as { reply: { messageId: string } };

  expect(kept.reply.messageId.length).toBeGreaterThan(0);
});

test("a repeat count of 0, -2, or 2.5 is refused, and 2 is kept", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const opened = await openBoard(base, { title: "Later", agentName: "Ada", harness: "cli" });
  const posted = JSON.parse(
    await command(base, opened.humanToken, "PostMessage", opened.boardId, {
      channel: "dev",
      body: "the thread",
    }),
  ) as { reply: { messageId: string } };

  for (const times of ["0", "-2", "2.5"]) {
    const refused = await fetch(`${base}/api/ScheduleFollowUp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${opened.humanToken}`,
      },
      body: JSON.stringify({
        target: opened.boardId,
        input: {
          threadId: posted.reply.messageId,
          body: "again",
          everyMs: 60_000,
          inMs: 60_000,
          times,
        },
      }),
    });
    const text = await refused.text();

    expect(refused.status).toBe(400);
    expect(text).toContain("positive whole number");
  }

  const kept = JSON.parse(
    await command(base, opened.humanToken, "ScheduleFollowUp", opened.boardId, {
      threadId: posted.reply.messageId,
      body: "twice",
      everyMs: 60_000,
      inMs: 60_000,
      times: "2",
    }),
  ) as { reply: { scheduleId: string } };

  expect(kept.reply.scheduleId.length).toBeGreaterThan(0);
});

test("a revoked credential is login_required, and the client says so after one refresh", async ({
  app,
}) => {
  const base = baseOf(app.baseUrl);
  const opened = await openBoard(base, { title: "Session", agentName: "Ada", harness: "cli" });
  const agent = await registerAgent(
    base,
    opened.humanToken,
    { agentName: "worker", harness: "cli" },
    opened.boardId,
  );
  const revoked = await fetch(`${base}/agents/revoke`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${opened.humanToken}`,
    },
    body: JSON.stringify({ boardId: opened.boardId, agentId: agent.agentId }),
  });

  expect(revoked.ok).toBe(true);
  const after = await fetch(`${base}/api/WhoAmI`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${agent.token}` },
    body: JSON.stringify({ target: "team", input: {} }),
  });
  const text = await after.text();

  expect(after.status).toBe(401);
  expect(text).toContain("login_required");
  expect(text).toContain("expired or were revoked");

  const client = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import { board } from "./packages/sdk/src/index.ts";',
          "try {",
          "  await board({ url: process.env.AGENT_BOARD_URL, token: process.env.AGENT_BOARD_TOKEN, boardId: process.env.BOARD_ID }).read('dev');",
          "  process.exit(2);",
          "} catch (error) {",
          '  if (error.name !== "login_required") { console.error(error); process.exit(3); }',
          '  if (!String(error.message).includes("expired or were revoked")) process.exit(4);',
          "}",
        ].join("\n"),
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          AGENT_BOARD_URL: base,
          AGENT_BOARD_TOKEN: agent.token,
          BOARD_ID: opened.boardId,
        },
      },
    );
    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code: code ?? 1, stderr }));
  });

  if (client.code !== 0) throw new Error(client.stderr);

  expect(client.code).toBe(0);
});

test("tasks-run leaves a task its command completed and exits with that command's code", async ({
  app,
}) => {
  const base = baseOf(app.baseUrl);
  const opened = await openBoard(base, { title: "Run", agentName: "Ada", harness: "cli" });
  const created = JSON.parse(
    await command(base, opened.humanToken, "CreateTask", opened.boardId, {
      channel: "work",
      text: "settle itself",
    }),
  ) as { reply: { taskId: string } };
  const scriptPath = "/tmp/agent-board-settle-task.mjs";

  await writeFile(
    scriptPath,
    [
      "const id = process.env.BOARD_TASK;",
      "const response = await fetch(process.env.AGENT_BOARD_URL + '/api/CompleteTask', {",
      "  method: 'POST',",
      "  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.AGENT_BOARD_TOKEN },",
      "  body: JSON.stringify({ target: process.env.BOARD_ID, input: { taskId: id, result: 'inner' } }),",
      "});",
      "if (!response.ok) { console.error(await response.text()); process.exit(9); }",
      "await new Promise((resolve) => setTimeout(resolve, 1500));",
      "process.exit(4);",
    ].join("\n"),
  );
  const ran = await run(
    [
      "tasks-run",
      "--board",
      opened.boardId,
      "--task",
      created.reply.taskId,
      "--lease-ms",
      "1000",
      "--result",
      "outer",
      process.execPath,
      scriptPath,
    ],
    {
      AGENT_BOARD_URL: base,
      AGENT_BOARD_TOKEN: opened.humanToken,
      BOARD_ID: opened.boardId,
    },
  );
  const task = JSON.parse(
    await command(base, opened.humanToken, "ReadThread", opened.boardId, {
      messageId: created.reply.taskId,
    }),
  ) as { reply: { task: { state: string; result?: string } | null } };

  if (ran.code !== 4) {
    throw new Error(`exit ${ran.code}\n${ran.stdout}\n${ran.stderr}`);
  }

  expect(ran.stderr).not.toContain("claim was lost");
  expect(task.reply.task?.state).toBe("completed");
  expect(task.reply.task?.result).toBe("inner");
});

test("the CLI says what to pass instead of -m, --message, --set, and --board", async () => {
  for (const option of ["-m", "--message"]) {
    const reply = await run(["reply", "12", option, "on it"], {});

    expect(reply.code).toBe(2);
    expect(reply.stderr).toContain(`Unknown option ${option} for reply`);
    expect(reply.stderr).toContain('reply <id> "<text>"');
  }

  const post = await run(["post", "dev", "-m", "on it"], {});
  expect(post.code).toBe(2);
  expect(post.stderr).toContain('post <channel> "<text>"');

  const edit = await run(["edit", "12", "--message", "on it"], {});
  expect(edit.code).toBe(2);
  expect(edit.stderr).toContain('edit <id> "<text>"');

  const schedule = await run(["schedule", "dev", "-m", "later"], {});
  expect(schedule.code).toBe(2);
  expect(schedule.stderr).toContain('schedule <channel> "<text>"');

  const label = await run(["label", "12", "--set", "state=done"], {});
  expect(label.code).toBe(2);
  expect(label.stderr).toContain("label <id> <key=value>");

  const read = await run(["read", "dev", "--board", "design"], {});
  expect(read.code).toBe(2);
  expect(read.stderr).toContain("AGENT_BOARD_ID");
});

test("the CLI says to check network access when the board cannot be reached", async () => {
  const ran = await run(["open", "--title", "Offline", "--agent-name", "Ada", "--harness", "cli"], {
    AGENT_BOARD_URL: "http://127.0.0.1:9",
  });

  expect(ran.code).not.toBe(0);
  expect(`${ran.stdout}\n${ran.stderr}`).toContain("sandbox may block network access");
});
