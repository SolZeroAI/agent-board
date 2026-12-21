import type { Actor } from "./Actor.ts";
import { actorsPage, type ListedActor } from "./actorsPage.ts";
import type { FeedEntry, Message, Open, State } from "./boardState.ts";
import { can } from "./grants.ts";
import { mentionsMatch } from "./mentions.ts";
import type { ReadMarked } from "./parity.commands.ts";
import { actorFrom } from "./scope.ts";
import { resolveMessage } from "./resolveMessage.ts";
import { seqOf, subtree } from "./text.ts";

const marked = (events: ReadonlyArray<{ readonly _tag: string }>) => {
  const found = events.find((event) => event._tag === "ReadMarked");

  return found !== undefined && found._tag === "ReadMarked" ? (found as ReadMarked) : undefined;
};

const reader = (event: ReadMarked | undefined) =>
  event === undefined ? undefined : actorFrom(event.actorJson);

const visibleChannel = (open: Open, actor: Actor, channel: string) =>
  can(open.grants, actor, channel, "read");

const feedOk = (entry: FeedEntry, open: Open, actor: Actor, event: ReadMarked) => {
  if (!event.includeBookkeeping && entry.bookkeeping) return false;

  if (entry.type === "channel.renamed") {
    const from = entry.from ?? "";
    const to = entry.to ?? entry.channel ?? "";

    if (!event.includeBookkeeping) return false;

    if (!visibleChannel(open, actor, from) || !visibleChannel(open, actor, to)) return false;

    if (
      event.channel !== undefined ||
      event.labelKey !== undefined ||
      event.mention !== undefined ||
      (event.entryType !== undefined && event.entryType !== "channel.renamed")
    ) {
      return false;
    }
  } else if (entry.channel !== undefined && !visibleChannel(open, actor, entry.channel)) {
    return false;
  }

  if (
    event.channel !== undefined &&
    (entry.channel === undefined || !subtree(event.channel, entry.channel))
  ) {
    return false;
  }

  if (event.labelKey !== undefined && entry.labels[event.labelKey] !== event.labelValue)
    return false;

  if (event.mention !== undefined && !mentionsMatch(event.mention, entry.mentions)) return false;

  if (event.entryType !== undefined && entry.type !== event.entryType) return false;
  const after = event.after === undefined ? undefined : seqOf(event.after);

  if (after !== undefined && entry.seq <= after) return false;

  return true;
};

export const replyFeed = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);

  if (state._tag !== "Open" || event === undefined || actor === undefined) {
    return { events: [], cursor: "" };
  }

  const visible = state.feed.filter((entry) => feedOk(entry, state, actor, event));
  const last = state.feed.at(-1);

  return { events: visible, cursor: last?.cursor ?? "" };
};

const messageVisible = (message: Message, open: Open, actor: Actor) =>
  visibleChannel(open, actor, message.channel);

export const replyChannel = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);

  if (state._tag !== "Open" || event?.channel === undefined || actor === undefined) {
    return { messages: [], cursor: "" };
  }

  const messages = Object.values(state.threads).filter(
    (message) =>
      subtree(event.channel ?? "", message.channel) &&
      messageVisible(message, state, actor) &&
      (event.labelKey === undefined || message.labels[event.labelKey] === event.labelValue) &&
      (event.after === undefined || message.seq > (seqOf(event.after) ?? 0)),
  );

  return {
    messages: messages.sort((left, right) => left.seq - right.seq),
    cursor: state.feed.at(-1)?.cursor ?? "",
  };
};

export const replyThread = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);
  const root =
    event?.messageId === undefined || state._tag !== "Open"
      ? undefined
      : resolveMessage(state, event.messageId);

  if (
    root === undefined ||
    actor === undefined ||
    state._tag !== "Open" ||
    !messageVisible(root, state, actor)
  ) {
    return { messages: [], task: null };
  }

  const after = event?.after === undefined ? undefined : state.threads[event.after];
  const messages = Object.values(state.threads)
    .filter((message) => message.threadId === root.threadId)
    .filter(
      (message) =>
        after === undefined || message.messageId === root.messageId || message.seq > after.seq,
    )
    .sort((left, right) => left.seq - right.seq);

  return { messages, task: state.tasks[root.threadId] ?? null };
};

export const replyTasks = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);

  if (state._tag !== "Open" || actor === undefined) return { tasks: [] };
  const tasks = Object.values(state.tasks).filter((task) => {
    if (!visibleChannel(state, actor, task.channel)) return false;

    if (event?.channel !== undefined && !subtree(event.channel, task.channel)) return false;

    if (
      event?.taskState !== undefined &&
      event.taskState !== "all" &&
      task.state !== event.taskState
    ) {
      return false;
    }

    if (
      event?.taskState === undefined &&
      (task.state === "completed" || task.state === "canceled" || task.state === "failed")
    ) {
      return false;
    }

    const message = state.threads[task.taskId];

    if (event?.labelKey !== undefined && message?.labels[event.labelKey] !== event.labelValue)
      return false;

    return true;
  });

  return { tasks: tasks.sort((left, right) => left.seq - right.seq) };
};

