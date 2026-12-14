---
description: ADR 001 — the desk keeps peer offers in a CoalitionStore and solves from zero-JSON tool arguments, never echoing floors or mandate secrets.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
symbols:
  - CoalitionStore
  - solveCoalitions
  - buildSanitizedPeerRequest
last_verified: 2026-12-14
---

**Back:** [00-overview](./00-overview.md)

# ADR 001 — Zero-JSON-echoing CoalitionStore

## Status

Accepted (2026-12-09).

## Context

The desk runs on a small hosted model. Passing the peer offers and the mandate to
the arbiter as a large JSON array argument makes the model round-trip (echo) that
blob, which is slow, lossy, and easy to get wrong. The sealed peer floors
(`floorUnitPrice`, `freightFloorUsd`) and the buyer's `sly_data`
(`maxBudgetUsd`, `minRemainingShelfLifeDays`, weights, `patientCohortNote`) must
not appear in a tool argument or in a peer request, and floors must not reach public
`/mcp`, receipts, or rendered UI. This is a browser-enforced boundary, not
cryptographic secrecy: once a sealed read returns, the desk's JS heap holds the
floors for solving, and in BYOK / Flow 2 an LLM provider may see tool results. See
`README.md` for the full boundary.

## Decision

- The desk packs each peer's sealed offers into a `CoalitionStore` as soon as its
  bridge read succeeds (`AssistantMount.ingestReceipts` wraps
  `engine.actions.execute`; the Zero-Key runner ingests directly).
- `solve_coalition` takes **no arguments**. Its action runs `solveCoalitions`
  over the mandate vault and the stored bundles, then returns only a floor-free
  `publicSummary`, the Pareto count, and the winner's contacts/cost.
- `get_desk_state` and `buildSanitizedPeerRequest` expose only the SKU, units,
  temperature band, transit ceiling and version; every peer query is `< 140`
  characters.
- `commit_coalition_hold` is the sole irreversible action; it is guarded by a
  read-only `checkCommit` and seals a WebCrypto receipt.
- `peerWritesFor` emits exactly one `place_lot_hold` per allocation row — the
  peer write schema takes a single lot — carrying only the schema keys and
  `round2(units × agreedUnitPrice)` as `expectedTotalUsd`; the carrier's
  `book_cold_dispatch` uses the version the carrier itself last reported
  (`CoalitionStore.carrierVersion`, fed by the runner's `get_carrier_lanes`
  read and by `AssistantMount.ingestReceipts`), so a stale carrier write fails
  closed instead of colliding with a hardcoded `1`.
- `runZeroKeyFederation` calls `desk.clearCoalition()` before it asks any peer,
  so a run owns exactly the offers it collected. `ColdRelayDesk.solve()` records
  the desk version it solved at in `solvedVersion`, and `getDeskState()` exposes
  it, so the workbench can tell a fresh solve from a stale one without keeping a
  second copy of the version. `checkCommit` enforces the same freshness guard,
  not only the caller-supplied `expectedVersion`.
- `patientCohortNote` and `clinicName` are display-only vault context because
  `MandateStore.toMandate()` omits them; editing them persists locally without
  bumping the desk version or invalidating the solve. Solver-affecting edits
  still bump it.
- The desk persists `peerWrites` beside receipts and captures each peer
  window's latest status/reference with `recordPeerWriteResult`, so reloading
  the buyer origin does not strand an already sealed coalition without its
  confirmation controls.

## Consequences

- The model calls `solve_coalition({})` and reads a short summary; it never has the
  sealed payload in its arguments, so it cannot echo it.
- Floors reach the desk's browser only through the same-origin bridge read, and
  `apps/coldrelay-desk/public/site.js` (`stripSealedReserves`) strips them from the
  results it returns to the model.
  Floors are not hidden from a local user inspecting the page, or from a non-browser
  client that forges fetch-metadata headers.
- The desk and the assistant share one store instance (one `/js/desk-store.js`
  URL), so a solve run from either sees the same packed coalition.
- Adding a new peer means teaching the runner to ingest its read into the store,
  not changing any tool schema.

## See

- Store: `apps/coldrelay-desk/public/js/desk-store.js`
- Actions: `apps/coldrelay-desk/public/site-actions.js`
- Workbench: `docs/01-architecture/desk-workbench.md`
