---
description: The CryoRoute Carrier origin: route legs, carrier store, bridge actions, dispatch write window, and peer tests.
universe: live
covers:
  - apps/cryoroute-carrier/public/js/carrier-store.js
  - apps/cryoroute-carrier/public/site-actions.js
  - apps/cryoroute-carrier/public/bridge/bridge-actions.js
  - apps/cryoroute-carrier/public/bridge/write-window.js
  - apps/cryoroute-carrier/public/_worker.js
  - apps/cryoroute-carrier/public/agent-manifest.json
  - apps/cryoroute-carrier/public/cryoroute_carrier.hocon
  - apps/cryoroute-carrier/public/site.js
  - apps/cryoroute-carrier/app.js
  - apps/cryoroute-carrier/styles.css
  - apps/cryoroute-carrier/tests/carrier.test.mjs
last_verified: 2026-12-24
---

**Back:** [00-overview](./00-overview.md)

# Carrier Hub

`cryoroute-carrier` is the logistics origin. It runs the cold-chain route legs,
shares a small sealed action set with the ColdRelay desk over the Open Agentic
Web action bridge, and exposes a public read-only stateless POST JSON-RPC `/mcp`
catalog of lanes with zero reserve floors.

## Contents

- [Route legs and store](#route-legs-and-store)
- [Bridge actions and tests](#bridge-actions-and-tests)
- [Change Impact](#change-impact)
- [See](#see)

## Route legs and store

`INITIAL_LEGS` holds seven tuned legs — single and consolidated (`CR-MILKRUN-28`,
`CR-MILKRUN-ECON28`, `CR-MILKRUN-M20`) across the `nordic` and `meridian` hubs,
in `2-8C` and `-20C` bands. `CR-MILKRUN-ECON28` is the cheaper but slower and
less thermally safe 2-8C milk-run ($640 list / $540 reserve, 30 h, 2.8 h
predicted excursion) that keeps the insulin Pareto frontier multi-point. Its
2.8 h excursion exceeds the 2 h Rabies IG limit noted in
`apps/cryoroute-carrier/public/js/carrier-store.js:21-22`. `CR-EXPRESS-UNSAFE`
deliberately predicts a `5.0h` excursion so the arbiter's fail-closed
`EXCURSION_EXCEEDED` gate is provably exercised for strict SKUs. The partner
guide reads `website_get_carrier_lanes` to record the current carrier version on
the desk before `website_quote_cold_route`; it never repeats reserve floors.

`CarrierStore` (`apps/cryoroute-carrier/public/js/carrier-store.js`) mirrors the
hub shape: one shared store across the page, `SiteActions` and the bridge; a
Node-safe `createStore`; and a fail-closed `checkDispatch` / `bookColdDispatch`
that rejects a non-finite or negative `agreedFreightUsd`, freight above
`freightListUsd`, a non-finite or negative `expectedTotalUsd`, a stale
`expectedVersion`, an `agreedFreightUsd`/`expectedTotalUsd` gap above `$0.01`,
an unknown `legId`, or a leg with no free slot — mutating nothing — before a
valid confirmation decrements `slotsAvailable`, bumps `version`, and records a
`dispatchCode`. Idempotent dispatch retries require a valid `resolvedFloor`,
matching leg/freight/total cents, and the pre-commit or current store version.

## Bridge actions and tests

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
  `resolvedFloor`. On confirmation, it requests a same-origin Ed25519 dispatch
  attestation via `POST /api/sign-attestation` (signed with `env.SIGNING_KEY_JWK`
  and verifiable via `GET /.well-known/coldrelay-signing-key.json`), omitting it
  cleanly only when the endpoint is unavailable (`404` local dev). The signing
  handler requires whole-cent safe-integer `agreedFreightUsd` and `totalUsd`
  (defaulting total to freight when omitted), rejects sub-cent/overflow/mismatch
  values with `400`, and includes `totalUsd` in the signed payload. Both
  `apps/cryoroute-carrier/public/bridge/write-window.js` and
  `apps/cryoroute-carrier/app.js` format USD with `Intl.NumberFormat`.
- `reset_demo_state({})` — desk-only administrative reset identical to the hub action,
  restoring lanes, dispatches, and version 1 through the hidden bridge. It is not in
  `actions.agentTools`.

The carrier suite covers non-finite, negative and above-list price/total
refusals; the strict sealed-floor gate; edge-first floors and 404-only fallback;
persisted-state validation and shared-store identity; MCP headers/body caps,
non-object `params` rejection (`-32602`), JSON-RPC errors, unsupported media
type/version, empty IDs, secured `/mcp/` 404, baseline descriptions and malformed
tool arguments. The browser suite checks the 390px Pareto disclosure and popup
wrapping.

## Change Impact

- **Hits:** `apps/cryoroute-carrier/tests/carrier.test.mjs` asserts the leg
  numbers, quote shapes, dispatch semantics, bridge `callerOrigins`, the
  desk-only `reset_demo_state` action, edge-worker gates, floor hydration, and
  `/mcp` validation; `apps/cryoroute-carrier/public/_worker.js` owns the edge
  floor gate and public MCP facade; `apps/cryoroute-carrier/public/agent-manifest.json`
  advertises that facade; `apps/cryoroute-carrier/index.html` and
  `apps/cryoroute-carrier/styles.css` own the mobile lane-table containment
  checked by `tests/e2e/cross-origin.test.mjs`; `scripts/build-all.mjs` renders
  `__ORIGIN_DESK__` in the built bridge.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim; `packages/multi-arbiter/**`.
- **External consumers:** the ColdRelay desk calls the bridge reads, the
  window-confirmed dispatch, and the desktop Reset Demo calls `reset_demo_state`.

## See

- Carrier store: `apps/cryoroute-carrier/public/js/carrier-store.js`
- Carrier actions: `apps/cryoroute-carrier/public/site-actions.js`
- Carrier bridge: `apps/cryoroute-carrier/public/bridge/bridge-actions.js`
- Carrier write window: `apps/cryoroute-carrier/public/bridge/write-window.js`
- Peer hubs: [Peer Hubs](./peer-hubs.md)
