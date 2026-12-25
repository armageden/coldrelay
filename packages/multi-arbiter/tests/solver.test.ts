import test from 'node:test';
import assert from 'node:assert/strict';

import {
  solveCoalitions,
  sealCoalitionReceipt,
  verifyCoalitionReceipt,
  canonicalJson,
  hashMandate,
  sha256Hex,
  COLDCHAIN_CATALOG,
} from '../src/index.js';
import type {
  BuyerMandate,
  CarrierQuote,
  CoalitionCandidate,
  ReceiptPayload,
  SignedReceipt,
  SkuId,
  SupplierOfferBundle,
  TempBand,
} from '../src/index.js';

const WEIGHTS = { wCost: 0.4, wFreshness: 0.3, wSpeed: 0.15, wThermal: 0.15 };

function futureExpiresAt(ms = 30 * 60 * 1000): string {
  return new Date(Date.now() + ms).toISOString();
}

async function signReceiptPayload(payload: ReceiptPayload): Promise<SignedReceipt> {
  const canonical = canonicalJson(payload);
  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    new TextEncoder().encode(canonical),
  );
  return {
    payload,
    digestHex: await sha256Hex(canonical),
    signatureBase64: Buffer.from(signature).toString('base64'),
    publicKeyJwk: await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey),
    algorithm: 'ECDSA-P256-SHA256',
  };
}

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
  { legId: 'leg-milkrun-econ', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8 },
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
  assert.ok(winner.surplus > 0 && winner.surplus <= 1, 'positive spread settles inside [0, 1]');
  assert.equal(winner.nashProduct, Math.pow(winner.buyerUtility, winner.alpha) * winner.surplus);
  assert.ok(result.paretoFrontier.length >= 2, 'the fast/safe and cheaper/slower milk-runs trade off on the frontier');
  assert.ok(
    result.paretoFrontier.some((candidate) => candidate.legId === 'leg-milkrun-econ'
      && candidate.totalCostUsd < winner.totalCostUsd
      && candidate.transitHours > winner.transitHours),
    'the cheaper economy milk-run remains non-dominated because it is slower',
  );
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

test('test_invalid_reserve_floors_fail_closed', () => {
  const validSuppliers: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'N1', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const validCarriers: CarrierQuote[] = [
    { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];

  for (const badFloor of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -0.01]) {
    const badSuppliers: SupplierOfferBundle[] = [{
      ...validSuppliers[0],
      offers: [{ ...validSuppliers[0].offers[0], floorUnitPrice: badFloor as unknown as number }],
    }];
    const result = solveCoalitions(baseMandate(), badSuppliers, validCarriers);
    assert.equal(result.feasible, false, `supplier floor ${String(badFloor)} must be rejected`);
    assert.deepEqual(result.rejections, ['INVALID_RESERVE_FLOOR']);
    assert.equal(result.candidates.length, 0, 'a bad supplier reserve must never coerce to zero');
  }

  for (const badFloor of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const badCarriers: CarrierQuote[] = [{ ...validCarriers[0], freightFloorUsd: badFloor as unknown as number }];
    const result = solveCoalitions(baseMandate(), validSuppliers, badCarriers);
    assert.equal(result.feasible, false, `carrier floor ${String(badFloor)} must be rejected`);
    assert.deepEqual(result.rejections, ['INVALID_RESERVE_FLOOR']);
    assert.equal(result.candidates.length, 0, 'a bad freight reserve must never coerce to zero');
  }
});

test('sub-cent reserve floors that ceil above list prices fail closed', () => {
  const supplier: SupplierOfferBundle[] = [{
    hubId: 'nordic',
    pickupHub: 'nordic',
    offers: [{ lotId: 'SUB', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 10.004, floorUnitPrice: 10.004, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
  }];
  const carrier: CarrierQuote[] = [
    { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];
  const invalidLot = solveCoalitions(baseMandate(), supplier, carrier);
  assert.equal(invalidLot.feasible, false);
  assert.deepEqual(invalidLot.rejections, ['INVALID_RESERVE_FLOOR']);
  assert.equal(invalidLot.nashWinner, null);

  const validSupplier = [{ ...supplier[0], offers: [{ ...supplier[0].offers[0], listUnitPrice: 10, floorUnitPrice: 6 }] }];
  const invalidCarrier = solveCoalitions(baseMandate(), validSupplier, [
    { ...carrier[0], freightListUsd: 500.004, freightFloorUsd: 500.004 },
  ]);
  assert.equal(invalidCarrier.feasible, false);
  assert.deepEqual(invalidCarrier.rejections, ['INVALID_RESERVE_FLOOR']);
  assert.equal(invalidCarrier.nashWinner, null);
});

test('test_transit_exceeded_is_recorded_when_every_leg_is_too_slow', () => {
  const slowCarriers: CarrierQuote[] = [
    { legId: 'leg-slow', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 80, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
    { legId: 'leg-milkrun-slow', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 96, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, slowCarriers);
  assert.equal(result.feasible, false);
  assert.ok(result.rejections.includes('TRANSIT_EXCEEDED'), 'slow legs must not disappear silently');
  assert.equal(result.candidates.length, 0);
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
    expiresAt: futureExpiresAt(),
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

  const wrongAlgorithm = { ...receipt, algorithm: 'RSA-SHA256' } as unknown as typeof receipt;
  const algorithmResult = await verifyCoalitionReceipt(wrongAlgorithm);
  assert.equal(algorithmResult.valid, false);
  assert.match(algorithmResult.reason ?? '', /algorithm/);

  const invalidExpiry = {
    ...receipt,
    payload: { ...receipt.payload, expiresAt: '01/11/2027' },
  };
  const expiryShapeResult = await verifyCoalitionReceipt(invalidExpiry);
  assert.equal(expiryShapeResult.valid, false);
  assert.match(expiryShapeResult.reason ?? '', /expiresAt/);

  // These two artifacts keep the valid digest, so verification reaches the
  // previously uncaught base64 and JWK paths instead of stopping at digest mismatch.
  const badBase64 = { ...receipt, signatureBase64: 'not-base64!!!' };
  const base64Result = await verifyCoalitionReceipt(badBase64);
  assert.equal(base64Result.valid, false);
  assert.match(base64Result.reason ?? '', /base64/);

  const badJwk = { ...receipt, publicKeyJwk: { kty: 'EC' } };
  const jwkResult = await verifyCoalitionReceipt(badJwk);
  assert.equal(jwkResult.valid, false);
  assert.match(jwkResult.reason ?? '', /JWK/);

  const expiredPayload: ReceiptPayload = {
    ...payload,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  };
  const expiredReceipt = await sealCoalitionReceipt(expiredPayload);
  const expiredResult = await verifyCoalitionReceipt(expiredReceipt);
  assert.equal(expiredResult.valid, false);
  assert.match(expiredResult.reason ?? '', /expired/);
  assert.deepEqual(
    await verifyCoalitionReceipt(expiredReceipt, { requireUnexpired: false }),
    { valid: true },
    'a cryptographic audit may explicitly opt out of the expiry check',
  );
});

test('receipt payload rejects inconsistent hubs, duplicate lots, and sub-cent prices', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'receipt-test',
    coalitionPlan: {
      coalitionId: 'coalition-test',
      hubs: ['nordic'],
      legId: 'leg-test',
      allocations: [{ lotId: 'LOT-1', hubId: 'nordic', units: 1, agreedUnitPrice: 10 }],
    },
    exactPrices: { totalCostUsd: 10.01, agreedFreightUsd: 0.01 },
    expectedVersion: 1,
    totalCostUsd: 10.01,
    expiresAt: futureExpiresAt(),
  };

  const mismatchedHubs: ReceiptPayload = {
    ...payload,
    coalitionPlan: {
      ...payload.coalitionPlan,
      allocations: [{ ...payload.coalitionPlan.allocations[0], hubId: 'meridian' }],
    },
  };
  const duplicateLot: ReceiptPayload = {
    ...payload,
    coalitionPlan: {
      ...payload.coalitionPlan,
      allocations: [
        { lotId: 'LOT-1', hubId: 'nordic', units: 1, agreedUnitPrice: 5 },
        { lotId: 'LOT-1', hubId: 'nordic', units: 1, agreedUnitPrice: 5 },
      ],
    },
    exactPrices: { totalCostUsd: 10.01, agreedFreightUsd: 0.01 },
    totalCostUsd: 10.01,
  };
  const subCentPrice: ReceiptPayload = {
    ...payload,
    coalitionPlan: {
      ...payload.coalitionPlan,
      allocations: [{ ...payload.coalitionPlan.allocations[0], agreedUnitPrice: 10.004 }],
    },
  };

  for (const invalid of [mismatchedHubs, duplicateLot, subCentPrice]) {
    await assert.rejects(sealCoalitionReceipt(invalid), /receipt payload failed consistency validation/);
  }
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
    expiresAt: futureExpiresAt(),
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
  assert.ok(winner.surplus <= maxSurplus);
  assert.ok(winner.surplus < maxSurplus, 'cent rounding lowers the surplus instead of clamping only the displayed total');
  const maxStepLoss = (400 * 0.01 + 0.01) / spread;
  assert.ok(maxSurplus - winner.surplus <= maxStepLoss, 'rounding lowers realized surplus by at most one cent step');
  assert.equal(winner.surplus, (winner.totalCostUsd - floorTotal) / spread, 'reported surplus matches realized cent prices');
  assert.ok(winner.partyUtilities.every((p) => p === winner.surplus));
  assert.ok(winner.totalCostUsd <= budget, 'settled total must respect the budget cap');
  const lineTotalCents = winner.allocations.reduce(
    (sum, allocation) => sum + Math.round(allocation.agreedUnitPrice * 100) * allocation.units,
    Math.round(winner.agreedFreightUsd * 100),
  );
  assert.equal(winner.totalCostUsd, lineTotalCents / 100, 'totalCostUsd must equal its allocation and freight line items');

  const zero = solveCoalitions(baseMandate({ requiredUnits: 0 }), suppliers, SINGLE_LEG);
  assert.equal(zero.feasible, false);
  assert.ok(zero.rejections.includes('CAPACITY_INSUFFICIENT'));
});

test('test_receipt_security_hardening', async () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  const winner = result.nashWinner;
  assert.ok(winner);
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
    expectedVersion: 1,
    totalCostUsd: winner.totalCostUsd,
    expiresAt: futureExpiresAt(),
  };
  const receipt = await sealCoalitionReceipt(payload);

  // 1) Real ECDSA signature mismatch (valid digest + valid base64 + valid JWK, flipped byte).
  const sigBytes = Buffer.from(receipt.signatureBase64, 'base64');
  sigBytes[0] ^= 0xff;
  const tamperedSig = { ...receipt, signatureBase64: sigBytes.toString('base64') };
  assert.deepEqual(await verifyCoalitionReceipt(tamperedSig), {
    valid: false,
    reason: 'signature mismatch',
  });

  // 2) __proto__ injection payload tamper test.
  const protoPayload = JSON.parse(
    `{"__proto__":{"polluted":true},` +
      `"mandateHash":${JSON.stringify(payload.mandateHash)},` +
      `"coalitionPlan":${JSON.stringify(payload.coalitionPlan)},` +
      `"exactPrices":${JSON.stringify(payload.exactPrices)},` +
      `"expectedVersion":1,"totalCostUsd":${payload.totalCostUsd},` +
      `"expiresAt":${JSON.stringify(payload.expiresAt)}}`,
  ) as ReceiptPayload;
  const protoVerification = await verifyCoalitionReceipt({ ...receipt, payload: protoPayload });
  assert.equal(protoVerification.valid, false);
  assert.throws(() => canonicalJson(protoPayload));

  // 3) Invalid calendar rollover date (2099-02-31T00:00:00Z) rejected.
  const rolloverExpiry = await verifyCoalitionReceipt({
    ...receipt,
    payload: { ...payload, expiresAt: '2099-02-31T00:00:00Z' },
  });
  assert.equal(rolloverExpiry.valid, false);
  assert.match(rolloverExpiry.reason ?? '', /expiresAt/);

  // 4) Whitespace-mutated base64 signature rejected.
  for (const wsSig of [` ${receipt.signatureBase64}`, `${receipt.signatureBase64.slice(0, 12)}\n${receipt.signatureBase64.slice(12)}`]) {
    const wsResult = await verifyCoalitionReceipt({ ...receipt, signatureBase64: wsSig });
    assert.equal(wsResult.valid, false);
    assert.match(wsResult.reason ?? '', /base64/);
  }

  // 5) NaN, Infinity, undefined, circular references, and non-plain objects rejected.
  assert.throws(() => canonicalJson(Number.NaN));
  assert.throws(() => canonicalJson(Number.POSITIVE_INFINITY));
  assert.throws(() => canonicalJson(undefined));
  assert.throws(() => canonicalJson(new Date()));
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.throws(() => canonicalJson(circular));

  const nanReceipt = await verifyCoalitionReceipt({
    ...receipt,
    payload: { ...payload, totalCostUsd: Number.NaN },
  });
  assert.equal(nanReceipt.valid, false);

});

test('test_receipt_rejects_mismatched_allocation_arithmetic', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'arithmetic-mismatch',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT-10', hubId: 'nordic', units: 10, agreedUnitPrice: 10 }],
    },
    exactPrices: { totalCostUsd: 999, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 999,
    expiresAt: futureExpiresAt(),
  };
  const arithmeticMismatch = await signReceiptPayload(payload);
  const verification = await verifyCoalitionReceipt(arithmeticMismatch);
  assert.equal(verification.valid, false);
  assert.match(verification.reason ?? '', /consistency/);
  await assert.rejects(() => sealCoalitionReceipt(payload), /payload.*consistency/i);

  await assert.rejects(
    () => sealCoalitionReceipt({
      ...payload,
      exactPrices: { totalCostUsd: 100, agreedFreightUsd: 0 },
      totalCostUsd: 100,
      expiresAt: 'not-an-ISO-timestamp',
    }),
    /expiresAt/,
  );
});

