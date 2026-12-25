import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { HUB_ID, PICKUP_HUB, INITIAL_LOTS, STORAGE_KEY, HubStore, createStore } from '../public/js/hub-store.js';
import { BridgeActions } from '../public/bridge/bridge-actions.js';
import { WriteWindow } from '../public/bridge/write-window.js';
import { handleRequest } from '../public/_worker.js';
import { SiteActions } from '../public/site-actions.js';

// The exact tuned inventory. Change a number here only with the arbiter fixtures: the
// split-lot Pareto proof depends on these complementary sizes and expiries.
const EXPECTED_LOTS = [
  { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10.5, floorUnitPrice: 6.2, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 28.0, floorUnitPrice: 19.5, remainingShelfLifeDays: 48, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MCV-01', sku: 'MCV4-CONJ-10', unitsAvailable: 300, listUnitPrice: 14.0, floorUnitPrice: 9.0, remainingShelfLifeDays: 90, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 36.0, floorUnitPrice: 24.0, remainingShelfLifeDays: 62, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 100, listUnitPrice: 44.0, floorUnitPrice: 31.0, remainingShelfLifeDays: 85, tempBand: '-20C', pickupHub: PICKUP_HUB },
];

const SECURITY_HEADERS = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'no-referrer'],
  ['X-Frame-Options', 'DENY'],
  ['Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'"],
];

function assertSecurityHeaders(response) {
  for (const [name, value] of SECURITY_HEADERS) assert.equal(response.headers.get(name), value);
}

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

test('getState validates lot shape, sealed offers omit depleted lots, and app/actions share one store', async () => {
  const storage = {
    value: null,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; },
  };
  const localStore = new HubStore(storage);
  const state = localStore.getState();
  state.lots[0].unitsAvailable = 0;
  localStore.save(state);
  assert.ok(!localStore.getSealedOffers({}).offers.some((offer) => offer.lotId === 'NB-INS-01'));

  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, lots: [{ lotId: 'malformed' }], holds: [] }));
  assert.deepEqual(new HubStore(storage).getState().lots, INITIAL_LOTS);

  const sharedStore = (await import('../public/js/hub-store.js')).store;
  assert.ok(sharedStore);
  const updatedState = sharedStore.getState();
  updatedState.version += 1;
  sharedStore.save(updatedState);
  let catalog;
  SiteActions.registerActions({ register: (definition) => { catalog = definition; } });
  assert.equal(catalog.execute({}).version, updatedState.version);
  const appSource = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(appSource, /import\s+\{[^}]*\bstore\b[^}]*\}\s+from '\.\/js\/hub-store\.js'/);
  assert.match(appSource, /static store = store;/);
  sharedStore.resetDemoState();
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

test('identical holds are idempotent, floors are never persisted, and malformed holds are dropped', () => {
  const storage = {
    value: null,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; },
  };
  const store = new HubStore(storage);
  const before = store.getState();
  const args = {
    lotId: 'NB-INS-01',
    units: 50,
    agreedUnitPrice: 8,
    mandateHash: 'salt-abc',
    expectedVersion: before.version,
    expectedTotalUsd: 400,
  };
  const first = store.placeLotHold(args);
  assert.equal(first.ok, true);
  const afterFirst = store.getState();
  const remaining = afterFirst.lots.find((lot) => lot.lotId === 'NB-INS-01').unitsAvailable;

  const retry = store.placeLotHold({ ...args, expectedVersion: before.version });
  assert.equal(retry.ok, true);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.holdCode, first.holdCode);
  assert.equal(store.getState().version, afterFirst.version, 'a retry does not bump the version');
  assert.equal(
    store.getState().lots.find((lot) => lot.lotId === 'NB-INS-01').unitsAvailable,
    remaining,
    'a retry never deducts inventory twice',
  );

  const persisted = JSON.parse(storage.value);
  assert.ok(persisted.lots.every((lot) => lot.floorUnitPrice === null), 'reserve floors are never persisted');
  assert.deepEqual(
    new HubStore(storage).getState().lots.map((lot) => lot.floorUnitPrice),
    INITIAL_LOTS.map((lot) => lot.floorUnitPrice),
    'floors rehydrate from the initial fixture',
  );

  storage.setItem(STORAGE_KEY, JSON.stringify({
    version: afterFirst.version,
    lots: persisted.lots,
    holds: [{ holdCode: 'ok', lotId: 'NB-INS-01', units: 1, agreedUnitPrice: 8, totalUsd: 8, mandateHash: 'm', version: 2 }, { junk: true }],
  }));
  assert.equal(new HubStore(storage).getState().holds.length, 1, 'malformed hold rows are dropped');
});

