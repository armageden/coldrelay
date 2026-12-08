import test from 'node:test';
import assert from 'node:assert/strict';

import {
  solveCoalitions,
  sealCoalitionReceipt,
  verifyCoalitionReceipt,
  COLDCHAIN_CATALOG,
} from '../src/index.js';
import type {
  BuyerMandate,
  CarrierQuote,
  CoalitionCandidate,
  ReceiptPayload,
  SkuId,
  SupplierOfferBundle,
} from '../src/index.js';

const WEIGHTS = { wCost: 0.4, wFreshness: 0.3, wSpeed: 0.15, wThermal: 0.15 };

function baseMandate(over: Partial<BuyerMandate> = {}): BuyerMandate {
  return {
    sku: 'INS-GLAR-100',
    requiredUnits: 400,
    requiredTempBand: '2-8C',
    maxBudgetUsd: 6200,
    minRemainingShelfLifeDays: 45,
    maxTransitHours: 36,
    ...WEIGHTS,
    ...over,
  };
}

function dominates(a: CoalitionCandidate, b: CoalitionCandidate): boolean {
  const noWorse =
    a.totalCostUsd <= b.totalCostUsd &&
    a.effectiveShelfLifeDays >= b.effectiveShelfLifeDays &&
    a.transitHours <= b.transitHours &&
    a.thermalSafetyMarginHours >= b.thermalSafetyMarginHours;
  const strictlyBetter =
    a.totalCostUsd < b.totalCostUsd ||
    a.effectiveShelfLifeDays > b.effectiveShelfLifeDays ||
    a.transitHours < b.transitHours ||
    a.thermalSafetyMarginHours > b.thermalSafetyMarginHours;
  return noWorse && strictlyBetter;
}

const SPLIT_SUPPLIERS: SupplierOfferBundle[] = [
  {
    hubId: 'nordic',
    pickupHub: 'nordic',
    offers: [
      { lotId: 'N1', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      { lotId: 'N2', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 30, floorUnitPrice: 20, remainingShelfLifeDays: 50, tempBand: '2-8C', pickupHub: 'nordic' },
    ],
  },
  {
    hubId: 'meridian',
    pickupHub: 'meridian',
    offers: [
      { lotId: 'M1', sku: 'INS-GLAR-100', unitsAvailable: 220, listUnitPrice: 11, floorUnitPrice: 6.5, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' },
      { lotId: 'M2', sku: 'INS-GLAR-100', unitsAvailable: 180, listUnitPrice: 30, floorUnitPrice: 20, remainingShelfLifeDays: 55, tempBand: '2-8C', pickupHub: 'meridian' },
    ],
  },
];

const SPLIT_CARRIERS: CarrierQuote[] = [
  { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5 },
  { legId: 'leg-meridian', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0 },
  { legId: 'leg-milkrun', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.0 },
  { legId: 'leg-unsafe', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0 },
];

test('test_split_lot_pareto_dominates_solo', () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);

  assert.equal(result.feasible, true);
  const solos = result.candidates.filter((c) => c.hubs.length === 1);
  const soloNordic = solos.find((c) => c.hubs[0] === 'nordic');
  const soloMeridian = solos.find((c) => c.hubs[0] === 'meridian');
  assert.ok(soloNordic, 'expected a feasible solo nordic coalition');
  assert.ok(soloMeridian, 'expected a feasible solo meridian coalition');

  const winner = result.nashWinner;
  assert.ok(winner, 'expected a Nash winner');
  assert.equal(winner.hubs.length, 2, 'Nash winner must be a split-lot coalition');
  assert.ok(
    result.paretoFrontier.some((c) => c.coalitionId === winner.coalitionId),
    'Nash winner must sit on the Pareto frontier',
  );
  assert.ok(dominates(winner, soloNordic), 'split must strictly dominate solo nordic');
  assert.ok(dominates(winner, soloMeridian), 'split must strictly dominate solo meridian');
});

