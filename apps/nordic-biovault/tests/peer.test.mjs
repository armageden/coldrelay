import test from 'node:test';
import assert from 'node:assert/strict';

import { HUB_ID, PICKUP_HUB, INITIAL_LOTS, HubStore } from '../public/js/hub-store.js';
import { BridgeActions } from '../public/bridge/bridge-actions.js';
import { handleRequest } from '../public/_worker.js';

// The exact tuned inventory. Change a number here only with the arbiter fixtures: the
// split-lot Pareto proof depends on these complementary sizes and expiries.
const EXPECTED_LOTS = [
  { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10.5, floorUnitPrice: 6.2, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 28.0, floorUnitPrice: 19.5, remainingShelfLifeDays: 48, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MCV-01', sku: 'MCV4-CONJ-10', unitsAvailable: 300, listUnitPrice: 14.0, floorUnitPrice: 9.0, remainingShelfLifeDays: 90, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 36.0, floorUnitPrice: 24.0, remainingShelfLifeDays: 62, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 100, listUnitPrice: 44.0, floorUnitPrice: 31.0, remainingShelfLifeDays: 85, tempBand: '-20C', pickupHub: PICKUP_HUB },
];

function registeredDefinitions(store) {
  const defs = new Map();
  BridgeActions.registerActions({ register: (definition) => defs.set(definition.name, definition) }, store);
  return defs;
}

test('nordic catalog matches the tuned lot numbers exactly', () => {
  assert.equal(INITIAL_LOTS.length, EXPECTED_LOTS.length);
  const byId = new Map(INITIAL_LOTS.map((lot) => [lot.lotId, lot]));
  for (const expected of EXPECTED_LOTS) {
    const lot = byId.get(expected.lotId);
    assert.ok(lot, `missing lot ${expected.lotId}`);
    assert.deepEqual(
      {
        lotId: lot.lotId,
        sku: lot.sku,
        unitsAvailable: lot.unitsAvailable,
        listUnitPrice: lot.listUnitPrice,
        floorUnitPrice: lot.floorUnitPrice,
        remainingShelfLifeDays: lot.remainingShelfLifeDays,
        tempBand: lot.tempBand,
        pickupHub: lot.pickupHub,
      },
      expected,
    );
  }
});

test('get_hub_catalog never exposes floorUnitPrice', () => {
  const store = new HubStore();
  assert.ok(!JSON.stringify(store.getCatalog({})).includes('floorUnitPrice'));

  const read = registeredDefinitions(new HubStore()).get('get_hub_catalog');
  assert.ok(read, 'get_hub_catalog is registered');
  assert.equal(read.effect, 'read');
  assert.ok(!JSON.stringify(read.execute({})).includes('floorUnitPrice'));
});

test('get_sealed_offers returns arbiter-compatible SupplierLots', () => {
  const sealed = new HubStore().getSealedOffers({ sku: 'INS-GLAR-100', requiredUnits: 300 });
  assert.equal(sealed.hubId, HUB_ID);
  assert.equal(sealed.pickupHub, PICKUP_HUB);
  assert.ok(sealed.offers.length >= 2);
  const keys = ['lotId', 'sku', 'unitsAvailable', 'listUnitPrice', 'floorUnitPrice', 'remainingShelfLifeDays', 'tempBand', 'pickupHub'];
  let capacity = 0;
  for (const offer of sealed.offers) {
    assert.equal(offer.sku, 'INS-GLAR-100');
    assert.equal(offer.pickupHub, PICKUP_HUB);
    assert.deepEqual(Object.keys(offer).sort(), [...keys].sort());
    assert.equal(typeof offer.floorUnitPrice, 'number');
    capacity += offer.unitsAvailable;
  }
  assert.ok(capacity >= 300, 'matching lots cover the requested units');
});

test('place_lot_hold fails closed and only mutates state on a valid hold', () => {
  const store = new HubStore();
  const before = store.getState();
  const lot = before.lots.find((candidate) => candidate.lotId === 'NB-INS-01');
  const args = {
    lotId: 'NB-INS-01',
    units: 100,
    agreedUnitPrice: 8.0,
    mandateHash: 'sha256:deadbeef',
    expectedVersion: before.version,
    expectedTotalUsd: 800.0,
  };

  const stale = store.placeLotHold({ ...args, expectedVersion: before.version + 5 });
  assert.equal(stale.ok, false);
  assert.ok(stale.reason);

  const wrongTotal = store.placeLotHold({ ...args, expectedTotalUsd: 123.45 });
  assert.equal(wrongTotal.ok, false);
  assert.ok(wrongTotal.reason);

  const tooMany = store.placeLotHold({ ...args, units: lot.unitsAvailable + 1 });
  assert.equal(tooMany.ok, false);
  assert.ok(tooMany.reason);

  const afterRejections = store.getState();
  assert.equal(afterRejections.version, before.version, 'rejections must not bump the version');
  assert.equal(
    afterRejections.lots.find((candidate) => candidate.lotId === 'NB-INS-01').unitsAvailable,
    lot.unitsAvailable,
    'rejections must not change inventory',
  );
  assert.equal(afterRejections.holds.length, 0, 'rejections must not record a hold');

  const ok = store.placeLotHold(args);
  assert.equal(ok.ok, true);
  assert.equal(typeof ok.holdCode, 'string');
  assert.ok(ok.holdCode.length > 0);
  assert.equal(ok.mandateHash, 'sha256:deadbeef');
  assert.equal(ok.newVersion, before.version + 1);

  const committed = store.getState();
  assert.equal(
    committed.lots.find((candidate) => candidate.lotId === 'NB-INS-01').unitsAvailable,
    lot.unitsAvailable - 100,
  );
  assert.equal(committed.version, before.version + 1);
  assert.equal(committed.holds.length, 1);

  store.resetDemoState();
  const reset = store.getState();
  assert.equal(reset.version, before.version);
  assert.equal(
    reset.lots.find((candidate) => candidate.lotId === 'NB-INS-01').unitsAvailable,
    lot.unitsAvailable,
  );
  assert.equal(reset.holds.length, 0);
});

test('place_lot_hold fails closed on a non-finite or negative price and total', () => {
  const store = new HubStore();
  const before = store.getState();
  const lot = before.lots.find((candidate) => candidate.lotId === 'NB-INS-01');
  const args = {
    lotId: 'NB-INS-01',
    units: 100,
    agreedUnitPrice: 8.0,
    mandateHash: 'sha256:deadbeef',
    expectedVersion: before.version,
    expectedTotalUsd: 800.0,
  };

  const cases = [
    ['NaN unit price', { agreedUnitPrice: NaN }],
    ['missing unit price', { agreedUnitPrice: undefined }],
    ['negative unit price', { agreedUnitPrice: -1 }],
    ['NaN total', { expectedTotalUsd: NaN }],
    ['infinite total', { expectedTotalUsd: Infinity }],
  ];

  for (const [label, override] of cases) {
    const check = store.checkLotHold({ ...args, ...override });
    assert.equal(check.ok, false, `${label} must fail checkLotHold`);
    assert.ok(check.reason, `${label} must carry a reason`);

    const outcome = store.placeLotHold({ ...args, ...override });
    assert.equal(outcome.ok, false, `${label} must be refused`);
    assert.ok(outcome.reason, `${label} must carry a reason`);

    const state = store.getState();
    assert.equal(state.version, before.version, `${label} must not bump the version`);
    assert.equal(
      state.lots.find((candidate) => candidate.lotId === 'NB-INS-01').unitsAvailable,
      lot.unitsAvailable,
      `${label} must not change inventory`,
    );
    assert.equal(state.holds.length, 0, `${label} must not record a hold`);
  }
});

test('bridge catalog read is public but sealed reserves and the hold write are desk-only', () => {
  const defs = registeredDefinitions(new HubStore());
  const catalog = defs.get('get_hub_catalog');
  assert.ok(catalog, 'get_hub_catalog is registered');
  assert.equal(catalog.availability, 'bridge');
  assert.equal(catalog.effect, 'read');
  assert.deepEqual(catalog.callerOrigins, ['*']);

  const sealed = defs.get('get_sealed_offers');
  assert.ok(sealed, 'get_sealed_offers is registered');
  assert.equal(sealed.effect, 'read');
  assert.deepEqual(sealed.callerOrigins, ['__ORIGIN_DESK__'], 'hidden reserves must reach only the desk');
  assert.ok(!sealed.callerOrigins.includes('*'), 'sealed reserves must never be open to every site');

  const hold = defs.get('place_lot_hold');
  assert.ok(hold, 'place_lot_hold is registered');
  assert.equal(hold.effect, 'irreversible');
  assert.equal(hold.availability, 'bridge');
  assert.equal(hold.confirmsInWindow, true);
  assert.deepEqual(hold.callerOrigins, ['__ORIGIN_DESK__']);
  assert.ok(!hold.callerOrigins.includes('*'), 'the hold write must never be open to every site');
});

test('edge _worker gates /api/sealed-offers to same-origin bridge and serves floor-free /mcp', async () => {
  const crossOrigin = await handleRequest(new Request('https://nordic-biovault.pages.dev/api/sealed-offers', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(crossOrigin.status, 403, 'cross-origin sealed-offers read must fail closed');
  assert.equal(crossOrigin.headers.get('Access-Control-Allow-Origin'), null, 'never set CORS on sealed reserves');

  const missingHeader = await handleRequest(new Request('https://nordic-biovault.pages.dev/api/sealed-offers'));
  assert.equal(missingHeader.status, 403, 'direct request without bridge header must be rejected');

  const sameOrigin = await handleRequest(new Request('https://nordic-biovault.pages.dev/api/sealed-offers?sku=INS-GLAR-100', {
    headers: { 'Sec-Fetch-Site': 'same-origin', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(sameOrigin.status, 200);
  const sealedBody = await sameOrigin.json();
  assert.equal(sealedBody.sealedSource, 'cloudflare-edge-worker');
  assert.equal(sealedBody.floors['NB-INS-01'], 6.2);

  const mcpCall = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_hub_catalog', arguments: { sku: 'INS-GLAR-100' } } }),
  }));
  assert.equal(mcpCall.status, 200);
  assert.equal(mcpCall.headers.get('Access-Control-Allow-Origin'), '*');
  const mcpText = await mcpCall.text();
  assert.ok(mcpText.includes('NB-INS-01'));
  assert.ok(!mcpText.includes('floorUnitPrice'), 'public /mcp must never leak reserve floors');
});
