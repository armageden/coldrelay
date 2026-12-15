---
description: The three supply-side origins (nordic-biovault, meridian-pharmahub, cryoroute-carrier): their lots and lanes, shared bridge actions, and window-confirmed writes.
universe: live
covers:
  - apps/nordic-biovault/public/site-actions.js
  - apps/nordic-biovault/public/js/hub-store.js
  - apps/nordic-biovault/public/bridge/bridge-actions.js
  - apps/nordic-biovault/public/bridge/write-window.js
  - apps/meridian-pharmahub/public/site-actions.js
  - apps/meridian-pharmahub/public/js/hub-store.js
  - apps/meridian-pharmahub/public/bridge/bridge-actions.js
  - apps/meridian-pharmahub/public/bridge/write-window.js
  - apps/cryoroute-carrier/public/site-actions.js
  - apps/cryoroute-carrier/public/js/carrier-store.js
  - apps/cryoroute-carrier/public/bridge/bridge-actions.js
  - apps/cryoroute-carrier/public/bridge/write-window.js
  - apps/nordic-biovault/public/_worker.js
  - apps/meridian-pharmahub/public/_worker.js
  - apps/cryoroute-carrier/public/_worker.js
  - apps/nordic-biovault/public/agent-manifest.json
  - apps/nordic-biovault/public/nordic_biovault.hocon
  - apps/nordic-biovault/public/site.js
  - apps/nordic-biovault/app.js
  - apps/nordic-biovault/styles.css
  - apps/meridian-pharmahub/public/agent-manifest.json
  - apps/meridian-pharmahub/public/meridian_pharmahub.hocon
  - apps/meridian-pharmahub/public/site.js
  - apps/meridian-pharmahub/app.js
  - apps/meridian-pharmahub/styles.css
  - apps/cryoroute-carrier/public/agent-manifest.json
  - apps/cryoroute-carrier/public/cryoroute_carrier.hocon
  - apps/cryoroute-carrier/public/site.js
  - apps/cryoroute-carrier/app.js
  - apps/cryoroute-carrier/styles.css
symbols:
  - HubStore
  - CarrierStore
  - SiteActions
  - INITIAL_LOTS
  - createStore
  - getSealedOffers
  - placeLotHold
  - resetDemoState
  - BridgeActions
  - WriteWindow
last_verified: 2026-12-16
---

**Back:** [00-overview](./00-overview.md)

# Peer Hubs

`nordic-biovault` and `meridian-pharmahub` are the two supply-side origins, and
`cryoroute-carrier` is the logistics origin. Each is a standalone static agentic
website that also shares a small, sealed action set with the ColdRelay desk over
the Open Agentic Web action bridge.

## Contents