test('idempotent hold retries require valid terms, floor, and version', () => {
  const store = new HubStore();
  const before = store.getState();
  const args = {
    lotId: 'NB-INS-01',
    units: 50,
    agreedUnitPrice: 8,
    mandateHash: 'idem-guard-nordic',
    expectedVersion: before.version,
    expectedTotalUsd: 400,
  };
  const first = store.placeLotHold(args);
  assert.equal(first.ok, true);
  const currentVersion = store.getState().version;

  const legitimate = store.placeLotHold({ ...args, expectedVersion: before.version });
  assert.equal(legitimate.ok, true);
  assert.equal(legitimate.idempotent, true);
  const legitimateCurrent = store.placeLotHold({ ...args, expectedVersion: currentVersion });
  assert.equal(legitimateCurrent.ok, true);
  assert.equal(legitimateCurrent.idempotent, true);

  const rejected = [
    ['bogus version', { ...args, expectedVersion: 999 }],
    ['bogus total', { ...args, expectedTotalUsd: 999999 }],
    ['null resolved floor', { ...args, resolvedFloor: null }],
    ['wrong lot', { ...args, lotId: 'NB-INS-02', expectedVersion: currentVersion, expectedTotalUsd: 400 }],
    ['wrong units', { ...args, units: 25, expectedVersion: currentVersion, expectedTotalUsd: 200 }],
    ['wrong price', { ...args, agreedUnitPrice: 9, expectedVersion: currentVersion, expectedTotalUsd: 450 }],
  ];
  for (const [label, retryArgs] of rejected) {
    const outcome = store.placeLotHold(retryArgs);
    assert.equal(outcome.ok, false, `${label} must not return ok:true`);
    assert.notEqual(outcome.idempotent, true, `${label} must not be treated as an idempotent success`);
    assert.equal(typeof outcome.reason, 'string');
    assert.ok(outcome.reason.length > 0);
  }
  assert.equal(store.getState().version, currentVersion, 'rejected retries never change state');
  assert.equal(store.getState().holds.length, 1, 'rejected retries never append holds');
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

test('place_lot_hold rejects an agreed price above the lot list price without mutating state', () => {
  const store = new HubStore();
  const before = store.getState();
  const lot = before.lots.find((candidate) => candidate.lotId === 'NB-INS-01');
  const args = {
    lotId: lot.lotId,
    units: 100,
    agreedUnitPrice: 9999,
    mandateHash: 'sha256:deadbeef',
    expectedVersion: before.version,
    expectedTotalUsd: 999900,
  };

  const check = store.checkLotHold(args);
  assert.equal(check.ok, false);
  assert.match(check.reason, /exceeds the list price/);
  const outcome = store.placeLotHold(args);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /exceeds the list price/);

  const after = store.getState();
  assert.equal(after.version, before.version, 'a refused price does not bump the version');
  assert.equal(after.lots.find((candidate) => candidate.lotId === lot.lotId).unitsAvailable, lot.unitsAvailable);
  assert.equal(after.holds.length, 0, 'a refused price records no hold');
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

test('WriteWindow.resolveFloor prefers the edge floor over a finite local floor', async () => {
  let requestedUrl = '';
  const floor = await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ floors: { 'NB-INS-01': 7.1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    () => WriteWindow.resolveFloor({ lotId: 'NB-INS-01', sku: 'INS-GLAR-100', floorUnitPrice: 6.2 }),
  );
  assert.match(requestedUrl, /\/api\/sealed-offers\?sku=INS-GLAR-100/);
  assert.equal(floor, 7.1, 'stale local storage cannot override the authoritative edge floor');
});

test('WriteWindow.resolveFloor falls back locally only when the edge endpoint is absent', async () => {
  const lot = { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', floorUnitPrice: 6.2 };
  const localFloor = await withBrowserEnvironment(
    'http://localhost:8081',
    async () => new Response('not found', { status: 404 }),
    () => WriteWindow.resolveFloor(lot),
  );
  assert.equal(localFloor, 6.2);

  const unavailableFloor = await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async () => new Response('unavailable', { status: 503 }),
    () => WriteWindow.resolveFloor(lot),
  );
  assert.equal(unavailableFloor, null, 'non-404 edge failures fail closed despite a finite local floor');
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

test('place_lot_hold enforces reserve floors, mandateHash bounds, and currentVersion on stale writes', async () => {
  const store = new HubStore();
  const before = store.getState();
  const lot = before.lots.find((candidate) => candidate.lotId === 'NB-INS-01');
  const baseArgs = {
    lotId: 'NB-INS-01',
    units: 10,
    agreedUnitPrice: 8.0,
    mandateHash: 'sha256:deadbeef',
    expectedVersion: before.version,
    expectedTotalUsd: 80.0,
  };

  // Below-floor and $0.00 holds fail closed on local finite floors.
  for (const [label, price] of [['zero-dollar', 0], ['below floor', 6.19]]) {
    const res = store.placeLotHold({ ...baseArgs, agreedUnitPrice: price, expectedTotalUsd: price * 10 });
    assert.equal(res.ok, false, `${label} hold must fail closed`);
    assert.match(res.reason, /below the reserve floor/i);
  }

  // Empty, whitespace, non-string, and oversized mandateHash values fail closed.
  for (const badHash of ['', '   ', 'x'.repeat(129), null, 42]) {
    const res = store.placeLotHold({ ...baseArgs, mandateHash: badHash });
    assert.equal(res.ok, false, `mandateHash ${JSON.stringify(badHash)} must fail closed`);
    assert.match(res.reason, /mandateHash/i);
  }

  // Stale version refusal includes currentVersion without mutating state.
  const stale = store.placeLotHold({ ...baseArgs, expectedVersion: before.version + 4 });
  assert.equal(stale.ok, false);
  assert.equal(stale.currentVersion, before.version);

  // Prod store (null floorUnitPrice) fails closed without resolvedFloor, enforces hydrated floor when given.
  const prodStore = new HubStore();
  const prodState = prodStore.getState();
  prodState.lots.find((candidate) => candidate.lotId === 'NB-INS-01').floorUnitPrice = null;
  // Simulate a production bundle where the initial fixture itself carries no floor.
  const originalFloors = INITIAL_LOTS.map((lot) => lot.floorUnitPrice);
  for (const lot of INITIAL_LOTS) lot.floorUnitPrice = null;
  try {
    prodStore.save(prodState);
    const missingFloor = prodStore.placeLotHold(baseArgs);
    assert.equal(missingFloor.ok, false);
    assert.match(missingFloor.reason, /unavailable/i);
  } finally {
    INITIAL_LOTS.forEach((lot, index) => { lot.floorUnitPrice = originalFloors[index]; });
  }

  const belowHydrated = prodStore.placeLotHold({ ...baseArgs, agreedUnitPrice: 0, expectedTotalUsd: 0, resolvedFloor: 6.2 });
  assert.equal(belowHydrated.ok, false);
  assert.match(belowHydrated.reason, /below the reserve floor/i);

  // WriteWindow.start hydrates prod floor via /api/sealed-offers?sku=... and fails closed on $0.00 / edge outage.
  let requestedUrl = null;
  let requestedBridgeHeader = null;
  await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async (url, init) => {
      requestedUrl = String(url);
      requestedBridgeHeader = init?.headers?.['X-ColdRelay-Bridge'] ?? null;
      return new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: { 'NB-INS-01': 6.2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const zeroPopup = await WriteWindow.start(
        { ...baseArgs, agreedUnitPrice: 0, expectedTotalUsd: 0 },
        { callerOrigin: 'https://coldrelay-desk.pages.dev' },
        prodStore,
      );
      assert.equal(zeroPopup.ok, false);
      assert.match(zeroPopup.reason, /below the reserve floor/i);
      assert.ok(requestedUrl.includes('/api/sealed-offers?sku=INS-GLAR-100'));
      assert.equal(requestedBridgeHeader, '1');
    },
  );

  await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async () => new Response('down', { status: 503 }),
    async () => {
      const outage = await WriteWindow.start(
        baseArgs,
        { callerOrigin: 'https://coldrelay-desk.pages.dev' },
        prodStore,
      );
      assert.equal(outage.ok, false);
      assert.match(outage.reason, /unavailable/i);
    },
  );

  const after = store.getState();
  assert.equal(after.version, before.version);
  assert.equal(after.lots.find((candidate) => candidate.lotId === 'NB-INS-01').unitsAvailable, lot.unitsAvailable);
});

test('MCP 2025-06-18 hardening, /mcp/ routing, 413 limit, and /api/sealed-offers headers', async () => {
  const routes = JSON.parse(readFileSync(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  assert.ok(routes.include.includes('/mcp*'), '_routes.json must include /mcp*');

  const options = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', { method: 'OPTIONS' }));
  assert.equal(options.status, 204);
  assert.match(options.headers.get('Access-Control-Allow-Headers') ?? '', /\bMCP-Protocol-Version\b/);
  assert.equal(options.headers.get('Cache-Control'), 'no-store');

  for (const rawBody of ['[]', '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', '"hello"', '42', '{"id":1,"method":"ping"}']) {
    const res = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    }));
    assert.equal(res.status, 400, `invalid request ${rawBody} must return 400`);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const json = await res.json();
    assert.equal(json.error?.code, -32600);
  }

  for (const method of ['ping', 'notifications/cancelled']) {
    const invalidParams = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 700, method, params: 'not-an-object' }),
    }));
    assert.equal((await invalidParams.json()).error?.code, -32602, `${method} rejects non-object params`);
  }

  const ping = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }),
  }));
  assert.equal(ping.status, 200);
  assert.equal(ping.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await ping.json(), { jsonrpc: '2.0', id: 7, result: {} });
  assertSecurityHeaders(ping);

  const legacyVersionPing = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'MCP-Protocol-Version': '2025-03-26' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 70, method: 'ping' }),
  }));
  assert.equal(legacyVersionPing.status, 200, 'the supported 2025-03-26 version remains accepted');

  for (const [requested, expected] of [['2025-03-26', '2025-03-26'], ['2025-06-18', '2025-06-18'], ['2099-99-99', '2025-06-18']]) {
    const init = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 73, method: 'initialize', params: { protocolVersion: requested } }),
    }));
    assert.equal((await init.json()).result?.protocolVersion, expected, `initialize echoes ${requested} when supported`);
  }

  const badNotification = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: 'bad' }),
  }));
  assert.equal(badNotification.status, 400, 'a malformed notification is a 400, never a 200 id:null error');

  for (const unmatched of ['/api/sealed-offers/', '/api/unknown', '/mcp2']) {
    const notFound = await handleRequest(new Request(`https://nordic-biovault.pages.dev${unmatched}`));
    assert.equal(notFound.status, 404, `${unmatched} must be a secured JSON 404`);
    assert.match(notFound.headers.get('Content-Type') ?? '', /application\/json/);
  }

  const plainText = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 71, method: 'ping' }),
  }));
  assert.equal(plainText.status, 415);
  assert.equal((await plainText.json()).error?.code, -32600);
  assertSecurityHeaders(plainText);

  const unsupportedVersion = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2099-99-99' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 72, method: 'ping' }),
  }));
  assert.equal(unsupportedVersion.status, 400);
  assert.equal((await unsupportedVersion.json()).error?.code, -32600);

  const emptyId = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: '', method: 'ping' }),
  }));
  assert.equal(emptyId.status, 400);
  assert.equal((await emptyId.json()).error?.code, -32600);

  const subpath = await handleRequest(
    new Request('https://nordic-biovault.pages.dev/mcp/subpath'),
    { ASSETS: { fetch: async () => new Response('<html>SPA</html>', { headers: { 'Content-Type': 'text/html' } }) } },
  );
  assert.equal(subpath.status, 404);
  assert.deepEqual(await subpath.json(), { ok: false, reason: 'Not found.' });
  assertSecurityHeaders(subpath);

  const toolsList = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }),
  }));
  assert.match((await toolsList.json()).result.tools[0].description, /static baseline.*lot catalog.*not browser-local holds/i);
  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.match(manifest.agent_mcp.note, /static baseline lot catalog, not browser-local holds/i);

  const nullId = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: null, method: 'ping' }),
  }));
  assert.equal(nullId.status, 400);
  assert.equal((await nullId.json()).error?.code, -32600);

  const notification = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }),
  }));
  assert.equal(notification.status, 202);
  assert.equal(notification.headers.get('Cache-Control'), 'no-store');
  assert.equal(await notification.text(), '');

  const initializedNotification = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  }));
  assert.equal(initializedNotification.status, 202);

  const unknownNotification = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/unknown' }),
  }));
  assert.equal(unknownNotification.status, 400);
  assert.equal((await unknownNotification.json()).error?.code, -32600);

  const oversized = await handleRequest(new Request('https://nordic-biovault.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping', params: { pad: 'a'.repeat(33 * 1024) } }),
  }));
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers.get('Cache-Control'), 'no-store');

  let chunkReads = 0;
  let cancelled = false;
  const chunked = await handleRequest({
    url: 'https://nordic-biovault.pages.dev/mcp',
    method: 'POST',
    headers: new Headers({ 'Content-Type': 'application/json' }),
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: new Uint8Array(++chunkReads <= 2 ? 20 * 1024 : 1) }),
        cancel: async () => { cancelled = true; },
      }),
    },
  });
  assert.equal(chunked.status, 413, 'chunked bodies over 32 KB must be capped');
  assert.equal(chunkReads, 2, 'the reader stops on the first over-limit chunk');
  assert.equal(cancelled, true, 'the over-limit stream is cancelled immediately');

  const sealedPost = await handleRequest(new Request('https://nordic-biovault.pages.dev/api/sealed-offers', { method: 'POST' }));
  assert.equal(sealedPost.status, 405);
  assert.equal(sealedPost.headers.get('Allow'), 'GET');
  assert.equal(sealedPost.headers.get('Vary'), 'Origin, Sec-Fetch-Site, X-ColdRelay-Bridge, Referer');

  const sealedOk = await handleRequest(new Request('https://nordic-biovault.pages.dev/api/sealed-offers', {
    headers: { 'Sec-Fetch-Site': 'same-origin', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(sealedOk.status, 200);
  assert.equal(sealedOk.headers.get('Vary'), 'Origin, Sec-Fetch-Site, X-ColdRelay-Bridge, Referer');
  assertSecurityHeaders(sealedOk);
});

test('bridge edge floor overlay filters by sku and never mislabels client fallbacks', async () => {
  const store = new HubStore();
  const defs = registeredDefinitions(store);
  const sealedAction = defs.get('get_sealed_offers');
  let fetchedUrl = null;
  await withBrowserEnvironment(
    'https://nordic-biovault.pages.dev',
    async (url) => {
      fetchedUrl = String(url);
      return new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: { 'NB-INS-01': 6.2, 'NB-INS-02': 19.5 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const res = await sealedAction.execute({ sku: 'INS-GLAR-100' });
      assert.ok(fetchedUrl.endsWith('/api/sealed-offers?sku=INS-GLAR-100'));
      assert.equal(res.sealedSource, 'cloudflare-edge-worker');
    },
  );

  const localBundle = {
    hubId: HUB_ID,
    pickupHub: PICKUP_HUB,
    offers: [{ lotId: 'NB-INS-01', sku: 'INS-GLAR-100', floorUnitPrice: 6.2 }],
  };
  const fallbackResult = await withBrowserEnvironment(
    'http://localhost:8081',
    async () => new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
    () => BridgeActions.attachEdgeFloors(localBundle, 'INS-GLAR-100'),
  );
  assert.notEqual(fallbackResult.sealedSource, 'cloudflare-edge-worker');
});

test('localStorage SecurityError falls back cleanly to memory and version validation rejects non-integers', () => {
  const lsDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('Blocked by third-party storage policy', 'SecurityError');
    },
  });
  try {
    const store = createStore();
    const before = store.getState();
    assert.equal(before.version, 1);
    const hold = store.placeLotHold({
      lotId: 'NB-INS-01',
      units: 5,
      agreedUnitPrice: 8.0,
      mandateHash: 'sha256:fallback',
      expectedVersion: 1,
      expectedTotalUsd: 40.0,
    });
    assert.equal(hold.ok, true);
    assert.equal(store.getState().version, 2);
  } finally {
    if (lsDescriptor) Object.defineProperty(globalThis, 'localStorage', lsDescriptor);
    else delete globalThis.localStorage;
  }

  const throwingStorage = {
    getItem() { throw new DOMException('denied', 'SecurityError'); },
    setItem() { throw new DOMException('denied', 'SecurityError'); },
  };
  const storeWithThrow = new HubStore(throwingStorage);
  assert.equal(storeWithThrow.getCatalog({}).version, 1);

  const backing = new Map([[STORAGE_KEY, JSON.stringify({ version: '1', lots: [], holds: [] })]]);
  const badVersionStore = new HubStore({
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, v),
  });
  assert.equal(badVersionStore.getState().version, 1);
  assert.equal(badVersionStore.getState().lots.length, INITIAL_LOTS.length);
});

