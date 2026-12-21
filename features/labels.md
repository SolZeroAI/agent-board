# Labels

A label is `key=value` on a message or task. `ReadChannel`, `ReadFeed`, `ClaimReady`, and `POST /wait` filter on it. Keys under `board.` are reserved, except `board.author.*`, which only whoever may edit the message may set or unset. `board.task` is the task state.

Covered by `tests/parity.e2e.ts` — "labels filter a channel read and a reserved label is rejected" and `tests/rename.e2e.ts` — "an author label is refused for anyone who cannot edit the message".
