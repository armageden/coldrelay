---
description: How the 4D Pareto frontier, 1:1 Nash settlement, hard gates, and WebCrypto receipts work.
universe: live
covers:
  - packages/multi-arbiter/src/**
symbols:
  - solveCoalitions
  - sealCoalitionReceipt
  - verifyCoalitionReceipt
  - COLDCHAIN_CATALOG
  - NASH_ALPHA
last_verified: 2026-12-08
---

**Back:** [00-overview](./00-overview.md)

# Nash / Pareto Solver

`solveCoalitions(mandate, suppliers, carriers)` enumerates single-hub and
split-lot coalitions, rejects infeasible ones, settles the survivors with 1:1
Nash bargaining, and returns the 4D non-dominated Pareto frontier plus the
Nash-optimal winner.

## Invariants & Behavior

- **Zero Node imports.** Every `packages/multi-arbiter/src/` module is browser-safe ESM; hashing and
  signatures use `globalThis.crypto.subtle` (SHA-256 + ephemeral ECDSA P-256).
- **Input validation.** `requiredUnits` must be a positive integer and `maxBudgetUsd`
  a positive finite number, else the result fails closed (`CAPACITY_INSUFFICIENT`
  for units, `BUDGET_INSUFFICIENT` for budget).
- **Weight validation.** `wCost + wFreshness + wSpeed + wThermal` must equal
  `1` within tolerance, else the result fails closed with `INVALID_WEIGHTS`.
- **SKU + shelf-aware lot selection.** Candidate lots must match both `lot.sku`
  and `lot.tempBand`; lots are drawn only from those that already clear the
  shelf-life gate for the leg's transit time, so a stale cheap lot never blocks a
  feasible fresh lot (`SHELF_LIFE_EXPIRED` is reported only when no eligible lot exists).
- **Budget-safe settlement.** When `wCost = 0` the active coalition captures the
  maximum budget-limited surplus, and two-decimal rounding can never push
  `totalCostUsd` above `maxBudgetUsd`.
- **Four fail-closed hard gates:** `THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`
  (`carrier.predictedExcursionHours > sku.maxExcursionHours`),
  `SHELF_LIFE_EXPIRED`, and `BUDGET_INSUFFICIENT` (`minCoalitionFloorCost > maxBudgetUsd`);
  capacity shortfalls surface as `CAPACITY_INSUFFICIENT`.
- **Equal bargaining power.** `alpha = 1` and each party's `betaK = 1 / activeCoalitionParties`
  (suppliers + carrier), so a 2-supplier split is not diluted against a 1-supplier deal.
- **Sealed floors.** `floorUnitPrice` / `freightFloorUsd` are consumed by the solver
  only; `publicSummary` and signed receipts are floor-free.

## Change Impact

- **Hits:** the ColdRelay buyer workbench (Task 6) consumes `SolverResult` and
  `SignedReceipt`; `packages/multi-arbiter/tests/solver.test.ts` asserts the fixture outcomes.
- **Does not hit:** `scripts/origins.mjs`, which is unrelated to coalition math.
- **External consumers:** none.

## See

- Solver: `packages/multi-arbiter/src/solver.ts`
- Catalog: `packages/multi-arbiter/src/catalog.ts`
- Receipts: `packages/multi-arbiter/src/receipt.ts`
- Types: `packages/multi-arbiter/src/types.ts`
- Public API: `packages/multi-arbiter/src/index.ts`
