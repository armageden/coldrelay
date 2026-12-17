---
description: The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the Pareto workbench UI, and the commit guard.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/public/coldrelay_desk.hocon
  - apps/coldrelay-desk/public/agent-manifest.json
  - apps/coldrelay-desk/src/**/*.ts
  - apps/coldrelay-desk/src/**/*.css
  - apps/coldrelay-desk/src/lib/receipt-write-binding.ts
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
  - hasInFlightWrites
  - writeMatchesReceipt
  - writesMatchReceipt
last_verified: 2026-12-17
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
offers). The page script, assistant actions, and bundled workbench all
import the same exact, unhashed `apps/coldrelay-desk/public/js/desk-store.js` URL,
so they share one instance. The `prebuild` step vendors `@open-agentic/multi-arbiter` into
`apps/coldrelay-desk/public/vendor/multi-arbiter/index.js`; the desk store imports
it there, so the browser never resolves a bare npm import and Vite never bundles
a second copy.

## Zero-Key federation

`runZeroKeyFederation` (in `apps/coldrelay-desk/src/lib/zero-key-runner.ts`)
first calls `desk.clearCoalition?.()`: every run starts from an empty
`CoalitionStore`, so a peer declined this time, or a new SKU, never solves over
offers and legs packed by a previous run. It then shows a real Consent Card per
peer via `engine.requestConsent` (falling back to
`engine.onConsent`) with the runtime's network-consent payload
(`kind: 'network'`, `peerLabel`, `peerOrigin`, `requestText`, and a zero-cost
`est`). When neither consent callback exists the run fails closed and treats the
peer as declined. On "Decline" it never fetches that peer's manifest or bridge; on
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
LLM runner or TraceBus; a missing or unknown action returns a `null` result, and
peer write results are reduced to an allowlist (`ok`, codes, versions); peer-supplied reason text is dropped rather than passed through.
Supplier bundles and each offer must match the
Nordic/Meridian role in the action plan; DevTools can still inspect floor-bearing
values in the desk JS heap.

Flow 2 also installs runtime guards after boot (`AssistantMount.installFlow2Guards`):
network consent cards and remote session requests use the same fixed
`buildSanitizedPeerRequest` line as Zero-Key (unknown origins/refs fail closed);
remote action definitions for the known bridge actions are replaced with trusted
descriptions/schemas (unknown remote actions are withheld); and peer-origin error
text in tool receipts becomes a generic message so the model never receives
arbitrary peer-controlled error strings. Peer agent instructions and returned
content remain untrusted data.

`resetPeerDemoStates` (`apps/coldrelay-desk/src/lib/zero-key-runner.ts`) calls each
peer's desk-only `reset_demo_state` bridge action during `Reset Demo`, clearing both
desk and peer browser-local state. If a peer is unreachable, the desk reports it and
offers the peer's own Reset Demo State button.

`normalizeWeights` uses deterministic millionth allocation, keeping all four weights
non-negative with an exact sum of 1 for adversarial decimal inputs.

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
  The delta states all four objectives (cost, shelf-life, transit, thermal);
  a solo Nash winner gets a single-hub note instead of a self-comparison.
- An infeasible solve shows a fail-closed `role="alert"` with every rejection
  reason (for example `BUDGET_INSUFFICIENT` or `INPUT_LIMIT_EXCEEDED`); no commit
  is possible. Before a solve, the muted prompt asks the user to run the arbiter.
  The Pareto DOM renderer keeps winner/frontier/best-solo plus at most 80 dots and
  60 dominated chips, showing a `showing N of M` summary for truncated sets.
