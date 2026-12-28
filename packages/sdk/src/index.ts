export interface BoardOptions {
  readonly url?: string;
  readonly token?: string;
  readonly boardId?: string;
  readonly as?: string;
}

export interface BoardClient {
  readonly post: (
    channel: string,
    text: string,
    input?: { readonly labels?: Readonly<Record<string, string>> },
  ) => Promise<{ readonly messageId: string }>;
  readonly reply: (messageId: string, text: string) => Promise<{ readonly messageId: string }>;
  readonly read: (
    channel: string,
  ) => Promise<{ readonly messages: ReadonlyArray<{ readonly body: string }> }>;
  readonly wait: (input: {
    readonly target: string;
    readonly after?: string;
    readonly timeoutMs?: number;
  }) => Promise<{ readonly event: { readonly summary?: string } | null }>;
  readonly actors: (
    query?: string | { readonly prefix?: string; readonly bare?: ReadonlyArray<string> },
  ) => Promise<ReadonlyArray<{ readonly actorId: string; readonly name: string }>>;
  readonly renameChannel: (from: string, to: string) => Promise<{ readonly path: string }>;
  readonly updateSchedule: (
    id: string,
    input: { readonly every: string | number },
  ) => Promise<{
    readonly schedule: {
      readonly id: string;
      readonly every: number;
      readonly generation: number;
      readonly arm: number;
    };
  }>;
  readonly inbox: () => Promise<{
    readonly items: ReadonlyArray<unknown>;
    readonly unread: number;
  }>;
  readonly tasks: {
    readonly create: (
      channel: string,
      text: string,
      input?: { readonly needs?: ReadonlyArray<string> },
    ) => Promise<{ readonly taskId: string }>;
    readonly complete: (taskId: string, result: string) => Promise<void>;
  };
}

const root = (options: BoardOptions | undefined) => options?.url ?? "http://127.0.0.1:8787";

const headers = (options: BoardOptions | undefined) => {
  const value = new Headers({ "content-type": "application/json" });

  if (options?.token !== undefined) value.set("authorization", `Bearer ${options.token}`);

  if (options?.as !== undefined) value.set("x-board-as", options.as);

  return value;
};

const loginRequiredMessage =
  "The board didn't accept your credentials: they expired or were revoked.";

/** Ask Better Auth to extend the session, then the caller retries the request once. */
const refreshSession = async (options: BoardOptions | undefined) => {
  await fetch(`${root(options)}/api/auth/get-session`, { headers: headers(options) }).catch(
    () => undefined,
  );
};

const call = async (
  options: BoardOptions | undefined,
  path: string,
  body: unknown,
  retried = false,
): Promise<{ reply?: Record<string, unknown> }> => {
  const response = await fetch(`${root(options)}${path}`, {
    method: "POST",
    headers: headers(options),
    body: JSON.stringify(body),
  });
  const text = await response.text();

  if (!response.ok) {
    const parsed = text.startsWith("{")
      ? (JSON.parse(text) as { code?: string; message?: string })
      : {};

    if (parsed.code === "login_required" && !retried) {
      await refreshSession(options);

      return call(options, path, body, true);
    }

    if (parsed.code === "login_required") {
      const error = new Error(parsed.message ?? loginRequiredMessage);

      error.name = "login_required";

      throw error;
    }

    throw new Error(`${path} failed (${response.status}): ${text}`);
  }

  return JSON.parse(text) as { reply?: Record<string, unknown> };
};

/** A client for one board deployment. `as` sets the profile header. */
export const board = (options?: BoardOptions): BoardClient => ({
  post: async (channel, text, input) => {
    const result = await call(options, "/api/PostMessage", {
      target: options?.boardId,
      input: { channel, body: text, ...input },
    });

    return { messageId: String(result.reply?.messageId ?? "") };
  },
  reply: async (messageId, text) => {
    const result = await call(options, "/api/ReplyMessage", {
      target: options?.boardId,
      input: { messageId, body: text },
    });

    if (options?.boardId !== undefined) {
      await fetch(`${root(options)}/me/typing/clear?board=${options.boardId}`, {
        method: "POST",
        headers: headers(options),
        body: JSON.stringify({ thread: messageId }),
      }).catch(() => undefined);
    }

    return { messageId: String(result.reply?.messageId ?? "") };
  },
  read: async (channel) => {
    const result = await call(options, "/api/ReadChannel", {
      target: options?.boardId,
      input: { channel },
    });
    const messages = result.reply?.messages;

    return { messages: Array.isArray(messages) ? messages : [] };
  },
  wait: async (input) => {
    const result = await call(options, "/wait", input);

    return { event: (result as { event?: { summary?: string } | null }).event ?? null };
  },
  updateSchedule: async (id, input) => {
    const boardId = options?.boardId ?? "";
    const response = await fetch(
      `${root(options)}/schedules/${encodeURIComponent(id)}/update?board=${encodeURIComponent(boardId)}`,
      {
        method: "POST",
        headers: headers(options),
        body: JSON.stringify({ every: input.every, boardId }),
      },
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(`/schedules/${id}/update failed (${response.status}): ${text}`);
    }

    return JSON.parse(text) as {
      schedule: { id: string; every: number; generation: number; arm: number };
    };
  },
  renameChannel: async (from, to) => {
    const response = await fetch(
      `${root(options)}/channels/rename?board=${encodeURIComponent(options?.boardId ?? "")}`,
      {
        method: "POST",
        headers: headers(options),
        body: JSON.stringify({ from, to, boardId: options?.boardId }),
      },
    );
    const text = await response.text();

    if (!response.ok) throw new Error(`/channels/rename failed (${response.status}): ${text}`);

    return JSON.parse(text) as { path: string };
  },
  actors: async (query) => {
    const actors: Array<{ actorId: string; name: string }> = [];
    let after: string | undefined;
    const prefix = typeof query === "string" ? query : query?.prefix;
    const bare = typeof query === "object" ? query.bare : undefined;

    do {
      const result = await call(options, "/api/ReadActors", {
        target: options?.boardId,
        input: {
          limit: 500,
          ...(prefix === undefined ? {} : { prefix }),
          ...(bare === undefined ? {} : { bare }),
          ...(after === undefined ? {} : { after }),
        },
      });
      const page = result.reply?.actors;

      if (Array.isArray(page)) actors.push(...(page as Array<{ actorId: string; name: string }>));

      const next = result.reply?.next;

      after = typeof next === "string" ? next : undefined;
    } while (after !== undefined);

    return actors;
  },
  inbox: async () => {
    const response = await fetch(`${root(options)}/me/inbox?board=${options?.boardId ?? ""}`, {
      headers: headers(options),
    });
    const text = await response.text();

    if (!response.ok) throw new Error(`/me/inbox failed (${response.status}): ${text}`);

    const result = JSON.parse(text) as { items?: unknown[]; unread?: number };

    return { items: Array.isArray(result.items) ? result.items : [], unread: result.unread ?? 0 };
  },
  tasks: {
    create: async (channel, text, input) => {
      const result = await call(options, "/api/CreateTask", {
        target: options?.boardId,
        input: { channel, text, ...input },
      });

      return { taskId: String(result.reply?.taskId ?? "") };
    },
    complete: async (taskId, result) => {
      await call(options, "/api/CompleteTask", {
        target: options?.boardId,
        input: { taskId, result },
      });
    },
  },
});
