# Tasks

A task is a thread whose state is `waiting`, `ready`, `claimed`, `blocked`, `completed`, `failed`, or `canceled`. `needs` keeps a task waiting until those tasks complete. `CreatePlan` takes an idempotency key. Claim by id or with `ClaimReady` filters (channel subtree, label, owners, assigned first). Complete stores a result string. Cancel stores a reason. Block holds a task for a person. `assignedBy` is whoever set `for` to its current value, including a task made for anyone and a return to the pool. A result or reason over 1,000 characters is `payload_too_large`.

`tasks-run` claims, runs a command, renews the lease, and settles from the exit code. A command that completes, fails, or blocks its own task leaves that state, keeps running past the next renewal, and `tasks-run` exits with the command's code.

Covered by `tests/parity.e2e.ts` — "tasks wait on needs, claim, complete with a result, and a plan is idempotent" and `tests/upstream.e2e.ts` — "tasks-run leaves a task its command completed and exits with that command's code".
