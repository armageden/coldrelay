# ColdRelay — Design Specification

> **Historical archive (pre-implementation, 2026-12-06).** This spec predates the shipped code and is not the current source of truth. Known superseded details: the desk's local origin is `127.0.0.2:8080` (not `127.0.0.1:8080`), the buyer mandate id is a djb2 correlation id (not a SHA-256 hash), the "no backend" wording is now "no central backend or database", and the edge reserve-floor gate is described in `README.md` and `docs/03-origins/peer-hubs.md`. Current behavior: see `docs/00-how-to/00-overview.md` and `docs/01-architecture/00-overview.md`.

**Target:** [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/) (Deadline: January 11, 2027 @ 8:00am PST)  
**Status:** Draft for Builder Review (Pre-Implementation)  
**Spec Target:** Open Agentic Web MVP Profile 0.3 (`cognizant-ai-labs/agentic-web` @ commit `973af218c654c3da30b013b7361a5f002bad2f94`)  

---

## 1. Intent & Why

### Problem
Regional clinics, community health centers, and NGO pharmacies routinely discard temperature-sensitive biologics and vaccines nearing expiry while neighboring clinics face acute stockouts—and small clinics cannot afford dedicated refrigerated freight. Plain single-provider websites fail because:
1. **No single supplier solves the shortfall alone:** Fulfilling an urgent clinic need often requires splitting lots across two independent hubs plus consolidating a third-party cold-chain carrier on a compatible `2–8°C` or `-20°C` corridor.
2. **Coupled multi-attribute trade-offs:** Unit cost, remaining shelf-life at arrival, thermal excursion margin, and delivery deadline interact non-linearly; a price-only lowest-bid RFQ picks expiring or thermally unsafe stock.
3. **Zero-trust privacy boundaries:** Clinics will not upload patient cohort urgency or maximum budget ceilings to a centralized SaaS broker, and suppliers/carriers will not expose private reserve margin floors to competitors or buyers.

### Strategic Fit (Why This Wins)
- **Extends Babak Hodjat's Arbiter:** Moves from his Python/Neuro-SAN 1-to-1 price-only [`agent-commerce-demo`](https://github.com/babakatwork/agent-commerce-demo) to a **100% browser-native, multi-party, multi-attribute Coalition Nash/Pareto Arbiter** across 4 distinct origins.
- **Aligns with Ramesh Raskar (MIT NANDA) & Risto Miikkulainen (Project Resilience / Davos WEF):** Decentralized cross-organizational healthcare/supply-chain coordination with strict `sly_data` locality, WebCrypto tamper-evident receipts, multi-objective Pareto decisioning, and high-visibility Social Good impact.
- **Differentiates from Existing Entries:** Avoids the saturated validator/auditor lane (16+ entries) and upgrades single-buyer price RFQs (*OpenRFQ*, *AegisWeave*) and simple local matching (*Second Helping*) with coupled split-lot coalition + logistics optimization and a bespoke non-chatbot **Pareto Trade-off Workbench**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **100% Stage-1 Spec Conformance:** Pass `build_network.mjs --check`, `check_partner.mjs`, and cross-origin browser E2E verification across 4 independently hosted HTTPS origins.
2. **Genuine Multi-Origin, Multi-Issue Coalition Solving:** Assemble and score single-supplier and multi-supplier split-lot + carrier coalitions across 4 coupled attributes (landed cost, minimum delivered shelf-life, thermal SLA margin, arrival time).
3. **Two Frictionless Live Modes:**
   - **Zero-Key Live Federated Mode:** Executes real cross-origin fetches (`agent-manifest.json`, `.network.json`) and real hidden-iframe `ActionBridge` calls across the 4 live origins, then runs the deterministic solver in the browser with zero API key required.
   - **Live LLM Mode (Otari OAuth + BYOK):** Runs the full `agentify-website` browser runtime (`alibaba/qwen3.8-flash` default via Otari, plus OpenRouter/OpenAI/Anthropic/Ollama) using plain delegation (`request` parameter, no AAOSA) so small models (3B–8B+) execute reliably.
