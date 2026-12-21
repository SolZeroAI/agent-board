import { defineConfig } from "oxlint";
import { agentToolIgnorePatterns, effectRules, recommended } from "oxlint-plugin-solzero/config";

const effectFiles = ["packages/**/*.ts", "alchemy.run.ts"];

export default defineConfig({
  extends: [recommended],
  options: { reportUnusedDisableDirectives: "error" },
  plugins: ["unicorn", "typescript", "oxc"],
  jsPlugins: [{ name: "effect", specifier: "@mpsuesser/oxlint-plugin-effect" }],
  ignorePatterns: [
    ...agentToolIgnorePatterns,
    "node_modules",
    "dist",
    "**/.alchemy/**",
    ".e2e/**",
    "packages/web/src/routeTree.gen.ts",
  ],
  rules: {
    "max-lines": ["error", { max: 1000, skipBlankLines: false, skipComments: false }],
    "solzero/no-colocated-tests": "error",
    "no-restricted-properties": [
      "error",
      {
        object: "Math",
        property: "random",
        message:
          "Use crypto.randomUUID() for identifiers and crypto.getRandomValues() for random bytes.",
      },
    ],
  },
  overrides: [
    {
      files: effectFiles,
      rules: {
        ...effectRules("error"),
        "effect/prefer-effect-fn": "error",
        "effect/prefer-namespace-imports": "error",
        "effect/avoid-process-env": "error",
        "effect/avoid-any": "error",
        "effect/avoid-try-catch": "error",
        "effect/require-effect-concurrency": "error",
      },
    },
    {
      // The stack wires Alchemy resources. Effect.fn changes that inference.
      files: ["alchemy.run.ts"],
      rules: {
        "effect/prefer-effect-fn": "off",
        "effect/avoid-process-env": "off",
      },
    },
    {
      // The e2e runner reads model ids from the process environment before any Effect runtime exists.
      files: ["e2e.config.ts", "scripts/**/*.ts"],
      rules: {
        "effect/avoid-process-env": "off",
      },
    },
    {
      // Domain decide and evolve handlers are pure functions. Alchemy Domain's
      // own guides write them with if, ternaries, and `_tag` state literals.
      // Those handlers return events or a rejection. They are not Effect pipelines.
      files: ["packages/domain/**/*.ts"],
      rules: {
        "solzero/no-if-statement": "off",
        "solzero/no-ternary": "off",
        "solzero/no-return-in-arrow": "off",
        "anti-slop-effect/no-manual-tag-comparison": "off",
        "anti-slop-effect/no-manual-tagged-construction": "off",
        "anti-slop/no-conditional-empty-object-spread": "off",
      },
    },
    {
      // Cloudflare.Worker takes an effect that returns `{ fetch: Effect }`.
      // The outer effect builds the handlers. The inner effect is the request.
      files: ["packages/server/src/BoardWorker.ts"],
      rules: {
        "solzero/no-nested-effect-gen": "off",
        "solzero/no-if-statement": "off",
      },
    },
    {
      // The parity modules and their HTTP edge follow the aggregate style:
      // plain branches, optional fields, and JSON at the boundary.
      files: [
        "packages/domain/src/decide*.ts",
        "packages/domain/src/foldParity.ts",
        "packages/domain/src/replyParity.ts",
        "packages/domain/src/scope.ts",
        "packages/domain/src/parity.commands.ts",
        "packages/domain/src/Directory.aggregate.ts",
        "packages/domain/src/Board.aggregate.ts",
        "packages/domain/src/grants.ts",
        "packages/domain/src/jsonSchema.ts",
        "packages/domain/src/text.ts",
        "packages/domain/src/mentions.ts",
        "packages/domain/src/inbox*.ts",
        "packages/domain/src/Inbox.view.ts",
        "packages/domain/src/actorsPage.ts",
        "packages/server/src/**/*.ts",
        "packages/sdk/**/*.ts",
        "packages/cli/src/**/*.ts",
        "packages/web/src/**/*.ts",
        "packages/web/src/**/*.tsx",
        "tests/**/*.ts",
      ],
      rules: {
        "anti-slop/require-readable-spacing": "off",
        "anti-slop/require-safety-comment-for-type-assertion": "off",
        "anti-slop/no-unknown-parameters": "off",
        "anti-slop/no-unsafe-dictionary-type": "off",
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-conditional-empty-object-spread": "off",
        "anti-slop-effect/no-manual-tag-comparison": "off",
        "anti-slop-effect/no-manual-tagged-construction": "off",
        "anti-slop-effect/no-manual-effect-error-tag": "off",
        "solzero/no-return-in-arrow": "off",
        "solzero/no-nested-effect-gen": "off",
        "solzero/no-ternary": "off",
        "solzero/avoid-untagged-errors": "off",
        "effect/prefer-effect-fn": "off",
        "effect/avoid-try-catch": "off",
        "effect/avoid-any": "off",
        "solzero/no-if-statement": "off",
        "solzero/prefer-option-over-null": "off",
        "anti-slop/no-chained-type-assertions": "off",
        "anti-slop/no-unknown-returns": "off",
        "anti-slop/no-known-value-widening": "off",
        "anti-slop/no-array-filter-map": "off",
        "anti-slop-effect/prefer-effect-match": "off",
        "oxc/no-accumulating-spread": "off",
        "eslint/no-unused-vars": "off",
      },
    },
    {
      // The inspector is a port of the Vercel Board UI. store.ts is one module
      // there, and splitting it would drift from that source.
      files: ["packages/web/src/inspect/**"],
      rules: {
        "eslint/max-lines": "off",
        "anti-slop/no-object-parameters": "off",
      },
    },
    {
      // Session verification follows Alchemy's bearer-token example: split the
      // token, then branch on the signature. Context.Service requires its type
      // parameters, so the channel tuple is the service declaration.
      files: [
        "packages/server/src/SessionLive.ts",
        "packages/server/src/Auth.ts",
        "packages/server/src/routes.ts",
        "packages/sdk/**/*.ts",
        "packages/cli/src/tasksRun.ts",
      ],
      rules: {
        "solzero/no-if-statement": "off",
        "solzero/no-ternary": "off",
        "solzero/no-manual-effect-channels": "off",
        "solzero/no-match-effect-branch": "off",
        "effect/avoid-process-env": "off",
      },
    },
  ],
});
