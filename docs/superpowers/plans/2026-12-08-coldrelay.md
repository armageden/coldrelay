# ColdRelay Implementation Plan

> **Historical archive (2026-12-08).** This plan is superseded by the shipped code. Its task numbers (`Task 2`–`Task 7`) and "Review Focus" references are not current; current behavior is in `docs/00-how-to/00-overview.md` and `docs/01-architecture/00-overview.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **User Execution Constraint:** The human partner drives coding execution via `zcode` (`deepseek 4.1flash`), while the strategist validates every diff against automated gates (`docs-check.py --strict --diff`, `verify-spec.mjs`, unit tests, and Playwright E2E).

**Goal:** Build and deploy ColdRelay, a 4-origin Open Agentic Web (MVP Profile 0.3) Multi-Party, Multi-Issue Coalition Arbiter for medical cold-chain routing, backed by `@open-agentic/multi-arbiter` and `self-maintaining-docs`.

**Architecture:** Keep `cognizant-ai-labs/agentic-web` `skills/agentify-website/runtime/` verbatim on all 4 Cloudflare Pages origins so `build_network.mjs` and `check_partner.mjs` pass natively. Isolate deterministic math (`@open-agentic/multi-arbiter`) in a zero-dependency TypeScript workspace package, run 3 lean peer origins (`nordic-biovault`, `meridian-pharmahub`, `cryoroute-carrier`), and wrap the buyer runtime inside a custom TypeScript/Vite Pareto Workbench (`coldrelay-desk`) that supports both 1-click Zero-Key Federated Mode (`ActionBridgeClient` + `engine.onConsent`) and Otari/BYOK Live LLM Mode (`CoalitionStore` cache preventing small-model JSON echoing).

**Tech Stack:** Node.js `>= 22` (verified `v26.13.1`), npm workspaces (`12.2.3`), TypeScript, Vite, `node:test`, Playwright (Chromium E2E), Python 3 (`3.14.10` for `scripts/docs-check.py`), Cloudflare Pages (`public/_headers`), `cognizant-ai-labs/agentic-web` @ commit `973af218c654c3da30b013b7361a5f002bad2f94`.

**Spec:** `docs/superpowers/specs/2026-12-06-coldrelay-design.md`

## Global Constraints

- **Spec pin:** `cognizant-ai-labs/agentic-web` @ `973af218c654c3da30b013b7361a5f002bad2f94`; **never** edit files inside `runtime/`.
- **4 distinct origins:** Production uses 4 separate `*.pages.dev` origins (configurable via `COLDRELAY_ORIGINS`); local dev uses `127.0.0.2:8080`, `localhost:8081`, `[::1]:8082`, `127.0.0.1:8083`.
- **Turn budget:** Max `4` partner calls, `1` per partner network, `24` agent calls, `90s` timeout; use plain `request` delegation (no AAOSA) and `<= 2` agents per site.
- **Privacy invariant (current boundary):** Buyer `sly_data` fields are omitted from Zero-Key peer requests and Flow 2 peer requests are rewritten to the fixed sanitized `<140`-character line before the peer session runs; the selected Flow 2 LLM provider still receives chat, tool calls, and `set_mandate` values. Reserve floors stay out of LLM-facing results and rendered UI, but the desk JS heap holds them for solving; the browser header gate is not confidentiality against non-browser clients (`README.md`).
- **Module URL identity:** `site-actions.js` and `bridge/bridge-actions.js` must load from one exact unhashed URL (no `?v=` query) so page and runtime never split module state.
- **Docs sync invariant:** Every task updates affected `docs/` pages and passes `python3 scripts/docs-check.py --sync-overviews --strict --diff`.

## Review Focus

1. **Stale `expectedVersion` / `expectedTotalUsd` on settlement:** Changing any mandate slider or lot selection after quoting must cause `commit_coalition_hold` and peer `write-window.js` actions to return `{ ok: false, reason }` without mutating `localStorage` -> tested in **Task 4, Task 5, Task 6, Task 7**.
2. **Buyer `sly_data` & Seller Floor Leakage:** Outgoing `<140 char` peer queries, LLM tool arguments/results, and serialized DOM must never expose `maxBudgetUsd`, `patientCohortNote`, `floorUnitPrice`, or `freightFloorUsd` -> tested in **Task 2, Task 4, Task 5, Task 6**.
3. **Infeasible / Thermal-Unsafe Mandates (Fail-Closed):** Requesting `-20C` on a `2-8C`-only leg, `predictedExcursionHours > sku.maxExcursionHours`, delivered shelf-life `< minRemainingShelfLifeDays`, or `maxBudgetUsd < minCoalitionFloorCost` must fail closed with explicit reason codes (`THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`, `SHELF_LIFE_EXPIRED`, `BUDGET_INSUFFICIENT`) -> tested in **Task 2**.
4. **Cross-Origin CORS / Bridge Framing & Origin Checks:** Missing `Access-Control-Allow-Origin: *` on public JSONs, `X-Frame-Options` blocking `bridge/`, or untrusted `postMessage` origins must fail verification -> tested in **Task 3, Task 7**.
5. **Single-Origin Cookie Bleed & Popup-Blocker Trap:** Local cluster must run on 4 distinct hostnames (`127.0.0.1`, `localhost`, `[::1]`, `127.0.0.2`) and peer `write-window.js` confirmations must open only on explicit per-peer button clicks -> tested in **Task 3, Task 7**.

---

## File Structure Map

- `package.json`, `tsconfig.base.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` — workspace root + `self-maintaining-docs` router (`<= 80` lines).
- `vendor/agentic-web/` — vendored `skills/agentify-website/runtime/` and `skills/agentify-website/scripts/` from commit `973af218c654c3da30b013b7361a5f002bad2f94`.
- `scripts/` — `origins.mjs`, `build-all.mjs`, `verify-spec.mjs`, `dev-cluster.mjs`, `docs-check.py`.
- `docs/` — `00-how-to/`, `01-architecture/`, `02-multi-arbiter/`, `03-origins/`, `99-design-decisions/` (Diátaxis knowledge base with `00-overview.md` auto-indexes).
- `packages/multi-arbiter/` — standalone ESM/TS library (`types.ts`, `catalog.ts`, `solver.ts`, `receipt.ts`, `index.ts`, `tests/solver.test.ts`, `README.md`).
- `apps/nordic-biovault/`, `apps/meridian-pharmahub/`, `apps/cryoroute-carrier/` — 3 static peer agentic websites (each with `src/`, `public/`, `bridge/`, `tests/`).
- `apps/coldrelay-desk/` — flagship Vite/TS buyer workbench (`src/`, `public/`, `tests/`).
- `tests/e2e/cross-origin.test.mjs` — Playwright 4-origin E2E suite.

---

### Task 1: Workspace Bootstrap, Spec Vendor Pin & Self-Maintaining Docs

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`
- Create: `vendor/agentic-web/runtime/*`, `vendor/agentic-web/scripts/*` (from `cognizant-ai-labs/agentic-web` @ `973af218c654c3da30b013b7361a5f002bad2f94`)
- Create: `scripts/origins.mjs`, `scripts/docs-check.py`
- Create: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/00-how-to/00-overview.md`, `docs/00-how-to/zcode-workflow.md`, `docs/01-architecture/00-overview.md`, `docs/01-architecture/system-topology.md`, `docs/99-design-decisions/00-overview.md`
- Test: `tests/origins.test.mjs`

**Interfaces:**
- Produces `scripts/origins.mjs`:
  - `resolveOrigins(target: 'local' | 'prod', envOverride?: string): { desk: string; nordic: string; meridian: string; cryoroute: string }`
  - `buildHeadersFile(allowedPeers: string[], protocolName?: string): string`

- [ ] **Step 1: Write failing test `tests/origins.test.mjs`**
  Assert `resolveOrigins('local')` returns 4 distinct hostnames (`http://127.0.0.1:8080`, `http://localhost:8081`, `http://[::1]:8082`, `http://127.0.0.2:8083`), `resolveOrigins('prod')` returns 4 distinct `https://*.pages.dev` origins, `COLDRELAY_ORIGINS` JSON override replaces defaults, and `buildHeadersFile` includes `Access-Control-Allow-Origin: *` for public JSONs plus `sandbox-worker.js` CSP.
- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/origins.test.mjs` -> Expected: FAIL (`Cannot find module ../scripts/origins.mjs`).
- [ ] **Step 3: Implement workspace config, vendor pin, and `scripts/origins.mjs`**
  Create root `package.json` (`"type": "module"`, `"workspaces": ["packages/*", "apps/*"]`, scripts `build`, `test`, `verify:spec`, `docs:check`), `tsconfig.base.json` (`ES2023`, `NodeNext`, `strict: true`), vendor `skills/agentify-website/runtime` and `scripts` from commit `973af218c654c3da30b013b7361a5f002bad2f94` into `vendor/agentic-web/`, and implement `scripts/origins.mjs`.
- [ ] **Step 4: Install `self-maintaining-docs` baseline**
  Use the repository-relative `scripts/docs-check.py` and `docs/00-how-to/sync-docs-runbook.md` for the self-maintaining-docs baseline. Configure `COVERAGE_GLOBS = ["packages/*/src/**", "apps/*/src/**", "apps/*/public/site-actions.js", "apps/*/public/bridge/bridge-actions.js", "scripts/*.mjs"]`, create `AGENTS.md` (`<= 80` lines, `<= 8` index rows, using `assets/agents-md-snippet.md`), `CLAUDE.md` (`@AGENTS.md`), `GEMINI.md` (`@./AGENTS.md`), and initial `docs/` pages referencing only verified paths/commands.
- [ ] **Step 5: Verify**
  Run: `node --test tests/origins.test.mjs && python3 scripts/docs-check.py --sync-overviews --strict --allow-empty-coverage` -> Expected: PASS (exit `0`).
- [ ] **Step 6: Commit**
  `git add . && git commit -m "chore: bootstrap workspace, vendored runtime, and self-maintaining docs"`

---

### Task 2: `@open-agentic/multi-arbiter` Core Package

**Files:**
- Create: `packages/multi-arbiter/package.json`, `packages/multi-arbiter/tsconfig.json`, `packages/multi-arbiter/README.md`
- Create: `packages/multi-arbiter/src/types.ts`, `packages/multi-arbiter/src/catalog.ts`, `packages/multi-arbiter/src/solver.ts`, `packages/multi-arbiter/src/receipt.ts`, `packages/multi-arbiter/src/index.ts`
- Create: `docs/02-multi-arbiter/00-overview.md`, `docs/02-multi-arbiter/nash-pareto-solver.md`
- Test: `packages/multi-arbiter/tests/solver.test.ts`

**Interfaces:**
- Produces (`packages/multi-arbiter/src/index.ts`):
  - `COLDCHAIN_CATALOG: Record<SkuId, CatalogSku>` (`INS-GLAR-100`, `MCV4-CONJ-10`, `RAB-IG-150`, `MRNA-RESP-20`)
  - `solveCoalitions(mandate: BuyerMandate, suppliers: SupplierOfferBundle[], carriers: CarrierQuote[]): SolverResult`
  - `sealCoalitionReceipt(input: ReceiptPayload): Promise<SignedReceipt>`
  - `verifyCoalitionReceipt(receipt: SignedReceipt): Promise<{ valid: boolean; reason?: string }>`

- [ ] **Step 1: Write failing tests in `packages/multi-arbiter/tests/solver.test.ts`**
  Cover:
  1. `test_split_lot_pareto_dominates_solo`: two hubs with complementary lot sizes/expiries + consolidated milk-run carrier leg produces a split-lot Nash winner on the Pareto frontier that strictly dominates all single-hub coalitions.
  2. `test_hard_gates_fail_closed`: asserts exact rejection codes `THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED` (`carrier.predictedExcursionHours > sku.maxExcursionHours`), `SHELF_LIFE_EXPIRED`, and `BUDGET_INSUFFICIENT`.
  3. `test_equal_power_nash_symmetry`: 1-hub vs 2-hub coalition does not artificially penalize 2-hub splits (`alpha = 1`, `beta_k = 1 / |coalition|`).
  4. `test_receipt_seal_and_tamper_detection`: `sealCoalitionReceipt` passes `verifyCoalitionReceipt`; mutating 1 byte of `totalCostUsd` or `expectedVersion` returns `{ valid: false }`.
  5. `test_no_floor_leak_in_public_summary`: `SolverResult.publicSummary` contains no `floorUnitPrice` or `freightFloorUsd` fields.
- [ ] **Step 2: Run tests to verify failure**
  Run: `npm --workspace @open-agentic/multi-arbiter test` -> Expected: FAIL.
- [ ] **Step 3: Implement `types.ts` and `catalog.ts`**
  Define strict TS types (`SkuId`, `TempBand`, `BuyerMandate`, `SupplierLot`, `SupplierOfferBundle`, `CarrierQuote`, `CoalitionCandidate`, `SolverResult`, `RejectionReason`) and WHO/CDC-grounded `COLDCHAIN_CATALOG`.
- [ ] **Step 4: Implement `solver.ts` and `receipt.ts`**
  Implement deterministic discrete+10%-step lot-split enumeration, 4-gate hard feasibility filter, `1 : 1` multi-attribute Nash product maximization over `[minCoalitionFloorCost, maxBudgetUsd]`, 4D non-dominated Pareto extraction, and WebCrypto `SHA-256` + ephemeral `ECDSA P-256` receipt sealing/verification. Build browser ESM bundle to `packages/multi-arbiter/dist/index.js`.
- [ ] **Step 5: Verify & sync docs**
  Run: `npm --workspace @open-agentic/multi-arbiter run build && npm --workspace @open-agentic/multi-arbiter test && python3 scripts/docs-check.py --sync-overviews --strict --diff` -> Expected: PASS.
- [ ] **Step 6: Commit**
  `git add packages/multi-arbiter docs/02-multi-arbiter && git commit -m "feat(multi-arbiter): implement 4D Pareto & Nash coalition solver with WebCrypto receipts"`

---

### Task 3: Cross-Origin Build, Verify & Local Cluster Scripts

**Files:**
- Create: `scripts/build-all.mjs`, `scripts/verify-spec.mjs`, `scripts/dev-cluster.mjs`
- Create: `docs/00-how-to/build-and-verify.md`
- Test: `tests/build-scripts.test.mjs`

**Interfaces:**
- Consumes: `scripts/origins.mjs`, `vendor/agentic-web/scripts/{build_network.mjs, check_partner.mjs, serve_site.mjs}`
- Produces:
  - `node scripts/build-all.mjs --target <local|prod>`
  - `node scripts/verify-spec.mjs --target <local|prod>`
  - `node scripts/dev-cluster.mjs` (spawns all 4 `serve_site.mjs` instances on distinct hostnames and exits cleanly on SIGINT)

- [ ] **Step 1: Write failing test `tests/build-scripts.test.mjs`**
  Assert `renderOriginConfig` rewrites `allowed_peers`, `links.json`, `.hocon` partner URLs, `bridge-actions.js` `CALLERS`, and `public/_headers` cleanly for both `local` and `prod` targets without leaving `<...>` or `TODO` markers.
- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/build-scripts.test.mjs` -> Expected: FAIL.
- [ ] **Step 3: Implement `build-all.mjs`, `verify-spec.mjs`, and `dev-cluster.mjs`**
  Keep Vite unbundled root artifact rule intact: copy `vendor/agentic-web/runtime/` into each site's `public/runtime/` (untouched), run `build_network.mjs` per site, and have `verify-spec.mjs` fail on any non-zero exit or warning from `build_network.mjs --check`.