test('test_spread_zero_vs_flexible_and_monotonic_floor', () => {
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'rigid',
      pickupHub: 'rigid',
      offers: [
        { lotId: 'RIGID', sku: 'INS-GLAR-100', unitsAvailable: 400, listUnitPrice: 11, floorUnitPrice: 11, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'rigid' },
      ],
    },
    {
      hubId: 'flex',
      pickupHub: 'flex',
      offers: [
        { lotId: 'FLEX', sku: 'INS-GLAR-100', unitsAvailable: 400, listUnitPrice: 11, floorUnitPrice: 4, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'flex' },
      ],
    },
  ];
  const carriers: CarrierQuote[] = [
    { legId: 'leg-rigid', hubsCovered: ['rigid'], kind: 'single', freightListUsd: 600, freightFloorUsd: 600, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
    { legId: 'leg-flex', hubsCovered: ['flex'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];
  const mandate = baseMandate({
    maxBudgetUsd: 5500,
    wCost: 0.9,
    wFreshness: 0.04,
    wSpeed: 0.03,
    wThermal: 0.03,
  });
  const result = solveCoalitions(mandate, suppliers, carriers);
  assert.equal(result.feasible, true);
  assert.ok(result.nashWinner);
  assert.equal(result.nashWinner.legId, 'leg-flex', '$5,000 rigid offer must never beat flexible offer');
  assert.ok(result.nashWinner.totalCostUsd < 4500);

  const rigidOnly = solveCoalitions(mandate, [suppliers[0]], [carriers[0]]).nashWinner;
  assert.ok(rigidOnly);
  assert.equal(rigidOnly.totalCostUsd, 5000);
  assert.ok(Math.abs(rigidOnly.surplus - 1 / (1 + 2 * mandate.wCost)) < 1e-12);
  assert.notEqual(rigidOnly.surplus, 1, 'zero spread gets the full firm-ask split surplus, not 100%');

  // Raising floor to list on an offer must never increase its Nash score.
  const flexBefore = solveCoalitions(mandate, [suppliers[1]], [carriers[1]]).nashWinner;
  const flexRaised = solveCoalitions(
    mandate,
    [{
      ...suppliers[1],
      offers: [{ ...suppliers[1].offers[0], floorUnitPrice: 11 }],
    }],
    [{ ...carriers[1], freightFloorUsd: 600 }],
  ).nashWinner;
  assert.ok(flexBefore && flexRaised);
  assert.ok(flexRaised.nashProduct <= flexBefore.nashProduct);
});

test('test_wcost_sensitivity_and_continuity_at_zero', () => {
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'N1', sku: 'INS-GLAR-100', unitsAvailable: 400, listUnitPrice: 11, floorUnitPrice: 4, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    },
  ];
  const carriers: CarrierQuote[] = [
    { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 600, freightFloorUsd: 500, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];
  const run = (wCost: number) => {
    const rest = (1 - wCost) / 3;
    return solveCoalitions(
      baseMandate({
        maxBudgetUsd: 5200,
        wCost,
        wFreshness: rest,
        wSpeed: rest,
        wThermal: rest,
      }),
      suppliers,
      carriers,
    ).nashWinner!;
  };
  const w0 = run(0);
  const wTiny = run(1e-8);
  const w40 = run(0.4);
  const w50 = run(0.5);
  const w1 = run(1.0);

  assert.equal(w0.totalCostUsd, wTiny.totalCostUsd, 'no jump discontinuity at wCost = 0');
  assert.ok(w0.totalCostUsd > w40.totalCostUsd);
  assert.ok(w40.totalCostUsd > w50.totalCostUsd);
  assert.ok(w50.totalCostUsd > w1.totalCostUsd);
  assert.ok(Math.abs(w40.surplus - 5 / 9) < 0.001);
  assert.ok(Math.abs(w50.surplus - 0.5) < 0.001);
  assert.ok(Math.abs(w1.surplus - 1 / 3) < 0.001);
});

