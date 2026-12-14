---
description: The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the Pareto workbench UI, and the commit guard.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/public/bridge/bridge-actions.js
  - apps/coldrelay-desk/src/**/*.ts
  - apps/coldrelay-desk/src/**/*.css
symbols:
  - ColdRelayDesk
  - MandateStore
  - CoalitionStore
  - buildSanitizedPeerRequest
  - recordPeerWriteResult
  - SiteActions
  - AssistantMount
  - runZeroKeyFederation
  - openPeerConfirmationWindow
  - renderParetoChart
  - renderReceiptLedger
  - renderMandateVault
last_verified: 2026-12-15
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
hold / dispatch result, which the ledger records through `recordPeerWriteResult`.
`runZeroKeyFederation` takes an injectable-transport `deps` argument so the whole
flow runs in unit tests; `openPeerConfirmationWindow` takes none.

`AssistantMount.ingestReceipts` (`apps/coldrelay-desk/public/site.js`) feeds the
same store from the assistant's own tool runs: a succeeded `get_sealed_offers`
calls `desk.ingestSupplierBundle`, a succeeded `quote_cold_route` calls
`desk.ingestCarrierQuotes`, and a succeeded `get_carrier_lanes` (or any result
with a `carrierId` and an integer `version`) calls
`desk.ingestCarrierVersion`, so the LLM path pins the carrier version exactly
like the Zero-Key path.
`AssistantMount.wrapExecute` ingests Flow 2 receipts, then strips
`floorUnitPrice` / `freightFloorUsd` before returning them to the LLM runner or
TraceBus; DevTools can still inspect floor-bearing values in the desk JS heap.

## Interaction

- The Pareto plot (`apps/coldrelay-desk/src/components/pareto-chart.ts`) draws one dot per coalition:
  dominated dots muted, frontier dots teal, the Nash winner amber. Every dot is
  keyboard-accessible (`tabindex="0"`, `role="button"`, an `aria-label`, Enter/Space)
  as well as clickable. Selecting one (`onSelect` → `selectedId`, 4th argument)
  shows its split with a `Selected coalition` badge, keeps the Nash recommendation
  badged and priced, and makes commit seal that frontier coalition; activating the
  same dot again returns to the Nash recommendation.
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
  vault, is listed under `Kept local (sly_data)`, spans the full vault grid width
  (`vault-field-wide`, `grid-column: 1 / -1`) so its placeholder is readable, and
  never enters a peer request. Controls update on `input` but announce on `change`, so dragging
  a slider or typing the note never destroys the control mid-edit; solver-affecting movement also
  calls the lightweight `onEdit` sync so `#commit-hold` disables immediately without re-rendering mid-drag.
- `patientCohortNote` and `clinicName` are display-only clinic context:
  `MandateStore` persists them in the vault but `toMandate()` omits them, so
  editing them does not bump the desk version or invalidate a solve. Every
  solver-affecting vault edit still bumps the version, as does peer-offer
  ingest or a commit. `ColdRelayDesk` records `solvedVersion` in `solve()` and
  exposes it on `getDeskState()` (`null` after `resetDemoState()`,
  `clearCoalition()`, or before any solve). `apps/coldrelay-desk/src/main.ts`
  disables `#commit-hold` while
  `solvedVersion === null || solvedVersion !== version`, and `checkCommit`
  itself fails closed on the same condition, so a caller cannot bypass staleness
  by reading the new current version after an edit. Because the store owns the
  value, both the Zero-Key button and the assistant's `solve_coalition` call
  enable the button, and any solver-affecting edit or commit disables it again.
- `runArbiter()` disables `#run-arbiter` while one federation is in flight, so
  a double-click cannot interleave concurrent consent/read/solve runs. The
  commit handler catches an `engine.onActionConfirm` rejection and writes it to
  `#status` instead of producing an unhandled promise rejection.
- The Zero-Key runner watches for each newly rendered `.ns-consent` card and
  calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its
  Allow/Decline actions are still present. The watcher is scoped to the peer being
  asked, disconnects after that card scrolls, and is a no-op outside the browser.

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
- **Cleared coalition.** `clearCoalition()` empties `CoalitionStore`, drops
  `lastResult`, and resets `solvedVersion` while keeping the mandate, receipts,
  and peer writes. `resetDemoState()` clears writes and receipts but preserves
  `knownPeerVersions`: desk reset cannot clear peer `localStorage`, and forgetting
  their versions would make later confirmations appear stale.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: a
  missing or stale `solvedVersion`, a stale `expectedVersion`, a non-finite or
  negative `expectedTotalUsd`, or a `totalCostUsd` gap over `$0.01` returns
  `{ ok: false, reason }` without mutating the store or bumping the version; a
  valid commit seals a `SignedReceipt`, verifies it, persists it, and bumps the
  version. The workbench's Commit button first asks `engine.onActionConfirm`
  (the `dialog.assistant-review` card) and seals nothing unless it returns
  `true`.