- The Mandate Vault (`apps/coldrelay-desk/src/components/mandate-vault.ts`) uses
  `onChange` to refresh Privacy Lock and commit state. Its full-width cohort note
  stays local and updates the `Kept local (sly_data)` list item on every `input`
  without replacing the control; other inputs commit on `change`, while slider
  `onEdit` immediately disables stale commit without rerendering during a drag.
  Changing SKU commits its catalog temperature band with it, while the band remains
  independently editable; fractional `requiredUnits`, `minRemainingShelfLifeDays`,
  or `maxTransitHours` are reverted before commit, matching the peer integer schemas.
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
  commit, during reset, and while a peer confirmation popup is in flight:
  `hasInFlightWrites()` drives `#reset` through a `coldrelay:inflight` event, and
  reset guards plus `syncResetButton()` refuse while a write is pending. If the
  runtime fails to boot, the status names the failure and `#run-arbiter` stays
  disabled with a reload hint instead of claiming the workbench still works.
  Commit-confirmation rejections go to `#status` rather than becoming
  unhandled promises.
- The Zero-Key runner watches for each newly rendered `.ns-consent` card and
  calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its
  Allow/Decline actions are still present. The watcher is scoped to the peer being
  asked, disconnects after that card scrolls, and is a no-op outside the browser.
  After consent, `runArbiter` scrolls `#pareto` into view at viewport widths ≤1100px.
  `runZeroKeyFederation` uses the pre-consent mandate snapshot for both the request
  card and peer arguments, preventing post-consent edits from changing execution.

## Invariants & Behavior

- **Privacy Lock.** The local `get_desk_state` tool returns the mandate's
  `requiredUnits` to the same-origin assistant, but the bridge-free desk surface
  never emits units, budget, shelf-life, weights, `patientCohortNote`, or peer
  floors, and `buildSanitizedPeerRequest` omits them too; each peer query is
  `< 140` characters. Flow 2 consent and remote session text are rewritten to the
  same line before peer contact. Every solve salts `mandateHash`, hiding
  units/transit from the peer id; `wCost` stays inferable from the accepted price.
  Flow 2 `set_mandate` values and chat still reach the provider: the sanitized peer
  request is a peer-request boundary, not privacy from the provider.
- **Zero-JSON echoing.** `solve_coalition` takes no arguments; the peer offers
  live in `CoalitionStore`. With no peer offers it fails closed with a reason.
- **One write per allocation.** `peerWritesFor` emits one `place_lot_hold` per
  allocation row — with only `lotId`, `units`, `agreedUnitPrice`, `mandateHash`,
  `expectedVersion`, `expectedTotalUsd` — plus one `book_cold_dispatch`; each
  `expectedTotalUsd` is `round2(units × agreedUnitPrice)`. Peer ingest rejects a
  bundle of more than 16 offers or a quote list of more than 16 quotes (matching
  the solver's 32-total-offer/16-carrier limits), and accepts only lot/hub/leg IDs
  matching `^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$`.
- **Carrier version.** `CoalitionStore` tracks the carrier's own version (`1`
  before any read), fed by `get_carrier_lanes` and `AssistantMount.ingestReceipts`,
  so `book_cold_dispatch` fails closed on a stale carrier.
- **Cleared coalition.** `clearCoalition()` empties `CoalitionStore`, drops
  `lastResult`, and resets `solvedVersion` while keeping the mandate, receipts,
  and peer writes. `resetDemoState()` also clears writes, receipts, and
  `knownPeerVersions`, so a reset cannot pin a stale peer version. A valid integer
  `currentVersion` on a refusal updates the target and its unconfirmed siblings for retry.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: a
  missing or stale `solvedVersion`, a stale `expectedVersion`, a non-finite or
  negative `expectedTotalUsd`, a `totalCostUsd` gap over `$0.01`, or a dominated
  candidate returns `{ ok: false, reason }` without mutating or bumping. An
  in-flight mutex rejects an overlapping commit, and the Run/Commit UI guards
  disable their controls while a run or commit is pending. Sealing errors stay
  returned, and a valid commit seals, verifies, persists, and bumps. The Commit
  button asks `engine.onActionConfirm` and seals nothing unless it returns `true`.
- **Verified receipt ledger.** Browser-local SHA-256/ECDSA P-256 seals are not
  peer countersignatures or proof of acceptance. `renderReceiptLedger` shows
  `✓ Local ECDSA P-256 verified (self-signed)`, `Receipt expired (30m TTL)`, or
  `✕ Receipt tampered/invalid: …`. Peer-write buttons stay locked until
  verification succeeds and stay disabled for invalid or expired receipts.
  In-flight confirmations survive rerenders and dispatch a desk update when they
  settle. Unverified orphaned writes remain disabled with an explicit reason.