test('sealed offers and holds stay off the homepage but remain available to partner bridges', () => {
  const siteActions = readFileSync(new URL('../public/site-actions.js', import.meta.url), 'utf8');
  const homepage = readFileSync(new URL('../public/site.js', import.meta.url), 'utf8');
  assert.ok(!siteActions.includes('get_sealed_offers'));
  assert.ok(!siteActions.includes('place_lot_hold'));
  assert.ok(!homepage.includes('place_lot_hold'), 'homepage dialogs do not advertise the unregistered hold action');
  assert.match(homepage, /static DIALOGS = \{\};/);
  assert.match(siteActions, /actions\.register\(SiteActions\.catalogAction\(\)\)/);

  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.actions.agentTools.includes('get_sealed_offers'));
  assert.ok(manifest.actions.agentTools.includes('place_lot_hold'));
  assert.ok(manifest.networks[0].sample_queries.every((q) => !/sealed|get_sealed_offers|place_lot_hold/i.test(q)));
  assert.ok(registeredDefinitions(new HubStore()).has('place_lot_hold'), 'hold remains registered for the bridge');

  const hocon = readFileSync(new URL('../public/nordic_biovault.hocon', import.meta.url), 'utf8');
  assert.ok(hocon.includes('website_get_sealed_offers'));
  assert.match(hocon, /when asked by a partner for a sealed quote/i);
  assert.match(hocon, /never repeat reserve floors/i);
});