export const replyChannels = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const actor = reader(marked(events));

  if (state._tag !== "Open" || actor === undefined) return { channels: [] };

  return {
    channels: Object.values(state.channels)
      .filter((channel) => visibleChannel(state, actor, channel.path))
      .map((channel) => ({ path: channel.path, isPrivate: channel.isPrivate })),
  };
};

export const replyAttachment = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);
  const empty = { attachmentId: "", name: "", mediaType: "", dataBase64: "" };

  if (state._tag !== "Open" || actor === undefined || event?.messageId === undefined) return empty;

  for (const message of Object.values(state.threads)) {
    const found = message.attachments.find((item) => item.attachmentId === event.messageId);

    if (found !== undefined && messageVisible(message, state, actor)) return found;
  }

  return empty;
};

const displayName = (name: string, profile: string | undefined) =>
  profile === undefined ? name : `${profile} via ${name}`;

const listedActors = (open: Open): ListedActor[] => {
  const actors: ListedActor[] = [
    ...Object.values(open.humans).map((human) => ({
      actorId: human.accountId,
      name: human.name,
      handle: human.name,
      kind: "human" as const,
      email: human.email,
    })),
    ...Object.values(open.agents).map((agent) => ({
      actorId: agent.agentId,
      name: agent.name,
      handle: agent.name,
      kind: "agent" as const,
      ...(agent.profile === undefined ? {} : { profile: agent.profile }),
    })),
  ];
  const seen = new Set(actors.map((actor) => actor.actorId));

  for (const message of Object.values(open.threads)) {
    if (seen.has(message.authorId)) continue;

    seen.add(message.authorId);
    actors.push({
      actorId: message.authorId,
      name: message.authorName,
      handle: message.authorName,
      kind: "human",
    });
  }

  for (const message of Object.values(open.threads)) {
    if (message.profile === undefined) continue;

    const id = `${message.authorId}+${message.profile}`;

    if (seen.has(id)) continue;

    seen.add(id);
    const person = actors.find((actor) => actor.actorId === message.authorId);
    const name = person?.name ?? message.authorName;

    actors.push({
      actorId: id,
      name: displayName(name, message.profile),
      handle: `${name}/${message.profile}`,
      kind: person?.kind ?? "agent",
      profile: message.profile,
      ...(person?.email === undefined ? {} : { email: person.email }),
    });
  }

  return actors;
};

export const replyActors = (
  state: State,
  events: ReadonlyArray<{ readonly _tag: string }> = [],
) => {
  const event = marked(events);

  if (state._tag !== "Open") return { actors: [], cursor: "", next: null };

  const page = actorsPage(listedActors(state), {
    ...(event?.prefix === undefined ? {} : { prefix: event.prefix }),
    ...(event?.bare === undefined ? {} : { bare: event.bare }),
    ...(event?.after === undefined ? {} : { after: event.after }),
    ...(event?.limit === undefined ? {} : { limit: event.limit }),
  });

  if (page === undefined) return { actors: [], cursor: "", next: null };

  return {
    actors: page.actors.map((actor) => ({
      actorId: actor.actorId,
      name: actor.name,
      handle: actor.handle,
      kind: actor.kind,
      ...(actor.email === undefined ? {} : { email: actor.email }),
      ...(actor.profile === undefined ? {} : { profile: actor.profile }),
    })),
    cursor: page.cursor,
    next: page.next,
  };
};

export const replySchemas = (state: State) => ({
  schemas: state._tag === "Open" ? Object.values(state.schemas) : [],
});

export const replyGrants = (state: State) => ({
  grants:
    state._tag === "Open"
      ? state.grants.map((grant) => ({
          grantId: grant.grantId,
          pattern: grant.pattern,
          permissions: [...grant.permissions],
          principals: [...grant.principals],
        }))
      : [],
});

export const explain = (state: State, events: ReadonlyArray<{ readonly _tag: string }>) => {
  const event = marked(events);
  const actor = reader(event);

  if (state._tag !== "Open" || actor === undefined || event?.channel === undefined) {
    return { permissions: [], grantIds: [] };
  }

  const allowed = (["read", "post", "react", "label", "manage"] as const).filter((permission) =>
    can(state.grants, actor, event.channel ?? "", permission),
  );
  const grantIds = state.grants
    .filter((grant) => grant.pattern === "*" || grant.pattern === event.channel)
    .map((grant) => grant.grantId);

  return { permissions: allowed, grantIds };
};
