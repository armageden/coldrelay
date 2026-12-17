import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PUBLIC_LOTS as NORDIC_PUBLIC_LOTS,
  SEALED_FLOORS as NORDIC_SEALED_FLOORS,
} from '../apps/nordic-biovault/public/_worker.js';
import {
  PUBLIC_LOTS as MERIDIAN_PUBLIC_LOTS,
  SEALED_FLOORS as MERIDIAN_SEALED_FLOORS,
} from '../apps/meridian-pharmahub/public/_worker.js';
import {
  PUBLIC_LEGS as CARRIER_PUBLIC_LEGS,
  SEALED_FLOORS as CARRIER_SEALED_FLOORS,
} from '../apps/cryoroute-carrier/public/_worker.js';
import { INITIAL_LOTS as NORDIC_INITIAL_LOTS } from '../apps/nordic-biovault/public/js/hub-store.js';
import { INITIAL_LOTS as MERIDIAN_INITIAL_LOTS } from '../apps/meridian-pharmahub/public/js/hub-store.js';
import { INITIAL_LEGS as CARRIER_INITIAL_LEGS } from '../apps/cryoroute-carrier/public/js/carrier-store.js';

/** A public catalog row never carries the sealed reserve. */
function publicLotShape(lot) {
  return {
    lotId: lot.lotId,
    sku: lot.sku,
    unitsAvailable: lot.unitsAvailable,
    listUnitPrice: lot.listUnitPrice,
    remainingShelfLifeDays: lot.remainingShelfLifeDays,
    tempBand: lot.tempBand,
    pickupHub: lot.pickupHub,
  };
}

function publicLegShape(leg) {
  return {
    legId: leg.legId,
    hubsCovered: leg.hubsCovered,
    kind: leg.kind,
    freightListUsd: leg.freightListUsd,
    transitHours: leg.transitHours,
    tempBandSupported: leg.tempBandSupported,
    predictedExcursionHours: leg.predictedExcursionHours,
    slotsAvailable: leg.slotsAvailable,
  };
}

test('nordic edge fixtures match the client store exactly', () => {
  assert.deepEqual(NORDIC_PUBLIC_LOTS, NORDIC_INITIAL_LOTS.map(publicLotShape));
  assert.deepEqual(
    NORDIC_SEALED_FLOORS,
    Object.fromEntries(NORDIC_INITIAL_LOTS.map((lot) => [lot.lotId, lot.floorUnitPrice])),
  );
});

test('meridian edge fixtures match the client store exactly', () => {
  assert.deepEqual(MERIDIAN_PUBLIC_LOTS, MERIDIAN_INITIAL_LOTS.map(publicLotShape));
  assert.deepEqual(
    MERIDIAN_SEALED_FLOORS,
    Object.fromEntries(MERIDIAN_INITIAL_LOTS.map((lot) => [lot.lotId, lot.floorUnitPrice])),
  );
});

test('carrier edge fixtures match the client store exactly', () => {
  assert.deepEqual(CARRIER_PUBLIC_LEGS, CARRIER_INITIAL_LEGS.map(publicLegShape));
  assert.deepEqual(
    CARRIER_SEALED_FLOORS,
    Object.fromEntries(CARRIER_INITIAL_LEGS.map((leg) => [leg.legId, leg.freightFloorUsd])),
  );
});
