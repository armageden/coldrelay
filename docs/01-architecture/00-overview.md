---
description: Architecture references for ColdRelay's four-origin system.
universe: live
covers:
  - docs/01-architecture/*.md
last_verified: 2026-12-08
---

# Architecture

Reference pages describing how ColdRelay's parts fit together and which
invariants must hold.

## Contents

<!-- AUTO-INDEX:START -->
| Page | Universe | Summary |
|---|---|---|
| [Desk UI](./desk-ui.md) | `live` | Desk workbench UI: cold-chain manifest visual system, first-run guidance, Pareto chart, Mandate Vault, Receipt Ledger, and accessibility/layout invariants. |
| [Desk Workbench](./desk-workbench.md) | `live` | The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the commit guard, and privacy invariants. |
| [System Topology](./system-topology.md) | `live` | Four-distinct-origin topology plus the origin resolver and `_headers` builder in scripts/origins.mjs. |
<!-- AUTO-INDEX:END -->
