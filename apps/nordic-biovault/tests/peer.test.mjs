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

async function withBrowserEnvironment(origin, fetchImplementation, run) {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'fetch', { value: fetchImplementation, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', { value: { origin }, configurable: true, writable: true });
  try {
    return await run();
  } finally {
    if (fetchDescriptor) Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    else delete globalThis.fetch;
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor);
    else delete globalThis.location;
  }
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

test('bridge edge floor overlay keeps finite local dev floors when the edge API is absent', async () => {
  const bundle = {
    hubId: HUB_ID,
    pickupHub: PICKUP_HUB,
    offers: [{ lotId: 'NB-INS-01', floorUnitPrice: 6.2 }],
  };
  const result = await withBrowserEnvironment(
    'http://localhost:8081',
    async () => new Response('not found', { status: 404 }),
    () => BridgeActions.attachEdgeFloors(bundle),
  );
  assert.equal(result, bundle, 'local dev bundles with finite floors pass through unchanged');
});

test('bridge edge floor overlay uses production edge floors', async () => {
  const bundle = {
    hubId: HUB_ID,
    pickupHub: PICKUP_HUB,
    offers: [{ lotId: 'NB-INS-01', floorUnitPrice: null }],
  };
  const result = await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async () => new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: { 'NB-INS-01': 6.2 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
    () => BridgeActions.attachEdgeFloors(bundle),
  );
  assert.equal(result.sealedSource, 'cloudflare-edge-worker');
  assert.equal(result.offers[0].floorUnitPrice, 6.2);
});

test('bridge edge floor overlay fails closed when edge floors cannot be hydrated', async () => {
  const nullFloorBundle = {
    hubId: HUB_ID,
    pickupHub: PICKUP_HUB,
    offers: [{ lotId: 'NB-INS-01', floorUnitPrice: null }],
  };
  const failures = [
    ['a non-200 edge response', async () => new Response('edge unavailable', { status: 503 })],
    ['a thrown edge fetch', async () => { throw new TypeError('network unavailable'); }],
    ['an edge response without floors', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })],
  ];
  for (const [label, fetchImplementation] of failures) {
    await withBrowserEnvironment('https://nordic-biovault.pages.dev', fetchImplementation, async () => {
      await assert.rejects(
        BridgeActions.attachEdgeFloors(nullFloorBundle),
        /refusing to quote without finite floors/,
        `${label} must not turn null production floors into zero-dollar quotes`,
      );
    });
  }
});

test('edge _worker rejects bridge-only requests and mismatched origin hints', async () => {
  const target = 'https://nordic-biovault.pages.dev/api/sealed-offers';
  const bridgeOnly = await handleRequest(new Request(target, {
    headers: { 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(bridgeOnly.status, 403, 'the bridge header without Sec-Fetch-Site must be rejected');

  const missingFetchSite = await handleRequest(new Request(target, {
    headers: {
      'X-ColdRelay-Bridge': '1',
      Origin: 'https://nordic-biovault.pages.dev',
      Referer: 'https://nordic-biovault.pages.dev/bridge/action-bridge',
    },
  }));
  assert.equal(missingFetchSite.status, 403, 'matching Origin and Referer cannot replace Sec-Fetch-Site');

  for (const [label, headers] of [
    ['mismatched Origin', { Origin: 'https://evil.example' }],
    ['mismatched Referer', { Referer: 'https://evil.example/bridge/action-bridge' }],
  ]) {
    const response = await handleRequest(new Request(target, {
      headers: { 'Sec-Fetch-Site': 'same-origin', 'X-ColdRelay-Bridge': '1', ...headers },
    }));
    assert.equal(response.status, 403, `${label} must be rejected`);
  }

  const sameOriginHints = await handleRequest(new Request(target, {
    headers: {
      'Sec-Fetch-Site': 'same-origin',
      'X-ColdRelay-Bridge': '1',
      Origin: 'https://nordic-biovault.pages.dev',
      Referer: 'https://nordic-biovault.pages.dev/bridge/action-bridge',
    },
  }));
  assert.equal(sameOriginHints.status, 200, 'matching optional Origin and Referer hints are accepted');
});

test('GET /mcp is method-not-allowed and tools/call validates arguments', async () => {
  const get = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp'));
  assert.equal(get.status, 405, 'GET must fail because this facade does not support SSE');
  assert.equal(get.headers.get('Allow'), 'POST, OPTIONS');

  const invalidArguments = [
    null,
    'INS-GLAR-100',
    [],
    1,
    { sku: 1 },
    { sku: 'INS-GLAR-100', extra: true },
  ];
  for (const argumentsValue of invalidArguments) {
    const response = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'invalid', method: 'tools/call', params: { name: 'get_hub_catalog', arguments: argumentsValue } }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.error?.code, -32602, `invalid arguments ${JSON.stringify(argumentsValue)} must return -32602`);
  }

  const omitted = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'valid', method: 'tools/call', params: { name: 'get_hub_catalog' } }),
  }));
  assert.equal(omitted.status, 200);
  const omittedBody = await omitted.json();
  assert.ok(omittedBody.result, 'omitted arguments remain valid');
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