4. **Reusable Open-Source Community Artifact:** Publish `@open-agentic/multi-arbiter` as a standalone, zero-dependency ESM/TypeScript library (multi-issue Pareto frontier + generalized Nash bargaining + WebCrypto SHA-256/ECDSA receipt sealing) with clear docs and tests.
5. **Bespoke Non-Chatbot Workbench UX:** Clinical/logistics light-first interface centered on live sliders, a 2D Pareto Frontier plot, origin Consent Cards, a `sly_data` Privacy Inspector, and human-confirmed settlement dialogs.

### Non-Goals
- No backend server, database, or centralized matching API.
- No real payment processing, real clinical PHI/HIPAA storage, or live ERP integrations.
- No AAOSA multi-agent chatter loops or complex multi-page site bloat on peer nodes.
- No reimplementation of the core `nsdeploy` browser engine (use the official `skills/agentify-website/runtime/` copy verbatim).

### Anti-Goals (Failure Even If Code Compiles)
- **Fake cross-origin calls:** Mocking peer sites in local JSON on the buyer origin instead of real cross-origin `ActionBridge` / network execution.
- **Bolted-on stock chat UI:** Shipping the default `agentify-website` template look without a unified decision workbench.
- **Leaked `sly_data` or API keys:** Passing clinic budget caps, patient cohort notes, or seller reserve floors across origin boundaries or into LLM prompts when sealing offers.
- **Broken on small models:** Giant multi-thousand-token instructions or >4 partner calls per turn that hit the runtime's 4-partner / 1-per-partner / 90s ceiling.

---

## 3. System Architecture & 4-Origin Topology

All 4 sites deploy to **4 distinct Cloudflare Pages (`*.pages.dev`) origins** (configurable at build time via an origin manifest/env override in case any default slug is taken—never sharing one host, because same-host deployments share local cookies/storage and break true cross-origin demonstration). Every origin ships a `public/_headers` file configuring `Access-Control-Allow-Origin: *` on public agent artifacts (`agent-manifest.json`, `<network>.network.json`, `links.json`, `agent-mcp.json`, `.well-known/*`), omitting `X-Frame-Options` on `bridge/`, and enforcing CSP + Trusted Types (`agentify-website`) + `sandbox-worker.js` isolation.

| Role | Project / Network Name | Production Origin Pattern (Cloudflare Pages) | Local Dev Host:Port | Exposed Capabilities |
|---|---|---|---|---|
| **1. Flagship Buyer Workbench** | `coldrelay-desk` / `coldrelay_desk` | `https://coldrelay-desk.pages.dev` | `http://127.0.0.2:8080` | Clinic demand UI, `sly_data` Vault, Pareto/Nash Arbiter, calls the 3 peers |
| **2. Surplus Hub A** | `nordic-biovault` / `nordic_biovault` | `https://nordic-biovault.pages.dev` | `http://localhost:8081` | Expiring & standard `2–8°C` / `-20°C` biologics lots, sealed offer generator, window-confirmed hold |
| **3. Surplus Hub B** | `meridian-pharmahub` / `meridian_pharmahub` | `https://meridian-pharmahub.pages.dev` | `http://[::1]:8082` | Complementary lots (shorter expiry / lower reserve or bulk tiers), sealed offer generator, window-confirmed hold |
| **4. Cold-Chain Carrier** | `cryoroute-carrier` / `cryoroute_carrier` | `https://cryoroute-carrier.pages.dev` | `http://127.0.0.1:8083` | Single-stop & multi-hub consolidated refrigerated routes, thermal excursion guarantees, window-confirmed dispatch |

