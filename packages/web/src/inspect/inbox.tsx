// @ts-nocheck
import { Bell, BellRing } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import * as board from "./board.ts";
import type { InboxItem } from "./board.ts";
import { Header } from "./ui.tsx";
import { navigate } from "./nav.tsx";

const FILTERS = ["all", "unread", "read", "snoozed"] as const;

const reasonOf = (item: InboxItem) => {
  const reason = item.reasons[0] ?? "thread";
  const task = item.unreadTask ? `${item.unreadTask} · ` : "";

  return `${task}${reason[0]?.toUpperCase() ?? ""}${reason.slice(1)} in ${item.first.channel}`;
};

export function TypingLine({ thread }: { thread: string }) {
  const [names, setNames] = useState<string[]>([]);

  useEffect(() => {
    let stop = false;
    const tick = () => {
      void board.whoIsTyping(thread).then((people) => {
        if (!stop) setNames(people.map((person) => person.name));
      });
    };

    tick();
    const timer = setInterval(tick, 2000);

    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [thread]);

  if (names.length === 0) return null;

  return (
    <p className="typing">
      {names.join(", ")} {names.length === 1 ? "is" : "are"} typing
    </p>
  );
}

/** The inbox is the first page. Opening a row reads it. */
export function InboxView({ lead }: { lead?: ReactNode }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [items, setItems] = useState<InboxItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = (next = filter) => {
    void board.inboxPage(next).then(
      (page) => {
        setItems(page.items ?? []);
        setUnread(page.unread ?? 0);
        setError(null);
      },
      (cause: Error) => setError(cause.message),
    );
  };

  useEffect(() => {
    load(filter);
  }, [filter]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;

      if (target.closest("input, textarea, [role='menu']")) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setCursor((at) => Math.min(items.length - 1, at + 1));
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        setCursor((at) => Math.max(0, at - 1));
      }

      if (event.key === "ArrowRight") {
        const item = items[cursor];

        if (!item) return;

        event.preventDefault();
        void board.openInboxItem(item).then(() => {
          navigate(`/c/${item.first.channel}?thread=${item.thread}`);
        });
      }

      if (event.key === "ArrowLeft") {
        const item = items[cursor];

        if (!item) return;

        event.preventDefault();
        void board.markInbox(item.thread, true).then(() => load());
      }
    };

    document.addEventListener("keydown", onKey);

    return () => document.removeEventListener("keydown", onKey);
  }, [items, cursor, filter]);

  return (
    <>
      <Header
        title="Inbox"
        lead={lead}
        meta={unread === 0 ? "Nothing unread" : `${unread} unread`}
      />
      <div className="inbox-filters" role="tablist">
        {FILTERS.map((name) => (
          <button
            key={name}
            role="tab"
            aria-selected={filter === name}
            className={filter === name ? "on" : ""}
            onClick={() => setFilter(name)}
          >
            {name[0]?.toUpperCase()}
            {name.slice(1)}
          </button>
        ))}
      </div>
      {error && <p className="empty error">{error}</p>}
      {!error && items.length === 0 && <p className="empty">Nothing in this list</p>}
      <div className="inbox-list" role="list">
        {items.map((item, index) => {
          const news = item.unread + (item.unreadTask ? 1 : 0);

          return (
            <div
              key={`${item.thread}:${item.message ?? ""}`}
              role="listitem"
              className={`inbox-item${index === cursor ? " current" : ""}${news > 0 ? " unread" : ""}`}
            >
              <button
                className="inbox-open"
                onClick={() =>
                  void board.openInboxItem(item).then(() => {
                    navigate(`/c/${item.first.channel}?thread=${item.thread}`);
                  })
                }
              >
                <span className="inbox-text">
                  {item.last.authorName}: {item.last.body}
                </span>
                <span className="faint">{reasonOf(item)}</span>
              </button>
              {news > 0 && (
                <span className="count" role="status">
                  {news}
                </span>
              )}
              <button
                className="tool"
                title="Follow this thread"
                onClick={() => void board.followInbox({ messageId: item.thread })}
              >
                {item.reasons.includes("thread") ? <BellRing size={15} /> : <Bell size={15} />}
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