- [Lots](#lots)
- [Shared actions](#shared-actions)
- [Carrier](#carrier)
- [Invariants & Behavior](#invariants-behavior)
- [Change Impact](#change-impact)

## Lots

Each hub starts from a fixed inventory (`INITIAL_LOTS`) tuned so the desk's
split-lot Pareto proof has complementary sizes, prices, reserves and expiries.
Nordic and Meridian both stock all four SKUs, but with different lot ids
(`NB-*` vs `MP-*`), unit counts, list prices, `floorUnitPrice` reserves and
`remainingShelfLifeDays`.

## Shared actions

Registered by `BridgeActions.registerActions` in each hub's
`apps/nordic-biovault/public/bridge/bridge-actions.js` and
`apps/meridian-pharmahub/public/bridge/bridge-actions.js`:

- `get_hub_catalog({ sku? })` — `effect: "read"`, `availability: "bridge"`,
  `callerOrigins: ["*"]`. Returns public lots only, and never a `floorUnitPrice`.
- `get_sealed_offers({ sku, requiredUnits? })` — read, bridge,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`, via `BridgeActions.SEALED_CALLERS`).
  Returns `{ hubId, pickupHub, offers }` where each offer is a `SupplierLot` carrying the
  sealed `floorUnitPrice`.
- `place_lot_hold(...)` — `effect: "irreversible"`, bridge, `confirmsInWindow: true`,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`). Defined by
  `WriteWindow.definition` in `apps/nordic-biovault/public/bridge/write-window.js:27-34`
  (and the Meridian twin), registered by `BridgeActions.registerActions` in
  `apps/nordic-biovault/public/bridge/bridge-actions.js:28-32`; it renders the
  confirmation window.

## Invariants & Behavior

- **Partner bridge tools stay off homepages.**
  `apps/nordic-biovault/public/agent-manifest.json` (and peer equivalents) keeps
  `get_sealed_offers` (hubs) and `quote_cold_route` (carrier) in
  `actions.agentTools` so partner bridge execution can discover them; the public
  `apps/nordic-biovault/public/site-actions.js` (and peer equivalents) does not
  register either action, and `sample_queries` does not promote sealed quotes.
  The manifests also retain `place_lot_hold` and `book_cold_dispatch` for partner
  bridge execution, but homepage `apps/nordic-biovault/public/site-actions.js`
  (and peer equivalents) does not register them;
  `apps/nordic-biovault/public/bridge/write-window.js` (and peer equivalents)
  owns these window-confirmed writes.
  Each peer HOCON tells its partner agent to use the corresponding `website_*`
  tool for sealed quotes and never repeat reserve floors.
- **One shared store.** The hub page script, `apps/nordic-biovault/public/site-actions.js`,
  and `apps/nordic-biovault/public/bridge/bridge-actions.js` all import the same
  `apps/nordic-biovault/public/js/hub-store.js` module URL (with the Meridian twins
  under `apps/meridian-pharmahub/public/`), so the assistant, the visible table and
  the bridge read one mutable `HubStore`. The module exports one `store` singleton
  shared with `apps/nordic-biovault/public/site-actions.js` and the app entry.
- **Persisted state validation.** `getState()` falls back to the tuned initial
  inventory/lanes when persisted lot or leg records have an invalid shape;
  `getSealedOffers()` omits depleted lots (`unitsAvailable <= 0`).
- **Node-safe storage.** `createStore` uses `localStorage` when present and falls
  back to an in-memory store otherwise, so the peer unit tests run under Node.
- **Contained mobile tables.** Each peer's wide inventory/lane table sits inside
  `.table-scroll` (`overflow-x: auto; max-width: 100%`), and `main`/`section`
  have `min-width: 0`; the table may scroll inside its card but the page itself
  must not overflow horizontally at `390x844`.
- **Strictly gated edge-sealed reserves.** Production builds (`scripts/build-all.mjs`,
  `stripClientReserves`, lines 96-98) rewrite `floorUnitPrice` and `freightFloorUsd`
  to `null` in the browser-served stores (`apps/nordic-biovault/public/js/hub-store.js`,
  `apps/meridian-pharmahub/public/js/hub-store.js`, `apps/cryoroute-carrier/public/js/carrier-store.js`); the
  desk's `stripSealedReserves` (`apps/coldrelay-desk/public/site.js:76-98`) omits
  those keys entirely rather than rewriting them to `null`. Each peer's route map (for example `apps/nordic-biovault/public/_routes.json`)
  includes `["/api/*", "/mcp*"]` for its edge worker
  (`apps/nordic-biovault/public/_worker.js`, `apps/meridian-pharmahub/public/_worker.js`,
  `apps/cryoroute-carrier/public/_worker.js`). `GET /api/sealed-offers` (hubs) and
  `GET /api/sealed-routes` (carrier) answer only when `X-ColdRelay-Bridge: 1` and
  `Sec-Fetch-Site: same-origin` are both present (`isSameOriginBridgeRequest`, for
  example `apps/nordic-biovault/public/_worker.js:65-79`). A present `Origin` or
  `Referer` must match the worker's origin; a missing one is accepted. Cross-site
  requests and missing fetch metadata get `403`, and sealed responses set no
  `Access-Control-Allow-Origin`.
- **Fail-closed floor hydration.** Each peer's `WriteWindow.resolveFloor()` first
  queries its same-origin `/api/sealed-offers` or `/api/sealed-routes` endpoint in
  HTTP(S) contexts; a finite local floor is used only when that endpoint returns
  `404` in local development. Other non-2xx, malformed, missing-floor, and network
  failures fail closed, so stale `localStorage` cannot override an edge floor.
  Non-HTTP unit-test contexts use the finite local floor directly.
- **Public read-only `/mcp`.** `POST /mcp` is a read-only JSON-RPC facade over
  `get_hub_catalog` (hubs) or `get_carrier_lanes` (carrier), with CORS `*` and no
  reserve floors. It serves static baseline catalog/lane data, not browser-local
  holds. MCP and sealed API responses include `nosniff`, no-referrer, DENY framing,
  and `default-src 'none'; frame-ancestors 'none'` headers. The MCP request reader
  cancels bodies over 32 KB, rejects `id: null` and unknown id-less methods with
  `400` / `-32600`, and accepts only `notifications/initialized` or
  `notifications/cancelled` without an id. `GET /mcp` returns `405` with `Allow: POST, OPTIONS`
  (`apps/nordic-biovault/public/_worker.js:149-155`). `tools/call` arguments must be
  omitted or a plain object whose only key is the optional string `sku` or
  `tempBand`; anything else returns JSON-RPC `-32602` (`validToolArguments`).
- **Deterministic mandate ids.** The write-window schemas describe `mandateHash`
  as a deterministic mandate hash, not SHA-256: the solver's synchronous djb2
  stable id is only an anti-stale correlation value, while the receipt payload's
  separate `digestHex` is the real SHA-256 digest.
- **Fail-closed holds.** `checkLotHold` and `placeLotHold` run every check
  before any mutation. Both refuse a non-finite or negative `agreedUnitPrice`,
  an `agreedUnitPrice` above the lot's `listUnitPrice`, and a non-finite or
  negative `expectedTotalUsd`, before they compare totals —
  so `NaN`, `undefined`, and `Infinity` can never slip past the `$0.01` gap
  check. A stale `expectedVersion`, an `expectedTotalUsd` off by more than
  `$0.01`, or `units > unitsAvailable` is refused the same way. Every refusal
  returns `{ ok: false, reason }` and changes nothing; a valid hold decrements
  the lot, bumps `version`, and records a `holdCode`.
- **Reset.** `resetDemoState()` restores `INITIAL_LOTS`, clears holds, and resets
  the version; the page exposes it through the Reset Demo State button.
- **Confirmation popup.** `WriteWindow.showForm()` adds a viewport meta tag when
  absent, replaces the body with only its header and form, and cancels an unfinished
  write on `pagehide`. `.panel p` wraps long mandate hashes.

## Carrier

`cryoroute-carrier` runs the cold-chain route legs. `INITIAL_LEGS` holds seven tuned
legs — single and consolidated (`CR-MILKRUN-28`, `CR-MILKRUN-ECON28`,
`CR-MILKRUN-M20`) across the `nordic` and `meridian` hubs, in `2-8C` and `-20C`
bands. `CR-MILKRUN-ECON28` is the cheaper but slower and less thermally safe
2-8C milk-run ($640 list / $540 reserve, 30 h, 2.8 h predicted excursion) that
keeps the insulin Pareto frontier multi-point. Its 2.8 h excursion exceeds the
2 h Rabies IG limit noted in `apps/cryoroute-carrier/public/js/carrier-store.js:21-22`.
`CR-EXPRESS-UNSAFE` deliberately predicts a `5.0h` excursion so the arbiter's
fail-closed `EXCURSION_EXCEEDED` gate is provably exercised for strict SKUs.

Registered by `BridgeActions.registerActions` in
`apps/cryoroute-carrier/public/bridge/bridge-actions.js`:

- `get_carrier_lanes({ tempBand? })` — read, bridge, `["*"]`. Returns public lane
  metadata only, and never a `freightFloorUsd`.
- `quote_cold_route({ tempBand, maxTransitHours })` — read, bridge,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`, via `BridgeActions.SEALED_CALLERS`).
  Returns `CarrierQuote[]` (matching legs with free slots and `transitHours <= maxTransitHours`) with
  the sealed `freightFloorUsd` and `predictedExcursionHours`.
- `book_cold_dispatch(...)` — irreversible, bridge, `confirmsInWindow: true`,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`). Defined by
  `apps/cryoroute-carrier/public/bridge/write-window.js`. In HTTP(S) contexts it
  queries same-origin `/api/sealed-routes` first and uses the finite local floor
  only after `404`; other failures fail closed. The edge request carries
  `X-ColdRelay-Bridge: 1`, and the resolved value is passed to `checkDispatch` as
  `resolvedFloor`.

`CarrierStore` (`apps/cryoroute-carrier/public/js/carrier-store.js`) mirrors the
hub shape: one shared store across the page, `SiteActions` and the bridge; a
Node-safe `createStore`; and a fail-closed `checkDispatch` / `bookColdDispatch`
that rejects a non-finite or negative `agreedFreightUsd`, freight above
`freightListUsd`, a non-finite or negative `expectedTotalUsd`, a stale
`expectedVersion`, an
`agreedFreightUsd`/`expectedTotalUsd` gap above `$0.01`, an unknown `legId`, or a
leg with no free slot — mutating nothing — before a valid confirmation
decrements `slotsAvailable`, bumps `version`, and records a `dispatchCode`.

`apps/nordic-biovault/tests/peer.test.mjs`,
`apps/meridian-pharmahub/tests/peer.test.mjs`, and
`apps/cryoroute-carrier/tests/carrier.test.mjs` each pin the non-finite /
negative and above-list price and total refusals: `NaN`, `undefined`, `Infinity`,
an above-list amount, and a negative amount all fail closed with no version bump
and no inventory or slot change. They also pin the strict sealed-floor gate (`X-ColdRelay-Bridge: 1`
without `Sec-Fetch-Site` is `403`, and mismatched `Origin`/`Referer` hints are
rejected), edge-first write floors and 404-only local fallback, persisted-state
validation, shared-store identity, MCP security headers/body caps/JSON-RPC errors,
baseline-data descriptions, and malformed `tools/call` arguments. The browser
suite also checks the 390px Pareto disclosure and confirmation popup wrapping.

## Change Impact

- **Hits:** `apps/<hub>/tests/peer.test.mjs` and
  `apps/cryoroute-carrier/tests/carrier.test.mjs` assert the lot/leg numbers, the
  catalog/sealed-offer/quote shapes, hold and dispatch semantics, bridge
  `callerOrigins`, edge-worker gates, floor hydration, and `/mcp` validation;
  `apps/<peer>/public/_worker.js` owns the edge floor gate and public MCP facade;
  `apps/<peer>/public/agent-manifest.json` advertises that facade;
  `apps/<peer>/index.html` and `apps/<peer>/styles.css` own the mobile table
  containment checked by `tests/e2e/cross-origin.test.mjs`;
  `scripts/build-all.mjs` renders `__ORIGIN_DESK__` in each built bridge.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim; `packages/multi-arbiter/**`.
- **External consumers:** the ColdRelay desk calls the bridge reads and the
  window-confirmed hold and dispatch.

## See

- Nordic store: `apps/nordic-biovault/public/js/hub-store.js`
- Nordic actions: `apps/nordic-biovault/public/site-actions.js`
- Nordic bridge: `apps/nordic-biovault/public/bridge/bridge-actions.js`
- Meridian store: `apps/meridian-pharmahub/public/js/hub-store.js`
- Meridian actions: `apps/meridian-pharmahub/public/site-actions.js`
- Meridian bridge: `apps/meridian-pharmahub/public/bridge/bridge-actions.js`
- Carrier store: `apps/cryoroute-carrier/public/js/carrier-store.js`
- Carrier actions: `apps/cryoroute-carrier/public/site-actions.js`
- Carrier bridge: `apps/cryoroute-carrier/public/bridge/bridge-actions.js`