> **Local Multi-Origin Note:** Because `runtime/byok.js` shares local cookies across ports of the same hostname (`127.0.0.1` vs `localhost`), automated E2E tests and local multi-origin runs must bind the 4 sites to 4 distinct hostnames (`127.0.0.1`, `localhost`, `[::1]`, and `127.0.0.2` on Linux loopback) and configure `allowed_peers` + `callerOrigins` accordingly via build-time environment target (`local` vs `prod`).

### Runtime Budget Alignment
From `skills/agentify-website/references/linking.md`, the reference runtime enforces per user turn:
- **Max 4 partner calls**, **max 1 call per partner network**, **max 24 agent calls**, **max 90s**.
- Calling 3 peer origins (`nordic_biovault`, `meridian_pharmahub`, `cryoroute_carrier`) uses **3 partner calls (1 each)** per orchestration turn—cleanly inside the hard ceiling.
- Each site uses **at most 1–2 internal agents** (1 front agent on each peer site; 1 front orchestrator + optional 1 specialist explainer on `coldrelay-desk`) using plain `request` parameter delegation (no AAOSA) so small models complete well under 90s.

---

## 4. Domain Grounding & Privacy Boundary

### WHO/CDC-Grounded Reference Catalog
Product SKUs use realistic published cold-chain parameters (non-proprietary WHO PQS / CDC vaccine storage bands and typical shelf-life profiles), with clearly labeled demonstration clinic/supplier entities:
- **`INS-GLAR-100`** — Insulin Glargine 100U/mL pens (`2–8°C`, max excursion `4h`, min clinic usable shelf-life `30–90d`).
- **`MCV4-CONJ-10`** — Meningococcal Conjugate MCV4 10-dose vials (`2–8°C`, max excursion `6h`).
- **`RAB-IG-150`** — Rabies Immune Globulin 150 IU/mL (`2–8°C`, max excursion `2h` — high thermal sensitivity).
- **`MRNA-RESP-20`** — Ultra-cold / Frozen Biologic Stock (`-20°C`, max excursion `1.5h` — requires active cryogenic courier leg).

### Strict `sly_data` & Sealed-Commitment Boundary
| Data Element | Owner | Shared Cross-Origin? | Enforced By |
|---|---|---|---|
| Clinic `maxBudgetUsd`, `minShelfLifeDays`, `urgencyWeight`, `patientCohortNote` | `coldrelay-desk` (`sly_data`) | **NO** — stays in buyer browser; Flow 2 provider still receives chat/tool calls including `set_mandate` values (see current README) | `sly_data` deny-by-default + arbiter evaluates locally |
| Sanitized request (`sku`, `tempBand`, `maxTransitHours`) | `coldrelay-desk` → Peers | **YES** (<140 chars in Consent Card; fixed builder in Zero-Key and rewritten before Flow 2 peer sessions) | `buildSanitizedPeerRequest` + Flow 2 guards |
| Supplier `floorUnitPrice` & Carrier `freightFloorUsd` | Peer Origin | **Browser-bounded** — production client JS strips numeric values and the edge worker serves them only to same-origin bridge reads; desk heap holds them for solving; LLM-facing results and UI strip them | Peer `bridge-actions.js` + `_worker.js`; see current `README.md` and `docs/03-origins/peer-hubs.md` |
| Peer public lots (`lotId`, `availableUnits`, `expiryDays`, `listPrice`) | Peer → `coldrelay-desk` | **YES** (via read-only `ActionBridge` iframe) | `bridge-actions.js` (`effect: "read"`, `callerOrigins: ["*"]`) |

*Historical MVP Privacy Note (superseded by current `README.md`):* In a static browser-only architecture (`deployment.mode: "static"`) with no peer backend servers, a peer's offer curve lives in its public JS (`bridge-actions.js`). Current implementation: Zero-Key peer requests and Flow 2 remote peer request text use the fixed sanitized line; the Flow 2 provider receives chat/tool calls including `set_mandate` values; production client JS strips numeric reserve floors and edge workers gate them with same-origin fetch metadata (forgeable by non-browser clients; not confidentiality against `curl`); the desk JS heap holds floors for solving, while LLM-facing results and buyer UI strip them. See `README.md` and `docs/03-origins/peer-hubs.md`.

