---
description: How the 4D Pareto frontier, weighted bilateral price split, 1:1 aggregate buyer-vs-coalition Nash score, hard gates, and WebCrypto receipts work.
universe: live
covers:
  - packages/multi-arbiter/src/**
symbols:
  - solveCoalitions
  - sealCoalitionReceipt
  - verifyCoalitionReceipt
  - verifyPeerAttestation
  - buildProofBundle
  - COLDCHAIN_CATALOG
  - NASH_ALPHA
  - SOLVER_LIMITS
last_verified: 2026-12-24
---

**Back:** [00-overview](./00-overview.md)

# Nash / Pareto Solver

`solveCoalitions(mandate, suppliers, carriers, options?)` enumerates single-hub and
split-lot coalitions, rejects infeasible ones, settles prices with a cost-weighted
`(2·wCost):1` bilateral split, and ranks the Pareto candidates with a `1:1`
aggregate buyer-vs-coalition Nash score across 1- and 2-hub deals. `options.catalog`
accepts a custom prototype-safe `Record<string, CatalogSku>` keyed by generic
string SKU ids; it defaults to `COLDCHAIN_CATALOG` when omitted. Custom entries
require a non-empty string `tempBand`, finite `maxExcursionHours > 0`, and finite
`minRemainingShelfLifeDays >= 0`; malformed/prototype-polluting catalogs fail
closed with `INPUT_LIMIT_EXCEEDED`, and unknown SKUs with `THERMAL_BAND_MISMATCH`. The score is
`buyerUtility^alpha * surplus` with `alpha = 1`; `partyUtilities` are equal and
`betaK = 1 / activeCoalitionParties` is an internal equal-share indicator that is
not multiplied into the score. It is a two-party buyer-vs-aggregate-coalition
score, not a multi-party Nash product over every supplier and carrier party. The
call returns the 4D non-dominated frontier plus the Nash-optimal winner.

## Contents

- [Invariants & Behavior](#invariants-behavior)
- [Verified preset integration numbers](#verified-preset-integration-numbers)
- [Change Impact](#change-impact)

## Invariants & Behavior

- **Zero Node imports.** Every `packages/multi-arbiter/src/` module is browser-safe ESM; hashing and
  signatures use `globalThis.crypto.subtle` (SHA-256 + ephemeral ECDSA P-256).
- **Input validation.** `requiredUnits` must be a positive integer and `maxBudgetUsd`
  a positive finite number, else the result fails closed (`CAPACITY_INSUFFICIENT`
  for units, `BUDGET_INSUFFICIENT` for budget).
- **Reserve-floor validation.** Supplier lots with invalid `floorUnitPrice` or
  no cent-representable price in the closed interval `[floorUnitPrice, listUnitPrice]`
  are excluded from allocation plans; carrier legs apply the same check to
  `[freightFloorUsd, freightListUsd]`. Settlement also caps every rounded unit and
  freight price at `floorCents(list)`, so cents cannot exceed the peer's list
  ceiling. When invalid prices make a candidate infeasible, the result records
  `INVALID_RESERVE_FLOOR`; it is never coerced to zero. The solve fails closed
  with its rejection reasons when no valid coalition remains.
- **Input limits and complexity bounds.** `SOLVER_LIMITS` caps total supplier offers
  at 32, carrier quotes at 16, split sizes at 128, raw coalitions at 1200, and
  candidates at 600; an input exceeding a cap fails closed with
  `INPUT_LIMIT_EXCEEDED` before unbounded enumeration. Peer ingest applies matching
  16-item caps.
- **Carrier quote validation.** `kind` must be `single` with one covered hub or
  `consolidated` with two; an optional `slotsAvailable` must be a non-negative safe
  integer, with `0` failing closed as `CAPACITY_INSUFFICIENT` and malformed
  kind/slots failing as `INVALID_CARRIER_QUOTE`.
- **Weight validation.** `wCost + wFreshness + wSpeed + wThermal` must equal
  `1` within tolerance, else the result fails closed with `INVALID_WEIGHTS`.
- **Transit-limit rejection.** A leg with `transitHours > mandate.maxTransitHours`
  is never a candidate, and the rejection is recorded as `TRANSIT_EXCEEDED` rather
  than silently dropped; when every leg is too slow, that reason is what the
  infeasible result surfaces.
- **SKU + shelf-aware lot selection.** Candidate lots must match both `lot.sku`
  and `lot.tempBand`; lots are drawn only from those that already clear the
  shelf-life gate for the leg's transit time. The fourth lot-order comparator
  prefers fresher eligible lots, keeping a fresh alternative on the Pareto
  frontier instead of allowing a cheaper stale lot to shadow it.
- **Interior price settlement.** For positive spread (`listTotal > floorTotal`),
  let `maxSurplus` be the already-computed feasible settlement range. The
  bilateral weighted Nash product
  `(1 - t / maxSurplus)^(2 * wCost) * (t / maxSurplus)` has the exact optimum
  `targetSurplus = maxSurplus / (1 + 2 * wCost)`. It is continuous at `wCost = 0`
  (`targetSurplus = maxSurplus`) and decreases as cost preference rises; other
  buyer utilities still rank the settled Pareto candidates. A zero-spread fixed
  offer (`floorTotal === listTotal`) receives its full firm ask:
  `surplus = 1 / (1 + 2 * wCost)` when `floorTotal < maxBudgetUsd`, and `surplus = 0`
  exactly at the budget boundary.
- **Duplicate pickup hubs.** Bundles sharing a `pickupHub` merge their offers;
  duplicate lot IDs use the offer associated with the highest bundle `version`,
  independently per lot within that hub, and the merged hub version is the
  maximum observed. Offers are first deduplicated inside every bundle by
  `(pickupHub, lotId)` (first entry wins, deterministically), so a single bundle
  can never allocate the same lot twice. Lot identity is scoped by
  `(hubId, lotId)`, so identical IDs at different hubs stay distinct in
  allocation and coalition keys.
- **Forbidden prototype identifiers.** `hubId`, `pickupHub`, `lotId`, and `legId`
  values of `__proto__`, `constructor`, or `prototype` are rejected (the entity
  is skipped) before any map or record insert. `publicSummary.unitsByHub` is
  built with `Object.hasOwn` guards, so `totalUnits` is always a finite number.
- **Readable, injective coalition ids.** `allocationKey` and the coalition id use
  `encodeURIComponent(hub)/encodeURIComponent(lotId):units` entries sorted
  lexically and joined by `,`, giving IDs such as
  `CR-MILKRUN-28|meridian+nordic|meridian/MP-INS-01:150,nordic/NB-INS-01:250`.
  The format is injective across hubs, human-readable in the Receipt Ledger, and
  contains no embedded JSON quotes.
- **Cost-aware lot plans.** The solver explores reserve, midpoint, settled-price,
  list-price, and freshness orderings; the settled-price ordering uses
  `wCost`, and lexical lot-id tie-breaking makes equivalent plans deterministic.
  Split allocations are drawn from a bounded heuristic candidate set: 10% unit
  steps, cumulative lot-cap boundaries, and exact budget boundaries. `requiredUnits`
  of 32 or fewer also enumerate every integer split size. The Pareto frontier is
  non-dominated within that set; above 32 units it is not an exhaustive or global
  optimum, and the small-total path can still report infeasible when a feasible
  split lies outside the sampled plan variants.
- **Cent-consistent settlement.** Unit and freight prices round independently to
  cents and are clamped between the cent-ceiled reserve floor and the cent-floored
  list ceiling; `totalCostUsd` is their exact integer-cent line sum. If that
  rounding would cross budget, the solver lowers the common surplus fraction to
  the prior feasible cent step instead of clamping only the displayed total, so
  allocations, freight, total, and `maxBudgetUsd` always agree.
- **Safe-integer cents.** Lot, leg, candidate, and line cent totals must stay at
  or below `Number.MAX_SAFE_INTEGER`; `centFloorTotal`, `centPriceLines`,
  `validLotPrices`, and `validCarrierPrices` reject overflow and the candidate
  fails closed (`BUDGET_INSUFFICIENT` or `INVALID_RESERVE_FLOOR`) instead of
  returning `feasible: true` with unsafe integer cents.
- **Hardened edges.** `requiredUnits` and `unitsAvailable` must be safe integers;
  an offer whose `pickupHub` differs from its bundle is dropped; the positive-spread
  branch keys off exact `centSpread` (list cents minus reserve cents), so a
  sub-cent floor uses the zero-spread branch; rejection diagnostics read only
  failing plans; and canonical JSON/exact-key checks reject non-enumerable or
  symbol keys. Receipt verification checks the digest and signature before expiry.
- **Freshness normalization.** `maxShelf` is invariant to dominated candidates,
  because a strictly highest-shelf candidate cannot be dominated. Adding a
  non-winning Pareto candidate can still change this scale; this is not full Nash
  IIA across non-winning frontier candidates.
- **Ten fail-closed catalog/gate reasons:** `THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`
  (`carrier.predictedExcursionHours > sku.maxExcursionHours`),
  `SHELF_LIFE_EXPIRED`, and `BUDGET_INSUFFICIENT` (`minCoalitionFloorCost > maxBudgetUsd`);
  `INVALID_RESERVE_FLOOR`, `INVALID_CARRIER_QUOTE`, `INPUT_LIMIT_EXCEEDED`,
  `INVALID_WEIGHTS`, `TRANSIT_EXCEEDED`, and `CAPACITY_INSUFFICIENT` cover the
  remaining fail-closed cases.
- **Strict machine-readable IDs.** Lot, hub, leg, SKU, and temperature-band IDs
  use `^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$`; solver and receipt validation
  enforce it for the entity fields they consume, and the desk runner, sanitizer,
  and peer-ingest paths enforce it on the peer data they accept. The forbidden
  prototype names above remain rejected on top of this pattern.
- **Equal bargaining power in coalition ranking.** `alpha = 1` and each party's
  `betaK = 1 / activeCoalitionParties` (suppliers + carrier); `partyUtilities` are
  equal. `betaK` is an internal equal-share indicator and is not multiplied into
  `nashProduct`, which is `buyerUtility * surplus`. This is a two-party
  buyer-vs-aggregate-coalition score, so a 2-supplier split is not diluted
  against a 1-supplier deal, but it does not implement a multi-party Nash product
  over every party. Ties on `nashProduct` break by higher `buyerUtility`, lower
  settled `totalCostUsd`, higher `effectiveShelfLifeDays`, lower `transitHours`,
  and finally lexicographic `coalitionId`.
- **Sealed floors.** `floorUnitPrice` / `freightFloorUsd` are consumed by the solver
  only; `publicSummary` and signed receipts are floor-free. The desk browser's JS
  heap still holds values needed for solving and can be inspected with DevTools;
  `AssistantMount.wrapExecute` strips these fields from Flow 2 receipts before
  returning them to the LLM runner or TraceBus.
- **wCost and budget side-channel.** The settled price is a deterministic function
  of the peer's own floor/list range and the buyer's `wCost`, so that peer can
  recover `wCost` algebraically from the agreed price. When `maxBudgetUsd` binds
  below the coalition list total, settlement is
  `floorTotal + (maxBudgetUsd - floorTotal)/(1 + 2*wCost)`, so the peer can also
  recover `maxBudgetUsd`. The desk salts `hashMandate` per solve to keep
  `requiredUnits`/`maxTransitHours` out of the 32-bit correlation id, but the salt
  hides neither the accepted price nor the cost weight and budget behind it.
- **Receipt arithmetic and verification.** Before signing,
  `sealCoalitionReceipt` rejects an invalid payload, duplicate `(hubId, lotId)`
  allocations (while allowing the same lot ID at distinct hubs), duplicate
  or mismatched plan/allocation hubs, sub-cent unit prices, freight, or total cost,
  an invalid `expiresAt`, or a `totalCostUsd` that differs from allocation lines
  plus freight in integer cents. Every unit, freight, line, computed, and total
  cent value must also be a `Number.isSafeInteger`, so a payload whose
  `unitCents * units` overflows cannot seal or verify.
  The payload, `exactPrices`, `coalitionPlan`, and each allocation record have
  strict exact-key allowlists, so reserve-floor fields and other extra payload
  keys are rejected. Canonical JSON also rejects sparse arrays and unsafe record
  shapes. Verification catches malformed expiry access and crypto failures and
  returns `{ valid: false, reason }`.
  `verifyCoalitionReceipt(receipt, options?)` accepts only
  `algorithm: 'ECDSA-P256-SHA256'`, requires a valid ISO `expiresAt`, and treats an
  expired receipt as invalid by default because expiry is part of the signed payload.
  `options.now` overrides the verification clock for deterministic tests, and
  `options.requireUnexpired: false` is available only for a cryptographic audit of
  an expired artifact. Malformed base64, an unusable public-key JWK, canonicalization
  failures, and WebCrypto import/verify failures are caught and returned as
  `{ valid: false, reason }`; they never escape as uncaught exceptions.
- **Mandate ids vs receipt digests.** `hashMandate` is a synchronous deterministic
  djb2 stable id over only the four public, non-secret fields `sku`,
  `requiredUnits`, `requiredTempBand`, and `maxTransitHours`. It excludes private
  budget, shelf-life, and preference weights; it is not a cryptographic SHA-256
  hash, so peer write schemas describe it as a deterministic mandate hash. The
  receipt's `digestHex` is a real SHA-256 digest of the canonical receipt payload.
  The ephemeral ECDSA seal is self-signed local integrity (the public JWK travels
  inside the receipt); anyone with state access can replace the payload and re-sign
  with a fresh key so verification still passes. It is not an authenticity proof, a
  peer countersignature, or proof of peer acceptance.
- **Peer Ed25519 attestations & proof bundles.** `verifyPeerAttestation(attestation, publicKeyJwk, options?)` verifies server-issued Ed25519 attestations against `/.well-known/coldrelay-signing-key.json`, requiring `attestation.keyId` to equal `sha256(publicKeyJwk.x).slice(0, 12)` and enforcing optional expected origin, kind, reference, mandateHash, lot/leg, units, price, and total (integer-cent USD) terms; it rejects private JWK fields (`d`), sealed reserve keys, mismatches, tampered bytes, and expiry. `buildProofBundle(receipt, peerAttestations?, exportedAt?)` embeds each peer `publicKeyJwk` with `signingKeyUrl`, validates the receipt payload and each attestation's reference, mandateHash, and hold/dispatch write terms against the signed receipt (throwing on mismatch), and exports a strictly floor-free `coldrelay-proof-bundle/v1` JSON artifact.

## Verified preset integration numbers

These numbers use the three `SCENARIO_PRESETS` in
`apps/coldrelay-desk/public/js/desk-store.js` with the current hub and carrier
fixtures. They are integration regressions for the solver, not solver constants:

| preset | Nash winner | winner cost | surplus | Pareto points | comparison |
|---|---|---:|---:|---:|---|
| `insulin400` | `CR-MILKRUN-28` split | $4,199.06 | 0.5553460490463218 | 2 | best solo $5,587.98, so −$1,388.92 landed cost and +20 d shelf-life |
| `rabiesIg250` | `CR-MILKRUN-28` split | $7,966.31 | 0.48803636363636377 | 1 | no solo candidate survives the 2 h excursion ceiling |
| `ultraCold180` | `CR-MILKRUN-M20` split | $7,930.00 | 0.625 | 1 | no solo candidate survives the -20C gates |

The second `insulin400` frontier point is `CR-MILKRUN-ECON28`: $4,099.06,
66 d shelf-life, 30 h transit, and 1.2 h thermal margin. It is cheaper than the
$4,199.06 winner but slower, one day less fresh, and less thermally safe, so
both points are non-dominated.

## Change Impact

- **Hits:** the ColdRelay buyer workbench (`apps/coldrelay-desk`) consumes `SolverResult` and
  `SignedReceipt`; `packages/multi-arbiter/tests/solver.test.ts` asserts the fixture
  outcomes plus receipt tamper, re-sign self-signed limitation, algorithm, expiry,
  malformed-base64, malformed-JWK verification failures, carrier slots/kind gates,
  complexity limits, small-split enumeration, sub-cent list ceilings, cross-hub
  duplicate lot IDs, and seeded randomized settlement and receipt cases.
- **Does not hit:** `scripts/origins.mjs`, which is unrelated to coalition math.
- **External consumers:** none.

## See

- Solver: `packages/multi-arbiter/src/solver.ts`
- Catalog: `packages/multi-arbiter/src/catalog.ts`
- Receipts: `packages/multi-arbiter/src/receipt.ts`
- Types: `packages/multi-arbiter/src/types.ts`
- Public API: `packages/multi-arbiter/src/index.ts`
