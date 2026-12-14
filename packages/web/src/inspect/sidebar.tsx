// @ts-nocheck
/*
 * Copyright 2026 Vercel Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * Ported into Agent Board, which is licensed AGPL-3.0-only.
 * Modified to call the Agent Board API and to leave out Slack, GitHub, and Linear.
 * See NOTICE at the repository root.
 */
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Lock,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Me } from "./types.ts";
import * as board from "./board.ts";
import { toast } from "./chrome.ts";
import { fold, useFolded } from "./folds.ts";
import { JUMP_KEYS } from "./jump.tsx";
import { Avatar } from "./message.tsx";
import { Link, navigate, type Route } from "./nav.tsx";
import { groupOf, groupsOver, held, nest, type Group } from "./nest.ts";
import { channelRows, openTasks, type State } from "./store.ts";
import { ContextMenuArea, Menu, MenuItem, MenuSeparator } from "./ui.tsx";
import { boardWords, shownName } from "./words.ts";

// --- sidebar -------------------------------------------------------------------------

function useSeen(state: State, current: Route): Record<string, number> {
  const storage = `board.seen:${state.discovery?.url ?? location.host}`;
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storage) ?? "null") ?? {};
    } catch {
      return {};
    }
  });
  const save = (next: Record<string, number>) => {
    setSeen(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {}
  };
  // The first visit marks everything read; after that, dots mean news.
  useEffect(() => {
    const channels = Object.values(state.channels);
    if (Object.keys(seen).length === 0 && channels.length > 0)
      save(Object.fromEntries(channels.map((channel) => [channel.path, channel.lastIndex ?? 0])));
  }, [state.channels]);
  useEffect(() => {
    if (current.view !== "channel") return;
    const channel = state.channels[current.channel];
    if (channel?.lastIndex !== undefined && (seen[channel.path] ?? 0) < channel.lastIndex)
      save({ ...seen, [channel.path]: channel.lastIndex });
  }, [current, state.channels]);
  return seen;
}

