---
description: The three supply-side origins (nordic-biovault, meridian-pharmahub, cryoroute-carrier): their lots and lanes, shared bridge actions, and window-confirmed writes.
universe: live
covers:
  - apps/nordic-biovault/public/site-actions.js
  - apps/nordic-biovault/public/js/hub-store.js
  - apps/nordic-biovault/public/bridge/bridge-actions.js
  - apps/meridian-pharmahub/public/site-actions.js
  - apps/meridian-pharmahub/public/js/hub-store.js
  - apps/meridian-pharmahub/public/bridge/bridge-actions.js
  - apps/cryoroute-carrier/public/site-actions.js
  - apps/cryoroute-carrier/public/js/carrier-store.js
  - apps/cryoroute-carrier/public/bridge/bridge-actions.js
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
last_verified: 2026-12-10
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
  `apps/nordic-biovault/public/bridge/write-window.js` (and the Meridian twin),
  which renders the confirmation window.

## Invariants & Behavior

- **One shared store.** The hub page script, `apps/nordic-biovault/public/site-actions.js`,
  and `apps/nordic-biovault/public/bridge/bridge-actions.js` all import the same
  `apps/nordic-biovault/public/js/hub-store.js` module URL (with the Meridian twins
  under `apps/meridian-pharmahub/public/`), so the assistant, the visible table and
  the bridge read one mutable `HubStore`.
- **Node-safe storage.** `createStore` uses `localStorage` when present and falls
  back to an in-memory store otherwise, so the peer unit tests run under Node.
- **Edge-sealed reserves & public read-only `/mcp`.** In production (`--target prod`),
  `scripts/build-all.mjs` strips numeric `floorUnitPrice` and `freightFloorUsd`
  values from each peer's built store (`apps/nordic-biovault/public/js/hub-store.js`,
  `apps/meridian-pharmahub/public/js/hub-store.js`, and
  `apps/cryoroute-carrier/public/js/carrier-store.js`, replacing them with `null`).
  Each peer ships a route map (`apps/nordic-biovault/public/_routes.json` and its
  peers', routing only `/api/*` and `/mcp`) and an edge worker
  (`apps/nordic-biovault/public/_worker.js`, `apps/meridian-pharmahub/public/_worker.js`,
  `apps/cryoroute-carrier/public/_worker.js`) executed strictly on the Cloudflare
  edge: `GET /api/sealed-offers` (hubs) and `GET /api/sealed-routes` (carrier)
  require same-origin bridge headers (`X-ColdRelay-Bridge: 1`,
  `Sec-Fetch-Site: same-origin`, no `Access-Control-Allow-Origin`) and reject
  cross-origin callers with `403`, while each peer's bridge module
  (`apps/nordic-biovault/public/bridge/bridge-actions.js` and its peers') overlays
  those edge floors before answering the desk. `POST /mcp` exposes a public,
  CORS-enabled (`*`), read-only Streamable HTTP MCP endpoint (`get_hub_catalog` /
  `get_carrier_lanes`) with zero reserve floors. Local static runs fall back to
  the local store's dev numbers so `scripts/dev-cluster.mjs` and unit tests run
  without Wrangler.
- **Fail-closed holds.** `checkLotHold` and `placeLotHold` run every check
  before any mutation. Both refuse a non-finite or negative `agreedUnitPrice`,
  and a non-finite or negative `expectedTotalUsd`, before they compare totals —
  so `NaN`, `undefined`, and `Infinity` can never slip past the `$0.01` gap
  check. A stale `expectedVersion`, an `expectedTotalUsd` off by more than
  `$0.01`, or `units > unitsAvailable` is refused the same way. Every refusal
  returns `{ ok: false, reason }` and changes nothing; a valid hold decrements
  the lot, bumps `version`, and records a `holdCode`.
- **Reset.** `resetDemoState()` restores `INITIAL_LOTS`, clears holds, and resets
  the version; the page exposes it through the Reset Demo State button.

## Carrier

`cryoroute-carrier` runs the cold-chain route legs. `INITIAL_LEGS` holds six tuned
legs — single and consolidated (`CR-MILKRUN-28`, `CR-MILKRUN-M20`) across the
`nordic` and `meridian` hubs, in `2-8C` and `-20C` bands. `CR-EXPRESS-UNSAFE`
deliberately predicts a `5.0h` excursion so the arbiter's fail-closed
`EXCURSION_EXCEEDED` gate is provably exercised for strict SKUs.

Registered by `BridgeActions.registerActions` in
`apps/cryoroute-carrier/public/bridge/bridge-actions.js`:

- `get_carrier_lanes({ tempBand? })` — read, bridge, `["*"]`. Returns public lane
  metadata only, and never a `freightFloorUsd`.
- `quote_cold_route({ tempBand, maxTransitHours })` — read, bridge,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`, via `BridgeActions.SEALED_CALLERS`).
  Returns `CarrierQuote[]` (matching legs, `transitHours <= maxTransitHours`) with
  the sealed `freightFloorUsd` and `predictedExcursionHours`.
- `book_cold_dispatch(...)` — irreversible, bridge, `confirmsInWindow: true`,
  `callerOrigins: ["__ORIGIN_DESK__"]` (never `"*"`). Defined by
  `apps/cryoroute-carrier/public/bridge/write-window.js`.

`CarrierStore` (`apps/cryoroute-carrier/public/js/carrier-store.js`) mirrors the
hub shape: one shared store across the page, `SiteActions` and the bridge; a
Node-safe `createStore`; and a fail-closed `checkDispatch` / `bookColdDispatch`
that rejects a non-finite or negative `agreedFreightUsd`, a non-finite or
negative `expectedTotalUsd`, a stale `expectedVersion`, an
`agreedFreightUsd`/`expectedTotalUsd` gap above `$0.01`, an unknown `legId`, or a
leg with no free slot — mutating nothing — before a valid confirmation
decrements `slotsAvailable`, bumps `version`, and records a `dispatchCode`.

`apps/nordic-biovault/tests/peer.test.mjs`,
`apps/meridian-pharmahub/tests/peer.test.mjs`, and
`apps/cryoroute-carrier/tests/carrier.test.mjs` each pin the non-finite /
negative price and total refusals: `NaN`, `undefined`, `Infinity`, and a
negative amount all fail closed with no version bump and no inventory or slot
change.

## Change Impact

- **Hits:** `apps/<hub>/tests/peer.test.mjs` and
  `apps/cryoroute-carrier/tests/carrier.test.mjs` assert the lot/leg numbers, the
  catalog/sealed-offer/quote shapes, hold and dispatch semantics, and bridge
  `callerOrigins`; `scripts/build-all.mjs` renders `__ORIGIN_DESK__` in each
  built bridge.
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
