export interface ListedActor {
  readonly actorId: string;
  readonly name: string;
  readonly handle: string;
  readonly kind: "human" | "agent";
  readonly email?: string;
  readonly profile?: string;
}

const cursorOf = (actorId: string) => encodeURIComponent(actorId);

const encoded = /^(?:%[0-9A-Fa-f]{2}|[^%])*$/;

export const actorIdFromCursor = (cursor: string) =>
  encoded.test(cursor) ? decodeURIComponent(cursor) : undefined;

const byHandle = (left: ListedActor, right: ListedActor) => {
  const handle = left.handle.toLowerCase().localeCompare(right.handle.toLowerCase());

  if (handle !== 0) return handle;

  return left.actorId < right.actorId ? -1 : left.actorId > right.actorId ? 1 : 0;
};

/**
 * One page of actors. With no prefix, only the actors themselves are listed:
 * a profile under one of them waits for a prefix that reaches it (`ada/` lists
 * `ada/claude`, not `ada/claude/812`). `next` is null on the last page.
 */
export const actorsPage = (
  actors: ReadonlyArray<ListedActor>,
  query: {
    readonly prefix?: string;
    readonly bare?: ReadonlyArray<string>;
    readonly after?: string;
    readonly limit?: number;
  },
) => {
  const bare = query.bare?.map((name) => name.toLowerCase()).filter((name) => name.length > 0);
  const matched =
    bare === undefined || bare.length === 0
      ? actors
      : actors.filter((actor) => {
          const handle = actor.handle.toLowerCase();
          const slash = handle.lastIndexOf("/");
          const name = slash === -1 ? handle : handle.slice(slash + 1);

          return bare.includes(name);
        });
  const sorted = [...matched].sort(byHandle);
  const prefix = query.prefix?.toLowerCase();
  const limit = Math.min(500, Math.max(1, query.limit ?? 100));
  let from = 0;

  if (prefix !== undefined) {
    from = sorted.findIndex((actor) => actor.handle.toLowerCase() >= prefix);

    if (from === -1) from = sorted.length;
  }

  if (query.after !== undefined) {
    const id = actorIdFromCursor(query.after);
    const last = id === undefined ? -1 : sorted.findIndex((actor) => actor.actorId === id);

    if (last === -1) return undefined;

    from = Math.max(from, last + 1);
  }

  const page: ListedActor[] = [];

  for (let index = from; index < sorted.length; index += 1) {
    const actor = sorted[index];

    if (actor === undefined) break;

    const handle = actor.handle.toLowerCase();

    if (prefix !== undefined && !handle.startsWith(prefix)) break;

    const slash = actor.actorId.lastIndexOf("+");
    const nested = slash !== -1;

    if (nested && !(prefix !== undefined && prefix.length > handle.lastIndexOf("/"))) continue;

    if (page.length === limit) {
      const last = page.at(-1);

      return {
        actors: page,
        cursor: last === undefined ? "" : cursorOf(last.actorId),
        next: last === undefined ? null : cursorOf(last.actorId),
      };
    }

    page.push(actor);
  }

  const last = page.at(-1);

  return {
    actors: page,
    cursor: last === undefined ? "" : cursorOf(last.actorId),
    next: null,
  };
};
