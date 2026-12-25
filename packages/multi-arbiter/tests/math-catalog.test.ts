import test from 'node:test';
import assert from 'node:assert/strict';

import { solveCoalitions } from '../src/index.js';
import type { BuyerMandate, CarrierQuote, SupplierOfferBundle } from '../src/index.js';

test('zero-surplus Pareto ties break by buyerUtility before coalitionId', () => {
  const mandate: BuyerMandate = {
    sku: 'INS-GLAR-100',
    requiredUnits: 10,
    requiredTempBand: '2-8C',
    maxBudgetUsd: 100,
    minRemainingShelfLifeDays: 30,
    maxTransitHours: 72,
    wCost: 0.2,
    wFreshness: 0.1,
    wSpeed: 0.35,
    wThermal: 0.35,
  };
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'hub-a',
      pickupHub: 'hub-a',
      offers: [{ lotId: 'A1', sku: 'INS-GLAR-100', unitsAvailable: 10, listUnitPrice: 7, floorUnitPrice: 6, remainingShelfLifeDays: 100, tempBand: '2-8C', pickupHub: 'hub-a' }],
    },
    {
      hubId: 'hub-z',
      pickupHub: 'hub-z',
      offers: [{ lotId: 'Z1', sku: 'INS-GLAR-100', unitsAvailable: 10, listUnitPrice: 6, floorUnitPrice: 5, remainingShelfLifeDays: 90, tempBand: '2-8C', pickupHub: 'hub-z' }],
    },
  ];
  const carriers: CarrierQuote[] = [
    { legId: 'leg-aaa', hubsCovered: ['hub-a'], kind: 'single', freightListUsd: 50, freightFloorUsd: 40, transitHours: 71, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.9 },
    { legId: 'leg-zzz', hubsCovered: ['hub-z'], kind: 'single', freightListUsd: 60, freightFloorUsd: 50, transitHours: 1, tempBandSupported: ['2-8C'], predictedExcursionHours: 0.1 },
  ];

  const result = solveCoalitions(mandate, suppliers, carriers);
  assert.equal(result.feasible, true);
  const low = result.candidates.find((candidate) => candidate.legId === 'leg-aaa');
  const high = result.candidates.find((candidate) => candidate.legId === 'leg-zzz');
  assert.ok(low && high);
  assert.equal(low.totalCostUsd, 100, 'leg-aaa floor total equals maxBudget');
  assert.equal(high.totalCostUsd, 100, 'leg-zzz floor total equals maxBudget');
  assert.equal(low.surplus, 0);
  assert.equal(high.surplus, 0);
  assert.equal(low.nashProduct, 0);
  assert.equal(high.nashProduct, 0);
  assert.ok(high.buyerUtility > low.buyerUtility, 'leg-zzz has higher buyerUtility');
  assert.ok(result.paretoFrontier.includes(low) && result.paretoFrontier.includes(high), 'both candidates are non-dominated');
  assert.equal(result.nashWinner?.legId, 'leg-zzz', 'tie on nashProduct breaks by buyerUtility, not coalitionId');
});

