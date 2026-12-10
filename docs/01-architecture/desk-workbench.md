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
- [Interaction](#interaction)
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
first calls `desk.clearCoalition?.()`: every run starts from an empty
`CoalitionStore`, so a peer declined this time, or a new SKU, never solves over
offers and legs packed by a previous run. It then shows a real Consent Card per
peer via `engine.requestConsent` (falling back to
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

`AssistantMount.ingestReceipts` (`apps/coldrelay-desk/public/site.js`) feeds the
same store from the assistant's own tool runs: a succeeded `get_sealed_offers`
calls `desk.ingestSupplierBundle`, a succeeded `quote_cold_route` calls
`desk.ingestCarrierQuotes`, and a succeeded `get_carrier_lanes` (or any result
with a `carrierId` and an integer `version`) calls
`desk.ingestCarrierVersion`, so the LLM path pins the carrier version exactly
like the Zero-Key path.

## Interaction

- The Pareto plot (`apps/coldrelay-desk/src/components/pareto-chart.ts`) draws one dot per coalition:
  dominated dots muted, frontier dots teal, the Nash winner amber. Clicking any
  dot selects it for inspection (`onSelect` → `selectedId`, 4th argument): the
  breakdown then shows the selected coalition's split with a `Selected
  coalition` badge, keeps the Nash recommendation badged and priced, and the
  commit button seals the selected Pareto-frontier coalition instead of the
  Nash winner. Clicking the same dot again returns to the Nash recommendation.
- Dots are drawn in z-order: dominated, then frontier, then the Nash winner on
  top. Permanent `dot-label` text sits only on anchor dots (`Nash winner`,
  `Selected`, `Best solo (…)`), never on every dot. A label flips to end at its
  dot near the right edge, and a label that would collide with an earlier one is
  nudged vertically, kept clear of the bottom axis. Four numeric ticks mark the
  cost and shelf-life range, and a legend sits under the plot.
- An infeasible solve replaces the plot with a fail-closed alert banner
  (`role="alert"`) that names every rejection reason (for example
  `BUDGET_INSUFFICIENT`) and why no coalition cleared; nothing can be committed
  from it. A missing solve still shows the muted
  `Run the coalition arbiter to plot the frontier.` line.
- The Mandate Vault (`apps/coldrelay-desk/src/components/mandate-vault.ts`) takes an `onChange`
  callback that the workbench re-renders on, so the Privacy Lock readout and
  the commit button stay live after an edit. It also carries the
  `Patient cohort note (sly_data only)` text input: the note lives only in the
  vault, is listed under `Kept local (sly_data)`, and never enters a peer
  request. Controls update the desk on `input` but announce on `change`, so
  dragging a slider or typing the note never destroys the control mid-edit.
- Every vault edit bumps the desk version, so a quoted coalition goes stale.
  `ColdRelayDesk` records `solvedVersion` in `solve()` and exposes it on
  `getDeskState()` (`null` after `resetDemoState()`, `clearCoalition()`, or
  before any solve). `apps/coldrelay-desk/src/main.ts` reads it from the desk
  state and disables `#commit-hold` while
  `solvedVersion === null || solvedVersion !== version`, on top of `checkCommit`
  itself. Because the store owns the value, both the Zero-Key button and the
  assistant's `solve_coalition` call enable the button, and any mandate edit or
  commit disables it again.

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
  hardcoded `1`. Both paths feed it: the runner's `get_carrier_lanes` read and
  `AssistantMount.ingestReceipts`.
- **Cleared coalition.** `clearCoalition()` empties the `CoalitionStore`, drops
  `lastResult`, and resets `solvedVersion` to `null` — it keeps the mandate and
  the receipts. `resetDemoState()` also clears `solvedVersion`.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: a
  stale `expectedVersion`, a non-finite or negative `expectedTotalUsd`, or a
  `totalCostUsd` gap over `$0.01` returns `{ ok: false, reason }` without
  mutating the store or bumping the version; a valid commit seals a
  `SignedReceipt`, verifies it, persists it, and bumps the version. The
  workbench's Commit button first asks `engine.onActionConfirm` (the
  `dialog.assistant-review` card) and seals nothing unless it returns `true`.
- **Preview-only reads.** The bridge shares only `get_desk_state`
  (`callerOrigins: ["*"]`); the mandate and peer floors never cross it.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers the four tools, the privacy
lock, the zero-JSON solve, the per-allocation write schema, the carrier-version
fallback, the commit guard (including a `NaN` / infinite total), the
`solvedVersion` staleness rule, the per-run coalition reset, the
`get_carrier_lanes` receipt ingest, the review dialog, and the HOCON rules.
`tests/e2e/cross-origin.test.mjs` (run via `npm run test:e2e`) drives a real
headless Chromium against the four live local origins — consent decline, the
full split-lot coalition through the commit dialog, all three peer write windows
(Nordic `HOLD-NB-*`, Meridian `HOLD-MP-*`, CryoRoute `DISPATCH-CR-*`) on their
own origins, the `Rabies IG` preset (every solo leg breaks the 2h excursion
ceiling, so `CR-MILKRUN-28` splits), the `Ultra-Cold` preset (`CR-MILKRUN-M20`,
`-20C`), a `390x844` phone viewport with zero horizontal overflow, a
`1440x900` desktop run that commits the 64-char SHA-256 digest and asserts no
page overflow, every vault input inside the Mandate Vault, and at most three
anchor labels inside the plot, the
`$100`-budget fail-closed banner with the cohort note kept off the wire, and
stale-version refusal at desk and hub — and is listed in `COVERAGE_GLOBS` in
`scripts/docs-check.py`, so the docs gate tracks it too. Every suite also
asserts zero page errors and zero CORS/CSP console errors.

## Change Impact

- **Hits:** `apps/coldrelay-desk/tests/desk.test.mjs` asserts the four tools, the
  privacy lock, the zero-JSON solve, the per-allocation write schema, the
  carrier-version fallback, the commit guard, the `solvedVersion` staleness rule,
  the per-run coalition reset, the `get_carrier_lanes` receipt ingest, the review
  dialog, and the HOCON rules; `tests/e2e/cross-origin.test.mjs` drives the live
  cross-origin flow;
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
