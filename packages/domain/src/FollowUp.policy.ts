import * as Domain from "@alchemy.run/domain";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { Board } from "./Board.aggregate.ts";
import {
  DeliverFollowUp,
  FollowUpCanceled,
  FollowUpScheduled,
  FollowUpUpdated,
} from "./parity.commands.ts";

const followId = (scheduleId: string, generation: number, arm = 0) =>
  `follow:${scheduleId}:${generation}:${arm}`;

const legacyFollowId = (scheduleId: string, generation: number) =>
  `follow:${scheduleId}:${generation}`;

const ignoreGone = ["AlreadyExecuted", "AlreadyCancelled", "NotScheduled"] as const;

/** Post a scheduled follow-up when its delay elapses, and repeat when asked. */
export class FollowUpClock extends Domain.Policy("FollowUpClock", {
  from: Board,
  on: [FollowUpScheduled, FollowUpCanceled, FollowUpUpdated],
}) {}

export const FollowUpClockLive = FollowUpClock.toLayer(
  Effect.gen(function* () {
    const boards = yield* Board;

    return Effect.fn(function* ({ source, event }) {
      const drop = (commandId: string) =>
        boards
          .unschedule(source.id, commandId)
          .pipe(Effect.catchTag(ignoreGone, () => Effect.void));

      if (event._tag === "FollowUpCanceled") {
        for (let generation = 1; generation <= 24; generation++) {
          yield* drop(legacyFollowId(event.scheduleId, generation));

          for (let arm = 0; arm <= 24; arm++) {
            yield* drop(followId(event.scheduleId, generation, arm));
          }
        }

        return;
      }

      if (event._tag === "FollowUpUpdated") {
        if (!event.rearmed) return;

        yield* drop(followId(event.scheduleId, event.generation, event.previousArm));
        yield* drop(legacyFollowId(event.scheduleId, event.generation));
        yield* boards
          .schedule(
            source.id,
            new DeliverFollowUp({
              scheduleId: event.scheduleId,
              generation: event.generation,
              arm: event.arm,
            }),
            {
              after: Duration.millis(event.everyMs),
              commandId: followId(event.scheduleId, event.generation, event.arm),
            },
          )
          .pipe(Effect.catchTag("AlreadyExecuted", () => Effect.void));

        return;
      }

      const delay = event.inMs ?? event.everyMs;

      if (delay === undefined) return;
      const arm = event.arm ?? 0;

      yield* boards
        .schedule(
          source.id,
          new DeliverFollowUp({
            scheduleId: event.scheduleId,
            generation: event.generation,
            arm,
          }),
          {
            after: Duration.millis(delay),
            commandId: followId(event.scheduleId, event.generation, arm),
          },
        )
        .pipe(Effect.catchTag("AlreadyExecuted", () => Effect.void));
    });
  }),
);