test('test_hard_gates_fail_closed', () => {
  const supplierFor = (sku: SkuId): SupplierOfferBundle[] => [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: `S-${sku}`, sku, unitsAvailable: 1000, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const leg = (excursion: number): CarrierQuote[] => [
    { legId: 'leg-solo', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: excursion },
  ];

  const thermal = solveCoalitions(
    baseMandate({ sku: 'MRNA-RESP-20', requiredTempBand: '-20C' }),
    supplierFor('INS-GLAR-100'),
    leg(1.0),
  );
  assert.equal(thermal.feasible, false);
  assert.ok(thermal.rejections.includes('THERMAL_BAND_MISMATCH'));
  assert.equal(thermal.nashWinner, null);
  assert.equal(thermal.paretoFrontier.length, 0);

  const excursion = solveCoalitions(
    baseMandate({ sku: 'RAB-IG-150' }),
    supplierFor('RAB-IG-150'),
    leg(2.5),
  );
  assert.equal(excursion.feasible, false);
  assert.ok(excursion.rejections.includes('EXCURSION_EXCEEDED'));
  assert.equal(excursion.nashWinner, null);
  assert.equal(excursion.paretoFrontier.length, 0);

  const shelf = solveCoalitions(
    baseMandate({ minRemainingShelfLifeDays: 100 }),
    supplierFor('INS-GLAR-100'),
    leg(1.0),
  );
  assert.equal(shelf.feasible, false);
  assert.ok(shelf.rejections.includes('SHELF_LIFE_EXPIRED'));
  assert.equal(shelf.nashWinner, null);
  assert.equal(shelf.paretoFrontier.length, 0);

  const budget = solveCoalitions(
    baseMandate({ maxBudgetUsd: 100 }),
    supplierFor('INS-GLAR-100'),
    leg(1.0),
  );
  assert.equal(budget.feasible, false);
  assert.ok(budget.rejections.includes('BUDGET_INSUFFICIENT'));
  assert.equal(budget.nashWinner, null);
  assert.equal(budget.paretoFrontier.length, 0);
});

test('test_equal_power_nash_symmetry', () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  const solo = result.candidates.find((c) => c.hubs.length === 1);
  const split = result.candidates.find((c) => c.hubs.length === 2);
  assert.ok(solo, 'expected a solo candidate');
  assert.ok(split, 'expected a split candidate');

  for (const candidate of [solo, split]) {
    assert.equal(candidate.alpha, 1, 'buyer weight must be 1');
    assert.equal(candidate.betaK, 1 / candidate.activeCoalitionParties);
    // Aggregate coalition power is K * (1/K) = 1, i.e. 1:1 vs the buyer,
    // regardless of how many suppliers share the deal.
    assert.equal(candidate.betaK * candidate.activeCoalitionParties, 1);
  }
  assert.equal(solo.activeCoalitionParties, 2, '1 supplier + 1 carrier');
  assert.equal(split.activeCoalitionParties, 3, '2 suppliers + 1 carrier');
});

test('test_receipt_seal_and_tamper_detection', async () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  const winner = result.nashWinner;
  assert.ok(winner, 'expected a Nash winner');

  const payload: ReceiptPayload = {
    mandateHash: result.mandateHash,
    coalitionPlan: {
      coalitionId: winner.coalitionId,
      hubs: winner.hubs,
      legId: winner.legId,
      allocations: winner.allocations.map((a) => ({
        lotId: a.lotId,
        hubId: a.hubId,
        units: a.units,
        agreedUnitPrice: a.agreedUnitPrice,
      })),
    },
    exactPrices: { totalCostUsd: winner.totalCostUsd, agreedFreightUsd: winner.agreedFreightUsd },
    expectedVersion: 7,
    totalCostUsd: winner.totalCostUsd,
    expiresAt: '2027-01-11T08:00:00.000Z',
  };

  const receipt = await sealCoalitionReceipt(payload);
  assert.match(receipt.digestHex, /^[0-9a-f]{64}$/);
  assert.ok(receipt.signatureBase64.length > 0);
  assert.equal(receipt.publicKeyJwk.kty, 'EC');
  assert.equal(receipt.algorithm, 'ECDSA-P256-SHA256');
  assert.deepEqual(await verifyCoalitionReceipt(receipt), { valid: true });

  const tamperedCost = {
    ...receipt,
    payload: { ...receipt.payload, totalCostUsd: receipt.payload.totalCostUsd + 1 },
  };
  assert.equal((await verifyCoalitionReceipt(tamperedCost)).valid, false);

  const tamperedVersion = {
    ...receipt,
    payload: { ...receipt.payload, expectedVersion: receipt.payload.expectedVersion + 1 },
  };
  assert.equal((await verifyCoalitionReceipt(tamperedVersion)).valid, false);
});

