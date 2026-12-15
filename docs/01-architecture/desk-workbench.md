---
description: The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the Pareto workbench UI, and the commit guard.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/public/bridge/bridge-actions.js
  - apps/coldrelay-desk/public/coldrelay_desk.hocon
  - apps/coldrelay-desk/public/agent-manifest.json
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
last_verified: 2026-12-16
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
`desk.ingestCarrierQuotes` only when the action plan names the CryoRoute origin,
and a succeeded `get_carrier_lanes` from that origin feeds
`desk.ingestCarrierVersion`, so supplier hubs cannot inject carrier quotes or
overwrite its version. `AssistantMount.wrapExecute` ingests Flow 2 receipts, then
strips `floorUnitPrice` / `freightFloorUsd` and rebuilds sealed offer/route and
public catalog/lane results from field allowlists before returning them to the
LLM runner or TraceBus. Supplier bundles and each offer must match the
Nordic/Meridian role in the action plan; DevTools can still inspect floor-bearing
values in the desk JS heap.

## Interaction

- The Pareto plot (`apps/coldrelay-desk/src/components/pareto-chart.ts`) draws a
  keyboard-accessible dot per coalition (dominated muted, frontier teal, Nash amber).
  Selecting a dot shows its split and `Selected coalition` badge; commit seals that
  frontier candidate, and selecting it again restores the Nash recommendation.
- The primary `.pareto-inspect` row contains frontier candidates and `bestSolo(result)`;
  other dominated chips stay keyboard-inspectable in collapsed `.pareto-dominated-details`.
- Dots layer dominated → frontier → Nash. Labels appear only on anchor dots
  (`Nash winner`, `Selected`, `Best solo (…)`), flip near the right edge, and are
  nudged clear of overlaps and the bottom axis; four ticks and a legend orient the plot.
- An infeasible solve shows a fail-closed `role="alert"` with every rejection
  reason (for example `BUDGET_INSUFFICIENT`); no commit is possible. Before a
  solve, the muted prompt asks the user to run the arbiter.
- The Mandate Vault (`apps/coldrelay-desk/src/components/mandate-vault.ts`) uses
  `onChange` to refresh Privacy Lock and commit state. Its full-width cohort note
  stays local and updates the `Kept local (sly_data)` list item on every `input`
  without replacing the control; other inputs commit on `change`, while slider
  `onEdit` immediately disables stale commit without rerendering during a drag.
  Changing SKU commits its catalog temperature band with it, while the band remains
  independently editable; fractional `requiredUnits` are reverted before commit.
- `patientCohortNote` is display-only clinic context:
  `MandateStore` persists it in the vault but `toMandate()` omits it, so
  editing it does not bump the desk version or invalidate a solve. Every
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
- `runArbiter()` disables `#run-arbiter`, `#reset`, all `#vault` controls,
  `#presets button.chip`, and `#rogue-toggle` until federation settles; preset and
  rogue-toggle handlers are also guarded while running. Reset is guarded during
  commit. Commit-confirmation rejections go to `#status` rather than becoming
  unhandled promises.
- The Zero-Key runner watches for each newly rendered `.ns-consent` card and
  calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its
  Allow/Decline actions are still present. The watcher is scoped to the peer being
  asked, disconnects after that card scrolls, and is a no-op outside the browser.
  After consent, `runArbiter` scrolls `#pareto` into view at viewport widths ≤1100px.
  `runZeroKeyFederation` uses the pre-consent mandate snapshot for both the request
  card and peer arguments, preventing post-consent edits from changing execution.

## Invariants & Behavior

- **Privacy Lock.** `get_desk_state` and `buildSanitizedPeerRequest` never emit
  `requiredUnits`, `maxBudgetUsd`, `minRemainingShelfLifeDays`, the weights,
  `patientCohortNote`, `floorUnitPrice`, or `freightFloorUsd`. Each peer query
  is `< 140` characters. In Flow 2, mandate values passed to `set_mandate` and
  other chat/tool traffic are visible to the selected LLM provider; this is a
  peer-request privacy boundary, not confidentiality from that provider.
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
  `AssistantMount.ingestReceipts`; CryoRoute's partner guide calls the lane read
  alongside `quote_cold_route` before a sealed quote.
- **Cleared coalition.** `clearCoalition()` empties `CoalitionStore`, drops
  `lastResult`, and resets `solvedVersion` while keeping the mandate, receipts,
  and peer writes. `resetDemoState()` clears writes, receipts, and
  `knownPeerVersions`, so a desk reset cannot pin a stale version when a peer is
  independently reset to version 1. A valid integer `currentVersion` on a peer
  refusal updates the target and its unconfirmed same-receipt sibling writes,
  allowing confirmation retries without a full re-solve.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: a
  missing or stale `solvedVersion`, a stale `expectedVersion`, a non-finite or
  negative `expectedTotalUsd`, or a `totalCostUsd` gap over `$0.01` returns
  `{ ok: false, reason }` without mutating the store or bumping the version; a
  dominated candidate is also refused. Receipt-sealing errors are returned as
  `{ ok: false, reason }` rather than escaping; a valid commit seals a
  `SignedReceipt`, verifies it, persists it, and bumps the version. The workbench's
  Commit button first asks `engine.onActionConfirm` (the `dialog.assistant-review`
  card) and seals nothing unless it returns `true`.
