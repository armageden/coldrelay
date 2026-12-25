---
description: ADR 001 — the desk keeps peer offers in a CoalitionStore and solves from zero-JSON tool arguments, never echoing floors or mandate secrets.
universe: live
covers:
  - apps/coldrelay-desk/public/js/desk-store.js
  - apps/coldrelay-desk/public/site-actions.js
  - apps/coldrelay-desk/public/site.js
  - packages/multi-arbiter/src/receipt.ts
symbols:
  - CoalitionStore
  - solveCoalitions
  - buildSanitizedPeerRequest
last_verified: 2026-12-24
---

**Back:** [00-overview](./00-overview.md)

# ADR 001 — Zero-JSON-echoing CoalitionStore

## Contents

- [Status](#status)
- [Context](#context)
- [Decision](#decision)
- [Change Impact](#change-impact)
- [Consequences](#consequences)
- [See](#see)

## Status

Accepted (2026-12-09).

## Context

The desk runs on a small hosted model. Passing the peer offers and the mandate to
the arbiter as a large JSON array argument makes the model round-trip (echo) that
blob, which is slow, lossy, and easy to get wrong. The sealed peer floors
(`floorUnitPrice`, `freightFloorUsd`) must not appear in a tool argument or peer
request, and floors must not reach public `/mcp`, receipts, or rendered UI. The
buyer's `sly_data` (`maxBudgetUsd`, `minRemainingShelfLifeDays`, weights,
`patientCohortNote`) stays out of peer requests, but mandate values passed to
`set_mandate` are visible to the selected LLM provider in Flow 2. Flow 2 consent
and remote session peer request text are rewritten to the fixed sanitized line
before any peer contact, while peer-provided action descriptions/schemas are
replaced with trusted definitions and peer errors become generic. After a sealed
read, the desk's JS heap also holds floors for solving. Flow 2 sends chat history,
tool definitions, calls, and results to the selected provider; peer-read results
pass through `stripSealedReserves` and read-specific allowlists before returning to
the LLM runner or TraceBus. These are browser-enforced boundaries, not
confidentiality from the provider. See `README.md` for the full boundary.

## Decision

- The desk packs each peer's sealed offers into a `CoalitionStore` as soon as its
  bridge read succeeds (`AssistantMount.ingestReceipts` wraps
  `engine.actions.execute`; the Zero-Key runner ingests directly).
- `solve_coalition` takes **no arguments**. Its action runs `solveCoalitions`
  over the mandate vault and the stored bundles, then returns only a floor-free
  `publicSummary`, the Pareto count, and the winner's contacts/cost.
- The local `get_desk_state` tool exposes the SKU, required units, temperature
  band, transit ceiling, and version to the same-origin assistant; the desk ships
  no public bridge action module, so its generated bridge catalog is empty.
  `buildSanitizedPeerRequest` omits unit counts and mandate secrets; Zero-Key and
  Flow 2 both use its fixed `< 140`-character line for peer requests.
- `AssistantMount.installFlow2Guards` patches the booted engine object without
  editing the vendored runtime: network consent `requestText` and remote session
  `user_message.text` are replaced with the sanitized line, unknown origins/refs
  fail closed, remote action definitions are replaced with trusted fixed schemas
  for the known bridge actions (unknown actions are withheld), and peer-origin
  errors become a generic message. Peer agent instructions and replies remain
  untrusted data.
- `normalizeWeights` allocates four weights in deterministic millionths so
  adversarial decimal inputs cannot yield a negative weight.
- Both `set_mandate` and `commit_coalition_hold` declare `effect: 'irreversible'`.
  The former edits the private mandate; the latter is guarded by read-only
  `checkCommit`, rejects dominated candidates, and seals a WebCrypto receipt.
  `requiredUnits`, `minRemainingShelfLifeDays`, and `maxTransitHours` must be
  integers (matching the peer schemas), and the Mandate Vault reverts fractional
  transit or shelf-life entries instead of staling the whole solve.
  Receipt allocation identity is `(hubId, lotId)`: matching IDs in different
  hubs are distinct, while duplicates within one hub are invalid.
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
- `patientCohortNote` is display-only vault context because
  `MandateStore.toMandate()` omits it; editing it persists locally without
  bumping the desk version or invalidating the solve. Solver-affecting edits
  still bump it.
- Flow 2 validates supplier bundle and per-offer `pickupHub` values against the
  role in the action plan, and validates carrier quote/lane reads against the
  CryoRoute origin before ingestion. `AssistantMount.wrapExecute` applies
  `stripSealedReserves` and per-action field allowlists to sealed offers/routes
  and public catalogs/lanes before returning peer-read results to the LLM runner
  or TraceBus.
- The desk persists `peerWrites` beside receipts and captures each peer
  window's status/reference with `recordPeerWriteResult`. A confirmed write is
  immutable and cannot adopt later peer versions; unconfirmed failures can still
  advance same-receipt siblings, and a detached result still updates
  `knownPeerVersions`. The ledger enables writes only after receipt
  verification and keeps confirmed, invalid, and expired controls disabled.
  Receipt verification also rebinds every attached write to the signed payload
  (`writeMatchesReceipt` / `writesMatchReceipt`): altered bound fields
  (hub/lot/units/price/freight/mandateHash/request), missing/extra/duplicate rows,
  or a wrong hub/lot/price/freight fail closed with a tampered badge and disabled
  buttons. `args.expectedVersion` is intentionally not bound because it advances
  when a sibling hold is confirmed; the peer rejects stale versions.
  Persisted desk versions must be non-negative integers; invalid versions reset
  to `1`. Receipts are self-signed local integrity seals; a fresh-key re-sign still
  verifies, so they are not authenticity proofs or peer countersignatures.
  Peer-signed Ed25519 attestations captured on peer confirmation popups are
  persisted on `peerWrites`; verification binds the keyId and expected write
  terms, and `buildProofBundle` embeds each peer `publicKeyJwk`, validates
  reference/mandateHash/write-term consistency with the receipt (throwing on
  mismatch), and exports the bundle floor-free.
- Receipt sealing and verification require every unit, freight, line, computed,
  and total cent value to be a `Number.isSafeInteger`, so an overflowing
  `unitCents * units` can never seal.
- Reset clears `knownPeerVersions` because resetting a peer can restore its
  version to 1. The desk Reset Demo control calls each peer's desk-only
  `reset_demo_state` bridge action so desk and peer browser-local state reset
  together. When a peer refusal supplies a valid integer `currentVersion`, the
  target and unconfirmed same-receipt sibling writes adopt it so the visitor can
  retry without re-solving.
- `AssistantMount.start` also writes `document.documentElement.dataset.coldrelayKey`
  (`missing` or `present`) so the workbench can start the optional assistant
  panel collapsed in Zero-Key mode and open it for the consent cards on a run.
  That is presentation only and does not change the privacy boundary above.
- `AssistantMount.normalizeRuntimeGlyphs` strips the vendored runtime's
  decorative text prefixes (consent link glyph, check/cross status, settings
  gear) from the desk DOM via a MutationObserver; it does not change the
  runtime files or any tool result.

## Change Impact

- **Hits:** `apps/coldrelay-desk/public/js/desk-store.js`,
  `apps/coldrelay-desk/public/site-actions.js`,
  `apps/coldrelay-desk/public/site.js`, and
  `packages/multi-arbiter/src/receipt.ts` define the shared state, action effects,
  Flow 2 filtering, and receipt payload boundary described here.
- **Does not hit:** `vendor/agentic-web/**`, which remains an unmodified upstream copy.
- **External consumers:** the selected LLM provider receives Flow 2 chat and tool
  traffic; peer reads are filtered before their results return to it.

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