---

## 5. Mathematical Core: `@open-agentic/multi-arbiter`

A standalone, zero-dependency TypeScript/ESM package in `packages/multi-arbiter/`:

### Inputs
1. **Buyer Mandate (Private Local):**
   - `sku`, `requiredUnits`, `requiredTempBand` (`2-8C` | `-20C`)
   - Hard constraints: `maxBudgetUsd`, `minRemainingShelfLifeDays`, `maxTransitHours`
   - Normalized preference weights summing to `1.0`: `wCost`, `wFreshness`, `wSpeed`, `wThermal`
2. **Supplier Offers (2+ Hubs):**
   - Each supplier returns available lots `{ lotId, unitsAvailable, listUnitPrice, floorUnitPrice, remainingShelfLifeDays, pickupHub, tempBand }`.
3. **Carrier Route Quotes:**
   - Single-hub pickup legs and **consolidated multi-hub milk-run legs** `{ legId, hubsCovered[], freightListUsd, freightFloorUsd, transitHours, tempBandSupported[], predictedExcursionHours }`.

### Deterministic Solver Pipeline
1. **Coalition Enumeration:**
   - Generate all feasible allocations across Supplier A (`0..100%`), Supplier B (`0..100%`), and matching Carrier legs (single-stop when 1 supplier covers `100%`; consolidated multi-hub leg when splitting across both suppliers).
   - Split-lot step granularity (exact discrete lot boundaries + `10%` increments) keeps evaluation deterministic and `<5 ms` in the browser.
2. **Hard Feasibility Filter (Fail-Closed):**
   - Total units `>= requiredUnits`
   - Carrier supports `requiredTempBand`, `transitHours <= maxTransitHours`, and **thermal excursion gate:** `carrier.predictedExcursionHours <= sku.maxExcursionHours` (yielding `thermalSafetyMarginHours = sku.maxExcursionHours - carrier.predictedExcursionHours >= 0`).
   - Worst-case lot `remainingShelfLifeDays - ceil(transitHours / 24) >= minRemainingShelfLifeDays`
   - Minimum achievable total cost `(sum(floorUnitPrice * qty) + freightFloorUsd) <= maxBudgetUsd`
3. **Multi-Attribute Nash Bargaining Clearing:**
   - For each feasible coalition, compute the **joint feasible settlement point** (cost split across buyer & active coalition members) maximizing the weighted **Nash Product**:
     $$\max \left( U_{\text{buyer}}(c, f, t, m) \right)^{\alpha} \cdot \prod_{k \in \text{coalition}} \left( U_{\text{party}_k}(c_k) \right)^{\beta_k}$$
     where:
     - $U_{\text{buyer}} = w_{\text{cost}} u_{\text{cost}} + w_{\text{fresh}} u_{\text{fresh}} + w_{\text{speed}} u_{\text{speed}} + w_{\text{thermal}} u_{\text{thermal}}$, with `u_cost` normalized linearly over `[minCoalitionFloorCost, maxBudgetUsd]` and `u_fresh`, `u_speed`, `u_thermal` normalized against hard thresholds and candidate min/max spans.
     - Equal aggregate bargaining power (`1 : 1` buyer vs. active coalition): $\alpha = 1$ and $\beta_k = 1 / |S_{\text{coalition}}|$ so multi-supplier splits are not mathematically penalized relative to single-supplier deals.
     - $U_{\text{party}_k}$ is each active supplier/carrier's normalized surplus above its reserve floor (`(agreedPrice - floor) / (list - floor)`), constrained by `agreedPrice <= listPrice` and `totalCost <= maxBudgetUsd`.
