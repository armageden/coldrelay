---
description: The ColdRelay desk workbench: one shared desk store, the Zero-Key federated runner, the commit guard, and privacy invariants.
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
  - NadacBenchmark
  - fetchNadacBenchmark
  - getCachedNadacBenchmark
last_verified: 2026-12-24
---

**Back:** [00-overview](./00-overview.md)

# Desk Workbench

`coldrelay-desk` is the buyer-side origin: a Vite/TypeScript workbench that holds the private mandate, reads the three peers, solves the split-lot coalition, and commits a sealed hold. It is the only origin with `hasViteBuild: true`.

## Contents

- [One shared store](#one-shared-store)
- [Zero-Key federation](#zero-key-federation)
- [Invariants & Behavior](#invariants-behavior)
- [Tests](#tests)
- [Change Impact](#change-impact)

## One shared store

`ColdRelayDesk` (`apps/coldrelay-desk/public/js/desk-store.js`) wraps a `MandateStore` (the `sly_data` vault) and a `CoalitionStore` (packed peer offers). The page script, assistant actions, and bundled workbench import the same exact, unhashed `apps/coldrelay-desk/public/js/desk-store.js` URL, sharing one instance. The `prebuild` step vendors `@open-agentic/multi-arbiter` into `apps/coldrelay-desk/public/vendor/multi-arbiter/index.js`; the store imports it there, so the browser never resolves a bare npm import and Vite never bundles a second copy.

## Zero-Key federation

`runZeroKeyFederation` (`apps/coldrelay-desk/src/lib/zero-key-runner.ts`) first calls `desk.clearCoalition?.()`: every run starts from an empty `CoalitionStore`, so a declined peer or new SKU never solves over previous offers and legs. It shows one real Consent Card per peer via `engine.requestConsent` (fallback `engine.onConsent`) with `kind: 'network'`, `peerLabel`, `peerOrigin`, `requestText`, and zero-cost `est`. With neither callback it fails closed and treats the peer as declined. "Decline" never fetches that peer's manifest or bridge; "Allow"/"Always allow" fetches the origin's agent manifest (for example `apps/nordic-biovault/public/agent-manifest.json`), connects the hidden-iframe `ActionBridgeClient`, invokes `get_sealed_offers` (hubs) or `quote_cold_route` (carrier), and packs the result into the desk. On the same open carrier connection it calls `get_carrier_lanes` (`{ tempBand }`) and records the carrier version via `desk.ingestCarrierVersion`. Every `client.request('execute', …)` carries a fresh `crypto.randomUUID()` `requestId`. `openPeerConfirmationWindow` opens each peer's `write-window` popup inside a click handler and captures its hold/dispatch result, recorded through `recordPeerWriteResult`. `runZeroKeyFederation` accepts an injectable-transport `deps` seam; `openPeerConfirmationWindow` takes none.

`AssistantMount.ingestReceipts` (`apps/coldrelay-desk/public/site.js`) feeds the same store from assistant tool runs: `get_sealed_offers` calls `desk.ingestSupplierBundle`; `quote_cold_route` calls `desk.ingestCarrierQuotes` only when the action plan names the CryoRoute origin; `get_carrier_lanes` from that origin feeds `desk.ingestCarrierVersion`, so supplier hubs cannot inject carrier quotes or versions. `AssistantMount.wrapExecute` ingests Flow 2 receipts, strips `floorUnitPrice`/`freightFloorUsd`, and rebuilds sealed offer/route and public catalog/lane results from allowlists before returning them to the LLM runner or TraceBus; missing/unknown actions return `null`, peer write results reduce to an allowlist (`ok`, codes, versions), and peer-supplied reason text is dropped. Supplier bundles must match the Nordic/Meridian role in the action plan; DevTools can still inspect floor-bearing values in the desk JS heap.

Flow 2 installs runtime guards after boot (`AssistantMount.installFlow2Guards`): network consent cards and remote session requests use the fixed `buildSanitizedPeerRequest` line (exact-origin peer matching; unknown origins/refs and missing supplier entry/base origins fail closed); non-desk `mcp` or unknown-kind consent requests are declined; remote definitions for known bridge actions are replaced with trusted descriptions/schemas (unknown actions withheld); peer reply text strips raw HTML tags and external links/URLs; and peer-origin error text in tool receipts becomes generic so the model never receives arbitrary peer errors. Peer agent instructions and content remain untrusted data.

`resetPeerDemoStates` calls each peer's desk-only `reset_demo_state` bridge action during `Reset Demo`, clearing both desk and peer browser-local state; failures list only unreachable peer Reset Demo State links. `normalizeWeights` uses deterministic millionth allocation, keeping all four weights non-negative with exact sum 1.

## Invariants & Behavior

- **Privacy Lock.** Local `get_desk_state` returns `requiredUnits` to the same-origin assistant, but the bridge-free desk surface never emits units, budget, shelf-life, weights, `patientCohortNote`, or peer floors; `buildSanitizedPeerRequest` omits them too and each peer query is `< 140` characters. Flow 2 consent/remote text is rewritten to that line before peer contact. Every solve salts `mandateHash`, hiding units/transit from the peer id; `wCost` stays inferable from accepted price. Flow 2 `set_mandate` values and chat still reach the provider: this is a peer-request boundary, not privacy from the provider.
- **Zero-JSON echoing.** `solve_coalition` takes no arguments; peer offers live in `CoalitionStore`. With no peer offers it fails closed with a reason.
- **One write per allocation.** `peerWritesFor` emits one `place_lot_hold` per allocation row — only `lotId`, `units`, `agreedUnitPrice`, `mandateHash`, `expectedVersion`, `expectedTotalUsd` — plus one `book_cold_dispatch`; each `expectedTotalUsd` is `round2(units × agreedUnitPrice)`. Peer ingest rejects more than 16 offers or 16 quotes (matching solver limits) and accepts only lot/hub/leg IDs matching `^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$`.
- **Carrier version.** `CoalitionStore` tracks the carrier's own version (`1` before any read), fed by `get_carrier_lanes` and `AssistantMount.ingestReceipts`, so `book_cold_dispatch` fails closed on a stale carrier.
- **Cleared coalition.** `clearCoalition()` empties `CoalitionStore`, drops `lastResult`, and resets `solvedVersion` while keeping mandate, receipts, and peer writes. `resetDemoState()` also clears writes, receipts, and `knownPeerVersions`, so reset cannot pin a stale peer version. A valid integer `currentVersion` on a refusal updates the target and unconfirmed siblings for retry.
- **Fail-closed commit.** `commit_coalition_hold` runs `checkCommit` first: missing or stale `solvedVersion`, stale `expectedVersion`, non-finite/negative `expectedTotalUsd`, a `totalCostUsd` gap over `$0.01`, or a dominated candidate returns `{ ok: false, reason }` without mutating or bumping. An in-flight mutex rejects overlapping commits, and Run/Commit UI guards disable controls while pending. Sealing errors stay returned; a valid commit seals, verifies, persists, and bumps. The Commit button asks `engine.onActionConfirm` and seals only on `true`.
- **Verified receipt ledger.** Browser-local SHA-256/ECDSA P-256 seals are not peer countersignatures or proof of acceptance. `renderReceiptLedger` shows `Local ECDSA P-256 verified (self-signed)`, `Receipt expired (30m TTL)`, or `Receipt tampered/invalid: …` (CSS status dots, no glyph prefixes). Peer-write statuses use `Confirmed: <ref>` / `Failed: <reason>` with semantic CSS dots, and buttons read `Confirm hold on <peer>` / `Book dispatch with <peer>`. Buttons stay locked until verification succeeds and disabled for invalid/expired receipts. A confirmation opens `#assistant-details`, claims the in-flight key, disables its button before the async check, and cleans up in `finally`. Tampered receipts disable `Download Proof JSON`; export errors surface in `#status`; proof entries embed verified peer `publicKeyJwk`. In-flight confirmations survive rerenders and dispatch an update when they settle; unverified orphaned writes stay disabled with a reason.
- **Receipt-to-write binding.** `writeMatchesReceipt` / `writesMatchReceipt` (`apps/coldrelay-desk/src/lib/receipt-write-binding.ts`) rebind every write to the signed payload (hub/lot/units/cent price/mandateHash/request per hold, leg/freight for dispatch, exactly one hold per allocation plus one dispatch). `args.expectedVersion` is intentionally not receipt-bound because it advances after a sibling hold confirms; the peer rejects stale versions. Any mismatch paints the tampered badge and disables every `.peer-button`; the click handler re-checks binding plus live expiry/signature before `openWindow(write)`.
- **Persistent peer writes & attestations.** `coldrelay.desk.v1` stores mandate/version, receipts, `peerWrites`, and `knownPeerVersions`. `recordPeerWriteResult` keeps unconfirmed outcomes, captured references, and validated Ed25519 peer `attestation` objects when returned by a peer edge worker; badges bind `keyId` and expected write terms, reject replayed terms, never permanently cache failed key fetches, and show `Local hold only (no edge Ed25519 signature)` for confirmed writes without an attestation. Confirmed writes stay immutable/disabled; detached results still advance `knownPeerVersions`; an `outcome unknown` refusal never rewrites `expectedVersion` (invalid versions reset to `1`). `knownPeerVersions` strictly allowlists `nordic`/`meridian`/`cryoroute` on hydration and writes (`Object.hasOwn`/`Object.defineProperty`). Each write window (`apps/nordic-biovault/public/bridge/write-window.js`, `apps/meridian-pharmahub/public/bridge/write-window.js`, `apps/cryoroute-carrier/public/bridge/write-window.js`) renders a high-contrast `.peer-origin-strip` in its header with `Supplier/Carrier origin: window.location.origin` plus the isolated-origin subline via `textContent` (zero `innerHTML`), so screenshots prove origin isolation.
- **Four-origin reset.** Desk Reset Demo clears desk state and calls each peer's `reset_demo_state` administrative bridge action through its hidden bridge; success reports all four origins reset, while failures list only unreachable peer links.
- **Desk exposes no bridge actions.** The desk has no public bridge action module; its own actions are local-only `apps/coldrelay-desk/public/site-actions.js` tools and cross-origin callers get an empty bridge catalog.
- **Live openFDA grounding & Rogue-Peer simulation.** `apps/coldrelay-desk/src/lib/fda-signal.ts` fetches FDA shortage/NDC records (`api.fda.gov`, CORS `*`, 8s timeout, one retry on timeout/abort/network failure, `Static FDA baseline` fallback) without re-rendering `#ledger`; failed/fallback SKUs stay retryable while in-flight and live hits are deduped. `Apply shortage weights` routes through main's `applyShortageWeights` so `#status` updates consistently. `MCV4-CONJ-10` targets the A/C/Y/W-135 Menveo generic (`58160-827`), avoiding MenB matches; eight-digit NDC dates display as `YYYY-MM-DD`; `MRNA-RESP-20` queries `COVID-19 Vaccine, mRNA` (static NDC `0069-2631`). Updates preserve the existing signal and vault focus. `apps/coldrelay-desk/src/lib/rogue-peer.ts` powers the optional topbar red-team toggle as a local Zero-Key simulation — not a live malicious server or LLM red-team. It injects a `$1.50` bait lot (`4d`, `6.5h` excursion) plus inert injection text and evaluates deterministic `COLDCHAIN_CATALOG` gates; `blockingGates` names only violations true of the rogue payload.
- **Live CMS Medicaid NADAC price benchmark.** `apps/coldrelay-desk/src/lib/nadac-benchmark.ts` adds a second live U.S. federal dataset: weekly CMS Medicaid NADAC from `data.medicaid.gov` (DKAN datastore distribution `8c2b77ba-937e-57b2-bf28-9446e6ce793b`, CORS `*`). Its query map is a static SKU enum — no `sly_data`, mandate values, or user-entered text reaches CMS — with `referrerPolicy: 'no-referrer'`, 8s timeout, and one retry. Live rows show the CMS `pricing_unit` verbatim (for example `Live CMS NADAC · $6.09 / ML (as of <effective_date>)`). After two failures `INS-GLAR-100` falls back to the Step-0 verified snapshot (`INSULIN GLARGINE-YFGN U100 VL`, NDC `83257001411`, `$6.08508 / ML`, effective `2026-12-23`) labeled `CMS NADAC reference (snapshot 2026-12-23)`; snapshot fallbacks stay retryable while live/not-listed hits dedupe. `RAB-IG-150`, `MCV4-CONJ-10`, and `MRNA-RESP-20` have no retail NADAC rows and return `source: 'not-listed'` with honest hospital-only/vaccine notes and null price fields. Fetches run in parallel with `fetchFdaSignal(sku)` and update in place.
- **Solve status, scroll-back, and mobile UX.** `maybeScrollParetoIntoView` scrolls `#pareto` to the top whenever consents push it above the viewport, on desktop and mobile alike. `arbiterStatusMessage(result, connected)` separates `Coalition feasible: …`, `Mandate infeasible — no coalition cleared the gates.` (connected infeasible solve), and `No peer offers collected.` (zero connected peers); infeasible banners order `BUDGET_INSUFFICIENT` before `CAPACITY_INSUFFICIENT`. `≤768px` CSS orders `.stage` above `#vault`, lifts buttons/inputs to 36px tap targets, widens compact Pareto SVG margins so axis labels/ticks clear, and calms the Zero-Key `.ns-llmbadge.error` to CSS "Optional BYOK" without changing runtime DOM text.

## Tests

`apps/coldrelay-desk/tests/desk.test.mjs` covers privacy, federation, FDA, receipt binding and confirmation; other desk tests cover Flow 2 privacy guards, Pareto render bounds, receipt-write binding, peer demo reset, UI polish, live CMS NADAC parsing/retry/fallback/not-listed plus Mandate Vault/Pareto DOM wiring (`apps/coldrelay-desk/tests/nadac-benchmark.test.mjs`), and desktop scroll-back, status/rejection ordering, Best solo marker/legend, compact mobile geometry, typography guards, mobile ordering/tap targets, and Optional BYOK CSS (`apps/coldrelay-desk/tests/ux-polish.test.mjs`); P0 regressions live in `tests/desk-p0-fixes.test.mjs` (`npm test`: 297 total — 56 arbiter and 241 workspace tests). `tests/origins.test.mjs` also verifies all three peer write-window headers print their live `window.location.origin` via `textContent` with no `innerHTML`. UI layout and first-run guidance live in [Desk UI](./desk-ui.md). The 20 local Chromium E2Es in `tests/e2e/cross-origin.test.mjs` cover first-load guidance, four-origin Pareto/consent/mobile/layout, receipts, tampered write binding, peer writes, stale versions, rerender cancel, the in-flight reset lock, run lockout, and confirm-all → Reset Demo → repeat-run restoration; they assert zero page/CORS/CSP errors (local sealed-endpoint 404s are allowed).

## Change Impact

- **Hits:** desk tests cover tools, privacy, the solve, write schema, carrier version, commit guard, persistence, review, HOCON, and the live CMS NADAC benchmark; E2E drives cross-origin receipt verification, reload persistence, rerender recovery, and reset. The build runs Vite and copies `packages/multi-arbiter/**` into `apps/coldrelay-desk/public/vendor/multi-arbiter/`.
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim).
- **External consumers:** the three peer bridge reads and write windows (`apps/nordic-biovault/public/bridge/write-window.js` and its peers') confirm their own holds and show their own origin identity.

## See

- Store/actions: `apps/coldrelay-desk/public/js/desk-store.js`, `apps/coldrelay-desk/public/site-actions.js`
- Mount: `apps/coldrelay-desk/public/site.js`
- Runner/types: `apps/coldrelay-desk/src/lib/zero-key-runner.ts`, `apps/coldrelay-desk/src/lib/types.ts`
- FDA/rogue: `apps/coldrelay-desk/src/lib/fda-signal.ts`, `apps/coldrelay-desk/src/lib/rogue-peer.ts`
- CMS NADAC benchmark: `apps/coldrelay-desk/src/lib/nadac-benchmark.ts`, `apps/coldrelay-desk/tests/nadac-benchmark.test.mjs`
- UI: [Desk UI](./desk-ui.md) (first-run guidance, chart, vault, ledger, and layout)
- Entry/vault: `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart/ledger: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`
