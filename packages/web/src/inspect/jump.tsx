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
 * Ported into Agent Board, which is licensed AGPL-3.0-only.
 * The switcher is this page's own field. It does not use a Vercel UI kit.
 * See NOTICE at the repository root.
 */
import { Hash } from "lucide-react";
import { useEffect, useState } from "react";
import { navigate } from "./nav.tsx";
import { find, places } from "./places.ts";

const mac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform);

/** Cmd on a Mac, Ctrl anywhere else. */
const mod = (event: KeyboardEvent) =>
  mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

/** The keys that open it, as this platform writes them. */
export const JUMP_KEYS = mac() ? "⌘K" : "Ctrl+K";

/** Whether the field is over the page. Its keys work from wherever the caret is. */
export function useJump(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      if (
        !mod(event) ||
        event.shiftKey ||
        event.altKey ||
        !["k", "p"].includes(event.key.toLowerCase())
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      setOpen((now) => !now);
    };

    addEventListener("keydown", jump, true);

    return () => removeEventListener("keydown", jump, true);
  }, []);

  return [open, setOpen];
}

/** The field over the page, while it's open. */
export function Jump({
  channels,
  open,
  onOpenChange,
}: {
  channels: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return open ? <Field channels={channels} onOpenChange={onOpenChange} /> : null;
}

function Field({
  channels,
  onOpenChange,
}: {
  channels: readonly string[];
  onOpenChange: (open: boolean) => void;
}) {
  const [typed, setTyped] = useState("");
  const [cursor, setCursor] = useState(0);
  const all = places(channels);
  const found = find(all, typed);
  const picked = found[Math.min(cursor, Math.max(found.length - 1, 0))];

  useEffect(() => setCursor(0), [typed]);

  const go = (place: (typeof found)[number] | undefined) => {
    if (!place) return;

    onOpenChange(false);
    navigate(place.to);
  };

  return (
    <>
      <button
        className="jump-backdrop"
        aria-label="close go to"
        onClick={() => onOpenChange(false)}
      />
      <div
        className="jump popup"
        role="dialog"
        aria-label="go to"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onOpenChange(false);
          }

          if (event.key === "ArrowDown") {
            event.preventDefault();
            setCursor((now) => (found.length === 0 ? 0 : (now + 1) % found.length));
          }

          if (event.key === "ArrowUp") {
            event.preventDefault();
            setCursor((now) => (found.length === 0 ? 0 : (now - 1 + found.length) % found.length));
          }

          if (event.key === "Enter") {
            event.preventDefault();
            go(picked);
          }
        }}
      >
        <input
          className="jump-field"
          aria-label="go to a channel"
          placeholder="go to a channel…"
          spellCheck={false}
          autoFocus
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <div className="jump-list" role="listbox">
          {found.length === 0 ? (
            <p className="empty-item">nothing by that name</p>
          ) : (
            found.map((place) => (
              <button
                key={place.key}
                type="button"
                role="option"
                className="item"
                aria-selected={place.key === picked?.key}
                onMouseEnter={() => setCursor(found.indexOf(place))}
                onClick={() => go(place)}
              >
                {place.kind === "channel" ? (
                  <Hash size={13} strokeWidth={1.75} aria-hidden />
                ) : (
                  <span className="jump-view" aria-hidden />
                )}
                <span className="name">{place.name}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </>
  );
}
