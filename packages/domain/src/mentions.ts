/**
 * Mentions, read in one pass. A text of many unclosed `@[` is still linear:
 * each opener is consumed once, and an opener that never closes names nobody.
 */

const NAME = /[A-Za-z0-9]/;

const isNameChar = (char: string) =>
  NAME.test(char) || char === "." || char === "_" || char === "-";

const isBoundary = (char: string | undefined) =>
  char === undefined || (!isNameChar(char) && char !== "@" && char !== "/");

/** Blank fenced and inline code, keeping indexes aligned with the original text. */
const proseOf = (text: string) => {
  const chars = [...text];
  let index = 0;

  while (index < chars.length) {
    if (chars[index] === "`" && chars[index + 1] === "`" && chars[index + 2] === "`") {
      const start = index;

      index += 3;

      while (
        index < chars.length &&
        !(chars[index] === "`" && chars[index + 1] === "`" && chars[index + 2] === "`")
      ) {
        index += 1;
      }

      const end = Math.min(chars.length, index + 3);

      for (let at = start; at < end; at += 1) chars[at] = " ";
      index = end;
      continue;
    }

    if (chars[index] === "`") {
      const start = index;

      index += 1;

      while (index < chars.length && chars[index] !== "`" && chars[index] !== "\n") index += 1;

      const end = Math.min(chars.length, index + (chars[index] === "`" ? 1 : 0));

      for (let at = start; at < end; at += 1) chars[at] = " ";
      index = end;
      continue;
    }

    index += 1;
  }

  return chars.join("");
};

export type MentionToken =
  | { readonly kind: "handle"; readonly handle: string }
  | { readonly kind: "actor"; readonly actor: string };

/** Mentions in prose order, each once. Handles are lowercased. `@[id]` is exact. */
export const extractMentions = (text: string): MentionToken[] => {
  const prose = proseOf(text);
  const found: Array<{
    readonly index: number;
    readonly token: MentionToken;
    readonly key: string;
  }> = [];
  let index = 0;

  while (index < prose.length) {
    if (prose[index] !== "@" || !isBoundary(prose[index - 1])) {
      index += 1;
      continue;
    }

    if (prose[index + 1] === "[") {
      const start = index + 2;
      let end = start;

      while (
        end < prose.length &&
        prose[end] !== "]" &&
        prose[end] !== " " &&
        prose[end] !== "\n" &&
        prose[end] !== "\t"
      ) {
        end += 1;
      }

      if (prose[end] === "]" && end > start) {
        const actor = prose.slice(start, end);

        found.push({ index, token: { kind: "actor", actor }, key: `actor:${actor}` });
      }

      index = prose[end] === "]" ? end + 1 : end;
      continue;
    }

    const start = index + 1;
    let end = start;

    while (end < prose.length) {
      const char = prose[end] ?? "";

      if (isNameChar(char)) {
        end += 1;
        continue;
      }

      if (char === "/" && isNameChar(prose[end + 1] ?? "")) {
        end += 1;
        continue;
      }

      break;
    }

    if (end > start) {
      const handle = prose.slice(start, end).toLowerCase();

      found.push({ index, token: { kind: "handle", handle }, key: `handle:${handle}` });
    }

    index = Math.max(end, index + 1);
  }

  const seen = new Set<string>();

  return found.flatMap((entry) => {
    if (seen.has(entry.key)) return [];

    seen.add(entry.key);

    return [entry.token];
  });
};

/** The mention strings a message stores: each handle and each `@[actor]`. */
export const mentionNames = (text: string) =>
  extractMentions(text).map((token) => (token.kind === "handle" ? token.handle : token.actor));

/**
 * A filter name, read the way a channel is: `ada` is that actor alone, and
 * `ada/` is ada and everyone under that path. A platform key (`slack:user:U1`)
 * is not under an agent path, even when the key starts the same way.
 */
export const namedActor = (filter: string, actor: string) => {
  const under = filter.length > 1 && filter.endsWith("/");
  const name = (under ? filter.slice(0, -1) : filter).toLowerCase();
  const value = actor.toLowerCase();

  if (!under) return value === name;
  if (value === name) return true;

  const prefix = `${name}/`;

  return value.startsWith(prefix) && !actor.slice(prefix.length).includes(":");
};

/** Whether any stored mention is the filter. */
export const mentionsMatch = (filter: string, mentions: ReadonlyArray<string>) =>
  mentions.some((mention) => namedActor(filter, mention));
