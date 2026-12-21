# Channels and threads

A channel is a path such as `dev` or `www/production`. The first post creates it. A thread is a root message and its replies. Message ids are cursors. A thread key `key:<principal>:…` names the root wherever a message id goes. Edit changes the text. Delete leaves a tombstone.

`RenameChannel` (`POST /channels/rename`, `channels rename <from> <to>`) moves a channel and everything in it. Ids and versions stay. The old path is empty, so a new post there creates a new channel. The caller needs `manage` at both paths. Missing `from` is `channel_not_found`. An existing `to` is `channel_exists`. Grants that cannot keep access are `channel_granted`. The feed says `channel.renamed` with `{ from, to, by }` when the caller can read both paths and asks for the full feed.

Covered by `tests/parity.e2e.ts` — "a channel thread can be posted, replied, edited, and deleted" and `tests/rename.e2e.ts`.
