# @open-agentic/multi-arbiter

A zero-dependency, browser-native library for **multi-party, multi-issue
coalition arbitration**. Given a buyer mandate, supplier lots, and carrier
route quotes, it enumerates solo and split-lot coalitions, applies fail-closed
hard gates, settles each feasible coalition via **1:1 Nash bargaining**, and
returns a **4D Pareto frontier** plus a tamper-evident **WebCrypto** receipt.

Everything in `src/` is browser-safe ESM — no Node-only imports — so the same
code runs in a Web Worker, a Cloudflare Pages origin, or `node --test`.

## Install & build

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
    expiresAt: '2027-01-11T08:00:00.000Z',
  });
  await verifyCoalitionReceipt(receipt);     // { valid: true }
}
```

## Exports

- `solveCoalitions(mandate, suppliers, carriers): SolverResult`
- `sealCoalitionReceipt(payload): Promise<SignedReceipt>`
- `verifyCoalitionReceipt(receipt): Promise<{ valid: boolean; reason?: string }>`
- `COLDCHAIN_CATALOG: Record<SkuId, CatalogSku>` (4 WHO/CDC-grounded SKUs)
- `canonicalJson`, `sha256Hex`, `hashMandate`, `weightsValid`, `NASH_ALPHA`
- All types from `src/types.ts`

## Privacy boundary

Buyer mandate fields are private and stay local. Supplier `floorUnitPrice` and
carrier `freightFloorUsd` are sealed reserves read only by the solver;
`publicSummary` and every signed receipt are strictly floor-free.

## License

MIT