- **Receipt-to-write binding.** `writeMatchesReceipt` / `writesMatchReceipt`
  (`apps/coldrelay-desk/src/lib/receipt-write-binding.ts`) rebind every write to
  the signed payload (hub/lot/units/cent price/mandateHash/request per hold,
  leg/freight for the dispatch, exactly one hold per allocation plus one
  dispatch). `args.expectedVersion` is intentionally not receipt-bound because it
  advances after a sibling hold confirms; the peer independently rejects stale
  versions. Any mismatch in the bound fields paints the tampered badge and
  disables every `.peer-button`; the click handler re-checks binding plus live
  expiry/signature before `openWindow(write)`.
- **Persistent peer writes.** `coldrelay.desk.v1` stores mandate/version,
  receipts, `peerWrites`, and `knownPeerVersions`. `recordPeerWriteResult` keeps
  unconfirmed outcomes and captured references; confirmed writes stay immutable
  and disabled; detached results still advance `knownPeerVersions`; and an
  `outcome unknown` refusal never rewrites `expectedVersion` (invalid versions reset to `1`).
- **Four-origin reset.** Desk Reset Demo clears desk state and calls each peer's
  `reset_demo_state` administrative bridge action through its hidden bridge; success
  reports all four origins reset, while failures list only the unreachable peer links.
- **Desk exposes no bridge actions.** The desk has no public bridge action module;
  its own actions are local-only `apps/coldrelay-desk/public/site-actions.js` tools
  and cross-origin callers get an empty bridge catalog.
- **Live openFDA grounding & Rogue-Peer simulation.** `apps/coldrelay-desk/src/lib/fda-signal.ts`
  fetches FDA shortage/NDC records (`api.fda.gov`, CORS `*`, offline fallback)
  without re-rendering `#ledger`; `MCV4-CONJ-10` targets the A/C/Y/W-135 Menveo
  generic (`58160-827`), avoiding MenB matches. Eight-digit NDC dates display as
  `YYYY-MM-DD`; `MRNA-RESP-20` queries `COVID-19 Vaccine, mRNA` (offline NDC
  `0069-2631`). Updates preserve the existing signal and vault focus.
  `apps/coldrelay-desk/src/lib/rogue-peer.ts` powers the optional topbar red-team
  toggle as a local Zero-Key simulation — not a live malicious remote server or an
  LLM red-team. It injects a `$1.50` bait lot (`4d`, `6.5h` excursion) plus inert
  injection text, then evaluates it against deterministic `COLDCHAIN_CATALOG` gate
  predicates; `blockingGates` names only violations true of the rogue payload.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers privacy, federation, FDA, receipt
binding and confirmation; additional desk test files cover Flow 2 privacy guards,
Pareto render bounds, receipt-write binding, and peer demo reset
(`npm test`: 228 total — 48 arbiter and 180 workspace tests).
The 19 local Chromium E2Es in `tests/e2e/cross-origin.test.mjs` cover four-origin
Pareto/consent/mobile/layout, receipts, tampered write binding, peer writes, stale
versions, rerender cancel, the in-flight reset lock, run lockout, and
confirm-all → Reset Demo → repeat-run restoration; they assert zero page/CORS/CSP
errors (local sealed-endpoint 404s are allowed).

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

- Store/actions: `apps/coldrelay-desk/public/js/desk-store.js`, `apps/coldrelay-desk/public/site-actions.js`
- Mount: `apps/coldrelay-desk/public/site.js`
- Runner/types: `apps/coldrelay-desk/src/lib/zero-key-runner.ts`, `apps/coldrelay-desk/src/lib/types.ts`
- FDA/rogue: `apps/coldrelay-desk/src/lib/fda-signal.ts`, `apps/coldrelay-desk/src/lib/rogue-peer.ts`
- Entry/vault: `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart/ledger: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`
