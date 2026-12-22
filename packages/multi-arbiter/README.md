# @open-agentic/multi-arbiter

A zero-dependency, browser-native library for **multi-party, multi-issue
coalition arbitration**. Given a buyer mandate, supplier lots, and carrier
route quotes, it enumerates solo and split-lot coalitions, applies fail-closed
hard gates, settles prices with a cost-weighted **`(2·wCost):1` bilateral
split**, then applies a **1:1 aggregate buyer-vs-coalition Nash-style score** across
1- and 2-hub candidates. The score is the buyer utility times the coalition's
equal-share surplus, not a multi-party Nash product over every supplier and
carrier party.
It returns a **4D Pareto frontier** plus a browser-local self-signed **WebCrypto**
integrity receipt (not an authenticity proof or peer countersignature).

Everything in `packages/multi-arbiter/src/` is browser-safe ESM — no Node-only imports — so the same
code runs in a Web Worker, a Cloudflare Pages origin, or `node --test`.

## Install & build

Until `@open-agentic/multi-arbiter` is published to npmjs.org, build it directly
from this monorepo:

```bash
npm install
npm --workspace @open-agentic/multi-arbiter run build   # tsc -> dist/
npm --workspace @open-agentic/multi-arbiter test        # build + node --test
```

## Usage

```ts
import { solveCoalitions, sealCoalitionReceipt, verifyCoalitionReceipt } from '@open-agentic/multi-arbiter';

const result = solveCoalitions(mandate, suppliers, carriers);
if (result.feasible) {
  const winner = result.nashWinner;          // Pareto-frontier, Nash-optimal split
  const receipt = await sealCoalitionReceipt({
    mandateHash: result.mandateHash,
    coalitionPlan: { coalitionId: winner.coalitionId, hubs: winner.hubs, legId: winner.legId,
      allocations: winner.allocations.map((a) => ({ lotId: a.lotId, hubId: a.hubId, units: a.units, agreedUnitPrice: a.agreedUnitPrice })) },
    exactPrices: { totalCostUsd: winner.totalCostUsd, agreedFreightUsd: winner.agreedFreightUsd },
    expectedVersion: 7,
    totalCostUsd: winner.totalCostUsd,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  });
  await verifyCoalitionReceipt(receipt);     // { valid: true } before expiry
}
```

## Solver contract

- Invalid reserve prices remove the affected supplier lot or carrier leg from
  candidate construction: floors must be finite and non-negative, and list
  prices must not be below their floors. When invalid prices make a candidate
  infeasible, the result records `INVALID_RESERVE_FLOOR`; no invalid floor is
  coerced to zero, and the solve is infeasible if no valid coalition remains.
- A leg slower than `mandate.maxTransitHours` is never a candidate and is reported
  as `TRANSIT_EXCEEDED` instead of disappearing silently.
- Carrier quotes must match `hubsCovered.length` with `kind` (`single` = 1,
  `consolidated` = 2); malformed kind or slot values fail as
  `INVALID_CARRIER_QUOTE`, and a present `slotsAvailable` of `0` fails as
  `CAPACITY_INSUFFICIENT`.
- `SOLVER_LIMITS` bounds total supplier offers (32), carrier quotes (16), split
  sizes (128), raw coalitions (1200), and candidates (600); exceeding an input or
  enumeration bound fails closed with `INPUT_LIMIT_EXCEEDED`. The ten
  `RejectionReason` codes are `INVALID_WEIGHTS`, `INVALID_RESERVE_FLOOR`,
  `INVALID_CARRIER_QUOTE`, `INPUT_LIMIT_EXCEEDED`, `TRANSIT_EXCEEDED`,
  `THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`, `SHELF_LIFE_EXPIRED`,
  `BUDGET_INSUFFICIENT`, and `CAPACITY_INSUFFICIENT`.