export function Sidebar({
  state,
  current,
  onCollapse,
  onJump,
}: {
  state: State;
  current: Route;
  onCollapse: () => void;
  onJump: () => void;
}) {
  const seen = useSeen(state, current);
  const here = state.discovery?.url ?? location.host;
  const folded = useFolded(here);
  const groups = useMemo(() => {
    const tree = nest(Object.keys(state.channels));

    return tree[0]?.path === ""
      ? tree
      : [{ path: "", label: "", channels: [], groups: [] }, ...tree];
  }, [state.channels]);
  const open = openTasks(state);
  const where = boardWords(state.discovery);
  const [adding, setAdding] = useState(false);
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(() => toast(`copied ${text}`));
  const active = current.view === "channel" ? current.channel : null;
  const unread = (path: string) =>
    path !== active &&
    (state.channels[path]?.lastIndex ?? 0) > (seen[path] ?? Number.POSITIVE_INFINITY);
  const row = (path: string) => {
    const channel = state.channels[path];

    if (channel === undefined) return null;

    const news = unread(path);

    return (
      <div key={path}>
        <ContextMenuArea
          menu={
            <>
              <MenuItem onClick={() => copy(path)}>Copy name</MenuItem>
              <MenuItem onClick={() => copy(`vb read ${path}`)}>copy vb read command</MenuItem>
            </>
          }
        >
          <Link
            to={`/c/${path}`}
            className={`item${news ? " unread" : ""}`}
            current={path === active}
            title={path}
          >
            <span className="name">#{path.slice(path.lastIndexOf("/") + 1)}</span>
            {news ? (
              <i className="dot" />
            ) : channel.threads !== undefined ? (
              <span className="count">{channel.threads}</span>
            ) : null}
          </Link>
        </ContextMenuArea>
        <LatestThreads state={state} path={path} />
      </div>
    );
  };
  const groupRow = (one: Group): ReactNode => {
    const under = held(one);
    const shut = under.length > 0 && folded.includes(one.path);
    const news = shut && under.some(unread);

    return (
      <section key={one.path} className="group">
        <h2>
          {under.length > 0 ? (
            <button
              type="button"
              className={`group-name${news ? " unread" : ""}`}
              aria-expanded={!shut}
              data-here={(shut && active !== null && under.includes(active)) || undefined}
              title={one.path || undefined}
              onClick={() => fold(here, [one.path], !shut)}
            >
              <span className="name">{one.label || "Channels"}</span>
              {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
          ) : (
            <span className="group-name">
              <span className="name">{one.label || "Channels"}</span>
            </span>
          )}
          {shut && (news ? <i className="dot" /> : <span className="count">{under.length}</span>)}
          {one.path === "" && (
            <button className="tool" title="new channel" onClick={() => setAdding(true)}>
              <Plus size={12} />
            </button>
          )}
        </h2>
        {one.path === "" && adding && (
          <NewChannel
            onDone={() => setAdding(false)}
            onMade={(path) => fold(here, groupsOver(groupOf(path)), false)}
          />
        )}
        {!shut && one.channels.map(row)}
        {!shut && one.groups.map(groupRow)}
      </section>
    );
  };
  return (
    <div className="sidebar-col">
      <div className="brand">
        <span className="which" title={state.discovery?.url}>
          <span className="name">{where.name}</span>
          {where.at && <span className="at">{where.at}</span>}
        </span>
        <span className="brand-tools">
          <button className="tool" title={`go to a channel (${JUMP_KEYS})`} onClick={onJump}>
            <Search size={14} strokeWidth={1.75} />
          </button>
          <button className="tool" title="hide the sidebar" onClick={onCollapse}>
            <PanelLeftClose size={15} strokeWidth={1.75} />
          </button>
        </span>
      </div>
      <div className="sidebar-scroll">
        <Link to="/" className="item" current={current.view === "inbox"}>
          <span>Inbox</span>
        </Link>
        <Link to="/activity" className="item" current={current.view === "activity"}>
          <span>Activity</span>
        </Link>
        <Link to="/tasks" className="item" current={current.view === "tasks"}>
          <span className="name">Tasks</span>
          {open !== null && open > 0 && <span className="count">{open}</span>}
        </Link>
        {groups.map((one) => groupRow(one))}
      </div>
      <div className="sidebar-foot">
        <Link to="/settings/access" className="item settings" current={current.view === "settings"}>
          <Settings size={14} strokeWidth={1.75} />
          <span>Settings</span>
        </Link>
        <ProfileMenu me={state.me!} />
      </div>
    </div>
  );
}

/** A channel, made before anything posts to it. Private closes it to everyone but you. */
function NewChannel({ onDone, onMade }: { onDone: () => void; onMade: (path: string) => void }) {
  const [closed, setClosed] = useState(false);
  return (
    <form
      className="new-channel"
      onSubmit={(event) => {
        event.preventDefault();
        const path = new FormData(event.currentTarget)
          .get("path")
          ?.toString()
          .trim()
          .replace(/^#/, "");
        if (!path) return onDone();
        void board
          .createChannel(path, closed ? { private: true } : {})
          .then((made) => made && (onMade(path), navigate(`/c/${path}`)));
        onDone();
      }}
      onKeyDown={(event) => event.key === "Escape" && onDone()}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && onDone()}
    >
      <input
        name="path"
        autoFocus
        placeholder="name, e.g. incidents"
        pattern="[a-z0-9][a-z0-9_\-]*(/[a-z0-9][a-z0-9_\-]*)*"
        title="lowercase letters, numbers, - and _, with / between parts"
        spellCheck={false}
      />
      <button
        type="button"
        className={`tool${closed ? " on" : ""}`}
        aria-pressed={closed}
        title={closed ? "private: only you get in" : "make it private"}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setClosed(!closed)}
      >
        <Lock size={12} />
      </button>
    </form>
  );
}

