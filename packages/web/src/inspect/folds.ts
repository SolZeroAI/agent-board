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
 * See NOTICE at the repository root.
 */
import { useSyncExternalStore } from "react";

const key = (board: string) => `board.folded:${board}`;
const listeners = new Set<() => void>();
const lists = new Map<string, readonly string[]>();

function folded(board: string): readonly string[] {
  let list = lists.get(board);

  if (!list) {
    list = [];

    try {
      const kept: unknown = JSON.parse(localStorage.getItem(key(board)) ?? "null");

      if (Array.isArray(kept)) list = kept.filter((one): one is string => typeof one === "string");
    } catch {
      list = [];
    }

    lists.set(board, list);
  }

  return list;
}

/** Folds the groups at `paths` on `board`, or opens them when `on` is false. */
export function fold(board: string, paths: readonly string[], on: boolean) {
  const rest = folded(board).filter((one) => !paths.includes(one));
  const next = on ? [...rest, ...paths] : rest;

  lists.set(board, next);

  try {
    localStorage.setItem(key(board), JSON.stringify(next));
  } catch {
    /* this browser is not keeping the fold */
  }

  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

/** The groups folded on `board`, by path. */
export function useFolded(board: string): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    () => folded(board),
    () => folded(board),
  );
}