4. **4D Pareto Frontier Extraction:**
   - Extract the **non-dominated Pareto set** across `(Total Landed Cost, Effective Min Shelf-Life Days, Transit Hours, Thermal Safety Margin)` so the UI plots **Dominated Offers** vs **Pareto Frontier** vs **Nash-Optimal Coalition Deal**, including an explicit delta showing *why* a split-lot coalition beats every solo supplier option.
5. **WebCrypto Receipt & Settlement State Model:**
   - Canonical JSON hash (`SHA-256`) + buyer-session ephemeral ECDSA P-256 signature over `{ mandateHash, coalitionPlan, exactPrices, expectedVersion, expiresAt }`. (Session-scoped ECDSA provides self-contained tamper evidence without requiring peer key registries.)
   - **Settlement Flow:** Buyer's **Commit Coalition Hold** (`irreversible` dialog on `coldrelay-desk`) checks `expectedVersion` + `expectedTotalUsd`, saves the committed hold to `localStorage` (with a **Reset Demo State** control for judges), and issues the SHA-256 Receipt. The Receipt Ledger then provides explicit per-partner **Confirm on Peer Site** buttons (`bridge/write-window.js` popups opened directly on user click—preventing browser popup-blocker blocks on 3 simultaneous windows and avoiding brittle distributed 3-phase rollback across static tabs). Each peer's `write-window.js` persists its own hold in its origin's `localStorage` with `expectedVersion` + `expectedTotalUsd` checks and returns a peer hold code tied to `mandateHash`.

---

## 6. Approaches Considered & Selected Architecture

| Approach | Summary | Trade-off | Verdict |
|---|---|---|---|
| **A. Custom `nsdeploy` Runtime Rewrite** | Re-implement HOCON/agent execution, BYOK, and ActionBridge from scratch in React/TS | High risk of subtle Stage-1 spec bugs (`runner.js` limits, Otari EU 421, Trusted Types) in 36 days | **Rejected** |
| **B. Pure Stock `agentify-website` Template** | Copy `examples/guesthouse_agentified` styling & chat sidebar directly | Looks identical to 30+ other Devpost submissions; fails *Design* differentiation | **Rejected** |
| **C. Hybrid: Verbatim Spec Runtime + Custom Decision Workbench (Selected)** | Keep `skills/agentify-website/runtime/` intact for 100% MVP 0.3 compliance; wrap it inside a custom TypeScript/Vite Pareto Workbench (`ColdRelay`) + clean Vite/static peer sites + standalone `@open-agentic/multi-arbiter` package | Clean separation: zero runtime compliance risk, distinctive UX, strict TS unit tests on math & actions | **Selected** |

---

## 7. Repository & Deployment Structure

```text
coldrelay/
├── package.json                     # npm workspaces (Node >= 22)
├── packages/
│   └── multi-arbiter/               # Standalone open-source ESM/TS library
│       ├── src/
│       │   ├── types.ts
│       │   ├── catalog.ts           # WHO/CDC cold-chain reference SKUs & validation
│       │   ├── solver.ts            # Coalition enumeration, Pareto frontier, Nash bargaining
│       │   ├── receipt.ts           # WebCrypto SHA-256 / ECDSA P-256 receipt sealing
│       │   └── index.ts
│       ├── tests/
│       │   └── solver.test.ts       # Deterministic math, edge cases, feasibility refusals
│       └── README.md                # Community-ready docs
├── apps/
│   ├── coldrelay-desk/              # Origin 1: Flagship Buyer Workbench
│   │   ├── index.html
│   │   ├── src/                     # TS UI (Pareto chart, sliders, sly_data vault, command bar)
│   │   ├── public/                  # Static spec artifacts + runtime/ + _headers
│   │   │   ├── agent-manifest.json
│   │   │   ├── coldrelay_desk.hocon
│   │   │   ├── coldrelay_desk.network.json
│   │   │   ├── links.json
│   │   │   ├── site-actions.js
│   │   │   ├── bridge/
│   │   │   ├── runtime/             # Verbatim copy from cognizant-ai-labs/agentic-web
│   │   │   └── _headers             # CORS (* on manifests/networks) + CSP + sandbox-worker CSP
│   │   └── tests/                   # Action + manifest + bridge + UI tests
│   ├── nordic-biovault/             # Origin 2: Surplus Supplier A
│   ├── meridian-pharmahub/          # Origin 3: Surplus Supplier B
│   └── cryoroute-carrier/           # Origin 4: Cold-Chain Logistics Peer
├── scripts/
│   ├── build-all.mjs                # Builds TS packages + runs build_network.mjs on all 4 sites
│   ├── verify-spec.mjs              # Runs build_network.mjs --check + check_partner.mjs across all 4
│   └── dev-cluster.mjs              # Serves all 4 origins on distinct local hostnames for E2E
└── tests/
    └── e2e/
        └── cross-origin.test.mjs    # Headless Chromium (Playwright) multi-origin E2E test
```