- [ ] **Step 4: Verify & sync docs**
  Run: `node --test tests/build-scripts.test.mjs && python3 scripts/docs-check.py --sync-overviews --strict --diff` -> Expected: PASS.
- [ ] **Step 5: Commit**
  `git add scripts docs/00-how-to tests/build-scripts.test.mjs && git commit -m "feat(scripts): add 4-origin build, spec verify, and local cluster runner"`

---

### Task 4: Surplus Hub Peers (`nordic-biovault` & `meridian-pharmahub`)

**Files:**
- Create: `apps/nordic-biovault/` (`package.json`, `index.html`, `styles.css`, `app.js`, `public/agent-manifest.json`, `public/nordic_biovault.hocon`, `public/links.json`, `public/site-actions.js`, `public/site.js`, `public/bridge/bridge-actions.js`, `public/bridge/write-window.js`, `public/_headers`, `tests/peer.test.mjs`)
- Create: `apps/meridian-pharmahub/` (parallel structure with `meridian_pharmahub` network & complementary stock/expiry/reserve curves)
- Create: `docs/03-origins/00-overview.md`, `docs/03-origins/peer-hubs.md`

**Interfaces:**
- Produces (bridge reads on each hub, `effect: "read"`, `availability: "bridge"`, `callerOrigins: ["*"]`):
  - `get_hub_catalog({ sku?: string })` -> public lots (`lotId`, `sku`, `unitsAvailable`, `listUnitPrice`, `remainingShelfLifeDays`, `tempBand`, `pickupHub`)
  - `get_sealed_offers({ sku: string, requiredUnits: number })` -> `{ hubId, pickupHub, offers: Array<SupplierLot & { floorUnitPrice: number }> }` (`sealedForArbiter`)