- **Verified receipt ledger.** Receipts are browser-local SHA-256 + ephemeral
  ECDSA P-256 tamper-evident seals, not peer countersignatures or proof of peer
  acceptance. `renderReceiptLedger` never assumes validity: it renders a pending
  badge, asynchronously calls `verifyCoalitionReceipt`, and only then shows
  `✓ ECDSA P-256 verified`; tampering, wrong algorithms, malformed key/signature
  material, malformed or expired `expiresAt`, and WebCrypto failures render
  `✕ Receipt invalid: …` instead of breaking the ledger.
- **Persistent peer writes.** `coldrelay.desk.v1` stores mandate/version,
  receipts, `peerWrites`, and `knownPeerVersions`. `recordPeerWriteResult` persists
  each peer-window outcome without erasing captured references, so reloads keep
  confirmation buttons and hold/dispatch references.
- **Cross-origin reset boundary.** Desk Reset Demo clears only desk-origin
  state. Its status/run-log note tells the visitor that confirmed holds and
  dispatches live in each peer origin's own `localStorage`, and that depleted
  peer inventory can be restored with that peer site's Reset Demo State button.
- **Preview-only reads.** The bridge shares only `get_desk_state`
  (`callerOrigins: ["*"]`); the mandate and peer floors never cross it.
- **Live openFDA grounding & Rogue-Peer simulation.** `apps/coldrelay-desk/src/lib/fda-signal.ts`
  fetches live U.S. FDA Drug Shortages and NDC records (`api.fda.gov`, CORS `*`,
  offline baseline fallback) for the Mandate Vault without re-rendering `#ledger`.
  `apps/coldrelay-desk/src/lib/rogue-peer.ts` powers the optional topbar red-team
  toggle as a local Zero-Key simulation — not a live malicious remote server or an
  LLM red-team. It injects a `$1.50` bait lot (`4d`, `6.5h` excursion) plus inert
  prompt-injection text, then evaluates that payload directly against deterministic
  gate predicates using `COLDCHAIN_CATALOG`. `blockingGates` therefore names only
  violations true of the rogue payload itself (for Insulin, `EXCURSION_EXCEEDED`
  and `SHELF_LIFE_EXPIRED`), never unrelated aggregate rejections or hardcoded fallbacks.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers desk tools/privacy, zero-JSON
solving, per-allocation writes, carrier-version and commit guards, staleness and
peer-write persistence, per-run reset, carrier ingest, openFDA and rogue-peer
handling, review/HOCON behavior, and `knownPeerVersions` preservation on reset.
`tests/e2e/cross-origin.test.mjs` (`npm run test:e2e`) runs thirteen headless Chromium
suites across the four local origins: Rogue Peer and openFDA signal, keyboard Pareto
dots, consent-card scroll, `1440x900` and `390x844` zero-overflow, peer write windows
with reload-persisted references, receipt-tamper invalidation, cohort-note staleness,
review-error status, the in-flight arbiter guard, reset-boundary messaging, extra
presets, a `$100` fail-closed `sly_data` wire audit, and stale-version refusal. The
suite asserts zero page/CORS/CSP errors and zero unexpected console errors, allowing
only local dev-cluster 404s for `/api/sealed-offers` and `/api/sealed-routes`.

## Change Impact

- **Hits:** `apps/coldrelay-desk/tests/desk.test.mjs` asserts the four tools, the
  privacy lock, the zero-JSON solve, the per-allocation write schema, the
  carrier-version fallback, the commit guard, the display-only/solver
  `solvedVersion` rule, peer-write persistence, the per-run coalition reset,
  the `get_carrier_lanes` receipt ingest, the review dialog, and the HOCON
  rules; `tests/e2e/cross-origin.test.mjs` drives the live cross-origin flow,
  including receipt verification, reload persistence, and reset messaging;
  `scripts/build-all.mjs` runs the Vite build and the prebuild vendor copy.
- **Hits:** `packages/multi-arbiter/**` is rebuilt and copied into
  `apps/coldrelay-desk/public/vendor/multi-arbiter/` by the prebuild step.
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim).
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
- openFDA signal: `apps/coldrelay-desk/src/lib/fda-signal.ts`
- Rogue peer red-team: `apps/coldrelay-desk/src/lib/rogue-peer.ts`
- Entry: `apps/coldrelay-desk/src/main.ts`
- Vault: `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart: `apps/coldrelay-desk/src/components/pareto-chart.ts`
- Ledger: `apps/coldrelay-desk/src/components/receipt-ledger.ts`
