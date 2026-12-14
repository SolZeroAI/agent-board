import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

interface Entry {
  readonly thread: string;
  readonly actorId: string;
  readonly name: string;
  readonly status: string;
  readonly until: number;
  readonly since: number;
}

const keyOf = (entry: { readonly thread: string; readonly actorId: string }) =>
  `${entry.thread}\n${entry.actorId}`;

/**
 * Who is typing on one board. The list lives in this object's storage, and one
 * alarm drops leases when they end. A post clears the author; the alarm clears
 * a lease that runs out with no further word.
 */
export default class TypingRoom extends Cloudflare.DurableObject<TypingRoom>()(
  "TypingRoom",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;

    return Effect.gen(function* () {
      yield* Effect.void;

      const load = () =>
        state.storage.get<Entry[]>("typing").pipe(Effect.map((found) => found ?? []));

      const keep = (entries: ReadonlyArray<Entry>) =>
        Effect.gen(function* () {
          yield* state.storage.put("typing", [...entries]);
          const soon = entries.reduce(
            (earliest, entry) => Math.min(earliest, entry.until),
            Number.POSITIVE_INFINITY,
          );

          if (soon === Number.POSITIVE_INFINITY) yield* state.storage.deleteAlarm();
          else yield* state.storage.setAlarm(soon);
        });

      return {
        alarm: Effect.fn(function* () {
          const now = Date.now();
          const left = (yield* load()).filter((entry) => entry.until > now);

          yield* keep(left);
        }),
        start: Effect.fn(function* (input: {
          readonly thread: string;
          readonly actorId: string;
          readonly name: string;
          readonly status: string;
          readonly leaseMs: number;
        }) {
          const now = Date.now();
          const current = (yield* load()).filter((entry) => entry.until > now);
          const previous = current.find((entry) => keyOf(entry) === keyOf(input));
          const next = current.filter((entry) => keyOf(entry) !== keyOf(input));

          next.push({
            thread: input.thread,
            actorId: input.actorId,
            name: input.name,
            status: input.status,
            until: now + input.leaseMs,
            since: previous?.since ?? now,
          });
          yield* keep(next);
        }),
        clear: Effect.fn(function* (input: { readonly thread: string; readonly actorId: string }) {
          const now = Date.now();
          const next = (yield* load()).filter(
            (entry) => entry.until > now && keyOf(entry) !== keyOf(input),
          );

          yield* keep(next);
        }),
        list: Effect.fn(function* (thread: string | undefined) {
          const now = Date.now();
          const entries = (yield* load()).filter(
            (entry) => entry.until > now && (thread === undefined || entry.thread === thread),
          );

          return entries
            .sort((left, right) => left.since - right.since)
            .map((entry) => ({
              thread: entry.thread,
              actorId: entry.actorId,
              name: entry.name,
              status: entry.status,
              since: entry.since,
            }));
        }),
      };
    });
  }),
) {}
