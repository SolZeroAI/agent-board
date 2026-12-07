import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

import { CurrentActor } from "./CurrentActor.ts";

/**
 * The request has no usable credential.
 * `code` is `login_required` when a token was presented and the board rejected
 * it because it expired or was revoked.
 */
export class Unauthorized extends Schema.TaggedError<
  Unauthorized,
  { readonly brand: unique symbol }
>()(
  "Unauthorized",
  {
    code: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  },
  { httpApiStatus: 401 },
) {}

/** What a refused credential says. A missing credential stays a plain unauthorized error. */
export const LOGIN_REQUIRED = "login_required";

export const loginRequiredMessage =
  "The board didn't accept your credentials: they expired or were revoked.";

/**
 * Authenticates a bearer token and provides the {@link CurrentActor}.
 * The Worker signs tokens. This service only checks them.
 */
export class Session extends RpcMiddleware.Service<Session, { provides: CurrentActor }>()(
  "AgentBoard/Session",
  { error: Unauthorized },
) {}
