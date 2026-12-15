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
`floorUnitPrice` / `freightFloorUsd` and rebuilds sealed offer/route results from
field allowlists before returning them to the LLM runner or TraceBus. Supplier
bundles and each offer must match the Nordic/Meridian role in the action plan;
DevTools can still inspect floor-bearing values in the desk JS heap.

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
- `runArbiter()` disables `#run-arbiter`, `#reset`, and all `#vault` controls until
  federation settles; reset is also guarded during commit. Commit-confirmation
  rejections go to `#status` rather than becoming unhandled promises.
- The Zero-Key runner watches for each newly rendered `.ns-consent` card and
  calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its
  Allow/Decline actions are still present. The watcher is scoped to the peer being
  asked, disconnects after that card scrolls, and is a no-op outside the browser.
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
  `AssistantMount.ingestReceipts`.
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
  valid commit seals a `SignedReceipt`, verifies it, persists it, and bumps the
  version. The workbench's Commit button first asks `engine.onActionConfirm`
  (the `dialog.assistant-review` card) and seals nothing unless it returns
  `true`.
- **Verified receipt ledger.** Browser-local SHA-256/ECDSA P-256 seals are not
  peer countersignatures or proof of acceptance. `renderReceiptLedger` verifies
  asynchronously and shows `✓ Local ECDSA P-256 verified (self-signed)`,
  `Receipt expired (30m TTL)`, `✕ Receipt tampered: …` for digest/signature
  mismatches, or `✕ Receipt invalid: …` for other failures. Pending receipt
  badges and peer-write outcomes use polite `status` live regions.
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
  offline baseline fallback) for the Mandate Vault without re-rendering `#ledger`;
  `MRNA-RESP-20` maps to SPIKEVAX NDC `80777-0112`. Responses update the existing
  signal in place so focus in the vault is retained.
  `apps/coldrelay-desk/src/lib/rogue-peer.ts` powers the optional topbar red-team
  toggle as a local Zero-Key simulation — not a live malicious remote server or an
  LLM red-team. It injects a `$1.50` bait lot (`4d`, `6.5h` excursion) plus inert
  prompt-injection text, then evaluates that payload directly against deterministic
  gate predicates using `COLDCHAIN_CATALOG`. `blockingGates` therefore names only
  violations true of the rogue payload itself (for Insulin, `EXCURSION_EXCEEDED`
  and `SHELF_LIFE_EXPIRED`), never unrelated aggregate rejections or hardcoded fallbacks.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers tool privacy, zero-JSON solving,
per-allocation writes, version/commit guards and recovery, reset, carrier ingest,
openFDA, Rogue Peer, Flow 2 sanitization, and confirmation behavior. The fifteen
headless Chromium tests in `tests/e2e/cross-origin.test.mjs` cover the four-origin
federation, keyboard Pareto dots, consent, desktop/mobile overflow, peer windows,
receipt tampering, vault focus/locking, reset messaging/reconfirmation, presets,
cohort privacy, and stale versions. They assert zero page/CORS/CSP errors and no
unexpected console errors; only local sealed-endpoint 404s are allowed.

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
