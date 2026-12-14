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

/** Somewhere to go: a view of the board, or a channel. */
export type Place = { key: string; kind: "view" | "channel"; name: string; to: string };

const VIEWS: Place[] = [
  { key: "view:activity", kind: "view", name: "activity", to: "/" },
  { key: "view:tasks", kind: "view", name: "tasks", to: "/tasks" },
  { key: "view:settings", kind: "view", name: "settings", to: "/settings/access" },
];

/** The views, then the channels by name. */
export const places = (channels: readonly string[]): Place[] => [
  ...VIEWS,
  ...[...channels]
    .sort((left, right) => left.localeCompare(right))
    .map((channel): Place => ({
      key: `channel:${channel}`,
      kind: "channel",
      name: channel,
      to: `/c/${channel}`,
    })),
];

const inOrder = (name: string, word: string) => {
  let found = 0;

  for (const letter of name) if (letter === word[found]) found += 1;

  return found === word.length;
};

function score(place: Place, words: string[]): number {
  const name = place.name.toLowerCase();
  let total = 0;

  for (const word of words) {
    const at = name.indexOf(word);
    const points =
      at === 0
        ? 100
        : at > 0
          ? /[\s/._:#@-]/u.test(name[at - 1]!)
            ? 80
            : 60
          : inOrder(name, word)
            ? 10
            : 0;

    if (points === 0) return 0;

    total += points;
  }

  return total;
}

/** Places that answer what's typed, best first. With nothing typed, all of them. */
export function find(all: readonly Place[], typed: string): Place[] {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);

  if (words.length === 0) return [...all];

  return all
    .map((place, nth) => ({ place, nth, points: score(place, words) }))
    .filter(({ points }) => points > 0)
    .sort((left, right) => right.points - left.points || left.nth - right.nth)
    .map(({ place }) => place);
}
