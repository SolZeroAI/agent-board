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
import { Clock, CloudOff, FileText, ListTodo, Paperclip, Tag, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ATTACHMENT_BYTES_MAX, ATTACHMENTS_PER_MESSAGE_MAX } from "./contract.ts";
import type { ScheduleTiming } from "./types.ts";
import { toast } from "./chrome.ts";
import * as board from "./board.ts";
import { profilesOf, type State } from "./store.ts";
import { actorFor, taskIds } from "./task.tsx";
import { fieldMenu, LabelEditor, Panel, Suggest, type KnownLabels } from "./ui.tsx";
import { fileSize, laterFields, timingWords } from "./words.ts";

// Just Chat's composer: one outlined box, the textarea, a quiet toolbar.
// Enter sends, Shift+Enter breaks a line, ⌘B / ⌘I / ⌘E format, lists continue,
// ↑ in an empty box edits your last message, and every place keeps its draft.

const MAX_HEIGHT = 160;

const draftKey = (scope: string) => `board.draft:${scope}`;
function readDraft(scope: string): string {
  try {
    return sessionStorage.getItem(draftKey(scope)) ?? "";
  } catch {
    return "";
  }
}
function writeDraft(scope: string, text: string) {
  try {
    if (text) sessionStorage.setItem(draftKey(scope), text);
    else sessionStorage.removeItem(draftKey(scope));
  } catch {}
}

