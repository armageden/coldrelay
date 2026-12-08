---
description: The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the Pareto workbench UI, and the commit guard.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/public/bridge/bridge-actions.js
  - apps/coldrelay-desk/src/**/*.ts
symbols:
  - ColdRelayDesk
  - MandateStore
  - CoalitionStore
  - buildSanitizedPeerRequest
  - SiteActions
  - AssistantMount
  - runZeroKeyFederation
  - openPeerConfirmationWindow
  - renderParetoChart
  - renderReceiptLedger
  - renderMandateVault
last_verified: 2026-12-10
---

**Back:** [00-overview](./00-overview.md)

# Desk Workbench

`coldrelay-desk` is the buyer-side origin: a Vite/TypeScript workbench that holds the
private mandate, reads the three peers, solves the split-lot coalition, and commits a
sealed hold. It is the only origin with `hasViteBuild: true`.

## Contents

- [One shared store](#one-shared-store)
- [Zero-Key federation](#zero-key-federation)
- [Invariants & Behavior](#invariants-behavior)
- [Tests](#tests)
- [Change Impact](#change-impact)

## One shared store

`ColdRelayDesk` (in `apps/coldrelay-desk/public/js/desk-store.js`) wraps a
`MandateStore` (the `sly_data` vault) and a `CoalitionStore` (the packed peer
offers). The page script (`apps/coldrelay-desk/public/site.js`), the assistant's
own actions (`apps/coldrelay-desk/public/site-actions.js`), the bridge
(`apps/coldrelay-desk/public/bridge/bridge-actions.js`), and the bundled
workbench all import the same `apps/coldrelay-desk/public/js/desk-store.js` from
one exact, unhashed URL, so they share one instance. The `prebuild` step vendors
`@open-agentic/multi-arbiter` into
`apps/coldrelay-desk/public/vendor/multi-arbiter/index.js`; the desk store module
imports it there, so the browser never resolves a bare npm import and Vite never
bundles a second copy.

## Zero-Key federation

`runZeroKeyFederation` (in `apps/coldrelay-desk/src/lib/zero-key-runner.ts`)
shows a real Consent Card per peer via `engine.requestConsent` (falling back to
`engine.onConsent`) with the runtime's network-consent payload
(`kind: 'network'`, `peerLabel`, `peerOrigin`, `requestText`, and a zero-cost
`est`). On "Decline" it never fetches that peer's manifest or bridge; on
"Allow"/"Always allow" it fetches the peer's agent manifest (the
agent-manifest.json at the origin root, for example
`apps/nordic-biovault/public/agent-manifest.json`), connects the hidden-iframe
`ActionBridgeClient`, invokes `get_sealed_offers` (hubs) or
`quote_cold_route` (carrier), and packs the result into the desk. On the same
open carrier connection it also calls `get_carrier_lanes`
(`{ tempBand }`) and records the carrier's own version through
`desk.ingestCarrierVersion`. Every `client.request('execute', …)` carries a
fresh `crypto.randomUUID()` `requestId`. `openPeerConfirmationWindow` opens each
peer's own `write-window` popup inside a click handler and captures its
hold / dispatch code. Both functions take an injectable-transport `deps`
argument so the whole flow runs in unit tests.

## Invariants & Behavior

- **Privacy Lock.** `get_desk_state` and `buildSanitizedPeerRequest` never emit
  `maxBudgetUsd`, `minRemainingShelfLifeDays`, the weights, `patientCohortNote`,
  `floorUnitPrice`, or `freightFloorUsd`. Each peer query is `< 140` characters.
- **Zero-JSON echoing.** `solve_coalition` takes no arguments; the peer offers
  live in `CoalitionStore`. With no peer offers it fails closed with a reason.
- **One write per allocation.** `peerWritesFor` emits exactly one
  `place_lot_hold` per allocation row — the peer schema takes a single lot —
  with only the schema keys (`lotId`, `units`, `agreedUnitPrice`,
  `mandateHash`, `expectedVersion`, `expectedTotalUsd`), never an `allocations`
  array, plus one `book_cold_dispatch` for the carrier. `expectedTotalUsd` is
  `round2(units × agreedUnitPrice)` per row.
- **Carrier version.** `CoalitionStore` tracks the carrier's own version
  (`ingestCarrierVersion` / `carrierVersion`, `1` before any carrier read) so
  the `book_cold_dispatch` write fails closed on a stale carrier instead of a
  hardcoded `1`.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: a
  stale `expectedVersion` or a `totalCostUsd` gap over `$0.01` returns
  `{ ok: false, reason }` without mutating; a valid commit seals a
  `SignedReceipt`, verifies it, persists it, and bumps the version. The
  workbench's Commit button first asks `engine.onActionConfirm` (the
  `dialog.assistant-review` card) and seals nothing unless it returns `true`.
- **Preview-only reads.** The bridge shares only `get_desk_state`
  (`callerOrigins: ["*"]`); the mandate and peer floors never cross it.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers the four tools, the privacy
lock, the zero-JSON solve, the per-allocation write schema, the carrier-version
fallback, the commit guard, the review dialog, and the HOCON rules.
`tests/e2e/cross-origin.test.mjs` (run via `npm run test:e2e`) drives a real
headless Chromium against the four live local origins and is listed in
`COVERAGE_GLOBS` in `scripts/docs-check.py`, so the docs gate tracks it too.

## Change Impact

- **Hits:** `apps/coldrelay-desk/tests/desk.test.mjs` asserts the four tools, the
  privacy lock, the zero-JSON solve, the per-allocation write schema, the
  carrier-version fallback, the commit guard, the review dialog, and the HOCON
  rules; `tests/e2e/cross-origin.test.mjs` drives the live cross-origin flow;
  `scripts/build-all.mjs` runs the Vite build and the prebuild vendor copy.
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim),
  `packages/multi-arbiter/**` (vendored read-only into
  `apps/coldrelay-desk/public/vendor/multi-arbiter/index.js`).
- **External consumers:** the three peer origins answer the desk's bridge reads,
  and each peer's write window
  (`apps/nordic-biovault/public/bridge/write-window.js` and its peers') confirms
  its own hold.

## See

- Store: `apps/coldrelay-desk/public/js/desk-store.js`
- Actions: `apps/coldrelay-desk/public/site-actions.js`
- Mount: `apps/coldrelay-desk/public/site.js`
- Bridge: `apps/coldrelay-desk/public/bridge/bridge-actions.js`
- Runner: `apps/coldrelay-desk/src/lib/zero-key-runner.ts`
- Types: `apps/coldrelay-desk/src/lib/types.ts`
- Entry: `apps/coldrelay-desk/src/main.ts`
- Vault: `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart: `apps/coldrelay-desk/src/components/pareto-chart.ts`
- Ledger: `apps/coldrelay-desk/src/components/receipt-ledger.ts`
