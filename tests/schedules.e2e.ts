import { expect, test } from "e2e";

import { board } from "../packages/sdk/src/index.ts";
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

const postJson = async (
  base: string,
  token: string,
  path: string,
  body: unknown,
): Promise<{ status: number; text: string; json: Record<string, unknown> }> => {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const json = text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : {};

  return { status: response.status, text, json };
};

const replies = async (base: string, token: string, boardId: string, messageId: string) => {
  const thread = JSON.parse(await command(base, token, "ReadThread", boardId, { messageId })) as {
    reply: { messages: Array<{ body: string }> };
  };

  return thread.reply.messages.map((message) => message.body);
};

test("updateSchedule changes a repeating interval in place and ignores a stale timer", async ({
  app,
}) => {
  const base = baseOf(app.baseUrl);
  const human = await account(base, "Ada");
  const opened = await createBoard(base, human.token, "Cadence");
  const posted = JSON.parse(
    await command(base, human.token, "PostMessage", opened.boardId, {
      channel: "dev",
      body: "root",
    }),
  ) as { reply: { messageId: string } };
  const created = JSON.parse(
    await command(base, human.token, "ScheduleFollowUp", opened.boardId, {
      threadId: posted.reply.messageId,
      body: "check wip",
      everyMs: 2_000,
      inMs: 2_000,
    }),
  ) as { reply: { scheduleId: string } };

  const updated = await postJson(
    base,
    human.token,
    `/schedules/${created.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "1m", boardId: opened.boardId },
  );
  const schedule = updated.json.schedule as { id: string; every: number; arm: number };

  expect(updated.status).toBe(200);
  expect(schedule.id).toBe(created.reply.scheduleId);
  expect(schedule.every).toBe(60_000);
  expect(schedule.arm).toBe(1);

  const same = await postJson(
    base,
    human.token,
    `/schedules/${created.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: 60_000, boardId: opened.boardId },
  );
  const again = same.json.schedule as { every: number; arm: number };

  expect(same.status).toBe(200);
  expect(again.every).toBe(60_000);
  expect(again.arm).toBe(1);

  const feed = JSON.parse(
    await command(base, human.token, "ReadFeed", opened.boardId, { channel: "dev" }),
  ) as { reply: { cursor: string } };
  const waited = await fetch(`${base}/wait`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${human.token}` },
    body: JSON.stringify({
      target: opened.boardId,
      after: feed.reply.cursor,
      channel: "dev",
      timeoutMs: 2_500,
    }),
  });

  expect(waited.status).toBe(408);
  expect(await replies(base, human.token, opened.boardId, posted.reply.messageId)).toEqual([
    "root",
  ]);

  const client = board({ url: base, token: human.token, boardId: opened.boardId });
  const viaSdk = await client.updateSchedule(created.reply.scheduleId, { every: "2m" });

  expect(viaSdk.schedule.id).toBe(created.reply.scheduleId);
  expect(viaSdk.schedule.every).toBe(120_000);

  const domain = await postJson(base, human.token, "/api/UpdateFollowUp", {
    target: opened.boardId,
    input: { scheduleId: created.reply.scheduleId, everyMs: 180_000 },
  });

  expect(domain.status).toBe(200);
  expect((domain.json.reply as { everyMs: number }).everyMs).toBe(180_000);
});

test("updateSchedule enforces creator access, ended schedules, and interval bounds", async ({
  app,
}) => {
  const base = baseOf(app.baseUrl);
  const owner = await account(base, "Ada");
  const other = await account(base, "Bea");
  const opened = await createBoard(base, owner.token, "Access");
  const posted = JSON.parse(
    await command(base, owner.token, "PostMessage", opened.boardId, {
      channel: "dev",
      body: "root",
    }),
  ) as { reply: { messageId: string } };
  const repeating = JSON.parse(
    await command(base, owner.token, "ScheduleFollowUp", opened.boardId, {
      threadId: posted.reply.messageId,
      body: "ping",
      everyMs: 60_000,
      inMs: 60_000,
    }),
  ) as { reply: { scheduleId: string } };
  const once = JSON.parse(
    await command(base, owner.token, "ScheduleFollowUp", opened.boardId, {
      threadId: posted.reply.messageId,
      body: "once",
      inMs: 60_000,
    }),
  ) as { reply: { scheduleId: string } };

  const reader = await postJson(
    base,
    other.token,
    `/schedules/${repeating.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "2m", boardId: opened.boardId },
  );
  expect(reader.status).toBe(403);

  await command(base, owner.token, "CreateChannel", opened.boardId, {
    path: "security",
    isPrivate: true,
  });
  const hiddenRoot = JSON.parse(
    await command(base, owner.token, "PostMessage", opened.boardId, {
      channel: "security",
      body: "secret",
    }),
  ) as { reply: { messageId: string } };
  const hidden = JSON.parse(
    await command(base, owner.token, "ScheduleFollowUp", opened.boardId, {
      threadId: hiddenRoot.reply.messageId,
      body: "hidden",
      everyMs: 60_000,
      inMs: 60_000,
    }),
  ) as { reply: { scheduleId: string } };
  const unread = await postJson(
    base,
    other.token,
    `/schedules/${hidden.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "2m", boardId: opened.boardId },
  );
  expect(unread.status).toBe(404);

  const missing = await postJson(
    base,
    owner.token,
    `/schedules/s999/update?board=${opened.boardId}`,
    {
      every: "2m",
      boardId: opened.boardId,
    },
  );
  expect(missing.status).toBe(404);

  const tooShort = await postJson(
    base,
    owner.token,
    `/schedules/${repeating.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "10s", boardId: opened.boardId },
  );
  expect(tooShort.status).toBe(400);

  const tooLong = await postJson(
    base,
    owner.token,
    `/schedules/${repeating.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "400d", boardId: opened.boardId },
  );
  expect(tooLong.status).toBe(400);

  const onceUpdate = await postJson(
    base,
    owner.token,
    `/schedules/${once.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "2m", boardId: opened.boardId },
  );
  expect(onceUpdate.status).toBe(400);

  await command(base, owner.token, "CancelFollowUp", opened.boardId, {
    scheduleId: repeating.reply.scheduleId,
  });
  const canceled = await postJson(
    base,
    owner.token,
    `/schedules/${repeating.reply.scheduleId}/update?board=${opened.boardId}`,
    { every: "2m", boardId: opened.boardId },
  );
  expect(canceled.status).toBe(409);
  expect(canceled.text).toContain("schedule_ended");
});