/** Replaces the selection through the browser, so ⌘Z undoes it. */
function insert(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
  caret: [number, number],
) {
  el.focus();
  el.setSelectionRange(start, end);
  if (!document.execCommand("insertText", false, text)) el.setRangeText(text, start, end, "end");
  el.setSelectionRange(caret[0], caret[1]);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const LIST_ITEM = /^(\s*)([-*]|\d+\.)\s(.*)$/;

export type Send = {
  text: string;
  noSync: boolean;
  channel: string;
  labels: Record<string, string>;
  files: File[];
  /** Set when the thread starts as a task: what it waits for, and the actor it's for. */
  task?: { needs: string[]; for: string | null };
  /** Set to post it later: when, and how often. */
  later?: ScheduleTiming;
};

export function Composer(props: {
  scope: string;
  /** `data-composer`, for typing anywhere to land here. */
  role: string;
  /** The thread a reply is in, so writing it says you are typing. */
  thread?: string;
  placeholder: string;
  known: KnownLabels;
  channels?: string[];
  /** The channel it starts on, where it picks one. */
  channel?: string;
  /** Where a new thread can start as a task: the page's state, for who you are and what's open; `always` for a view that only starts tasks. */
  tasks?: { state: State; always?: boolean };
  onSend: (send: Send) => void;
  onEditLast?: () => void;
}) {
  const [text, setText] = useState(() => readDraft(props.scope));
  const [channel, setChannel] = useState(props.channel ?? "");
  const [task, setTask] = useState(props.tasks?.always ?? false);
  const [needs, setNeeds] = useState("");
  // What a task waits for and who it's for: there when wanted, out of the way until then.
  const [detail, setDetail] = useState(false);
  const [later, setLater] = useState<ScheduleTiming | null>(null);
  const [laterOpen, setLaterOpen] = useState(false);
  const [assignee, setAssignee] = useState("");
  const tasking = props.tasks;
  const asTask = tasking !== undefined && task;
  const [noSync, setNoSync] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [actors, setActors] = useState<board.NamedActor[]>([]);
  const [mentionAt, setMentionAt] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  /** Adds files from the picker or a paste, up to what a message can carry. */
  const attach = (added: File[]) => {
    const fitting = added.filter((file) => {
      if (file.size <= ATTACHMENT_BYTES_MAX) return true;
      toast(`${file.name} is over ${ATTACHMENT_BYTES_MAX / 1024 / 1024} MB`);
      return false;
    });
    setFiles((current) => {
      const next = [...current, ...fitting];
      if (next.length > ATTACHMENTS_PER_MESSAGE_MAX)
        toast(`a message carries at most ${ATTACHMENTS_PER_MESSAGE_MAX} files`);
      return next.slice(0, ATTACHMENTS_PER_MESSAGE_MAX);
    });
    area.current?.focus();
  };

  useEffect(() => {
    setText(readDraft(props.scope));
    if (!matchMedia("(max-width: 900px)").matches && !props.channels)
      area.current?.focus({ preventScroll: true });
  }, [props.scope]);

  useLayoutEffect(() => {
    const el = area.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  const change = (value: string) => {
    setText(value);
    writeDraft(props.scope, value);
  };

  const target = channel.trim().replace(/^#/, "");
  const canSend =
    (text.trim().length > 0 || files.length > 0) && (!props.channels || target.length > 0);

  const send = () => {
    if (!text.trim() && files.length === 0) return;
    if (props.channels && !target) return toast("pick a channel to post in");
    const me = tasking?.state.me;
    props.onSend({
      text: text.trim(),
      noSync,
      channel: target,
      labels,
      files,
      ...(asTask && me
        ? {
            task: {
              needs: taskIds(needs),
              for: assignee.trim() ? actorFor(me.principal, assignee) : null,
            },
          }
        : {}),
      ...(later && !asTask ? { later } : {}),
    });
    setLater(null);
    change("");
    setLabels({});
    setFiles([]);
    setNeeds("");
    setAssignee("");
    setDetail(false);
    setTask(props.tasks?.always ?? false);
  };

  const wrap = (el: HTMLTextAreaElement, marker: string) => {
    const { selectionStart: start, selectionEnd: end, value } = el;
    const selected = value.slice(start, end);
    insert(el, start, end, `${marker}${selected}${marker}`, [
      start + marker.length,
      end + marker.length,
    ]);
  };

  const mentionQuery = () => {
    const el = area.current;

    if (!el) return undefined;

    const caret = el.selectionStart;
    const upto = text.slice(0, caret);
    const at = upto.lastIndexOf("@");

    if (at === -1 || upto.slice(at).includes(" ") || upto.slice(at).includes("\n"))
      return undefined;

    return { at, query: upto.slice(at + 1).toLowerCase() };
  };
  const mention = mentionQuery();
  const mentionChoices = mention
    ? actors.filter((actor) => actor.handle.toLowerCase().startsWith(mention.query)).slice(0, 8)
    : [];

  useEffect(() => {
    if (!mention) return;

    void board.everyActor(mention.query).then(setActors);
  }, [mention?.query]);

  useEffect(() => {
    if (!props.thread || text.trim() === "") return;

    const timer = setTimeout(() => void board.typing(props.thread!), 300);

    return () => clearTimeout(timer);
  }, [text, props.thread]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;

    if (mentionChoices.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setMentionAt((at) =>
        event.key === "ArrowDown"
          ? Math.min(mentionChoices.length - 1, at + 1)
          : Math.max(0, at - 1),
      );

      return;
    }

    if (mention && mentionChoices.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      const chosen = mentionChoices[mentionAt] ?? mentionChoices[0];

      if (!chosen) return;

      const next = `${text.slice(0, mention.at)}@${chosen.handle} ${text.slice(el.selectionStart)}`;

      change(next);

      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "Escape") return el.blur();
    if (mod && !event.shiftKey && ["b", "i", "e"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      return wrap(el, { b: "**", i: "_", e: "`" }[event.key.toLowerCase()]!);
    }
    if (event.key === "ArrowUp" && !el.value && props.onEditLast) {
      event.preventDefault();
      return props.onEditLast();
    }
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (mod) {
      event.preventDefault();
      return send();
    }
    if (event.shiftKey) return;
    const caret = el.selectionStart;
    if (caret === el.selectionEnd) {
      const lineStart = el.value.lastIndexOf("\n", caret - 1) + 1;
      const line = el.value.slice(lineStart, caret);
      const item = LIST_ITEM.exec(line);
      if (item) {
        event.preventDefault();
        // An empty item ends the list; otherwise the next one starts.
        if (!item[3]!.trim()) return insert(el, lineStart, caret, "", [lineStart, lineStart]);
        const marker = /^\d+\.$/.test(item[2]!)
          ? `${Number.parseInt(item[2]!, 10) + 1}.`
          : item[2]!;
        const next = `\n${item[1]}${marker} `;
        return insert(el, caret, caret, next, [caret + next.length, caret + next.length]);
      }
    }
    event.preventDefault();
    send();
  };

  const labelEntries = Object.entries(labels);
  return (
    <div className="composer">
      <div
        className="composer-box"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          const dropped = [...event.dataTransfer.files];

          if (dropped.length === 0) return;

          event.preventDefault();
          attach(dropped);
        }}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('button, input, [role="dialog"]')) return;
          area.current?.focus();
        }}
      >
        {props.channels && (
          <Suggest
            className="composer-channel"
            prefix="#"
            value={channel}
            onChange={setChannel}
            items={props.channels}
            placeholder="channel"
            label={(item) => (
              <>
                <span className="faint">#</span>
                {item}
              </>
            )}
            onEnter={() => area.current?.focus()}
          />
        )}
        {asTask && (detail || needs.trim() !== "" || assignee.trim() !== "") && (
          <div className="composer-task">
            <label className="suggest grow" title="the tasks this one waits for, by their IDs">
              <span className="prefix">needs</span>
              <input
                value={needs}
                onChange={(event) => setNeeds(event.target.value)}
                placeholder="task IDs it waits for"
                spellCheck={false}
              />
            </label>
            <Suggest
              className="grow"
              prefix="for"
              value={assignee}
              onChange={setAssignee}
              items={profilesOf(tasking.state, tasking.state.me?.principal ?? "")}
              placeholder="anyone, or one of your profiles"
              onEnter={() => area.current?.focus()}
            />
          </div>
        )}
        {labelEntries.length > 0 && (
          <div className="chips composer-labels">
            {labelEntries.map(([key, value]) => (
              <span key={key} className="label">
                {key}={value}
                <button
                  title={`remove ${key}`}
                  onClick={() =>
                    setLabels((current) => {
                      const next = { ...current };
                      delete next[key];
                      return next;
                    })
                  }
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={area}
          data-composer={props.role}
          rows={2}
          maxLength={10_000}
          value={text}
          placeholder={props.placeholder}
          onChange={(event) => change(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files];
            if (pasted.length === 0) return;
            event.preventDefault();
            attach(pasted);
          }}
        />
        {mentionChoices.length > 0 && (
          <div className="mention-picker" role="listbox">
            {mentionChoices.map((actor, index) => (
              <button
                key={actor.actorId}
                type="button"
                role="option"
                aria-selected={index === mentionAt}
                onMouseDown={(event) => {
                  event.preventDefault();
                  const el = area.current;

                  if (!mention || !el) return;

                  change(
                    `${text.slice(0, mention.at)}@${actor.handle} ${text.slice(el.selectionStart)}`,
                  );
                }}
              >
                {actor.handle}
              </button>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="chips composer-files">
            {files.map((file, i) => (
              <span key={i} className="file">
                <FileText size={14} strokeWidth={1.75} />
                <span className="file-name">{file.name}</span>
                <span className="faint">{fileSize(file.size)}</span>
                <button
                  title={`remove ${file.name}`}
                  onClick={() => setFiles((current) => current.filter((_, j) => j !== i))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="composer-footer">
          <button
            className="tool"
            title="attach files (or paste or drop them)"
            onClick={() => picker.current?.click()}
          >
            <Paperclip size={14} />
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              attach([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          <Panel
            title="labels"
            trigger={
              <>
                <Tag size={14} />
                {labelEntries.length > 0 && <span className="count">{labelEntries.length}</span>}
              </>
            }
            triggerTitle="labels for this message"
            align="start"
            open={labelsOpen}
            onOpenChange={setLabelsOpen}
          >
            <LabelEditor
              labels={labels}
              known={props.known}
              onSet={(key, value) => setLabels((current) => ({ ...current, [key]: value }))}
              onUnset={(key) =>
                setLabels((current) => {
                  const next = { ...current };
                  delete next[key];
                  return next;
                })
              }
            />
          </Panel>
          <button
            className={`tool${noSync ? " on" : ""}`}
            aria-pressed={noSync}
            title="this board does not sync to Slack, GitHub, or Linear"
            onClick={() => setNoSync(!noSync)}
          >
            <CloudOff size={14} />
            {noSync && <span className="tool-label">board only</span>}
          </button>
          {tasking && !tasking.always && (
            <button
              className={`tool${task ? " on" : ""}`}
              aria-pressed={task}
              title={
                task
                  ? "starts as a task: a thread with a state, for agents to claim (click for a plain thread)"
                  : "start it as a task"
              }
              onClick={() => {
                setTask(!task);
              }}
            >
              <ListTodo size={14} />
              {task && <span className="tool-label">task</span>}
            </button>
          )}
          {asTask && (
            <button
              className={`tool${detail ? " on" : ""}`}
              aria-pressed={detail}
              title="what it waits for, and who it's for"
              onClick={() => setDetail(!detail)}
            >
              <span className="tool-label">needs, for</span>
            </button>
          )}
          {!asTask && (
            <Panel
              title="send later"
              trigger={
                <>
                  <Clock size={14} />
                  {later && <span className="tool-label">{timingWords(later)}</span>}
                </>
              }
              triggerClass={`tool${later ? " on" : ""}`}
              align="start"
              open={laterOpen}
              onOpenChange={setLaterOpen}
            >
              <Later
                value={later}
                onSet={(next) => {
                  setLater(next);
                  setLaterOpen(false);
                  area.current?.focus();
                }}
              />
            </Panel>
          )}
          <span className="hint">enter to send · shift+enter for a new line</span>
          <button
            className="send"
            disabled={!canSend}
            onMouseDown={(event) => event.preventDefault()}
            onClick={send}
          >
            {asTask ? "start task" : later ? "schedule" : "send"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** When a message goes out: in a while or at a time, and again every so often. The board checks it. */
function Later({
  value,
  onSet,
}: {
  value: ScheduleTiming | null;
  onSet: (timing: ScheduleTiming | null) => void;
}) {
  const start = laterFields(value);
  const [after, setAfter] = useState(start.after);
  const [at, setAt] = useState(start.at);
  const [every, setEvery] = useState(start.every);
  const [times, setTimes] = useState(start.times);
  const set = () =>
    onSet({
      ...(after.trim() ? { in: after.trim() } : at ? { at: new Date(at).toISOString() } : {}),
      ...(every.trim() ? { every: every.trim() } : {}),
      ...(every.trim() && times.trim() !== "" ? { times: times.trim() } : {}),
    });
  const ready = after.trim() !== "" || at !== "" || every.trim() !== "";
  return (
    <form
      className="ask"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) set();
      }}
      {...fieldMenu}
    >
      <div className="label-add">
        <Suggest
          className="grow"
          prefix="in"
          value={after}
          onChange={setAfter}
          items={["10m", "1h", "3h", "1d"]}
          placeholder="2h"
          autoFocus
          onEnter={() => ready && set()}
        />
        <span className="faint">or at</span>
        <label className="suggest grow">
          <input
            type="datetime-local"
            value={at}
            disabled={after.trim() !== ""}
            onChange={(event) => setAt(event.target.value)}
          />
        </label>
      </div>
      <div className="label-add">
        <Suggest
          className="grow"
          prefix="every"
          value={every}
          onChange={setEvery}
          items={["1h", "1d", "7d"]}
          placeholder="never"
          onEnter={() => ready && set()}
        />
        <label className="suggest grow" title="stop after this many sends">
          <span className="prefix">times</span>
          <input
            value={times}
            disabled={!every.trim()}
            onChange={(event) => setTimes(event.target.value)}
            placeholder="no limit"
            inputMode="numeric"
          />
        </label>
      </div>
      <div className="label-add end">
        {value && (
          <button type="button" className="clear" onClick={() => onSet(null)}>
            send now instead
          </button>
        )}
        <button type="submit" className="send small" disabled={!ready}>
          set
        </button>
      </div>
    </form>
  );
}