test('fixed zero-spread price beats a fake 2-cent spread under budget headroom', () => {
  const mandate: BuyerMandate = {
    sku: 'INS-GLAR-100',
    requiredUnits: 1,
    requiredTempBand: '2-8C',
    maxBudgetUsd: 1000,
    minRemainingShelfLifeDays: 30,
    maxTransitHours: 72,
    wCost: 0.4,
    wFreshness: 0.3,
    wSpeed: 0.15,
    wThermal: 0.15,
  };
  const suppliers: SupplierOfferBundle[] = [
    {
      hubId: 'fixed',
      pickupHub: 'fixed',
      offers: [{ lotId: 'FIXED', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 800, floorUnitPrice: 800, remainingShelfLifeDays: 67, tempBand: '2-8C', pickupHub: 'fixed' }],
    },
    {
      hubId: 'gamer',
      pickupHub: 'gamer',
      offers: [{ lotId: 'GAMER', sku: 'INS-GLAR-100', unitsAvailable: 1, listUnitPrice: 950, floorUnitPrice: 949.98, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: 'gamer' }],
    },
  ];
  const carriers: CarrierQuote[] = [
    { legId: 'leg-fixed', hubsCovered: ['fixed'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
    { legId: 'leg-gamer', hubsCovered: ['gamer'], kind: 'single', freightListUsd: 0, freightFloorUsd: 0, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 1 },
  ];

  const result = solveCoalitions(mandate, suppliers, carriers);
  assert.equal(result.feasible, true);
  const fixed = result.candidates.find((candidate) => candidate.legId === 'leg-fixed');
  const gamer = result.candidates.find((candidate) => candidate.legId === 'leg-gamer');
  assert.ok(fixed && gamer);
  assert.equal(fixed.totalCostUsd, 800);
  assert.equal(gamer.totalCostUsd, 949.99);
  assert.ok(Math.abs(fixed.surplus - 1 / (1 + 2 * 0.4)) < 1e-12, 'zero spread gets the full firm-ask split surplus');
  assert.equal(gamer.surplus, 0.5);
  assert.ok(fixed.nashProduct > gamer.nashProduct, 'fixed offer strictly outscores fake 2-cent spread');
  assert.equal(result.nashWinner?.legId, 'leg-fixed');
});

test('custom non-pharma catalog solves a split-lot coalition without ColdRelay SKUs', () => {
  const catalog: any = {
    'SALMON-CHILL-01': {
      sku: 'SALMON-CHILL-01',
      name: 'Chilled salmon portions',
      tempBand: '0-4C',
      maxExcursionHours: 2,
      minRemainingShelfLifeDays: 5,
    },
  };
  const mandate: any = {
    sku: 'SALMON-CHILL-01',
    requiredUnits: 120,
    requiredTempBand: '0-4C',
    maxBudgetUsd: 1800,
    minRemainingShelfLifeDays: 5,
    maxTransitHours: 48,
    wCost: 0.4,
    wFreshness: 0.3,
    wSpeed: 0.2,
    wThermal: 0.1,
  };
  const suppliers: any = [
    {
      hubId: 'port-a',
      pickupHub: 'port-a',
      offers: [{ lotId: 'A1', sku: 'SALMON-CHILL-01', unitsAvailable: 80, listUnitPrice: 10, floorUnitPrice: 7, remainingShelfLifeDays: 9, tempBand: '0-4C', pickupHub: 'port-a' }],
    },
    {
      hubId: 'port-b',
      pickupHub: 'port-b',
      offers: [{ lotId: 'B1', sku: 'SALMON-CHILL-01', unitsAvailable: 70, listUnitPrice: 10.5, floorUnitPrice: 7.5, remainingShelfLifeDays: 8, tempBand: '0-4C', pickupHub: 'port-b' }],
    },
  ];
  const carriers: any = [
    { legId: 'reefer-run', hubsCovered: ['port-a', 'port-b'], kind: 'consolidated', freightListUsd: 120, freightFloorUsd: 100, transitHours: 12, tempBandSupported: ['0-4C'], predictedExcursionHours: 1 },
  ];

  const result = (solveCoalitions as any)(mandate, suppliers, carriers, { catalog } as any);
  assert.equal(result.feasible, true);
  assert.ok(result.nashWinner);
  assert.equal(result.nashWinner.hubs.length, 2);
  assert.equal(result.nashWinner.coalitionId.includes('reefer-run'), true);
  assert.equal(
    result.nashWinner.allocations.reduce((sum: number, allocation: any) => sum + allocation.units, 0),
    120,
  );
});

test('custom catalogs fail closed on unknown SKUs, invalid entries, and prototype keys', () => {
  const validCatalog: any = {
    'SALMON-CHILL-01': {
      sku: 'SALMON-CHILL-01',
      name: 'Chilled salmon portions',
      tempBand: '0-4C',
      maxExcursionHours: 2,
      minRemainingShelfLifeDays: 5,
    },
  };
  const mandate: any = {
    sku: 'SALMON-CHILL-01',
    requiredUnits: 10,
    requiredTempBand: '0-4C',
    maxBudgetUsd: 500,
    minRemainingShelfLifeDays: 1,
    maxTransitHours: 24,
    wCost: 0.4,
    wFreshness: 0.3,
    wSpeed: 0.2,
    wThermal: 0.1,
  };
  const suppliers: any = [
    {
      hubId: 'port-a',
      pickupHub: 'port-a',
      offers: [{ lotId: 'A1', sku: 'SALMON-CHILL-01', unitsAvailable: 20, listUnitPrice: 10, floorUnitPrice: 7, remainingShelfLifeDays: 5, tempBand: '0-4C', pickupHub: 'port-a' }],
    },
  ];
  const carriers: any = [
    { legId: 'reefer', hubsCovered: ['port-a'], kind: 'single', freightListUsd: 50, freightFloorUsd: 40, transitHours: 12, tempBandSupported: ['0-4C'], predictedExcursionHours: 1 },
  ];

  const unknown = (solveCoalitions as any)({ ...mandate, sku: 'UNKNOWN-SKU' }, suppliers, carriers, { catalog: validCatalog } as any);
  assert.equal(unknown.feasible, false);
  assert.deepEqual(unknown.rejections, ['THERMAL_BAND_MISMATCH']);

  const defaultCatalogNotMixedIn = (solveCoalitions as any)(
    { ...mandate, sku: 'INS-GLAR-100', requiredTempBand: '2-8C' },
    suppliers,
    carriers,
    { catalog: validCatalog } as any,
  );
  assert.equal(defaultCatalogNotMixedIn.feasible, false);
  assert.deepEqual(defaultCatalogNotMixedIn.rejections, ['THERMAL_BAND_MISMATCH']);

  const prototypeSku = (solveCoalitions as any)({ ...mandate, sku: '__proto__' }, suppliers, carriers, { catalog: validCatalog } as any);
  assert.equal(prototypeSku.feasible, false);
  assert.deepEqual(prototypeSku.rejections, ['THERMAL_BAND_MISMATCH']);

  const validEntry = validCatalog['SALMON-CHILL-01'];
  const invalidCatalogs: Array<[string, unknown]> = [
    ['null catalog', null],
    ['non-object catalog', 'bad'],
    ['empty tempBand', { 'SALMON-CHILL-01': { ...validEntry, tempBand: '' } }],
    ['non-string tempBand', { 'SALMON-CHILL-01': { ...validEntry, tempBand: 4 } }],
    ['zero excursion bound', { 'SALMON-CHILL-01': { ...validEntry, maxExcursionHours: 0 } }],
    ['non-finite excursion bound', { 'SALMON-CHILL-01': { ...validEntry, maxExcursionHours: Number.POSITIVE_INFINITY } }],
    ['negative shelf bound', { 'SALMON-CHILL-01': { ...validEntry, minRemainingShelfLifeDays: -1 } }],
    ['inherited catalog entry', Object.create({ 'SALMON-CHILL-01': validEntry })],
    ['own __proto__ key', JSON.parse(`{"__proto__": ${JSON.stringify(validEntry)}}`)],
  ];
  for (const [label, catalog] of invalidCatalogs) {
    const result = (solveCoalitions as any)(mandate, suppliers, carriers, { catalog } as any);
    assert.equal(result.feasible, false, `${label} must fail closed`);
    assert.ok(result.rejections.includes('INPUT_LIMIT_EXCEEDED'), `${label} reports INPUT_LIMIT_EXCEEDED`);
  }
});
