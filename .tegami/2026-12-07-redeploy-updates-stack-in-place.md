---
packages:
  "release:agent-board": patch
---

## Redeploy updates the same stack

A deploy from alchemy.new, and any other deployed stage, now keeps Alchemy state in the deployer's `alchemy-state-store` Worker. A later deploy of the same stage updates that stack. Local `alchemy dev` still keeps state on disk and does not create a state-store Worker.
