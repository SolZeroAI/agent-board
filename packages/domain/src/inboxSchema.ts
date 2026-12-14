import * as Schema from "effect/Schema";

export const InboxReason = Schema.Literals(["mention", "task", "thread", "channel", "added"]);

export type InboxReason = typeof InboxReason.Type;

export const InboxTaskNews = Schema.Literals(["assigned", "ready"]);

export type InboxTaskNews = typeof InboxTaskNews.Type;

export const FollowBy = Schema.Literals(["asked", "posted", "mentioned"]);

export const InboxChange = Schema.Literals([
  "arrived",
  "added",
  "read",
  "unread",
  "snoozed",
  "woke",
  "removed",
]);

export type InboxChange = typeof InboxChange.Type;

const FollowSchema = Schema.Struct({
  by: FollowBy,
  at: Schema.Finite,
  order: Schema.Finite,
});

const CameSchema = Schema.Struct({
  version: Schema.Finite,
  change: Schema.Literals(["arrived", "woke"]),
});

export const InboxItemSchema = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  channel: Schema.String,
  reasons: Schema.Array(InboxReason),
  readThrough: Schema.Finite,
  unreadSeqs: Schema.Array(Schema.Finite),
  unreadTask: Schema.NullOr(InboxTaskNews),
  taskAt: Schema.NullOr(Schema.Finite),
  snoozedUntil: Schema.NullOr(Schema.Finite),
  at: Schema.Finite,
  order: Schema.Finite,
  version: Schema.Finite,
  change: InboxChange,
  came: Schema.NullOr(CameSchema),
});

export type InboxItem = typeof InboxItemSchema.Type;

const InboxLogSchema = Schema.Struct({
  version: Schema.Finite,
  change: InboxChange,
  threadId: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  channel: Schema.String,
});

export const ReaderInboxSchema = Schema.Struct({
  taken: Schema.Finite,
  seen: Schema.Boolean,
  channels: Schema.Record(Schema.String, FollowSchema),
  threads: Schema.Record(Schema.String, FollowSchema),
  left: Schema.Record(Schema.String, Schema.Boolean),
  items: Schema.Record(Schema.String, InboxItemSchema),
  log: Schema.Array(InboxLogSchema),
  nextVersion: Schema.Finite,
  nextOrder: Schema.Finite,
});

export type ReaderInbox = typeof ReaderInboxSchema.Type;

export const InboxTaskView = Schema.Struct({
  state: Schema.String,
  assignee: Schema.NullOr(Schema.String),
  assignedById: Schema.NullOr(Schema.String),
  assignedByProfile: Schema.NullOr(Schema.String),
  needsById: Schema.NullOr(Schema.String),
  needsByProfile: Schema.NullOr(Schema.String),
});

export const InboxMessageView = Schema.Struct({
  messageId: Schema.String,
  channel: Schema.String,
  body: Schema.String,
  authorId: Schema.String,
  authorName: Schema.String,
  profile: Schema.NullOr(Schema.String),
  seq: Schema.Finite,
  createdAt: Schema.Finite,
  task: Schema.NullOr(InboxTaskView),
});

export type InboxMessageView = typeof InboxMessageView.Type;

export const InboxItemViewSchema = Schema.Struct({
  thread: Schema.String,
  message: Schema.NullOr(Schema.String),
  reader: Schema.String,
  first: InboxMessageView,
  last: InboxMessageView,
  unread: Schema.Finite,
  unreadFrom: Schema.NullOr(Schema.String),
  unreadTask: Schema.NullOr(InboxTaskNews),
  reasons: Schema.Array(InboxReason),
  snoozed: Schema.NullOr(Schema.String),
  at: Schema.String,
  version: Schema.Finite,
});

export type InboxItemView = typeof InboxItemViewSchema.Type;

export const emptyInbox = (): ReaderInbox => ({
  taken: 0,
  seen: false,
  channels: {},
  threads: {},
  left: {},
  items: {},
  log: [],
  nextVersion: 1,
  nextOrder: 1,
});