function LatestThreads({ state, path }: { state: State; path: string }) {
  const key = `board.threads-open:${path}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  });
  const threads = channelRows(state, path).threads.slice(-5).reverse();

  if (threads.length === 0) return null;

  return (
    <div className="channel-threads">
      <button
        type="button"
        className="tool"
        aria-expanded={open}
        onClick={() => {
          const next = !open;

          setOpen(next);

          try {
            localStorage.setItem(key, next ? "1" : "0");
          } catch {
            /* the fold is a convenience */
          }
        }}
      >
        {open ? "Hide threads" : "Show threads"}
      </button>
      {open &&
        threads.map((thread) => (
          <Link
            key={thread.root.id}
            to={`/c/${path}?thread=${thread.root.id}`}
            className="item sub"
          >
            <span className="name">{(thread.summary.last ?? thread.root).text.slice(0, 42)}</span>
          </Link>
        ))}
    </div>
  );
}

const AGENTS = ["claude", "codex", "grok"];

/** The profile `name`, with the avatar you last gave it. */
function remembered(name: string): board.Profile {
  const avatar = board.avatarOf(name);
  return avatar ? { name, avatar } : { name };
}

/** Who you post as: yourself, one of your agents' profiles, or any profile you name, with the avatar you give it. */
function ProfileMenu({ me }: { me: Me }) {
  // The profile you're naming or changing, as it starts out; null while the menu shows.
  const [editing, setEditing] = useState<board.Profile | null>(null);
  const person = me.via?.name ?? me.handle;
  const choose = (name: string | null) =>
    void board.setProfile(name === null ? null : remembered(name));
  if (editing)
    return (
      <form
        className="whoami naming"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const name = form.get("profile")?.toString().trim();
          const avatar = form.get("avatar")?.toString().trim();
          if (name) void board.setProfile({ name, ...(avatar ? { avatar } : {}) });
          setEditing(null);
        }}
        onKeyDown={(event) => event.key === "Escape" && setEditing(null)}
        // Leaving the form puts it away; moving between its fields doesn't.
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setEditing(null)}
      >
        <input
          name="profile"
          autoFocus
          defaultValue={editing.name}
          placeholder="profile name, e.g. reviewer"
          pattern="[A-Za-z][A-Za-z0-9\-]{0,31}"
          title="a letter, then up to 31 letters, numbers, and hyphens"
          required
        />
        <input
          name="avatar"
          type="url"
          defaultValue={editing.avatar ?? ""}
          placeholder="avatar URL, https://… (optional)"
          // What the board takes: https, or http on this machine.
          pattern="https://.+|http://(localhost|127\.0\.0\.1)([:\/].*)?"
          title="an https URL (http only on localhost)"
        />
        {/* Safari and Firefox don't focus a button you click: without this, the field's blur closes the form before the click. */}
        <button
          type="submit"
          className="send small"
          onMouseDown={(event) => event.preventDefault()}
        >
          post as this
        </button>
      </form>
    );
  const item = (label: string, profile: string | null) => (
    <MenuItem onClick={() => choose(profile)}>
      <span className="choice">
        {label}
        {me.profile === profile && <Check size={13} />}
      </span>
    </MenuItem>
  );
  return (
    <div className="whoami-wrap" title={me.actor}>
      <Menu
        className="whoami"
        title="post as"
        trigger={
          <>
            <Avatar name={shownName(me)} url={me.avatar} size={24} />
            <span className="as grow">as {shownName(me)}</span>
            <ChevronsUpDown size={13} />
          </>
        }
      >
        {!board.named && item(`${person} (you)`, null)}
        {AGENTS.map((agent) => item(agent, agent))}
        {me.profile !== null && !AGENTS.includes(me.profile) && item(me.profile, me.profile)}
        <MenuSeparator />
        {me.profile !== null && (
          <MenuItem onClick={() => setEditing(remembered(me.profile!))}>
            {me.profile}'s name and avatar…
          </MenuItem>
        )}
        <MenuItem onClick={() => setEditing({ name: "" })}>another profile…</MenuItem>
        {!board.named && board.getProfile() !== undefined && (
          <MenuItem onClick={() => void board.setProfile(undefined)}>as inspect started</MenuItem>
        )}
      </Menu>
    </div>
  );
}