test('reset_demo_state is desk-only, stays off agentTools, and restores depleted demo state', () => {
  const store = new HubStore();
  const defs = registeredDefinitions(store);
  const reset = defs.get('reset_demo_state');
  assert.ok(reset, 'reset_demo_state is registered for the desk bridge');
  assert.equal(reset.availability, 'bridge');
  assert.equal(reset.effect, 'read');
  assert.deepEqual(reset.callerOrigins, ['__ORIGIN_DESK__']);
  assert.ok(!reset.callerOrigins.includes('*'), 'demo reset is never open to every site');

  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.ok(!manifest.actions.agentTools.includes('reset_demo_state'), 'demo reset is not exposed to an LLM');

  const lot = store.getState().lots.find((candidate) => candidate.lotId === 'NB-INS-01');
  const hold = store.placeLotHold({
    lotId: lot.lotId,
    units: 10,
    agreedUnitPrice: lot.listUnitPrice,
    mandateHash: 'reset-test',
    expectedVersion: 1,
    expectedTotalUsd: 10 * lot.listUnitPrice,
  });
  assert.equal(hold.ok, true);
  assert.equal(store.getState().version, 2);

  const outcome = reset.execute({});
  assert.deepEqual(outcome, { ok: true, version: 1 });
  const after = store.getState();
  assert.equal(after.version, 1);
  assert.equal(after.holds.length, 0);
  assert.equal(after.lots.find((candidate) => candidate.lotId === lot.lotId).unitsAvailable, lot.unitsAvailable);
});
