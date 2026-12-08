---
description: The two surplus-hub peer origins (nordic-biovault, meridian-pharmahub): their lots, shared bridge actions, and window-confirmed holds.
universe: live
covers:
  - apps/nordic-biovault/public/site-actions.js
  - apps/nordic-biovault/public/js/hub-store.js
  - apps/nordic-biovault/public/bridge/bridge-actions.js
  - apps/meridian-pharmahub/public/site-actions.js
  - apps/meridian-pharmahub/public/js/hub-store.js
  - apps/meridian-pharmahub/public/bridge/bridge-actions.js
symbols:
  - HubStore
  - INITIAL_LOTS
  - createStore
  - getSealedOffers
  - placeLotHold
  - resetDemoState
  - BridgeActions
last_verified: 2026-12-09
---

**Back:** [00-overview](./00-overview.md)

# Peer Hubs

`nordic-biovault` and `meridian-pharmahub` are the two supply-side origins. Each
is a standalone static agentic website that also shares a small, sealed action
set with the ColdRelay desk over the Open Agentic Web action bridge.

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
- `get_sealed_offers({ sku, requiredUnits? })` — read, bridge, `["*"]`. Returns
  `{ hubId, pickupHub, offers }` where each offer is a `SupplierLot` carrying the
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
- **Sealed reserves.** `get_hub_catalog` strips `floorUnitPrice`; only
  `getSealedOffers` exposes it, for the calling arbiter.
- **Fail-closed holds.** `placeLotHold` runs every check before any mutation: a
  stale `expectedVersion`, an `expectedTotalUsd` off by more than `$0.01`, or
  `units > unitsAvailable` returns `{ ok: false, reason }` and changes nothing. A
  valid hold decrements the lot, bumps `version`, and records a `holdCode`.
- **Reset.** `resetDemoState()` restores `INITIAL_LOTS`, clears holds, and resets
  the version; the page exposes it through the Reset Demo State button.

## Change Impact

- **Hits:** `apps/<hub>/tests/peer.test.mjs` (both hubs) asserts the lot numbers,
  catalog/sealed-offer shapes, hold semantics and bridge `callerOrigins`;
  `scripts/build-all.mjs` renders `__ORIGIN_DESK__` in each built bridge.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim; `packages/multi-arbiter/**`.
- **External consumers:** the ColdRelay desk calls the bridge reads and the
  window-confirmed hold.

## See

- Nordic store: `apps/nordic-biovault/public/js/hub-store.js`
- Nordic actions: `apps/nordic-biovault/public/site-actions.js`
- Nordic bridge: `apps/nordic-biovault/public/bridge/bridge-actions.js`
- Meridian store: `apps/meridian-pharmahub/public/js/hub-store.js`
- Meridian actions: `apps/meridian-pharmahub/public/site-actions.js`
- Meridian bridge: `apps/meridian-pharmahub/public/bridge/bridge-actions.js`