- Produces (bridge write, `effect: "irreversible"`, `availability: "bridge"`, `confirmsInWindow: true`, `callerOrigins`: exact `desk` origin):
  - `place_lot_hold({ lotId: string, units: number, agreedUnitPrice: number, mandateHash: string, expectedVersion: number, expectedTotalUsd: number })` -> persists hold in origin `localStorage`, rejects stale version/total with `{ ok: false, reason }`, returns `{ ok: true, holdCode, mandateHash, newVersion }`.

- [ ] **Step 1: Write failing tests in `apps/nordic-biovault/tests/peer.test.mjs` and `apps/meridian-pharmahub/tests/peer.test.mjs`**
  Verify:
  1. Combined inventory across both hubs proves split-lot superiority on `INS-GLAR-100` (400 vials), `RAB-IG-150` (250 doses), and `MRNA-RESP-20` (180 vials).
  2. `get_hub_catalog` never returns `floorUnitPrice`.
  3. `place_lot_hold` rejects stale `expectedVersion`, mismatched `expectedTotalUsd`, or `units > unitsAvailable` without mutating state, and exposes a `resetDemoState()` helper.
  4. Front agent `.hocon` uses plain `request` delegation, no `demo_mode`, no `AAOSA`, `<= 1` specialist.
- [ ] **Step 2: Run tests to verify failure**
  Run: `node --test apps/nordic-biovault/tests/peer.test.mjs apps/meridian-pharmahub/tests/peer.test.mjs` -> Expected: FAIL.