- The price split is bilateral and cost-weighted `(2·wCost):1`: for positive
  spread, it settles at `maxSurplus / (1 + 2 * wCost)`. This is distinct from
  coalition ranking, which scores the buyer against the aggregate coalition with
  1:1 bargaining power across 1- and 2-hub candidates; `partyUtilities` are equal
  and `betaK` is an internal equal-share indicator, not a factor in the score.
- Lot, hub, leg, SKU, and temperature-band IDs use
  `^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$` across the solver and receipt paths;
  invalid IDs are rejected or skipped before allocation.
- Supplier bundles sharing a `pickupHub` contribute merged offers; duplicate
  lot IDs use the offer from the highest bundle `version`.
- Split allocations search 10% unit steps, cumulative lot-cap boundaries across
  reserve/midpoint/settled/list/freshness orderings, and exact budget boundaries.
  `requiredUnits <= 32` also enumerates every integer split size. Above that this
  is a bounded heuristic candidate set, not an exhaustive search or a guarantee of
  a global optimum.
- `totalCostUsd` is the exact integer-cent sum of the allocation and freight
  lines; if cent rounding crosses budget, the common surplus moves down to the
  prior feasible cent step rather than only clamping the displayed total.

## Receipt verification contract

`verifyCoalitionReceipt(receipt, options?)` accepts only
`algorithm: 'ECDSA-P256-SHA256'`, validates `expiresAt` as an ISO timestamp, and
treats an expired receipt as invalid by default because expiry is signed payload
data. Pass `{ now }` for deterministic tests or `{ requireUnexpired: false }`
only when auditing the cryptography of an expired artifact. Malformed base64,
unusable public-key JWK material, canonicalization failures, and WebCrypto
import/verify failures all return `{ valid: false, reason }` instead of throwing.
The sealed payload, exact-price record, coalition plan, and allocation records
use strict key allowlists that exclude reserve floors; settlement totals and
receipt arithmetic are checked to the cent.

`hashMandate` is a synchronous deterministic djb2 stable id for correlation, not
a cryptographic hash. The cryptographic digest is `digestHex`: SHA-256 over the
canonical receipt payload. The seal is self-signed local integrity with an
ephemeral key whose public JWK travels inside the receipt; anyone with state access
can replace the payload and re-sign it so verification still passes. It is not an
authenticity proof, peer countersignature, or proof that a peer accepted the write.

## Exports

- `solveCoalitions(mandate, suppliers, carriers): SolverResult`
- `sealCoalitionReceipt(payload): Promise<SignedReceipt>`
- `verifyCoalitionReceipt(receipt, options?): Promise<{ valid: boolean; reason?: string }>`
- `verifyPeerAttestation(attestation, publicKeyJwk, options?): Promise<{ valid: boolean; reason?: string }>`
- `buildProofBundle(receipt, peerAttestations?, exportedAt?): ColdRelayProofBundle`
- `COLDCHAIN_CATALOG: Record<SkuId, CatalogSku>` (4 WHO/CDC-grounded SKUs)
- `CATALOG_SKUS: SkuId[]`
- `isCatalogSku(id: string): id is SkuId`
- `canonicalJson`, `sha256Hex`, `hashMandate`, `weightsValid`, `NASH_ALPHA`, `SOLVER_LIMITS`
- All types from `packages/multi-arbiter/src/types.ts`

## Privacy boundary

Buyer mandate fields are treated as private inputs and are not emitted in solver
public summaries. Supplier `floorUnitPrice` and carrier `freightFloorUsd` are
sealed reserves supplied as solver inputs; `publicSummary` and every signed receipt
are strictly floor-free.
The settled price still reveals the buyer's cost weight to the peer whose price
was chosen, and when `maxBudgetUsd` binds below the coalition list total it also
reveals the budget cap; the solver does not use cryptography to hide either.
The library does not provide confidentiality from the host browser, a local user
inspecting memory, or any LLM provider that the host application sends tool data to.

## License

MIT
