import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { actorId } from "./Actor.ts";
import type { State } from "./boardState.ts";
import { CurrentActor } from "./CurrentActor.ts";
import { ChannelRenamed } from "./parity.commands.ts";
import {
  ChannelExists,
  ChannelGranted,
  ChannelNotFound,
  Forbidden,
  InvalidChannel,
} from "./rejections.ts";
import { renamedGrants } from "./renamedGrants.ts";
import { allowed, asOpen, onBoard } from "./scope.ts";
import { validChannel } from "./text.ts";

export const decideRename = (
  state: State,
  cmd: { readonly from: string; readonly to: string },
  boardId: string,
) =>
  Effect.gen(function* () {
    if (!validChannel(cmd.from) || !validChannel(cmd.to)) return yield* new InvalidChannel();
    const actor = yield* CurrentActor;
    const open = asOpen(state);

    if (open._tag !== "Open") return yield* open;
    const member = onBoard(open, actor, boardId);

    if (member !== undefined) return yield* member;

    if (allowed(open, actor, cmd.from, "manage") !== undefined) {
      return yield* new Forbidden({ action: "manage" });
    }

    if (allowed(open, actor, cmd.to, "manage") !== undefined) {
      return yield* new Forbidden({ action: "manage" });
    }

    if (cmd.from === cmd.to) return yield* new InvalidChannel();

    if (open.channels[cmd.from] === undefined) {
      return yield* new ChannelNotFound({ code: "channel_not_found", path: cmd.from });
    }

    if (open.channels[cmd.to] !== undefined) {
      return yield* new ChannelExists({ code: "channel_exists" });
    }

    const paths = Object.keys(open.channels);
    const under = {
      from: paths.some((path) => path !== cmd.from && path.startsWith(`${cmd.from}/`)),
      to: paths.some((path) => path !== cmd.to && path.startsWith(`${cmd.to}/`)),
    };
    const plan = renamedGrants({
      grants: open.grants,
      from: cmd.from,
      to: cmd.to,
      under,
      nextGrant: open.nextGrant,
    });

    if ("refused" in plan) {
      return yield* new ChannelGranted({
        code: "channel_granted",
        grantId: plan.refused.grantId,
        message: plan.refused.message,
      });
    }

    const createdAt = yield* Clock.currentTimeMillis;

    return [
      new ChannelRenamed({
        from: cmd.from,
        to: cmd.to,
        seq: open.nextSeq,
        actorId: actorId(actor),
        actorName: actor.name,
        ...(actor.profile === undefined ? {} : { profile: actor.profile }),
        createdAt,
        grants: [...plan.grants, ...plan.created],
      }),
    ];
  });
