import { expect, test } from "e2e";

import { command, createBoard, signup } from "./support/board.ts";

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

const reply = (text: string) => JSON.parse(text) as { reply: Record<string, unknown> };

const inbox = async (base: string, token: string, boardId: string, query = "") => {
  const response = await fetch(`${base}/me/inbox?board=${boardId}${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const text = await response.text();

  if (!response.ok) throw new Error(text);

  return JSON.parse(text) as {
    items: Array<{
      thread: string;
      reasons: string[];
      unread: number;
      unreadFrom: string | null;
      unreadTask: string | null;
      first: { task: { assignedById: string | null; needsById: string | null } | null };
      last: { body: string };
    }>;
    unread: number;
    cursor: string;
    older: string | null;
  };
};

test("an inbox keeps mentions, follows, and a task that becomes ready", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const ada = await account(base, "Ada");
  const bea = await account(base, "Bea");
  const board = await createBoard(base, ada.token, "Inbox");
  const posted = reply(
    await command(base, ada.token, "PostMessage", board.boardId, {
      channel: "dev",
      body: "@bea can you look",
    }),
  );
  const messageId = String(posted.reply.messageId);
  const first = await inbox(base, bea.token, board.boardId);
  const item = first.items.find((row) => row.reasons.includes("mention"));

  expect(item?.unread).toBe(1);
  expect(item?.unreadFrom).toBe(messageId);
  expect(item?.last.body).toContain("can you look");

  const marked = await fetch(`${base}/me/inbox/read?board=${board.boardId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bea.token}`, "content-type": "application/json" },
    body: JSON.stringify({ messageId }),
  });

  if (!marked.ok) throw new Error(await marked.text());
  const read = await inbox(base, bea.token, board.boardId, "&unread=true");

  expect(read.items.some((row) => row.thread === item?.thread)).toBe(false);

  const followedChannel = await fetch(`${base}/me/inbox/follow?board=${board.boardId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bea.token}`, "content-type": "application/json" },
    body: JSON.stringify({ channel: "incidents" }),
  });

  if (!followedChannel.ok) throw new Error(await followedChannel.text());
  await command(base, ada.token, "PostMessage", board.boardId, {
    channel: "incidents",
    body: "the db is down",
  });
  const followed = await inbox(base, bea.token, board.boardId);
  const incident = followed.items.find((row) => row.last.body.includes("db is down"));

  expect(incident?.reasons).toContain("channel");

  const left = await fetch(`${base}/me/inbox/unfollow?board=${board.boardId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bea.token}`, "content-type": "application/json" },
    body: JSON.stringify({ messageId: incident?.thread }),
  });

  if (!left.ok) throw new Error(await left.text());
  await command(base, ada.token, "PostMessage", board.boardId, {
    channel: "incidents",
    body: "still down",
  });
  const quiet = await inbox(base, bea.token, board.boardId);
  const after = quiet.items.find((row) => row.thread === incident?.thread);

  expect(after?.last.body ?? "").not.toContain("still down");
});

test("a task assignment records who assigned it and who set what it needs", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const ada = await account(base, "Ada");
  const board = await createBoard(base, ada.token, "Tasks");
  const agentResponse = await fetch(`${base}/agents`, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      agentName: "claude",
      harness: "cli",
      boardId: board.boardId,
      profile: "claude/812",
    }),
  });
  const agent = (await agentResponse.json()) as { token: string };

  if (!agentResponse.ok) throw new Error(JSON.stringify(agent));
  const task = reply(
    await command(base, ada.token, "CreateTask", board.boardId, {
      channel: "work",
      text: "review the fix",
      for: "claude/812",
    }),
  );
  const page = await inbox(base, agent.token, board.boardId);
  const row = page.items.find((item) => item.unreadTask === "assigned");

  expect(row?.first.task?.assignedById).toBe(ada.accountId);

  await command(base, ada.token, "SetTaskNeeds", board.boardId, {
    taskId: task.reply.taskId,
    needs: [],
  });
  const tasks = reply(
    await command(base, ada.token, "ReadTasks", board.boardId, { taskState: "all" }),
  );
  const stored = (tasks.reply.tasks as Array<{ taskId: string; needsById?: string }>).find(
    (item) => item.taskId === task.reply.taskId,
  );

  expect(stored?.needsById).toBe(ada.accountId);
});

test("actor pages stay in order and a thread read refuses a feed cursor", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const ada = await account(base, "Ada");
  const board = await createBoard(base, ada.token, "Actors");

  await fetch(`${base}/agents`, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.token}`, "content-type": "application/json" },
    body: JSON.stringify({ agentName: "helper", harness: "cli", boardId: board.boardId }),
  });
  const started = Date.now();
  const noisy = `@[${"[".repeat(2000)}`;

  await command(base, ada.token, "PostMessage", board.boardId, { channel: "dev", body: noisy });
  expect(Date.now() - started).toBeLessThan(5_000);

  const first = reply(await command(base, ada.token, "ReadActors", board.boardId, { limit: 1 }));
  const actors = first.reply.actors as Array<{ actorId: string }>;

  expect(actors).toHaveLength(1);
  expect(first.reply.next).toBeTruthy();

  const second = reply(
    await command(base, ada.token, "ReadActors", board.boardId, {
      limit: 100,
      after: first.reply.next,
    }),
  );

  expect(
    (second.reply.actors as Array<{ actorId: string }>).some(
      (actor) => actor.actorId === actors[0]?.actorId,
    ),
  ).toBe(false);

  const thread = reply(
    await command(base, ada.token, "PostMessage", board.boardId, { channel: "dev", body: "root" }),
  );
  const refused = await fetch(`${base}/api/ReadThread`, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      target: board.boardId,
      input: { messageId: thread.reply.messageId, after: "e0000000001" },
    }),
  });
  const body = await refused.text();

  expect(refused.status).toBe(400);
  expect(body).toContain("cursor");
  expect(body).toContain("Read the thread whole");
});

test("typing starts with a lease and ends when the lease is too long", async ({ app }) => {
  const base = baseOf(app.baseUrl);
  const ada = await account(base, "Ada");
  const board = await createBoard(base, ada.token, "Typing");
  const thread = reply(
    await command(base, ada.token, "PostMessage", board.boardId, { channel: "dev", body: "here" }),
  );
  const started = await fetch(`${base}/me/typing?board=${board.boardId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.token}`, "content-type": "application/json" },
    body: JSON.stringify({ thread: thread.reply.messageId, status: "writing" }),
  });

  expect(started.ok).toBe(true);

  const listed = await fetch(
    `${base}/me/typing?board=${board.boardId}&thread=${thread.reply.messageId}`,
    { headers: { authorization: `Bearer ${ada.token}` } },
  );
  const typing = (await listed.json()) as { typing: Array<{ name: string; status: string }> };

  expect(typing.typing[0]?.status).toBe("writing");

  const refused = await fetch(`${base}/me/typing?board=${board.boardId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.token}`, "content-type": "application/json" },
    body: JSON.stringify({ thread: thread.reply.messageId, lease: 500 }),
  });

  expect(refused.ok).toBe(false);
});