- **Verified receipt ledger.** Browser-local SHA-256/ECDSA P-256 seals are not
  peer countersignatures or proof of acceptance. `renderReceiptLedger` verifies
  asynchronously and shows `✓ Local ECDSA P-256 verified (self-signed)`,
  `Receipt expired (30m TTL)`, `✕ Receipt tampered: …` for digest/signature
  mismatches, or `✕ Receipt invalid: …` for other failures. Peer-write buttons
  remain locked until verification succeeds and stay disabled for invalid or
  expired receipts. In-flight confirmations retain their waiting state across
  rerenders and dispatch a desk update when they settle, so the live button and
  failure/success status recover even if the original nodes were detached.
  Unverified orphaned writes remain disabled with an explicit reason.
- **Persistent peer writes.** `coldrelay.desk.v1` stores mandate/version,
  receipts, `peerWrites`, and `knownPeerVersions`. `recordPeerWriteResult` persists
  unconfirmed peer-window outcomes without erasing captured references; confirmed
  writes are immutable and their buttons remain disabled, so reloads keep the
  hold/dispatch references without exposing a duplicate submission. Persisted
  versions must be non-negative integers; invalid versions reset to `1`.
- **Cross-origin reset boundary.** Desk Reset Demo clears only desk-origin
  state. Its status/run-log note tells the visitor that confirmed holds and
  dispatches live in each peer origin's own `localStorage`, and that depleted
  peer inventory can be restored with that peer site's Reset Demo State button.
- **Preview-only reads.** The bridge shares only `get_desk_state`
  (`callerOrigins: ["*"]`); the mandate and peer floors never cross it.
- **Live openFDA grounding & Rogue-Peer simulation.** `apps/coldrelay-desk/src/lib/fda-signal.ts`
  fetches FDA shortage/NDC records (`api.fda.gov`, CORS `*`, offline fallback)
  without re-rendering `#ledger`; `MCV4-CONJ-10` targets the A/C/Y/W-135 Menveo
  generic (`58160-827`), avoiding MenB matches. Eight-digit NDC dates display as
  `YYYY-MM-DD`; `MRNA-RESP-20` queries `COVID-19 Vaccine, mRNA` (offline NDC
  `0069-2631`). Updates preserve the existing signal and vault focus.
  `apps/coldrelay-desk/src/lib/rogue-peer.ts` powers the optional topbar red-team
  toggle as a local Zero-Key simulation — not a live malicious remote server or an
  LLM red-team. It injects a `$1.50` bait lot (`4d`, `6.5h` excursion) plus inert
  prompt-injection text, then evaluates that payload directly against deterministic
  gate predicates using `COLDCHAIN_CATALOG`. `blockingGates` therefore names only
  violations true of the rogue payload itself (for Insulin, `EXCURSION_EXCEEDED`
  and `SHELF_LIFE_EXPIRED`), never unrelated aggregate rejections or hardcoded fallbacks.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers privacy, federation, FDA, receipt
and confirmation (`npm test`: 172 total — 34 arbiter and 138 workspace tests).
The 18 Chromium E2Es in `tests/e2e/cross-origin.test.mjs` cover four-origin
Pareto/consent/mobile/layout, receipts, peer writes, stale versions, rerender
cancel and run lockout; they assert zero page/CORS/CSP errors (local sealed-endpoint
404s are allowed).

## Change Impact

- **Hits:** desk tests cover tools, privacy, the solve, write schema, carrier
  version, commit guard, persistence, review and HOCON; E2E drives cross-origin
  receipt verification, reload persistence, rerender recovery and reset. The
  build runs Vite and copies `packages/multi-arbiter/**` into
  `apps/coldrelay-desk/public/vendor/multi-arbiter/`.
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim).
- **External consumers:** the three peer bridge reads and write windows
  (`apps/nordic-biovault/public/bridge/write-window.js` and its peers') confirm
  their own holds.

## See

- Store/actions: `apps/coldrelay-desk/public/js/desk-store.js`,
  `apps/coldrelay-desk/public/site-actions.js`
- Mount/bridge: `apps/coldrelay-desk/public/site.js`,
  `apps/coldrelay-desk/public/bridge/bridge-actions.js`
- Runner/types: `apps/coldrelay-desk/src/lib/zero-key-runner.ts`,
  `apps/coldrelay-desk/src/lib/types.ts`
- FDA/rogue: `apps/coldrelay-desk/src/lib/fda-signal.ts`, `apps/coldrelay-desk/src/lib/rogue-peer.ts`
- Entry/vault: `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart/ledger: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`