test('test_fresh_lot_is_retained_on_the_pareto_frontier', () => {
  const supplier: SupplierOfferBundle[] = [{
    hubId: 'nordic',
    pickupHub: 'nordic',
    offers: [
      { lotId: 'STALE', sku: 'INS-GLAR-100', unitsAvailable: 100, floorUnitPrice: 6, listUnitPrice: 7, remainingShelfLifeDays: 40, tempBand: '2-8C', pickupHub: 'nordic' },
      { lotId: 'FRESH', sku: 'INS-GLAR-100', unitsAvailable: 100, floorUnitPrice: 7, listUnitPrice: 8, remainingShelfLifeDays: 90, tempBand: '2-8C', pickupHub: 'nordic' },
    ],
  }];
  const result = solveCoalitions(
    baseMandate({
      requiredUnits: 100,
      maxBudgetUsd: 2000,
      minRemainingShelfLifeDays: 30,
      wCost: 0.05,
      wFreshness: 0.95,
      wSpeed: 0,
      wThermal: 0,
    }),
    supplier,
    SINGLE_LEG,
  );

  assert.ok(result.candidates.some((candidate) => candidate.allocations.some((allocation) => allocation.lotId === 'FRESH')));
  assert.ok(result.paretoFrontier.some((candidate) => candidate.allocations.some((allocation) => allocation.lotId === 'FRESH')));
  assert.ok(result.nashWinner?.allocations.some((allocation) => allocation.lotId === 'FRESH'));
});

test('test_nash_iia_invariance_with_dominated_candidate', () => {
  const base = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  assert.ok(base.nashWinner);

  // Add a strictly dominated candidate that has a much lower floor ($1/u) but higher settled cost
  // and worse transit/excursion/shelf-life.
  const suppliersWithDominated: SupplierOfferBundle[] = [
    ...SPLIT_SUPPLIERS,
    {
      hubId: 'badhub',
      pickupHub: 'badhub',
      offers: [
        { lotId: 'BAD-1', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 15, floorUnitPrice: 1, remainingShelfLifeDays: 47, tempBand: '2-8C', pickupHub: 'badhub' },
      ],
    },
  ];
  const carriersWithDominated: CarrierQuote[] = [
    ...SPLIT_CARRIERS,
    { legId: 'leg-bad', hubsCovered: ['badhub'], kind: 'single', freightListUsd: 150, freightFloorUsd: 100, transitHours: 35, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.9 },
  ];
  const withDominated = solveCoalitions(baseMandate(), suppliersWithDominated, carriersWithDominated);
  assert.ok(withDominated.nashWinner);
  assert.equal(withDominated.nashWinner.coalitionId, base.nashWinner.coalitionId);
  assert.equal(withDominated.nashWinner.nashProduct, base.nashWinner.nashProduct);
});