test('test_no_floor_leak_in_public_summary', async () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  const summaryJson = JSON.stringify(result.publicSummary);
  assert.ok(!summaryJson.includes('floorUnitPrice'));
  assert.ok(!summaryJson.includes('freightFloorUsd'));

  const winner = result.nashWinner;
  assert.ok(winner);
  const receipt = await sealCoalitionReceipt({
    mandateHash: result.mandateHash,
    coalitionPlan: {
      coalitionId: winner.coalitionId,
      hubs: winner.hubs,
      legId: winner.legId,
      allocations: winner.allocations.map((a) => ({
        lotId: a.lotId,
        hubId: a.hubId,
        units: a.units,
        agreedUnitPrice: a.agreedUnitPrice,
      })),
    },
    exactPrices: { totalCostUsd: winner.totalCostUsd, agreedFreightUsd: winner.agreedFreightUsd },
    expectedVersion: 1,
    totalCostUsd: winner.totalCostUsd,
    expiresAt: '2027-01-11T08:00:00.000Z',
  });
  const receiptJson = JSON.stringify(receipt);
  assert.ok(!receiptJson.includes('floorUnitPrice'));
  assert.ok(!receiptJson.includes('freightFloorUsd'));

  // Sanity: the catalog is real and the fixture is the grounded SKU.
  assert.equal(COLDCHAIN_CATALOG['INS-GLAR-100'].tempBand, '2-8C');
});

const SINGLE_LEG: CarrierQuote[] = [
  { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
];

test('test_filters_by_sku', () => {
  const mixed: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'RAB-CHEAP', sku: 'RAB-IG-150', unitsAvailable: 1000, listUnitPrice: 3, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'INS-LOT', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const result = solveCoalitions(baseMandate({ requiredUnits: 400 }), mixed, SINGLE_LEG);
  assert.equal(result.feasible, true);
  const winner = result.nashWinner;
  assert.ok(winner);
  assert.ok(winner.allocations.length > 0);
  for (const allocation of winner.allocations) {
    assert.equal(allocation.lotId, 'INS-LOT', 'must allocate only the mandate SKU');
  }

  // A cheaper wrong-SKU lot must never substitute for an insufficient SKU lot.
  const insufficient: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'RAB-CHEAP', sku: 'RAB-IG-150', unitsAvailable: 1000, listUnitPrice: 3, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'INS-SMALL', sku: 'INS-GLAR-100', unitsAvailable: 300, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const capped = solveCoalitions(baseMandate({ requiredUnits: 400 }), insufficient, SINGLE_LEG);
  assert.equal(capped.feasible, false);
  assert.ok(capped.rejections.includes('CAPACITY_INSUFFICIENT'));
});

test('test_skips_stale_lot_when_fresh_lot_fits', () => {
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'STALE', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 5, floorUnitPrice: 1, remainingShelfLifeDays: 35, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'FRESH', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 400, minRemainingShelfLifeDays: 45 }),
    suppliers,
    SINGLE_LEG,
  );
  assert.equal(result.feasible, true);
  const winner = result.nashWinner;
  assert.ok(winner);
  assert.ok(winner.allocations.every((a) => a.lotId === 'FRESH'));
  assert.ok(!result.rejections.includes('SHELF_LIFE_EXPIRED'));
});

test('test_zero_cost_weight_and_budget_cap', () => {
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'N1', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const budget = 3000.333;
  const mandate = baseMandate({
    wCost: 0,
    wFreshness: 0.5,
    wSpeed: 0.25,
    wThermal: 0.25,
    requiredUnits: 400,
    minRemainingShelfLifeDays: 30,
    maxBudgetUsd: budget,
  });
  const result = solveCoalitions(mandate, suppliers, SINGLE_LEG);
  const winner = result.nashWinner;
  assert.ok(winner);

  const floorTotal = 400 * 6 + 500; // 2900
  const spread = 400 * 10 + 600 - floorTotal; // 1700
  const maxSurplus = Math.min(Math.max((budget - floorTotal) / spread, 0), 1);
  assert.ok(maxSurplus > 0);
  assert.ok(winner.surplus > 0);
  assert.ok(Math.abs(winner.surplus - maxSurplus) < 1e-9);
  assert.ok(winner.partyUtilities.every((p) => p === winner.surplus));
  assert.ok(winner.totalCostUsd <= budget, 'settled total must respect the budget cap');

  const zero = solveCoalitions(baseMandate({ requiredUnits: 0 }), suppliers, SINGLE_LEG);
  assert.equal(zero.feasible, false);
  assert.ok(zero.rejections.includes('CAPACITY_INSUFFICIENT'));
});

