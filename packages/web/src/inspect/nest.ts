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

/** A group of channels: its path, its name under the group it sits in, and what it holds. */
export type Group = { path: string; label: string; channels: string[]; groups: Group[] };

/** Everything before a channel path's last `/`, or nothing. */
export const groupOf = (channel: string) => channel.slice(0, Math.max(0, channel.lastIndexOf("/")));

/** How many groups deep the tree is drawn. Deeper paths stay on the last level. */
export const DEEPEST = 8;

/** A group and each group above it, itself first. What has to be open for it to show. */
export function groupsOver(path: string): string[] {
  if (path === "") return [""];

  const parts = path.split("/");
  const levels = Math.min(parts.length, DEEPEST);

  return [
    path,
    ...Array.from({ length: levels - 1 }, (_, nth) => parts.slice(0, levels - 1 - nth).join("/")),
  ];
}

/**
 * Channels as the tree their paths make. A group that holds only one other group is said
 * together with it (`teams/web`). The tree is at most `DEEPEST` groups deep.
 */
export function nest(channels: readonly string[]): Group[] {
  const at = new Map<string, Group>();
  const top: Group[] = [];
  const groupAt = (path: string): Group => {
    const held = at.get(path);

    if (held) return held;

    if (path === "") {
      const loose: Group = { path, label: "", channels: [], groups: [] };

      at.set(path, loose);

      return loose;
    }

    const parts = path.split("/");
    const levels = Math.min(parts.length, DEEPEST);
    let under = top;
    let group: Group | undefined;

    for (let level = 1; level <= levels; level += 1) {
      const here = level === levels ? path : parts.slice(0, level).join("/");
      let made = at.get(here);

      if (!made) {
        made = {
          path: here,
          label: level === levels ? parts.slice(level - 1).join("/") : parts[level - 1]!,
          channels: [],
          groups: [],
        };
        at.set(here, made);
        under.push(made);
      }

      under = made.groups;
      group = made;
    }

    return group!;
  };
  const byName = (left: string, right: string) => left.localeCompare(right);

  for (const channel of [...channels].sort(byName))
    groupAt(groupOf(channel)).channels.push(channel);

  const tidy = (group: Group): Group => {
    const groups = group.groups.map(tidy).sort((left, right) => byName(left.path, right.path));
    const only = group.channels.length === 0 && groups.length === 1 ? groups[0]! : null;

    return only ? { ...only, label: `${group.label}/${only.label}` } : { ...group, groups };
  };
  const loose = at.get("");

  return [
    ...(loose ? [loose] : []),
    ...top.map(tidy).sort((left, right) => byName(left.path, right.path)),
  ];
}

/** Every channel a group holds, including groups under it. */
export const held = (group: Group): string[] => [...group.channels, ...group.groups.flatMap(held)];