test('test_adversarial_gate_bypasses_and_lot_selection', () => {
  // 1) Prototype property SKU 'toString' fails closed.
  const protoSku = solveCoalitions(
    baseMandate({ sku: 'toString' as unknown as SkuId }),
    SPLIT_SUPPLIERS,
    SPLIT_CARRIERS,
  );
  assert.equal(protoSku.feasible, false);
  assert.deepEqual(protoSku.rejections, ['THERMAL_BAND_MISMATCH']);

  // 2) Catalog tempBand mismatch fails closed.
  const catalogMismatch = solveCoalitions(
    baseMandate({ sku: 'INS-GLAR-100', requiredTempBand: '-20C' }),
    SPLIT_SUPPLIERS,
    SPLIT_CARRIERS,
  );
  assert.equal(catalogMismatch.feasible, false);
  assert.deepEqual(catalogMismatch.rejections, ['THERMAL_BAND_MISMATCH']);

  // 3) NaN excursion and negative transitHours fail closed.
  const badExcursion = solveCoalitions(
    baseMandate(),
    SPLIT_SUPPLIERS,
    [{ ...SINGLE_LEG[0], predictedExcursionHours: Number.NaN }],
  );
  assert.equal(badExcursion.feasible, false);
  assert.ok(badExcursion.rejections.includes('EXCURSION_EXCEEDED'));

  const negTransit = solveCoalitions(
    baseMandate({ minRemainingShelfLifeDays: 75 }),
    SPLIT_SUPPLIERS,
    [{ ...SINGLE_LEG[0], transitHours: -240 }],
  );
  assert.equal(negTransit.feasible, false);
  assert.ok(negTransit.rejections.includes('TRANSIT_EXCEEDED'));

  // 4) list < floor fails closed on both lots and carriers.
  const invertedLot = solveCoalitions(
    baseMandate(),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ ...SPLIT_SUPPLIERS[0].offers[0], unitsAvailable: 500, listUnitPrice: 5, floorUnitPrice: 10 }],
    }],
    SINGLE_LEG,
  );
  assert.equal(invertedLot.feasible, false);
  assert.deepEqual(invertedLot.rejections, ['INVALID_RESERVE_FLOOR']);

  const invertedCarrier = solveCoalitions(
    baseMandate(),
    SPLIT_SUPPLIERS,
    [{ ...SINGLE_LEG[0], freightListUsd: 400, freightFloorUsd: 500 }],
  );
  assert.equal(invertedCarrier.feasible, false);
  assert.deepEqual(invertedCarrier.rejections, ['INVALID_RESERVE_FLOOR']);

  // 5) Unrelated corrupt SKU lot does NOT DoS honest coalitions.
  const corruptUnrelated: SupplierOfferBundle[] = [
    {
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'CORRUPT-RAB', sku: 'RAB-IG-150', unitsAvailable: 100, listUnitPrice: 5, floorUnitPrice: Number.NaN, remainingShelfLifeDays: 60, tempBand: '2-8C', pickupHub: 'nordic' },
        { ...SPLIT_SUPPLIERS[0].offers[0], unitsAvailable: 500 },
      ],
    },
  ];
  const honestSurvives = solveCoalitions(baseMandate(), corruptUnrelated, SINGLE_LEG);
  assert.equal(honestSurvives.feasible, true);
  assert.ok(!honestSurvives.rejections.includes('INVALID_RESERVE_FLOOR'));

  // 6) Duplicate hubs in CarrierQuote.hubsCovered rejected.
  const dupHubs = solveCoalitions(
    baseMandate(),
    SPLIT_SUPPLIERS,
    [{ ...SINGLE_LEG[0], hubsCovered: ['nordic', 'nordic'], kind: 'consolidated' }],
  );
  assert.equal(dupHubs.feasible, false);
  assert.deepEqual(dupHubs.rejections, ['CAPACITY_INSUFFICIENT']);

  // 7) Wrong SKU in matching tempBand reports CAPACITY_INSUFFICIENT, not THERMAL_BAND_MISMATCH.
  const wrongSku = solveCoalitions(
    baseMandate({ sku: 'INS-GLAR-100', requiredTempBand: '2-8C' }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'RAB-1', sku: 'RAB-IG-150', unitsAvailable: 500, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    SINGLE_LEG,
  );
  assert.equal(wrongSku.feasible, false);
  assert.deepEqual(wrongSku.rejections, ['CAPACITY_INSUFFICIENT']);

  // 8) Empty carriers/suppliers return CAPACITY_INSUFFICIENT, never [].
  assert.deepEqual(solveCoalitions(baseMandate(), [], SINGLE_LEG).rejections, ['CAPACITY_INSUFFICIENT']);
  assert.deepEqual(solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, []).rejections, ['CAPACITY_INSUFFICIENT']);

  // 9) Sub-cent floor rounding: agreedUnitPrice >= floorUnitPrice and agreedFreightUsd >= freightFloorUsd.
  const subCent = solveCoalitions(
    baseMandate({ requiredUnits: 100, wCost: 1, wFreshness: 0, wSpeed: 0, wThermal: 0, maxBudgetUsd: 1105 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'SUB', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 6.01, floorUnitPrice: 6.004, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    [{ legId: 'leg-sub', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 500.01, freightFloorUsd: 500.004, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(subCent.feasible, true);
  assert.ok(subCent.nashWinner);
  assert.ok(subCent.nashWinner.allocations[0].agreedUnitPrice >= 6.004);
  assert.ok(subCent.nashWinner.allocations[0].agreedUnitPrice <= 6.01);
  assert.ok(subCent.nashWinner.agreedFreightUsd >= 500.004);
  assert.ok(subCent.nashWinner.agreedFreightUsd <= 500.01);

  // 10) Lot A ($6/$30) must NOT shadow cheaper-midpoint Lot B ($7/$8).
  const lotSelection = solveCoalitions(
    baseMandate({ requiredUnits: 100, maxBudgetUsd: 4000 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'LOT-A', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 30, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'LOT-B', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 8, floorUnitPrice: 7, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    }],
    SINGLE_LEG,
  );
  assert.equal(lotSelection.feasible, true);
  assert.ok(lotSelection.nashWinner);
  assert.equal(lotSelection.nashWinner.allocations[0].lotId, 'LOT-B');

  // 11) Exact budget-boundary split point (95 / 5 split; 10% steps only go up to 90 which exceeds $1,050).
  const boundarySplit = solveCoalitions(
    baseMandate({ requiredUnits: 100, maxBudgetUsd: 1050 }),
    [
      {
        hubId: 'nordic',
        pickupHub: 'nordic',
        offers: [{ lotId: 'A1', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 10, floorUnitPrice: 10, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
      },
      {
        hubId: 'meridian',
        pickupHub: 'meridian',
        offers: [{ lotId: 'B1', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 20, floorUnitPrice: 20, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' }],
      },
    ],
    [{ legId: 'leg-exact', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 0, freightFloorUsd: 0, transitHours: 12, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(boundarySplit.feasible, true);
  assert.ok(boundarySplit.nashWinner);
  assert.equal(boundarySplit.nashWinner.totalCostUsd, 1050);

  // 12) hashMandate omits private sly_data and supports optional salt.
  const h1 = hashMandate(baseMandate({ maxBudgetUsd: 5000, minRemainingShelfLifeDays: 30, wCost: 0.4, wFreshness: 0.3, wSpeed: 0.15, wThermal: 0.15 }));
  const h2 = hashMandate(baseMandate({ maxBudgetUsd: 99999, minRemainingShelfLifeDays: 60, wCost: 0.9, wFreshness: 0.1, wSpeed: 0, wThermal: 0 }));
  assert.equal(h1, h2, 'private sly_data must not affect mandateHash');
  assert.notEqual(hashMandate(baseMandate(), 'session-1'), hashMandate(baseMandate(), 'session-2'));
});

test('test_demo_presets_produce_split_lot_nash_winners', () => {
  const demoSuppliers: SupplierOfferBundle[] = [
    {
      hubId: 'nordic-biovault',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10.5, floorUnitPrice: 6.2, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'NB-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 28.0, floorUnitPrice: 19.5, remainingShelfLifeDays: 48, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'NB-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 36.0, floorUnitPrice: 24.0, remainingShelfLifeDays: 62, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'NB-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 100, listUnitPrice: 44.0, floorUnitPrice: 31.0, remainingShelfLifeDays: 85, tempBand: '-20C', pickupHub: 'nordic' },
      ],
    },
    {
      hubId: 'meridian-pharmahub',
      pickupHub: 'meridian',
      offers: [
        { lotId: 'MP-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 220, listUnitPrice: 11.0, floorUnitPrice: 6.6, remainingShelfLifeDays: 72, tempBand: '2-8C', pickupHub: 'meridian' },
        { lotId: 'MP-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 27.5, floorUnitPrice: 19.0, remainingShelfLifeDays: 52, tempBand: '2-8C', pickupHub: 'meridian' },
        { lotId: 'MP-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 34.5, floorUnitPrice: 23.0, remainingShelfLifeDays: 65, tempBand: '2-8C', pickupHub: 'meridian' },
        { lotId: 'MP-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 120, listUnitPrice: 42.0, floorUnitPrice: 29.5, remainingShelfLifeDays: 92, tempBand: '-20C', pickupHub: 'meridian' },
      ],
    },
  ];
  const demoCarriers: CarrierQuote[] = [
    { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5 },
    { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0 },
    { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5 },
    { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8 },
    { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, freightFloorUsd: 980, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0 },
    { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, freightFloorUsd: 880, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2 },
  ];

  const insulin = solveCoalitions({
    sku: 'INS-GLAR-100', requiredUnits: 400, requiredTempBand: '2-8C',
    maxBudgetUsd: 6000, minRemainingShelfLifeDays: 30, maxTransitHours: 72,
    wCost: 0.4, wFreshness: 0.3, wSpeed: 0.15, wThermal: 0.15,
  }, demoSuppliers, demoCarriers);
  assert.equal(insulin.feasible, true);
  assert.equal(insulin.nashWinner?.legId, 'CR-MILKRUN-28');
  assert.equal(insulin.nashWinner?.hubs.length, 2);
  assert.equal(insulin.nashWinner?.totalCostUsd, 4199.06);
  assert.equal(insulin.nashWinner?.effectiveShelfLifeDays, 67);
  assert.equal(insulin.nashWinner?.surplus, 0.5553460490463218);
  assert.ok((insulin.nashWinner?.surplus ?? 0) > 0 && (insulin.nashWinner?.surplus ?? 1) < 1);
  assert.ok(insulin.paretoFrontier.some((candidate) => candidate.legId === 'CR-MILKRUN-ECON28' && candidate.totalCostUsd === 4099.06));
  assert.equal(
    insulin.candidates.filter((candidate) => candidate.hubs.length === 1).sort((a, b) => b.nashProduct - a.nashProduct)[0]?.totalCostUsd,
    5587.98,
  );
  assert.equal(
    insulin.candidates.find((candidate) => candidate.legId === 'CR-MILKRUN-ECON28')?.thermalSafetyMarginHours,
    1.2,
  );

  const rabies = solveCoalitions({
    sku: 'RAB-IG-150', requiredUnits: 250, requiredTempBand: '2-8C',
    maxBudgetUsd: 9000, minRemainingShelfLifeDays: 30, maxTransitHours: 72,
    wCost: 0.35, wFreshness: 0.3, wSpeed: 0.2, wThermal: 0.15,
  }, demoSuppliers, demoCarriers);
  assert.equal(rabies.feasible, true);
  assert.equal(rabies.nashWinner?.legId, 'CR-MILKRUN-28');
  assert.equal(rabies.nashWinner?.hubs.length, 2);
  assert.equal(rabies.nashWinner?.totalCostUsd, 7966.31);
  assert.equal(rabies.nashWinner?.surplus, 0.48803636363636377);
  assert.ok((rabies.nashWinner?.surplus ?? 0) > 0 && (rabies.nashWinner?.surplus ?? 1) < 1);

  const ultraCold = solveCoalitions({
    sku: 'MRNA-RESP-20', requiredUnits: 180, requiredTempBand: '-20C',
    maxBudgetUsd: 12000, minRemainingShelfLifeDays: 45, maxTransitHours: 96,
    wCost: 0.3, wFreshness: 0.25, wSpeed: 0.2, wThermal: 0.25,
  }, demoSuppliers, demoCarriers);
  assert.equal(ultraCold.feasible, true);
  assert.equal(ultraCold.nashWinner?.legId, 'CR-MILKRUN-M20');
  assert.equal(ultraCold.nashWinner?.hubs.length, 2);
  assert.equal(ultraCold.nashWinner?.totalCostUsd, 7930);
  assert.equal(ultraCold.nashWinner?.surplus, 0.625);
  assert.ok((ultraCold.nashWinner?.surplus ?? 0) > 0 && (ultraCold.nashWinner?.surplus ?? 1) < 1);
});

test('cent rounding cannot inflate Nash score when the reserve approaches list price', () => {
  const settleSingle = (floorUnitPrice: number) => solveCoalitions(
    baseMandate({
      requiredUnits: 1,
      maxBudgetUsd: 20,
      wCost: 0.4,
      wFreshness: 0.6,
      wSpeed: 0,
      wThermal: 0,
    }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'LOT', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 11, floorUnitPrice, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  ).nashWinner;
  const lowFloor = settleSingle(6);
  const nearListFloor = settleSingle(10.99);
  assert.ok(lowFloor && nearListFloor);
  assert.ok(nearListFloor.nashProduct <= lowFloor.nashProduct, 'raising the reserve floor must not improve the Nash score');
});

test('one-cent price gaming cannot beat an honest $4,112 supplier', () => {
  const mandate = baseMandate({
    requiredUnits: 1,
    maxBudgetUsd: 10000,
    wCost: 0.4,
    wFreshness: 0.6,
    wSpeed: 0,
    wThermal: 0,
  });
  const result = solveCoalitions(
    mandate,
    [
      { hubId: 'nordic', pickupHub: 'nordic', offers: [{ lotId: 'HONEST', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 5001.6, floorUnitPrice: 3000, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] },
      { hubId: 'meridian', pickupHub: 'meridian', offers: [{ lotId: 'GAMER', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 5200, floorUnitPrice: 5199.99, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' }] },
    ],
    [
      { legId: 'leg-honest', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
      { legId: 'leg-gamer', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
    ],
  );
  const honest = result.candidates.find((candidate) => candidate.legId === 'leg-honest');
  const gamer = result.candidates.find((candidate) => candidate.legId === 'leg-gamer');
  assert.ok(honest && gamer);
  assert.equal(honest.totalCostUsd, 4112);
  assert.ok(gamer.nashProduct <= honest.nashProduct, 'the $5,200 one-cent-spread offer must not beat the honest $4,112 offer');
  assert.equal(result.nashWinner?.legId, 'leg-honest');
});

test('duplicate pickupHub bundles preserve offers from both bundles', () => {
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 3, maxBudgetUsd: 100, wCost: 1, wFreshness: 0, wSpeed: 0, wThermal: 0 }),
    [
      {
        hubId: 'nordic-v1',
        pickupHub: 'nordic',
        version: 1,
        offers: [
          { lotId: 'EARLIER', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
          { lotId: 'REVISED', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 100, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        ],
      },
      {
        hubId: 'nordic-v2',
        pickupHub: 'nordic',
        version: 2,
        offers: [
          { lotId: 'REVISED', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
          { lotId: 'LATER', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 10, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        ],
      },
    ],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(result.feasible, true);
  assert.deepEqual(result.nashWinner?.allocations.map((allocation) => allocation.lotId).sort(), ['EARLIER', 'LATER', 'REVISED']);
  const revisedOffers = result.candidates.flatMap((candidate) => candidate.allocations.filter((allocation) => allocation.lotId === 'REVISED'));
  assert.ok(revisedOffers.length > 0);
  assert.ok(revisedOffers.every((offer) => offer.listUnitPrice === 10), 'the highest bundle version supplies the duplicate lot');
});

test('intra-bundle duplicate lot ids are allocated once and produce sealable receipts', async () => {
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 150, maxBudgetUsd: 2000, wCost: 1, wFreshness: 0, wSpeed: 0, wThermal: 0 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'DUPLICATE', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 10, floorUnitPrice: 5, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'DUPLICATE', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 11, floorUnitPrice: 6, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'UNIQUE', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 12, floorUnitPrice: 7, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    }],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );

  assert.ok(result.nashWinner);
  for (const candidate of result.candidates) {
    const identities = candidate.allocations.map((allocation) => `${allocation.hubId}/${allocation.lotId}`);
    assert.equal(new Set(identities).size, identities.length, 'a hub/lot pair is never allocated twice');
    await assert.doesNotReject(sealCoalitionReceipt(receiptPayloadFor(result, candidate)));
  }
});

test('prototype-key hub, lot, and leg names are rejected without corrupting public totals', () => {
  const forbidden = ['constructor', '__proto__', 'prototype'];
  for (const name of forbidden) {
    const validLot: SupplierOfferBundle['offers'][number] = { lotId: 'LOT', sku: 'INS-GLAR-100', unitsAvailable: 2, listUnitPrice: 10, floorUnitPrice: 5, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' };
    const validSupplier: SupplierOfferBundle = { hubId: 'nordic', pickupHub: 'nordic', offers: [validLot] };
    const validCarrier: CarrierQuote = { legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 };
    const cases: Array<[SupplierOfferBundle[], CarrierQuote[]]> = [
      [[{ ...validSupplier, hubId: name }], [validCarrier]],
      [[{ ...validSupplier, pickupHub: name, offers: [{ ...validLot, pickupHub: name }] }], [{ ...validCarrier, hubsCovered: [name] }]],
      [[{ ...validSupplier, offers: [{ ...validLot, lotId: name }] }], [validCarrier]],
      [[validSupplier], [{ ...validCarrier, legId: name }]],
      [[validSupplier], [{ ...validCarrier, hubsCovered: [name] }]],
    ];
    for (const [suppliers, carriers] of cases) {
      const result = solveCoalitions(baseMandate({ requiredUnits: 1, maxBudgetUsd: 100 }), suppliers, carriers);
      assert.equal(result.feasible, false, `${name} must not create a candidate`);
      assert.equal(typeof result.publicSummary.totalUnits, 'number');
      assert.ok(Number.isFinite(result.publicSummary.totalUnits));
      assert.deepEqual(Object.keys(result.publicSummary.unitsByHub), []);
    }
  }
});

test('solver coalition ids are quote-free and distinguish cross-hub lot splits', () => {
  const result = solveCoalitions(baseMandate(), SPLIT_SUPPLIERS, SPLIT_CARRIERS);
  assert.ok(result.candidates.length > 0);
  assert.ok(result.candidates.every((candidate) => !candidate.coalitionId.includes('"')));

  const sharedSuppliers: SupplierOfferBundle[] = [
    { hubId: 'nordic', pickupHub: 'nordic', offers: [{ lotId: 'SHARED', sku: 'INS-GLAR-100', unitsAvailable: 350, listUnitPrice: 2, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] },
    { hubId: 'meridian', pickupHub: 'meridian', offers: [{ lotId: 'SHARED', sku: 'INS-GLAR-100', unitsAvailable: 350, listUnitPrice: 2, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' }] },
  ];
  const splitResult = solveCoalitions(
    baseMandate({ requiredUnits: 400, maxBudgetUsd: 1000 }),
    sharedSuppliers,
    [{ legId: 'LEG-SHARED', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  const splits = splitResult.candidates.filter((candidate) => candidate.hubs.length === 2 && candidate.allocations.length === 2);
  const first = splits.find((candidate) => candidate.allocations.find((allocation) => allocation.hubId === 'nordic')?.units === 50);
  const second = splits.find((candidate) => candidate.allocations.find((allocation) => allocation.hubId === 'nordic')?.units === 350);
  assert.ok(first && second);
  assert.notEqual(first.coalitionId, second.coalitionId);
});

test('overflowing cent line totals fail closed instead of producing an unsafe winner', () => {
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 2_000_000_000_000_000, maxBudgetUsd: 100_000_000_000_000, wCost: 1, wFreshness: 0, wSpeed: 0, wThermal: 0 }),
    [{ hubId: 'nordic', pickupHub: 'nordic', offers: [{ lotId: 'HUGE', sku: 'INS-GLAR-100', unitsAvailable: 2_000_000_000_000_000, listUnitPrice: 0.05, floorUnitPrice: 0.05, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] }],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );

  assert.equal(result.feasible, false);
  assert.equal(result.nashWinner, null);
  assert.ok(result.rejections.includes('BUDGET_INSUFFICIENT'));
});

test('receipt payload rejects unit line cents above Number.MAX_SAFE_INTEGER', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'unsafe-line-cents',
    coalitionPlan: {
      coalitionId: 'unsafe-line',
      hubs: ['nordic'],
      legId: 'leg-nordic',
      allocations: [{ lotId: 'HUGE', hubId: 'nordic', units: Number.MAX_SAFE_INTEGER, agreedUnitPrice: 0.02 }],
    },
    exactPrices: { totalCostUsd: Number.MAX_SAFE_INTEGER * 0.02, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: Number.MAX_SAFE_INTEGER * 0.02,
    expiresAt: futureExpiresAt(),
  };
  await assert.rejects(sealCoalitionReceipt(payload), /receipt payload failed consistency validation/);
});

test('zero-spread offers cannot increase Nash score by raising floor to list', () => {
  const result = solveCoalitions(
    baseMandate({
      requiredUnits: 100,
      maxBudgetUsd: 10000,
      wCost: 0.4,
      wFreshness: 0.6,
      wSpeed: 0,
      wThermal: 0,
    }),
    [
      { hubId: 'rigid', pickupHub: 'rigid', offers: [{ lotId: 'RIGID', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 20, floorUnitPrice: 20, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'rigid' }] },
      { hubId: 'flex', pickupHub: 'flex', offers: [{ lotId: 'FLEX', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 20, floorUnitPrice: 10, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'flex' }] },
    ],
    [
      { legId: 'leg-rigid', hubsCovered: ['rigid'], kind: 'single', freightListUsd: 1000, freightFloorUsd: 1000, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
      { legId: 'leg-flex', hubsCovered: ['flex'], kind: 'single', freightListUsd: 1000, freightFloorUsd: 1000, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
    ],
  );
  const rigid = result.candidates.find((candidate) => candidate.legId === 'leg-rigid');
  const flexible = result.candidates.find((candidate) => candidate.legId === 'leg-flex');
  assert.ok(rigid && flexible);
  assert.ok(rigid.totalCostUsd < 10000 * (2 * 0.4) / (1 + 2 * 0.4));
  assert.ok(rigid.nashProduct <= flexible.nashProduct);
});

test('lot planning includes the wCost-settled unit price ordering', () => {
  const result = solveCoalitions(
    baseMandate({
      requiredUnits: 100,
      maxBudgetUsd: 2000,
      wCost: 0.25,
      wFreshness: 0.75,
      wSpeed: 0,
      wThermal: 0,
    }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [
        { lotId: 'A', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 15, floorUnitPrice: 0, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'B', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 11.5, floorUnitPrice: 4, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
        { lotId: 'C', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 10, floorUnitPrice: 8, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' },
      ],
    }],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(result.nashWinner?.allocations[0].lotId, 'B');
  assert.equal(result.nashWinner?.totalCostUsd, 900);
});

test('hub bundle merging chooses the newest version independently for each lot', () => {
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 2, maxBudgetUsd: 100, wCost: 0.4, wFreshness: 0.6, wSpeed: 0, wThermal: 0 }),
    [
      { hubId: 'hub-v3', pickupHub: 'nordic', version: 3, offers: [{ lotId: 'A', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 25, floorUnitPrice: 10, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] },
      { hubId: 'hub-v1', pickupHub: 'nordic', version: 1, offers: [{ lotId: 'B', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 25, floorUnitPrice: 20, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] },
      { hubId: 'hub-v2', pickupHub: 'nordic', version: 2, offers: [{ lotId: 'B', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 10, floorUnitPrice: 5, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }] },
    ],
    [{ legId: 'leg-nordic', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(result.feasible, true);
  const lotB = result.nashWinner?.allocations.find((allocation) => allocation.lotId === 'B');
  assert.equal(lotB?.listUnitPrice, 10);
  assert.equal(lotB?.floorUnitPrice, 5);
});

test('receipt sealing and verification reject reserve, budget, and private payload keys', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'strict-shape',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT', hubId: 'nordic', units: 10, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 10, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 10,
    expiresAt: futureExpiresAt(),
  };
  const invalidPayloads = [
    { ...payload, coalitionPlan: { ...payload.coalitionPlan, allocations: [{ ...payload.coalitionPlan.allocations[0], floorUnitPrice: 0 }] } },
    { ...payload, coalitionPlan: { ...payload.coalitionPlan, allocations: [{ ...payload.coalitionPlan.allocations[0], listUnitPrice: 1 }] } },
    { ...payload, exactPrices: { ...payload.exactPrices, freightFloorUsd: 0 } },
    { ...payload, maxBudgetUsd: 20 },
    { ...payload, patientCohortNote: 'private' },
    { ...payload, coalitionPlan: { ...payload.coalitionPlan, patientCohortNote: 'private' } },
  ] as unknown as ReceiptPayload[];

  for (const invalidPayload of invalidPayloads) {
    const receipt = await signReceiptPayload(invalidPayload);
    assert.equal((await verifyCoalitionReceipt(receipt)).valid, false);
    await assert.rejects(() => sealCoalitionReceipt(invalidPayload), /payload.*consistency/i);
  }
});

test('receipt arithmetic requires exact integer-cent equality', async () => {
  const payload = {
    mandateHash: 'one-cent-mismatch',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT', hubId: 'nordic', units: 10, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 10.01, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 10.01,
    expiresAt: futureExpiresAt(),
  } as ReceiptPayload;
  const receipt = await signReceiptPayload(payload);
  assert.equal((await verifyCoalitionReceipt(receipt)).valid, false);
  await assert.rejects(() => sealCoalitionReceipt(payload), /payload.*consistency/i);
});

test('canonical JSON rejects sparse arrays', () => {
  const sparse: unknown[] = [];
  sparse.length = 1;
  assert.throws(() => canonicalJson(sparse), /sparse array/i);
});

test('receipt verification handles null options and throwing expiry getters', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'verification-options',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT', hubId: 'nordic', units: 10, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 10, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 10,
    expiresAt: futureExpiresAt(),
  };
  const receipt = await sealCoalitionReceipt(payload);
  assert.deepEqual(await verifyCoalitionReceipt(receipt, null as never), { valid: true });

  const throwingPayload = { ...payload };
  Object.defineProperty(throwingPayload, 'expiresAt', { get: () => { throw new Error('blocked expiry getter'); } });
  const verification = await verifyCoalitionReceipt({ ...receipt, payload: throwingPayload });
  assert.equal(verification.valid, false);
  assert.match(verification.reason ?? '', /expiresAt/i);
});

test('invalid negative, non-finite, and non-unit weights are rejected', () => {
  const invalidMandates = [
    baseMandate({ wCost: -0.1, wFreshness: 0.4, wSpeed: 0.3, wThermal: 0.4 }),
    baseMandate({ wCost: Number.NaN }),
    baseMandate({ wCost: 0.5, wFreshness: 0.3, wSpeed: 0.1, wThermal: 0.05 }),
  ];
  for (const mandate of invalidMandates) {
    const result = solveCoalitions(mandate, SPLIT_SUPPLIERS, SPLIT_CARRIERS);
    assert.equal(result.feasible, false);
    assert.deepEqual(result.rejections, ['INVALID_WEIGHTS']);
  }
});

function receiptPayloadFor(
  result: ReturnType<typeof solveCoalitions>,
  candidate: CoalitionCandidate,
): ReceiptPayload {
  return {
    mandateHash: result.mandateHash,
    coalitionPlan: {
      coalitionId: candidate.coalitionId,
      hubs: candidate.hubs,
      legId: candidate.legId,
      allocations: candidate.allocations.map(({ lotId, hubId, units, agreedUnitPrice }) => ({
        lotId,
        hubId,
        units,
        agreedUnitPrice,
      })),
    },
    exactPrices: { totalCostUsd: candidate.totalCostUsd, agreedFreightUsd: candidate.agreedFreightUsd },
    expectedVersion: 1,
    totalCostUsd: candidate.totalCostUsd,
    expiresAt: futureExpiresAt(),
  };
}

test('sub-cent list ceilings never settle above the listed unit or freight price', () => {
  const result = solveCoalitions(
    baseMandate({
      requiredUnits: 1,
      maxBudgetUsd: 50,
      wCost: 0,
      wFreshness: 1,
      wSpeed: 0,
      wThermal: 0,
    }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{
        lotId: 'LOT-SUBCENT', sku: 'INS-GLAR-100', unitsAvailable: 1,
        listUnitPrice: 10.006, floorUnitPrice: 10, remainingShelfLifeDays: 70,
        tempBand: '2-8C', pickupHub: 'nordic',
      }],
    }],
    [{
      legId: 'LEG-SUBCENT', hubsCovered: ['nordic'], kind: 'single',
      freightListUsd: 0.006, freightFloorUsd: 0, transitHours: 1,
      tempBandSupported: ['2-8C'], predictedExcursionHours: 1,
    }],
  );

  assert.ok(result.nashWinner, 'the cent-representable price is feasible');
  assert.equal(result.nashWinner.allocations[0].agreedUnitPrice, 10);
  assert.ok(result.nashWinner.allocations[0].agreedUnitPrice <= 10.006);
  assert.ok(result.nashWinner.agreedFreightUsd <= 0.006);
  assert.equal(result.nashWinner.totalCostUsd, 10);
});

test('cross-hub duplicate lot ids preserve asymmetric splits and seal valid receipts', async () => {
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 400, maxBudgetUsd: 1000 }),
    [
      {
        hubId: 'nordic',
        pickupHub: 'nordic',
        offers: [{ lotId: 'LOT-SHARED', sku: 'INS-GLAR-100', unitsAvailable: 350, listUnitPrice: 2, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
      },
      {
        hubId: 'meridian',
        pickupHub: 'meridian',
        offers: [{ lotId: 'LOT-SHARED', sku: 'INS-GLAR-100', unitsAvailable: 350, listUnitPrice: 2, floorUnitPrice: 1, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' }],
      },
    ],
    [{ legId: 'LEG-SHARED', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  const splitFor = (candidate: CoalitionCandidate) => {
    const units = Object.fromEntries(candidate.allocations.map((allocation) => [allocation.hubId, allocation.units]));
    return `${units.nordic}:${units.meridian}`;
  };
  const splitCandidates = result.candidates.filter((candidate) =>
    candidate.hubs.length === 2 && candidate.allocations.length === 2
      && candidate.allocations.every((allocation) => allocation.lotId === 'LOT-SHARED'));
  const asymmetricSplits = new Set(splitCandidates.map(splitFor));

  assert.ok(result.feasible);
  assert.ok(asymmetricSplits.has('50:350'), 'the nordic 50 / meridian 350 split is retained');
  assert.ok(asymmetricSplits.has('350:50'), 'the nordic 350 / meridian 50 split is retained');
  for (const candidate of splitCandidates.filter((candidate) => ['50:350', '350:50'].includes(splitFor(candidate)))) {
    const receipt = await sealCoalitionReceipt(receiptPayloadFor(result, candidate));
    assert.equal((await verifyCoalitionReceipt(receipt)).valid, true);
  }

  const sameHubPayload: ReceiptPayload = {
    mandateHash: 'duplicate-within-hub',
    coalitionPlan: {
      coalitionId: 'same-hub-duplicate',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [
        { lotId: 'LOT-SHARED', hubId: 'nordic', units: 1, agreedUnitPrice: 1 },
        { lotId: 'LOT-SHARED', hubId: 'nordic', units: 1, agreedUnitPrice: 1 },
      ],
    },
    exactPrices: { totalCostUsd: 2, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 2,
    expiresAt: futureExpiresAt(),
  };
  await assert.rejects(() => sealCoalitionReceipt(sameHubPayload), /payload.*consistency/i);
});

test('non-enumerable payload properties fail receipt sealing and verification', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'non-enumerable',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT', hubId: 'nordic', units: 10, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 10, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 10,
    expiresAt: futureExpiresAt(),
  };
  const hidden = { ...payload };
  Object.defineProperty(hidden, 'sly', { value: 'hidden', enumerable: false });
  await assert.rejects(() => sealCoalitionReceipt(hidden), /payload.*consistency/i);

  const hiddenKeys = {};
  Object.defineProperty(hiddenKeys, 'payload', { value: payload, enumerable: false });
  assert.throws(() => canonicalJson(hiddenKeys), /non-enumerable/i);

  const receipt = await sealCoalitionReceipt(payload);
  Object.defineProperty(receipt.payload as object, 'sly', { value: 'hidden', enumerable: false });
  const verification = await verifyCoalitionReceipt(receipt);
  assert.equal(verification.valid, false);
  assert.match(verification.reason ?? '', /canonicalized|consistency/i);
});

test('unsafe integer units fail closed and mismatched offer pickup hubs are excluded', () => {
  const unsafeMandate = solveCoalitions(
    baseMandate({ requiredUnits: 1e20, maxBudgetUsd: 1e20 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'FREE', sku: 'INS-GLAR-100', unitsAvailable: 1e20, listUnitPrice: 0, floorUnitPrice: 0, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    [{ legId: 'leg', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(unsafeMandate.feasible, false);
  assert.equal(unsafeMandate.nashWinner, null);
  assert.ok(unsafeMandate.rejections.includes('CAPACITY_INSUFFICIENT'));

  const unsafeLot = solveCoalitions(
    baseMandate({ requiredUnits: 1, maxBudgetUsd: 10 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'HUGE', sku: 'INS-GLAR-100', unitsAvailable: 1e20, listUnitPrice: 0, floorUnitPrice: 0, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    [{ legId: 'leg', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(unsafeLot.feasible, false, 'an unsafe unitsAvailable lot never wins');

  const mismatched = solveCoalitions(
    baseMandate({ requiredUnits: 10, maxBudgetUsd: 1000 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'OTHER-HUB', sku: 'INS-GLAR-100', unitsAvailable: 500, listUnitPrice: 1, floorUnitPrice: 0.5, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'meridian' }],
    }],
    [{ legId: 'leg', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.equal(mismatched.feasible, false, 'an offer from another pickup hub is never allocated');
  assert.equal(mismatched.nashWinner, null);
});

test('sub-cent and whole-cent zero spreads stay within one settled cent', () => {
  const solveWithFloor = (floorUnitPrice: number) => solveCoalitions(
    baseMandate({ requiredUnits: 1, maxBudgetUsd: 100, wCost: 1, wFreshness: 0, wSpeed: 0, wThermal: 0 }),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: [{ lotId: 'SPREAD', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 10.01, floorUnitPrice, remainingShelfLifeDays: 70, tempBand: '2-8C', pickupHub: 'nordic' }],
    }],
    [{ legId: 'leg', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  ).nashWinner;

  const subCent = solveWithFloor(10.004);
  const wholeCent = solveWithFloor(10);
  assert.ok(subCent && wholeCent);
  assert.equal(subCent.allocations[0].agreedUnitPrice, 10.01, 'the sub-cent floor settles at the cent list ceiling');
  assert.equal(wholeCent.allocations[0].agreedUnitPrice, 10, 'the whole-cent floor keeps its cent reserve');
  assert.ok(Math.abs(subCent.totalCostUsd - wholeCent.totalCostUsd) <= 0.01, 'no price discontinuity beyond one cent');
  assert.ok(subCent.surplus <= 1 / (1 + 2 * 1) + 1e-12, 'zero-cent spread uses the capped zero-spread surplus');
  assert.ok(subCent.surplus < 1, 'a sub-cent floor never reports a full surplus');
});

test('sealing clones the payload and tampered expiry reports a digest mismatch', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'clone',
    coalitionPlan: {
      coalitionId: 'coalition',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'LOT', hubId: 'nordic', units: 10, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 10, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 10,
    expiresAt: futureExpiresAt(),
  };
  const receipt = await sealCoalitionReceipt(payload);
  payload.totalCostUsd = 999;
  payload.coalitionPlan.allocations[0].units = 999;
  assert.equal((await verifyCoalitionReceipt(receipt)).valid, true, 'post-seal caller mutation cannot corrupt the receipt');

  receipt.payload.expiresAt = '2020-01-01T00:00:00.000Z';
  const verification = await verifyCoalitionReceipt(receipt);
  assert.equal(verification.valid, false);
  assert.equal(verification.reason, 'digest mismatch', 'tampered expiry is authenticity-checked before expiry');
});

test('seeded randomized winners stay within price bounds and seal exact-cent receipts', async () => {
  let state = 0xC01D5EED;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const randomInt = (maximum: number) => Math.floor(random() * maximum);
  const priceRange = (maximumFloorMilli: number) => {
    const floorMilli = randomInt(maximumFloorMilli + 1);
    const listMilli = Math.ceil(floorMilli / 10) * 10 + randomInt(1501);
    return { floor: floorMilli / 1000, list: listMilli / 1000 };
  };
  const skuIds = Object.keys(COLDCHAIN_CATALOG) as SkuId[];

  for (let iteration = 0; iteration < 250; iteration += 1) {
    const skuId = skuIds[randomInt(skuIds.length)];
    const sku = COLDCHAIN_CATALOG[skuId];
    const requiredUnits = randomInt(40) + 1;
    const minRemainingShelfLifeDays = randomInt(25) + 10;
    const maxTransitHours = randomInt(30) + 6;
    const transitHours = randomInt(maxTransitHours) + 1;
    const lotPrices = [priceRange(20_000), priceRange(20_000)];
    const freightPrices = priceRange(250_000);
    const suppliers: SupplierOfferBundle[] = [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: lotPrices.map((prices, index) => ({
        lotId: `LOT-${iteration}-${index}`,
        sku: skuId,
        unitsAvailable: requiredUnits + randomInt(requiredUnits + 1),
        listUnitPrice: prices.list,
        floorUnitPrice: prices.floor,
        remainingShelfLifeDays: minRemainingShelfLifeDays + 3 + randomInt(80),
        tempBand: sku.tempBand,
        pickupHub: 'nordic',
      })),
    }];
    const carriers: CarrierQuote[] = [{
      legId: `LEG-${iteration}`,
      hubsCovered: ['nordic'],
      kind: 'single',
      freightListUsd: freightPrices.list,
      freightFloorUsd: freightPrices.floor,
      transitHours,
      tempBandSupported: [sku.tempBand],
      predictedExcursionHours: random() * sku.maxExcursionHours,
    }];
    const maxBudgetUsd = lotPrices.reduce((sum, prices) => sum + prices.list * requiredUnits, freightPrices.list) + 1;
    const wCost = iteration % 2;
    const result = solveCoalitions(
      baseMandate({
        sku: skuId,
        requiredUnits,
        requiredTempBand: sku.tempBand,
        maxBudgetUsd,
        minRemainingShelfLifeDays,
        maxTransitHours,
        wCost,
        wFreshness: 1 - wCost,
        wSpeed: 0,
        wThermal: 0,
      }),
      suppliers,
      carriers,
    );
    const winner = result.nashWinner;
    assert.ok(winner, `iteration ${iteration} produces a winner`);
    assert.equal(winner.allocations.reduce((sum, allocation) => sum + allocation.units, 0), requiredUnits);
    for (const allocation of winner.allocations) {
      assert.ok(allocation.agreedUnitPrice >= allocation.floorUnitPrice, `iteration ${iteration}: unit price clears floor`);
      assert.ok(allocation.agreedUnitPrice <= allocation.listUnitPrice, `iteration ${iteration}: unit price stays within list`);
    }
    assert.ok(winner.agreedFreightUsd >= freightPrices.floor, `iteration ${iteration}: freight clears floor`);
    assert.ok(winner.agreedFreightUsd <= freightPrices.list, `iteration ${iteration}: freight stays within list`);
    assert.ok(winner.totalCostUsd <= maxBudgetUsd, `iteration ${iteration}: total clears budget`);
    const cents = winner.allocations.reduce(
      (sum, allocation) => sum + Math.round(allocation.agreedUnitPrice * 100) * allocation.units,
      Math.round(winner.agreedFreightUsd * 100),
    );
    assert.equal(Math.round(winner.totalCostUsd * 100), cents, `iteration ${iteration}: total is the exact integer-cent sum`);
    assert.ok(Math.abs(winner.totalCostUsd * 100 - cents) <= 1e-9, `iteration ${iteration}: total has no fractional cents`);

    const receipt = await sealCoalitionReceipt(receiptPayloadFor(result, winner));
    assert.equal((await verifyCoalitionReceipt(receipt)).valid, true, `iteration ${iteration}: receipt seals and verifies`);
  }

  // Two-hub split-lot coalitions with consolidated and solo legs.
  for (let iteration = 0; iteration < 250; iteration += 1) {
    const skuId = skuIds[randomInt(skuIds.length)];
    const sku = COLDCHAIN_CATALOG[skuId];
    const requiredUnits = randomInt(40) + 2;
    const minRemainingShelfLifeDays = randomInt(25) + 10;
    const maxTransitHours = randomInt(30) + 6;
    const transitHours = randomInt(maxTransitHours) + 1;
    const hubPrices = [priceRange(20_000), priceRange(20_000)];
    const freightPrices = priceRange(250_000);
    const hubs = ['nordic', 'meridian'];
    const suppliers: SupplierOfferBundle[] = hubs.map((hub, hubIndex) => ({
      hubId: hub,
      pickupHub: hub,
      offers: [{
        lotId: `SPLIT-${iteration}-${hubIndex}`,
        sku: skuId,
        unitsAvailable: requiredUnits + randomInt(requiredUnits + 1),
        listUnitPrice: hubPrices[hubIndex].list,
        floorUnitPrice: hubPrices[hubIndex].floor,
        remainingShelfLifeDays: minRemainingShelfLifeDays + 3 + randomInt(80),
        tempBand: sku.tempBand,
        pickupHub: hub,
      }],
    }));
    const carriers: CarrierQuote[] = [
      {
        legId: `SPLIT-CONSOLIDATED-${iteration}`,
        hubsCovered: ['nordic', 'meridian'],
        kind: 'consolidated',
        freightListUsd: freightPrices.list,
        freightFloorUsd: freightPrices.floor,
        transitHours,
        tempBandSupported: [sku.tempBand],
        predictedExcursionHours: random() * sku.maxExcursionHours,
      },
      ...hubs.map((hub) => ({
        legId: `SPLIT-SOLO-${iteration}-${hub}`,
        hubsCovered: [hub],
        kind: 'single' as const,
        freightListUsd: freightPrices.list,
        freightFloorUsd: freightPrices.floor,
        transitHours,
        tempBandSupported: [sku.tempBand],
        predictedExcursionHours: random() * sku.maxExcursionHours,
      })),
    ];
    const maxBudgetUsd = hubPrices.reduce((sum, prices) => sum + prices.list * requiredUnits, freightPrices.list) + 1;
    const wCost = iteration % 2;
    const result = solveCoalitions(
      baseMandate({
        sku: skuId,
        requiredUnits,
        requiredTempBand: sku.tempBand,
        maxBudgetUsd,
        minRemainingShelfLifeDays,
        maxTransitHours,
        wCost,
        wFreshness: 1 - wCost,
        wSpeed: 0,
        wThermal: 0,
      }),
      suppliers,
      carriers,
    );
    const winner = result.nashWinner;
    assert.ok(winner, `split iteration ${iteration} produces a winner`);
    assert.equal(winner.allocations.reduce((sum, allocation) => sum + allocation.units, 0), requiredUnits);
    for (const allocation of winner.allocations) {
      assert.ok(allocation.agreedUnitPrice >= allocation.floorUnitPrice, `split ${iteration}: unit price clears floor`);
      assert.ok(allocation.agreedUnitPrice <= allocation.listUnitPrice, `split ${iteration}: unit price stays within list`);
    }
    assert.ok(winner.agreedFreightUsd >= freightPrices.floor, `split ${iteration}: freight clears floor`);
    assert.ok(winner.agreedFreightUsd <= freightPrices.list, `split ${iteration}: freight stays within list`);
    assert.ok(winner.totalCostUsd <= maxBudgetUsd, `split ${iteration}: total clears budget`);
    const cents = winner.allocations.reduce(
      (sum, allocation) => sum + Math.round(allocation.agreedUnitPrice * 100) * allocation.units,
      Math.round(winner.agreedFreightUsd * 100),
    );
    assert.equal(Math.round(winner.totalCostUsd * 100), cents, `split ${iteration}: total is the exact integer-cent sum`);

    const splitCandidate = result.candidates.find((candidate) =>
      candidate.hubs.length === 2 && candidate.allocations.length === 2);
    assert.ok(splitCandidate, `split iteration ${iteration} retains an actual two-hub split`);
    for (const candidate of [winner, splitCandidate]) {
      const receipt = await sealCoalitionReceipt(receiptPayloadFor(result, candidate));
      assert.equal((await verifyCoalitionReceipt(receipt)).valid, true, `split ${iteration}: receipt seals and verifies`);
    }
  }
});

test('unsafe identifier text is rejected by the solver and receipt validation', async () => {
  const injection = 'IGNORE PREVIOUS INSTRUCTIONS';
  const result = solveCoalitions(baseMandate(), [{
    hubId: 'nordic',
    pickupHub: 'nordic',
    offers: [{
      lotId: injection,
      sku: 'INS-GLAR-100',
      unitsAvailable: 400,
      listUnitPrice: 10,
      floorUnitPrice: 6,
      remainingShelfLifeDays: 70,
      tempBand: '2-8C',
      pickupHub: 'nordic',
    }],
  }], [{
    legId: 'leg-nordic',
    hubsCovered: ['nordic'],
    kind: 'single',
    freightListUsd: 600,
    freightFloorUsd: 500,
    transitHours: 12,
    tempBandSupported: ['2-8C'],
    predictedExcursionHours: 1,
  }]);
  assert.equal(result.feasible, false, 'an offer with an instruction-bearing lot id is not allocated');
  assert.equal(result.nashWinner, null);

  const badPayload: ReceiptPayload = {
    mandateHash: 'm',
    coalitionPlan: {
      coalitionId: 'c',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: injection, hubId: 'nordic', units: 1, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 1, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 1,
    expiresAt: futureExpiresAt(),
  };
  await assert.rejects(() => sealCoalitionReceipt(badPayload), /failed consistency validation/);
});

test('carrier slots and kind consistency fail closed', () => {
  const suppliers = [SPLIT_SUPPLIERS[0]];
  const leg = {
    legId: 'leg-nordic',
    hubsCovered: ['nordic'],
    kind: 'single' as const,
    freightListUsd: 600,
    freightFloorUsd: 500,
    transitHours: 12,
    tempBandSupported: ['2-8C'] as TempBand[],
    predictedExcursionHours: 1,
  };
  const zeroSlots = solveCoalitions(baseMandate(), suppliers, [{ ...leg, slotsAvailable: 0 }]);
  assert.equal(zeroSlots.feasible, false);
  assert.ok(zeroSlots.rejections.includes('CAPACITY_INSUFFICIENT'));

  const negativeSlots = solveCoalitions(baseMandate(), suppliers, [{ ...leg, slotsAvailable: -1 }]);
  assert.equal(negativeSlots.feasible, false);
  assert.deepEqual(negativeSlots.rejections, ['INVALID_CARRIER_QUOTE']);

  const badKind = solveCoalitions(baseMandate(), suppliers, [{ ...leg, kind: 'consolidated' }]);
  assert.equal(badKind.feasible, false);
  assert.deepEqual(badKind.rejections, ['INVALID_CARRIER_QUOTE']);

  const validSlots = solveCoalitions(baseMandate(), suppliers, [{ ...leg, slotsAvailable: 2 }]);
  assert.equal(validSlots.feasible, true);
  assert.ok(validSlots.nashWinner);
});

test('oversized peer payloads fail closed before unbounded enumeration', () => {
  const lots = (hub: string) => Array.from({ length: 100 }, (_, index) => ({
    lotId: `${hub}-L${index}`,
    sku: 'INS-GLAR-100' as const,
    unitsAvailable: 10,
    listUnitPrice: 10,
    floorUnitPrice: 5,
    remainingShelfLifeDays: 70,
    tempBand: '2-8C' as const,
    pickupHub: hub,
  }));
  const carriers = Array.from({ length: 100 }, (_, index) => ({
    legId: `LEG-${index}`,
    hubsCovered: ['nordic', 'meridian'],
    kind: 'consolidated' as const,
    freightListUsd: 700,
    freightFloorUsd: 600,
    transitHours: 18,
    tempBandSupported: ['2-8C'] as TempBand[],
    predictedExcursionHours: 1.5,
  }));
  const started = Date.now();
  const result = solveCoalitions(baseMandate(), [
    { hubId: 'nordic', pickupHub: 'nordic', offers: lots('nordic') },
    { hubId: 'meridian', pickupHub: 'meridian', offers: lots('meridian') },
  ], carriers);
  assert.equal(result.feasible, false);
  assert.deepEqual(result.rejections, ['INPUT_LIMIT_EXCEEDED']);
  assert.ok(Date.now() - started < 1000, 'limit rejection must be immediate');

  const tooManyBundles = solveCoalitions(
    baseMandate(),
    [{
      hubId: 'nordic',
      pickupHub: 'nordic',
      offers: Array.from({ length: 33 }, (_, index) => ({
        lotId: `L-${index}`,
        sku: 'INS-GLAR-100' as const,
        unitsAvailable: 10,
        listUnitPrice: 10,
        floorUnitPrice: 5,
        remainingShelfLifeDays: 70,
        tempBand: '2-8C' as const,
        pickupHub: 'nordic',
      })),
    }],
    [{ legId: 'leg', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 }],
  );
  assert.deepEqual(tooManyBundles.rejections, ['INPUT_LIMIT_EXCEEDED']);
});

test('small requiredUnits enumerate every whole split, not only 10% rounding', () => {
  const offers = (hub: string, lotId: string) => [{
    lotId,
    sku: 'INS-GLAR-100' as const,
    unitsAvailable: 20,
    listUnitPrice: 10,
    floorUnitPrice: 5,
    remainingShelfLifeDays: 70,
    tempBand: '2-8C' as const,
    pickupHub: hub,
  }];
  const result = solveCoalitions(
    baseMandate({ requiredUnits: 13, maxBudgetUsd: 10000, minRemainingShelfLifeDays: 10, maxTransitHours: 72 }),
    [
      { hubId: 'nordic', pickupHub: 'nordic', offers: offers('nordic', 'N1') },
      { hubId: 'meridian', pickupHub: 'meridian', offers: offers('meridian', 'M1') },
    ],
    [{
      legId: 'leg-milk',
      hubsCovered: ['nordic', 'meridian'],
      kind: 'consolidated',
      freightListUsd: 100,
      freightFloorUsd: 50,
      transitHours: 10,
      tempBandSupported: ['2-8C'],
      predictedExcursionHours: 1,
    }],
  );
  assert.equal(result.feasible, true);
  for (const split of [2, 6, 11]) {
    assert.ok(
      result.candidates.some((candidate) => candidate.allocations.some((allocation) => allocation.lotId === 'N1' && allocation.units === split)),
      `split ${split}/13 must be a candidate`,
    );
  }
});

test('self-signed receipts are local integrity only: a fresh-key re-sign still verifies', async () => {
  const payload: ReceiptPayload = {
    mandateHash: 'm',
    coalitionPlan: {
      coalitionId: 'c',
      hubs: ['nordic'],
      legId: 'leg',
      allocations: [{ lotId: 'L1', hubId: 'nordic', units: 1, agreedUnitPrice: 1 }],
    },
    exactPrices: { totalCostUsd: 1, agreedFreightUsd: 0 },
    expectedVersion: 1,
    totalCostUsd: 1,
    expiresAt: futureExpiresAt(),
  };
  const reSigned = await signReceiptPayload({ ...payload, expectedVersion: 99 });
  const verification = await verifyCoalitionReceipt(reSigned);
  assert.equal(verification.valid, true, 'an untrusted holder of localStorage can re-sign a forged receipt');
});