- [ ] **Step 3: Implement both peer apps + `.hocon` + `bridge/` + `_headers`**
  Build clean standalone clinical-hub UIs (light slate/teal theme, live lot inventory table, Reset Demo button, mounted assistant), copy verbatim `runtime/`, and run `build_network.mjs`.
- [ ] **Step 4: Verify & sync docs**
  Run: `node scripts/build-all.mjs --target local && node scripts/verify-spec.mjs --target local && node --test apps/nordic-biovault/tests/peer.test.mjs apps/meridian-pharmahub/tests/peer.test.mjs && python3 scripts/docs-check.py --sync-overviews --strict --diff` -> Expected: PASS.
- [ ] **Step 5: Commit**
  `git add apps/nordic-biovault apps/meridian-pharmahub docs/03-origins && git commit -m "feat(peers): add nordic-biovault and meridian-pharmahub agentic origins"`

---

### Task 5: Cold-Chain Logistics Peer (`cryoroute-carrier`)

**Files:**
- Create: `apps/cryoroute-carrier/` (`package.json`, `index.html`, `styles.css`, `app.js`, `public/agent-manifest.json`, `public/cryoroute_carrier.hocon`, `public/links.json`, `public/site-actions.js`, `public/site.js`, `public/bridge/bridge-actions.js`, `public/bridge/write-window.js`, `public/_headers`, `tests/carrier.test.mjs`)
- Modify: `docs/03-origins/peer-hubs.md` (add `cryoroute-carrier` section)

**Interfaces:**
- Produces (bridge reads, `effect: "read"`, `availability: "bridge"`, `callerOrigins: ["*"]`):
  - `get_carrier_lanes({ tempBand?: TempBand })` -> public route legs without `freightFloorUsd`
  - `quote_cold_route({ tempBand: TempBand, maxTransitHours: number })` -> single-stop & consolidated multi-hub milk-run quotes (`CarrierQuote[]` including `predictedExcursionHours` and `freightFloorUsd` in `sealedForArbiter`)
- Produces (bridge write, `effect: "irreversible"`, `availability: "bridge"`, `confirmsInWindow: true`, `callerOrigins`: exact `desk` origin):
  - `book_cold_dispatch({ legId: string, agreedFreightUsd: number, mandateHash: string, expectedVersion: number, expectedTotalUsd: number })`

- [ ] **Step 1: Write failing test `apps/cryoroute-carrier/tests/carrier.test.mjs`**
  Assert: `get_carrier_lanes` omits `freightFloorUsd`; `quote_cold_route` includes consolidated multi-hub `2-8C` and `-20C` milk-run legs whose `predictedExcursionHours` satisfies `INS-GLAR-100` (`<= 4h`) and `RAB-IG-150` (`<= 2h`) plus one deliberate unsafe high-excursion leg (`5.0h`) to test fail-closed gating; `book_cold_dispatch` rejects stale `expectedVersion` or `expectedTotalUsd`.
