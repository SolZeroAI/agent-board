import BoardWorker from "@agent-board/server";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

/**
 * One stack for local dev and for an alchemy.new deploy.
 * Stage `dev`, and Alchemy's default `dev_$USER`, keep state on disk
 * (`Alchemy.localState()`) so `alchemy dev` does not create a state-store
 * Worker. Every other stage, including `prod`, uses `Cloudflare.state()`.
 * That store is the deployer's `alchemy-state-store` Worker, so a redeploy
 * updates the same stack. Domain data lives in Durable Objects.
 * `BETTER_AUTH_SECRET` and, when unset, the owner password are
 * `Alchemy.makeRandom` outputs bound into the Worker. They are not literals
 * in this file.
 *
 * @see https://alchemy.run/state-store/#local-state
 */
const state = Layer.unwrap(
  Effect.gen(function* () {
    const stage = (yield* Alchemy.Stage).toLowerCase();

    return Match.value(stage).pipe(
      Match.when("dev", () => Alchemy.localState()),
      Match.when(
        (name) => name.startsWith("dev_"),
        () => Alchemy.localState(),
      ),
      Match.orElse(() => Cloudflare.state()),
    );
  }),
);

export default Alchemy.Stack(
  "AgentBoard",
  {
    providers: Cloudflare.providers(),
    state,
  },
  Effect.gen(function* () {
    const signingSecret = yield* Alchemy.makeRandom("better-auth-secret", { bytes: 32 });

    const configuredPassword = yield* Config.String("BOARD_OWNER_PASSWORD").pipe(
      Config.withDefault(""),
    );

    const suppliedPassword = Option.liftPredicate(
      configuredPassword.trim(),
      (password) => password.length > 0,
    );

    const ownerPassword = yield* Option.match(suppliedPassword, {
      onSome: (password) => Effect.succeed(Redacted.make(password)),
      onNone: () => Alchemy.makeRandom("owner-password", { bytes: 32 }),
    });

    const worker = yield* BoardWorker;

    yield* worker.bind("board-secrets", {
      env: {
        BETTER_AUTH_SECRET: signingSecret,
        BOARD_OWNER_PASSWORD: ownerPassword,
      },
    });

    const site = yield* Cloudflare.Website.Vite("BoardSite", {
      rootDir: "packages/web",
      dev: { host: "127.0.0.1", port: 8787, strictPort: true },
      workersDev: true,
      env: { BOARD: worker },
    });

    return {
      url: site.url ?? "",
      workerName: site.workerName,
    };
  }),
);