### Build & Vite Integration Rule (Critical for `agentify-website` Compatibility)
- `build_network.mjs` expects `agent-manifest.json`, `<network>.hocon`, `<network>.network.json`, `site-actions.js`, `bridge/`, and `runtime/` at the **served site root** with exact ES module paths (`./runtime/...`, `./site-actions.js`).
- Therefore, Vite for `coldrelay-desk` (and peer sites) outputs into `dist/` while copying the spec root files (`public/`) unbundled/unhashed so `site-actions.js` and `bridge/bridge-actions.js` share **one exact module URL** with the browser runtime (preventing split module state, per `site_actions.md` Rule #6).
- `@open-agentic/multi-arbiter` builds to a single browser-ready ESM bundle (`dist/index.js`) imported by both the Workbench UI and `site-actions.js`.

---

## 8. User Flows & Acceptance Criteria

### Flow 1: Zero-Key Live Federated Run (5-Second Judge Flow)
*(Implementation note: `runtime/action-transport.js` exports `ActionBridgeClient`, and `runtime/engine.js` exposes `engine.onConsent` + `fetchManifest` independently of `runner.js`, so Zero-Key mode drives the exact same Consent Card and hidden-iframe `ActionBridge` pipeline as LLM mode without needing an API key.)*
1. Judge opens the flagship origin (no API key entered).
2. Selects a clinical scenario preset (e.g., *"Rural Clinic — 400 vials Insulin Glargine 2–8°C within 36h, Budget $6,200, Min 45d shelf-life"*) or adjusts sliders directly, then clicks **Run Coalition Arbiter**.
3. Page displays explicit **Origin Consent Cards** via `engine.onConsent` before contacting each peer origin (`nordic-biovault`, `meridian-pharmahub`, `cryoroute-carrier`) with the sanitized `<140 char` query.
4. On approval, `ActionBridgeClient` executes **real cross-origin manifest fetches + hidden-iframe `ActionBridge` reads** against the 3 live peer origins.
5. `@open-agentic/multi-arbiter` computes all single-hub and split-lot coalitions, plots the **Pareto Frontier** (`Landed Cost` vs. `Min Delivered Shelf-Life`), highlights **why** the 60/40 split-lot coalition + consolidated `CryoRoute` leg beats either single supplier alone, and shows exact `sly_data` fields that never left the browser.
6. Clicking **Commit Coalition Hold** triggers an `irreversible` confirmation dialog showing exact lot quantities, total USD, expiry dates, and `expectedVersion`, then outputs a verifiable **WebCrypto SHA-256 Settlement Receipt** with per-peer confirmation buttons opening each partner's `bridge/write-window.js`.

### Flow 2: Live LLM BYOK / Otari OAuth Mode
1. Visitor connects via **Connect with Otari** (zero app registration needed—Otari uses site origin as client ID; default model `alibaba/qwen3.8-flash`) or pastes an OpenRouter/OpenAI/Anthropic/local Ollama key in `⚙ AI model settings`.
2. Visitor types a natural-language request in the Workbench Command Bar (e.g., *"We need 250 doses of Rabies IG at 2–8°C before Friday; freshness matters more than saving the last $200."*). Private ceiling fields (`maxBudgetUsd`, `minShelfLifeDays`, weights, cohort note) default to the local UI Vault, and if any constraint is spoken in chat, `website_set_mandate` (`effect: "write"`, immediate with no extra confirmation popup) moves it into local `sly_data` and strips it before any peer call.
3. Front agent calls the 3 partner networks (`nordic_biovault`, `meridian_pharmahub`, `cryoroute_carrier`) with concise `<140 char` sanitized queries, triggering real `engine.onConsent` Consent Cards and hidden-iframe `ActionBridge` reads.
4. **Zero-JSON-echoing handoff:** `site.js` wraps `engine.actions` / `trace` after `boot()` (leaving `runtime/` untouched) so structured JSON results returned by peer `ActionBridge` calls are automatically stored in `CoalitionStore`. The front agent then calls `website_solve_coalition({})` (`effect: "read"`, zero brittle JSON array arguments for a 3B–8B model), which reads the `sly_data` Mandate Vault + `CoalitionStore`, updates the Pareto Frontier UI, and returns the Nash-optimal recommendation.
5. Visitor explicitly confirms any reservation hold via the `irreversible` confirmation dialog and optional per-peer `bridge/write-window.js` confirmation buttons.

### Acceptance Gates & Self-Maintaining Docs Loop (Mandatory Before Submission)
- [ ] **Self-Maintaining Docs (`AGENTS.md` + `docs/` + `scripts/docs-check.py`):** Maintain an `AGENTS.md` router (`<= 80` lines), `docs/00-how-to/` recipes, `docs/01-architecture/` + `docs/02-multi-arbiter/` + `docs/03-origins/` reference pages, and `scripts/docs-check.py --strict --diff` synced after every `zcode` milestone so zero context is lost across sessions.
- [ ] `node scripts/verify-spec.mjs` passes with **0 errors, 0 warnings** across all 4 origins.
- [ ] `npm test` passes 100% unit tests for `@open-agentic/multi-arbiter` (Pareto dominance, Nash clearing, hard constraint rejections, split-lot superiority fixtures, tamper-detection on receipts) and site action tests (`stale expectedVersion`, `sly_data` non-leakage scan).
- [ ] Headless Chromium E2E test against the 4 local origins verifies: Zero-Key full run, Consent Card decline/allow behavior, real cross-origin `ActionBridge` iframe reads, `write-window.js` confirmation, and zero console/CORS/CSP errors.
- [ ] Live LLM smoke test passes on **at least one small model** (`alibaba/qwen3.8-flash` via Otari or equivalent) and one frontier model.
- [ ] Deployed across 4 live HTTPS origins with CORS/CSP verified from an external origin via `check_partner.mjs`.
- [ ] `<2 min` narrated YouTube demo video + screenshots + `docs/agentic_websites.md` PR submitted before **Jan 11, 2027 @ 8:00am PST**.

---

## 9. Left to the Builder (Implementation Plan Decisions)
- Exact Vite build config / CSS layout details, visual micro-interactions, and SVG Pareto chart styling (must preserve high-contrast clinical light theme and responsive mobile layout).
- Specific synthetic lot quantities, unit prices, and route distances tuned so each preset scenario mathematically proves split-lot Pareto dominance over solo suppliers.
- Exact copy for peer landing pages (`nordic-biovault`, `meridian-pharmahub`, `cryoroute-carrier`) so each peer also stands alone as a clean, authentic agentic website if a judge opens its URL directly.