- [ ] **Step 2: Run test to verify failure**
  Run: `node --test apps/cryoroute-carrier/tests/carrier.test.mjs` -> Expected: FAIL.
- [ ] **Step 3: Implement `cryoroute-carrier` + `.hocon` + `bridge/` + `_headers`**
- [ ] **Step 4: Verify & sync docs**
  Run: `node scripts/build-all.mjs --target local && node scripts/verify-spec.mjs --target local && node --test apps/cryoroute-carrier/tests/carrier.test.mjs && python3 scripts/docs-check.py --sync-overviews --strict --diff` -> Expected: PASS.
- [ ] **Step 5: Commit**
  `git add apps/cryoroute-carrier docs/03-origins && git commit -m "feat(carrier): add cryoroute-carrier multi-hub cold-chain logistics peer"`

---

### Task 6: Flagship Buyer Workbench (`coldrelay-desk`)

**Files:**
- Create: `apps/coldrelay-desk/package.json`, `apps/coldrelay-desk/vite.config.ts`, `apps/coldrelay-desk/index.html`
- Create: `apps/coldrelay-desk/src/state/mandate-store.ts`, `apps/coldrelay-desk/src/state/coalition-store.ts`, `apps/coldrelay-desk/src/lib/zero-key-runner.ts`
- Create: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`, `apps/coldrelay-desk/src/styles/workbench.css`, `apps/coldrelay-desk/src/main.ts`
- Create: `apps/coldrelay-desk/public/agent-manifest.json`, `apps/coldrelay-desk/public/coldrelay_desk.hocon`, `apps/coldrelay-desk/public/links.json`, `apps/coldrelay-desk/public/site-actions.js`, `apps/coldrelay-desk/public/site.js`, `apps/coldrelay-desk/public/bridge/bridge-actions.js`, `apps/coldrelay-desk/public/_headers`
- Create: `docs/01-architecture/desk-workbench.md`, `docs/99-design-decisions/001-zero-json-coalition-store.md`
- Test: `apps/coldrelay-desk/tests/desk.test.mjs`

**Interfaces:**
- Consumes: `@open-agentic/multi-arbiter`, peer bridge reads (`get_sealed_offers`, `quote_cold_route`), `runtime/{index.js, engine.js, action-transport.js}`
- Produces (`public/site-actions.js`, registered in `agentTools`):
  - `get_desk_state({})` (`read`) -> current sanitized SKU/units/version/scenario (omits `patientCohortNote` and raw peer floors)
  - `set_mandate({ sku, requiredUnits, maxBudgetUsd, minRemainingShelfLifeDays, maxTransitHours, wCost, wFreshness, wSpeed, wThermal })` (`write`) -> updates local `sly_data` Mandate Vault + increments `version`
  - `solve_coalition({})` (`read`) -> reads Mandate Vault + `CoalitionStore` (populated from `site.js` hook wrapping `engine.actions` / `trace`, or Zero-Key `ActionBridgeClient` cache), runs `solveCoalitions`, renders Pareto Frontier, returns non-secret summary
  - `commit_coalition_hold({ coalitionId, expectedVersion, expectedTotalUsd })` (`irreversible`) -> opens custom `DIALOGS` review card, checks `expectedVersion` + `expectedTotalUsd`, seals `SignedReceipt`, persists to `localStorage`, surfaces per-peer `Confirm on Peer Site` buttons.

- [ ] **Step 1: Write failing tests in `apps/coldrelay-desk/tests/desk.test.mjs`**
  Verify:
  1. `coldrelay_desk.hocon` passes `build_network.mjs` rules (`{partner_rules}` present, no `peer_rules`, no `AAOSA`, `link_labels` matches all 3 partner URLs, `<= 2` agents).
  2. `set_mandate` increments `version` and keeps `patientCohortNote` / `maxBudgetUsd` inside `sly_data` (absent from sanitized peer request builders `< 140` chars).
  3. `solve_coalition({})` works with zero JSON array arguments via `CoalitionStore`.
  4. `commit_coalition_hold` fails closed on stale `expectedVersion` or `expectedTotalUsd` mismatch, and `AssistantMount.review` surfaces exact coalition details on the confirmation dialog.
- [ ] **Step 2: Run test to verify failure**
  Run: `node --test apps/coldrelay-desk/tests/desk.test.mjs` -> Expected: FAIL.
- [ ] **Step 3: Implement `mandate-store.ts`, `coalition-store.ts`, `zero-key-runner.ts`, `site-actions.js`, and `site.js`**
  Ensure Vite build keeps `public/` runtime & action modules at exact unhashed URLs and `site.js` wraps `engine.actions` / `trace` after `boot()` cleanly without modifying `runtime/`.
- [ ] **Step 4: Implement clinical light-first Decision Workbench UI**
  Build Command Bar, Mandate Vault + `sly_data` Privacy Lock Inspector, interactive SVG 2D Pareto Frontier plot (`Landed Cost` vs `Delivered Shelf-Life`, clickable Dominated / Frontier / Nash-Winner dots with split-lot breakdown), Consent Card modal/drawer, and SHA-256 Receipt Ledger with per-peer `Confirm on Peer Site` window triggers + Reset Demo button.
- [ ] **Step 5: Verify & sync docs**
  Run: `npm run build && node scripts/verify-spec.mjs --target local && node --test apps/coldrelay-desk/tests/desk.test.mjs && python3 scripts/docs-check.py --sync-overviews --strict --diff` -> Expected: PASS.
- [ ] **Step 6: Commit**
  `git add apps/coldrelay-desk docs && git commit -m "feat(desk): implement ColdRelay Pareto workbench, Zero-Key runner, and BYOK bridge"`

---

### Task 7: 4-Origin Playwright E2E, `check_partner.mjs` Audit, & Final Amnesic Docs Walk

**Files:**
- Create: `tests/e2e/cross-origin.test.mjs`
- Create: `docs/00-how-to/deploy-cloudflare.md`

**Interfaces:**
- Consumes: `scripts/dev-cluster.mjs`, built `dist/` bundles of all 4 apps, `vendor/agentic-web/scripts/check_partner.mjs`

- [ ] **Step 1: Write `tests/e2e/cross-origin.test.mjs` (Playwright Chromium)**
  Launch `dev-cluster.mjs` across `127.0.0.1:8080`, `localhost:8081`, `[::1]:8082`, `127.0.0.2:8083` and assert:
  1. Zero console errors, zero CORS failures, zero CSP violations.
  2. Consent Card **Decline** aborts contact to that peer cleanly without fetching its manifest/bridge.
  3. Zero-Key full run **Allow** fetches all 3 peer manifests + hidden-iframe `ActionBridge` reads across origins, renders Pareto Frontier proving split-lot coalition dominates solo suppliers, and verifies `sly_data` strings (`patientCohortNote`) never appear in outgoing iframe/fetch logs.
  4. **Commit Coalition Hold** shows `irreversible` confirmation dialog, rejects a forced stale `expectedVersion`, accepts valid commit, produces valid WebCrypto SHA-256 receipt, and opens a clickable per-peer `write-window.js` confirmation popup that saves its hold and returns a `holdCode`.
- [ ] **Step 2: Run full local verification suite**
  Start `node scripts/dev-cluster.mjs` in the background, then run:
  - `npm test`
  - `node scripts/verify-spec.mjs --target local`
  - `node vendor/agentic-web/scripts/check_partner.mjs http://localhost:8081/nordic_biovault --origin http://127.0.0.1:8080`
  - `node vendor/agentic-web/scripts/check_partner.mjs http://[::1]:8082/meridian_pharmahub --origin http://127.0.0.1:8080`
  - `node vendor/agentic-web/scripts/check_partner.mjs http://127.0.0.2:8083/cryoroute_carrier --origin http://127.0.0.1:8080`
  - `node --test tests/e2e/cross-origin.test.mjs`
  Expected: ALL PASS.
- [ ] **Step 3: Production Cloudflare Pages dry-build check & Docs Amnesic Walk**
  Run: `node scripts/build-all.mjs --target prod && node scripts/verify-spec.mjs --target prod && python3 scripts/docs-check.py --sync-overviews --strict` -> Expected: PASS (exit `0`).
- [ ] **Step 4: Commit**
  `git add tests/e2e docs/00-how-to/deploy-cloudflare.md && git commit -m "test(e2e): add 4-origin Playwright E2E suite and Cloudflare deployment guide"`
