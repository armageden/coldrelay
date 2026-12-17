import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { CARRIER_ID, INITIAL_LEGS, STORAGE_KEY, CarrierStore, createStore } from '../public/js/carrier-store.js';
import { BridgeActions } from '../public/bridge/bridge-actions.js';
import { WriteWindow } from '../public/bridge/write-window.js';
import { handleRequest } from '../public/_worker.js';
import { SiteActions } from '../public/site-actions.js';

// The exact tuned route legs. Change a number here only with the arbiter fixtures: the
// split-lot milk-run proof and the fail-closed excursion gate depend on them.
const EXPECTED_LEGS = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5 },
  { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8 },
  { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, freightFloorUsd: 980, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0 },
  { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, freightFloorUsd: 880, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2 },
  { legId: 'CR-EXPRESS-UNSAFE', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 550, freightFloorUsd: 460, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0 },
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

test('all seven tuned route legs exist with the exact fields', () => {
  assert.equal(INITIAL_LEGS.length, EXPECTED_LEGS.length);
  const byId = new Map(INITIAL_LEGS.map((leg) => [leg.legId, leg]));
  for (const expected of EXPECTED_LEGS) {
    const leg = byId.get(expected.legId);
    assert.ok(leg, `missing leg ${expected.legId}`);
    assert.deepEqual(
      {
        legId: leg.legId,
        hubsCovered: leg.hubsCovered,
        kind: leg.kind,
        freightListUsd: leg.freightListUsd,
        freightFloorUsd: leg.freightFloorUsd,
        transitHours: leg.transitHours,
        tempBandSupported: leg.tempBandSupported,
        predictedExcursionHours: leg.predictedExcursionHours,
      },
      expected,
    );
  }
});

test('get_carrier_lanes never exposes freightFloorUsd', () => {
  const store = new CarrierStore();
  const lanes = store.getCarrierLanes({});
  assert.ok(!JSON.stringify(lanes).includes('freightFloorUsd'));

  const read = registeredDefinitions(new CarrierStore()).get('get_carrier_lanes');
  assert.ok(read, 'get_carrier_lanes is registered');
  assert.equal(read.effect, 'read');
  assert.ok(!JSON.stringify(read.execute({})).includes('freightFloorUsd'));

  const filtered = store.getCarrierLanes({ tempBand: '2-8C' });
  assert.ok(!JSON.stringify(filtered).includes('freightFloorUsd'));
  assert.ok(filtered.lanes.every((lane) => lane.tempBandSupported.includes('2-8C')));
});

test('quote_cold_route returns arbiter-compatible CarrierQuotes', () => {
  const store = new CarrierStore();
  const cold = store.quoteColdRoute({ tempBand: '2-8C', maxTransitHours: 30 });
  const ids = cold.map((quote) => quote.legId);
  assert.ok(ids.includes('CR-MILKRUN-28'), 'consolidated 2-8C milk-run is quoted');
  assert.ok(ids.includes('CR-MILKRUN-ECON28'), 'the cheaper economy milk-run is quoted for the Pareto trade-off');
  assert.ok(ids.includes('CR-EXPRESS-UNSAFE'), 'the unsafe express leg is quoted so the arbiter gates it');

  const keys = ['legId', 'hubsCovered', 'kind', 'freightListUsd', 'freightFloorUsd', 'transitHours', 'tempBandSupported', 'predictedExcursionHours'];
  for (const quote of cold) {
    assert.deepEqual(Object.keys(quote).filter((key) => keys.includes(key)).sort(), [...keys].sort());
    assert.ok(quote.transitHours <= 30);
    assert.equal(typeof quote.freightFloorUsd, 'number');
    assert.equal(typeof quote.predictedExcursionHours, 'number');
  }

  const frozen = store.quoteColdRoute({ tempBand: '-20C', maxTransitHours: 30 });
  assert.ok(frozen.map((quote) => quote.legId).includes('CR-MILKRUN-M20'), 'consolidated -20C milk-run is quoted');
  assert.ok(store.getState().legs.find((leg) => leg.legId === 'CR-EXPRESS-UNSAFE').predictedExcursionHours === 5.0);
});

test('quote_cold_route excludes lanes with no available slots', () => {
  const store = new CarrierStore();
  const state = store.getState();
  state.legs.find((leg) => leg.legId === 'CR-MILKRUN-28').slotsAvailable = 0;
  store.save(state);

  const quotes = store.quoteColdRoute({ tempBand: '2-8C', maxTransitHours: 30 });
  assert.ok(!quotes.some((quote) => quote.legId === 'CR-MILKRUN-28'));
});

test('getState validates leg shape and app/actions share one store', async () => {
  const storage = {
    value: null,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; },
  };
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, legs: [{ legId: 'malformed' }], dispatches: [] }));
  assert.deepEqual(new CarrierStore(storage).getState().legs, INITIAL_LEGS);

  const sharedStore = (await import('../public/js/carrier-store.js')).store;
  assert.ok(sharedStore);
  const updatedState = sharedStore.getState();
  updatedState.version += 1;
  sharedStore.save(updatedState);
  let lanes;
  SiteActions.registerActions({ register: (definition) => { lanes = definition; } });
  assert.equal(lanes.execute({}).version, updatedState.version);
  const appSource = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(appSource, /import\s+\{[^}]*\bstore\b[^}]*\}\s+from '\.\/js\/carrier-store\.js'/);
  assert.match(appSource, /static store = store;/);
  sharedStore.resetDemoState();
});

test('book_cold_dispatch fails closed and never mutates on any refusal', () => {
  const store = new CarrierStore();
  const before = store.getState();
  const args = {
    legId: 'CR-MILKRUN-28',
    agreedFreightUsd: 700,
    mandateHash: 'sha256:feedface',
    expectedVersion: before.version,
    expectedTotalUsd: 700,
  };

  const stale = store.bookColdDispatch({ ...args, expectedVersion: before.version + 3 });
  assert.equal(stale.ok, false);
  assert.ok(stale.reason);

  const wrongTotal = store.bookColdDispatch({ ...args, expectedTotalUsd: 1234.56 });
  assert.equal(wrongTotal.ok, false);
  assert.ok(wrongTotal.reason);

  const unknown = store.bookColdDispatch({ ...args, legId: 'CR-NOPE' });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.reason);

  // Force the chosen leg to have no free slot, then confirm it is refused.
  const drained = store.getState();
  drained.legs.find((leg) => leg.legId === 'CR-MILKRUN-28').slotsAvailable = 0;
  store.save(drained);
  const noSlots = store.bookColdDispatch(args);
  assert.equal(noSlots.ok, false);
  assert.ok(noSlots.reason);

  const afterRejections = store.getState();
  assert.equal(afterRejections.version, before.version, 'refusals must not bump the version');
  assert.equal(afterRejections.legs.find((leg) => leg.legId === 'CR-MILKRUN-28').slotsAvailable, 0, 'refusals must not change slots');
  assert.equal(afterRejections.dispatches.length, 0, 'refusals must not record a dispatch');
});

test('book_cold_dispatch fails closed on a non-finite or negative price and total', () => {
  const store = new CarrierStore();
  const before = store.getState();
  const leg = before.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28');
  const args = {
    legId: 'CR-MILKRUN-28',
    agreedFreightUsd: 700,
    mandateHash: 'sha256:feedface',
    expectedVersion: before.version,
    expectedTotalUsd: 700,
  };

  const cases = [
    ['NaN freight', { agreedFreightUsd: NaN }],
    ['negative freight', { agreedFreightUsd: -5 }],
    ['NaN total', { expectedTotalUsd: NaN }],
    ['infinite total', { expectedTotalUsd: Infinity }],
  ];

  for (const [label, override] of cases) {
    const check = store.checkDispatch({ ...args, ...override });
    assert.equal(check.ok, false, `${label} must fail checkDispatch`);
    assert.ok(check.reason, `${label} must carry a reason`);

    const outcome = store.bookColdDispatch({ ...args, ...override });
    assert.equal(outcome.ok, false, `${label} must be refused`);
    assert.ok(outcome.reason, `${label} must carry a reason`);

    const state = store.getState();
    assert.equal(state.version, before.version, `${label} must not bump the version`);
    assert.equal(
      state.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28').slotsAvailable,
      leg.slotsAvailable,
      `${label} must not change slots`,
    );
    assert.equal(state.dispatches.length, 0, `${label} must not record a dispatch`);
  }
});

test('book_cold_dispatch rejects agreed freight above the list freight without mutating state', () => {
  const store = new CarrierStore();
  const before = store.getState();
  const leg = before.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28');
  const args = {
    legId: leg.legId,
    agreedFreightUsd: 9999,
    mandateHash: 'sha256:feedface',
    expectedVersion: before.version,
    expectedTotalUsd: 9999,
  };

  const check = store.checkDispatch(args);
  assert.equal(check.ok, false);
  assert.match(check.reason, /exceeds the list freight/);
  const outcome = store.bookColdDispatch(args);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /exceeds the list freight/);

  const after = store.getState();
  assert.equal(after.version, before.version, 'a refused freight amount does not bump the version');
  assert.equal(after.legs.find((candidate) => candidate.legId === leg.legId).slotsAvailable, leg.slotsAvailable);
  assert.equal(after.dispatches.length, 0, 'a refused price records no dispatch');
});

test('a valid dispatch decrements slots, bumps the version, and records a dispatch code', () => {
  const store = new CarrierStore();
  const before = store.getState();
  const leg = before.legs.find((candidate) => candidate.legId === 'CR-NORDIC-28');
  const ok = store.bookColdDispatch({
    legId: 'CR-NORDIC-28',
    agreedFreightUsd: 675,
    mandateHash: 'sha256:abcd1234',
    expectedVersion: before.version,
    expectedTotalUsd: 675,
  });
  assert.equal(ok.ok, true);
  assert.equal(typeof ok.dispatchCode, 'string');
  assert.ok(ok.dispatchCode.length > 0);
  assert.equal(ok.mandateHash, 'sha256:abcd1234');
  assert.equal(ok.newVersion, before.version + 1);

  const committed = store.getState();
  assert.equal(committed.legs.find((candidate) => candidate.legId === 'CR-NORDIC-28').slotsAvailable, leg.slotsAvailable - 1);
  assert.equal(committed.version, before.version + 1);
  assert.equal(committed.dispatches.length, 1);

  store.resetDemoState();
  const reset = store.getState();
  assert.equal(reset.version, before.version);
  assert.equal(reset.legs.find((candidate) => candidate.legId === 'CR-NORDIC-28').slotsAvailable, leg.slotsAvailable);
  assert.equal(reset.dispatches.length, 0);
});

test('identical dispatches are idempotent, floors are never persisted, and malformed dispatches are dropped', () => {
  const storage = {
    value: null,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; },
  };
  const store = new CarrierStore(storage);
  const before = store.getState();
  const args = {
    legId: 'CR-NORDIC-28',
    agreedFreightUsd: 620,
    mandateHash: 'salt-carrier',
    expectedVersion: before.version,
    expectedTotalUsd: 620,
  };
  const first = store.bookColdDispatch(args);
  assert.equal(first.ok, true);
  const afterFirst = store.getState();
  const slots = afterFirst.legs.find((leg) => leg.legId === 'CR-NORDIC-28').slotsAvailable;

  const retry = store.bookColdDispatch({ ...args, expectedVersion: before.version });
  assert.equal(retry.ok, true);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.dispatchCode, first.dispatchCode);
  assert.equal(store.getState().version, afterFirst.version);
  assert.equal(store.getState().legs.find((leg) => leg.legId === 'CR-NORDIC-28').slotsAvailable, slots,
    'a retry never consumes a second slot');

  const persisted = JSON.parse(storage.value);
  assert.ok(persisted.legs.every((leg) => leg.freightFloorUsd === null), 'reserve floors are never persisted');
  assert.deepEqual(
    new CarrierStore(storage).getState().legs.map((leg) => leg.freightFloorUsd),
    INITIAL_LEGS.map((leg) => leg.freightFloorUsd),
  );

  storage.setItem(STORAGE_KEY, JSON.stringify({
    version: afterFirst.version,
    legs: persisted.legs,
    dispatches: [{ dispatchCode: 'DISPATCH-CR-OK', legId: 'CR-NORDIC-28', agreedFreightUsd: 620, mandateHash: 'm', version: 2 }, { junk: true }],
  }));
  assert.equal(new CarrierStore(storage).getState().dispatches.length, 1, 'malformed dispatch rows are dropped');
});

test('bridge lane read is public but sealed reserves and the dispatch write are desk-only', () => {
  const defs = registeredDefinitions(new CarrierStore());
  const lanes = defs.get('get_carrier_lanes');
  assert.ok(lanes, 'get_carrier_lanes is registered');
  assert.equal(lanes.availability, 'bridge');
  assert.equal(lanes.effect, 'read');
  assert.deepEqual(lanes.callerOrigins, ['*']);

  const quotes = defs.get('quote_cold_route');
  assert.ok(quotes, 'quote_cold_route is registered');
  assert.equal(quotes.effect, 'read');
  assert.deepEqual(quotes.callerOrigins, ['__ORIGIN_DESK__'], 'hidden freight reserves must reach only the desk');
  assert.ok(!quotes.callerOrigins.includes('*'), 'sealed freight reserves must never be open to every site');

  const dispatch = defs.get('book_cold_dispatch');
  assert.ok(dispatch, 'book_cold_dispatch is registered');
  assert.equal(dispatch.effect, 'irreversible');
  assert.equal(dispatch.availability, 'bridge');
  assert.equal(dispatch.confirmsInWindow, true);
  assert.deepEqual(dispatch.callerOrigins, ['__ORIGIN_DESK__']);
  assert.ok(!dispatch.callerOrigins.includes('*'), 'the dispatch write must never be open to every site');
});

test('bridge edge floor overlay keeps finite local dev floors when the edge API is absent', async () => {
  const quotes = [{ legId: 'CR-MILKRUN-28', freightFloorUsd: 640 }];
  const result = await withBrowserEnvironment(
    'http://127.0.0.1:8083',
    async () => new Response('not found', { status: 404 }),
    () => BridgeActions.attachEdgeFloors(quotes),
  );
  assert.equal(result, quotes, 'local dev quotes with finite floors pass through unchanged');
});

test('bridge edge floor overlay uses production edge floors', async () => {
  const quotes = [{ legId: 'CR-MILKRUN-28', freightFloorUsd: null }];
  const result = await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
    async () => new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: { 'CR-MILKRUN-28': 640 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
    () => BridgeActions.attachEdgeFloors(quotes),
  );
  assert.equal(result[0].freightFloorUsd, 640);
});

test('WriteWindow.resolveFloor prefers the edge floor over a finite local floor', async () => {
  let requestedUrl = '';
  const floor = await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
    async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ floors: { 'CR-MILKRUN-28': 700 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    () => WriteWindow.resolveFloor({ legId: 'CR-MILKRUN-28', tempBandSupported: ['2-8C'], freightFloorUsd: 640 }),
  );
  assert.match(requestedUrl, /\/api\/sealed-routes\?tempBand=2-8C/);
  assert.equal(floor, 700, 'stale local storage cannot override the authoritative edge floor');
});

test('WriteWindow.resolveFloor falls back locally only when the edge endpoint is absent', async () => {
  const leg = { legId: 'CR-MILKRUN-28', tempBandSupported: ['2-8C'], freightFloorUsd: 640 };
  const localFloor = await withBrowserEnvironment(
    'http://127.0.0.1:8083',
    async () => new Response('not found', { status: 404 }),
    () => WriteWindow.resolveFloor(leg),
  );
  assert.equal(localFloor, 640);

  const unavailableFloor = await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
    async () => new Response('unavailable', { status: 503 }),
    () => WriteWindow.resolveFloor(leg),
  );
  assert.equal(unavailableFloor, null, 'non-404 edge failures fail closed despite a finite local floor');
});

test('bridge edge floor overlay fails closed when edge floors cannot be hydrated', async () => {
  const nullFloorQuotes = [{ legId: 'CR-MILKRUN-28', freightFloorUsd: null }];
  const failures = [
    ['a non-200 edge response', async () => new Response('edge unavailable', { status: 503 })],
    ['a thrown edge fetch', async () => { throw new TypeError('network unavailable'); }],
    ['an edge response without floors', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })],
  ];
  for (const [label, fetchImplementation] of failures) {
    await withBrowserEnvironment('https://cryoroute-carrier.pages.dev', fetchImplementation, async () => {
      await assert.rejects(
        BridgeActions.attachEdgeFloors(nullFloorQuotes),
        /refusing to quote without finite floors/,
        `${label} must not turn null production floors into zero-dollar freight quotes`,
      );
    });
  }
});

test('edge _worker rejects bridge-only requests and mismatched origin hints', async () => {
  const target = 'https://cryoroute-carrier.pages.dev/api/sealed-routes';
  const bridgeOnly = await handleRequest(new Request(target, {
    headers: { 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(bridgeOnly.status, 403, 'the bridge header without Sec-Fetch-Site must be rejected');

  const missingFetchSite = await handleRequest(new Request(target, {
    headers: {
      'X-ColdRelay-Bridge': '1',
      Origin: 'https://cryoroute-carrier.pages.dev',
      Referer: 'https://cryoroute-carrier.pages.dev/bridge/action-bridge',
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
      Origin: 'https://cryoroute-carrier.pages.dev',
      Referer: 'https://cryoroute-carrier.pages.dev/bridge/action-bridge',
    },
  }));
  assert.equal(sameOriginHints.status, 200, 'matching optional Origin and Referer hints are accepted');
});

test('GET /mcp is method-not-allowed and tools/call validates arguments', async () => {
  const get = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp'));
  assert.equal(get.status, 405, 'GET must fail because this facade does not support SSE');
  assert.equal(get.headers.get('Allow'), 'POST, OPTIONS');

  const invalidArguments = [
    null,
    '2-8C',
    [],
    1,
    { tempBand: 1 },
    { tempBand: '2-8C', extra: true },
  ];
  for (const argumentsValue of invalidArguments) {
    const response = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'invalid', method: 'tools/call', params: { name: 'get_carrier_lanes', arguments: argumentsValue } }),
    }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.error?.code, -32602, `invalid arguments ${JSON.stringify(argumentsValue)} must return -32602`);
  }

  const omitted = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'valid', method: 'tools/call', params: { name: 'get_carrier_lanes' } }),
  }));
  assert.equal(omitted.status, 200);
  const omittedBody = await omitted.json();
  assert.ok(omittedBody.result, 'omitted arguments remain valid');
});

test('edge _worker gates /api/sealed-routes to same-origin bridge and serves floor-free /mcp', async () => {
  const crossOrigin = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/api/sealed-routes', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get('Access-Control-Allow-Origin'), null);

  const sameOrigin = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/api/sealed-routes?tempBand=2-8C', {
    headers: { 'Sec-Fetch-Site': 'same-origin', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(sameOrigin.status, 200);
  const sealedBody = await sameOrigin.json();
  assert.equal(sealedBody.floors['CR-MILKRUN-28'], 640);
  assert.equal(sealedBody.floors['CR-MILKRUN-ECON28'], 540);

  const mcpCall = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_carrier_lanes', arguments: { tempBand: '2-8C' } } }),
  }));
  assert.equal(mcpCall.status, 200);
  assert.equal(mcpCall.headers.get('Access-Control-Allow-Origin'), '*');
  const mcpText = await mcpCall.text();
  assert.ok(mcpText.includes('CR-MILKRUN-28'));
  assert.ok(mcpText.includes('CR-MILKRUN-ECON28'), 'the public MCP lane list includes the economy trade-off leg');
  assert.ok(!mcpText.includes('freightFloorUsd'), 'public /mcp must never leak freight reserve floors');
});

test('book_cold_dispatch enforces reserve floors, mandateHash bounds, and currentVersion on stale writes', async () => {
  const store = new CarrierStore();
  const before = store.getState();
  const leg = before.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28');
  const baseArgs = {
    legId: 'CR-MILKRUN-28',
    agreedFreightUsd: 700,
    mandateHash: 'sha256:feedface',
    expectedVersion: before.version,
    expectedTotalUsd: 700,
  };

  for (const [label, freight] of [['zero-dollar', 0], ['below floor', 639.99]]) {
    const res = store.bookColdDispatch({ ...baseArgs, agreedFreightUsd: freight, expectedTotalUsd: freight });
    assert.equal(res.ok, false, `${label} dispatch must fail closed`);
    assert.match(res.reason, /below the reserve floor/i);
  }

  for (const badHash of ['', '   ', 'x'.repeat(129), null, 42]) {
    const res = store.bookColdDispatch({ ...baseArgs, mandateHash: badHash });
    assert.equal(res.ok, false, `mandateHash ${JSON.stringify(badHash)} must fail closed`);
    assert.match(res.reason, /mandateHash/i);
  }

  const stale = store.bookColdDispatch({ ...baseArgs, expectedVersion: before.version + 3 });
  assert.equal(stale.ok, false);
  assert.equal(stale.currentVersion, before.version);

  const prodStore = new CarrierStore();
  const prodState = prodStore.getState();
  prodState.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28').freightFloorUsd = null;
  // Simulate a production bundle where the initial fixture itself carries no floor.
  const originalFloors = INITIAL_LEGS.map((leg) => leg.freightFloorUsd);
  for (const leg of INITIAL_LEGS) leg.freightFloorUsd = null;
  try {
    prodStore.save(prodState);
    const missingFloor = prodStore.bookColdDispatch(baseArgs);
    assert.equal(missingFloor.ok, false);
    assert.match(missingFloor.reason, /unavailable/i);
  } finally {
    INITIAL_LEGS.forEach((leg, index) => { leg.freightFloorUsd = originalFloors[index]; });
  }

  const belowHydrated = prodStore.bookColdDispatch({ ...baseArgs, agreedFreightUsd: 0, expectedTotalUsd: 0, resolvedFloor: 640 });
  assert.equal(belowHydrated.ok, false);
  assert.match(belowHydrated.reason, /below the reserve floor/i);

  let requestedUrl = null;
  let requestedBridgeHeader = null;
  await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
    async (url, init) => {
      requestedUrl = String(url);
      requestedBridgeHeader = init?.headers?.['X-ColdRelay-Bridge'] ?? null;
      return new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: { 'CR-MILKRUN-28': 640 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const zeroPopup = await WriteWindow.start(
        { ...baseArgs, agreedFreightUsd: 0, expectedTotalUsd: 0 },
        { callerOrigin: 'https://coldrelay-desk.pages.dev' },
        prodStore,
      );
      assert.equal(zeroPopup.ok, false);
      assert.match(zeroPopup.reason, /below the reserve floor/i);
      assert.ok(requestedUrl.includes('/api/sealed-routes?tempBand=2-8C'));
      assert.equal(requestedBridgeHeader, '1');
    },
  );

  await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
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
  assert.equal(after.legs.find((candidate) => candidate.legId === 'CR-MILKRUN-28').slotsAvailable, leg.slotsAvailable);
});

test('MCP 2025-06-18 hardening, /mcp/ routing, 413 limit, and /api/sealed-routes headers', async () => {
  const routes = JSON.parse(readFileSync(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  assert.ok(routes.include.includes('/mcp*'), '_routes.json must include /mcp*');

  const options = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', { method: 'OPTIONS' }));
  assert.equal(options.status, 204);
  assert.match(options.headers.get('Access-Control-Allow-Headers') ?? '', /\bMCP-Protocol-Version\b/);
  assert.equal(options.headers.get('Cache-Control'), 'no-store');

  for (const rawBody of ['[]', '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', '"hello"', '42', '{"id":1,"method":"ping"}']) {
    const res = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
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
    const invalidParams = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 700, method, params: 'not-an-object' }),
    }));
    assert.equal((await invalidParams.json()).error?.code, -32602, `${method} rejects non-object params`);
  }

  const ping = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }),
  }));
  assert.equal(ping.status, 200);
  assert.equal(ping.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await ping.json(), { jsonrpc: '2.0', id: 7, result: {} });
  assertSecurityHeaders(ping);

  const legacyVersionPing = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'MCP-Protocol-Version': '2025-03-26' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 70, method: 'ping' }),
  }));
  assert.equal(legacyVersionPing.status, 200, 'the supported 2025-03-26 version remains accepted');

  for (const [requested, expected] of [['2025-03-26', '2025-03-26'], ['2025-06-18', '2025-06-18'], ['2099-99-99', '2025-06-18']]) {
    const init = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 73, method: 'initialize', params: { protocolVersion: requested } }),
    }));
    assert.equal((await init.json()).result?.protocolVersion, expected, `initialize echoes ${requested} when supported`);
  }

  const badNotification = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: 'bad' }),
  }));
  assert.equal(badNotification.status, 400, 'a malformed notification is a 400, never a 200 id:null error');

  for (const unmatched of ['/api/sealed-routes/', '/api/unknown', '/mcp2']) {
    const notFound = await handleRequest(new Request(`https://cryoroute-carrier.pages.dev${unmatched}`));
    assert.equal(notFound.status, 404, `${unmatched} must be a secured JSON 404`);
    assert.match(notFound.headers.get('Content-Type') ?? '', /application\/json/);
  }

  const plainText = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 71, method: 'ping' }),
  }));
  assert.equal(plainText.status, 415);
  assert.equal((await plainText.json()).error?.code, -32600);
  assertSecurityHeaders(plainText);

  const unsupportedVersion = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2099-99-99' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 72, method: 'ping' }),
  }));
  assert.equal(unsupportedVersion.status, 400);
  assert.equal((await unsupportedVersion.json()).error?.code, -32600);

  const emptyId = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: '', method: 'ping' }),
  }));
  assert.equal(emptyId.status, 400);
  assert.equal((await emptyId.json()).error?.code, -32600);

  const subpath = await handleRequest(
    new Request('https://cryoroute-carrier.pages.dev/mcp/subpath'),
    { ASSETS: { fetch: async () => new Response('<html>SPA</html>', { headers: { 'Content-Type': 'text/html' } }) } },
  );
  assert.equal(subpath.status, 404);
  assert.deepEqual(await subpath.json(), { ok: false, reason: 'Not found.' });
  assertSecurityHeaders(subpath);

  const toolsList = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }),
  }));
  const toolDescription = (await toolsList.json()).result.tools[0].description;
  assert.match(toolDescription, /static baseline.*lane data.*not browser-local holds/i);
  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.match(manifest.agent_mcp.note, /static baseline lane data, not browser-local holds/i);

  const nullId = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: null, method: 'ping' }),
  }));
  assert.equal(nullId.status, 400);
  assert.equal((await nullId.json()).error?.code, -32600);

  const notification = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }),
  }));
  assert.equal(notification.status, 202);
  assert.equal(notification.headers.get('Cache-Control'), 'no-store');
  assert.equal(await notification.text(), '');

  const initializedNotification = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  }));
  assert.equal(initializedNotification.status, 202);

  const unknownNotification = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/unknown' }),
  }));
  assert.equal(unknownNotification.status, 400);
  assert.equal((await unknownNotification.json()).error?.code, -32600);

  const oversized = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping', params: { pad: 'a'.repeat(33 * 1024) } }),
  }));
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers.get('Cache-Control'), 'no-store');

  let chunkReads = 0;
  let cancelled = false;
  const chunked = await handleRequest({
    url: 'https://cryoroute-carrier.pages.dev/mcp',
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

  const sealedPost = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/api/sealed-routes', { method: 'POST' }));
  assert.equal(sealedPost.status, 405);
  assert.equal(sealedPost.headers.get('Allow'), 'GET');
  assert.equal(sealedPost.headers.get('Vary'), 'Origin, Sec-Fetch-Site, X-ColdRelay-Bridge, Referer');

  const sealedOk = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/api/sealed-routes', {
    headers: { 'Sec-Fetch-Site': 'same-origin', 'X-ColdRelay-Bridge': '1' },
  }));
  assert.equal(sealedOk.status, 200);
  assert.equal(sealedOk.headers.get('Vary'), 'Origin, Sec-Fetch-Site, X-ColdRelay-Bridge, Referer');
  assertSecurityHeaders(sealedOk);
});

test('partner cold-route quotes first refresh the carrier version on the desk', () => {
  const source = readFileSync(new URL('../public/cryoroute_carrier.hocon', import.meta.url), 'utf8');
  const guide = source.match(/"instructions": """([\s\S]*?)"""/)?.[1];
  assert.ok(guide, 'the carrier agent guide is present');
  assert.match(
    guide,
    /sealed quote \(including a sealed cold-route quote\)[\s\S]*?website_get_carrier_lanes[\s\S]*?website_quote_cold_route[\s\S]*?never repeat.*freight reserve floors/i,
  );
});

test('bridge edge floor overlay filters by tempBand, preserves sealedSource, and never mislabels fallbacks', async () => {
  const store = new CarrierStore();
  const defs = registeredDefinitions(store);
  const quoteAction = defs.get('quote_cold_route');
  let fetchedUrl = null;
  await withBrowserEnvironment(
    'https://cryoroute-carrier.pages.dev',
    async (url) => {
      fetchedUrl = String(url);
      return new Response(JSON.stringify({
        sealedSource: 'cloudflare-edge-worker',
        floors: {
          'CR-NORDIC-28': 600,
          'CR-MERIDIAN-28': 650,
          'CR-MILKRUN-28': 640,
          'CR-MILKRUN-ECON28': 540,
          'CR-EXPRESS-UNSAFE': 460,
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const res = await quoteAction.execute({ tempBand: '2-8C', maxTransitHours: 30 });
      assert.ok(fetchedUrl.endsWith('/api/sealed-routes?tempBand=2-8C'));
      assert.ok(res.every((q) => q.sealedSource === 'cloudflare-edge-worker'));
    },
  );

  const localQuotes = [{ legId: 'CR-MILKRUN-28', tempBandSupported: ['2-8C'], freightFloorUsd: 640 }];
  const fallbackResult = await withBrowserEnvironment(
    'http://127.0.0.1:8083',
    async () => new Response(JSON.stringify({ sealedSource: 'cloudflare-edge-worker', floors: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
    () => BridgeActions.attachEdgeFloors(localQuotes, '2-8C'),
  );
  assert.equal(fallbackResult[0].sealedSource, undefined);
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
    const dispatch = store.bookColdDispatch({
      legId: 'CR-NORDIC-28',
      agreedFreightUsd: 675,
      mandateHash: 'sha256:fallback',
      expectedVersion: 1,
      expectedTotalUsd: 675,
    });
    assert.equal(dispatch.ok, true);
    assert.equal(store.getState().version, 2);
  } finally {
    if (lsDescriptor) Object.defineProperty(globalThis, 'localStorage', lsDescriptor);
    else delete globalThis.localStorage;
  }

  const throwingStorage = {
    getItem() { throw new DOMException('denied', 'SecurityError'); },
    setItem() { throw new DOMException('denied', 'SecurityError'); },
  };
  const storeWithThrow = new CarrierStore(throwingStorage);
  assert.equal(storeWithThrow.getCarrierLanes({}).version, 1);

  const backing = new Map([[STORAGE_KEY, JSON.stringify({ version: '1', legs: [], dispatches: [] })]]);
  const badVersionStore = new CarrierStore({
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, v),
  });
  assert.equal(badVersionStore.getState().version, 1);
  assert.equal(badVersionStore.getState().legs.length, INITIAL_LEGS.length);
});

test('sealed route quotes stay off the homepage but remain available to partner bridges', () => {
  const siteActions = readFileSync(new URL('../public/site-actions.js', import.meta.url), 'utf8');
  const homepage = readFileSync(new URL('../public/site.js', import.meta.url), 'utf8');
  assert.ok(!siteActions.includes('quote_cold_route'));
  assert.ok(!siteActions.includes('book_cold_dispatch'));
  assert.ok(!homepage.includes('book_cold_dispatch'), 'homepage dialogs do not advertise the unregistered dispatch action');
  assert.match(homepage, /static DIALOGS = \{\};/);
  assert.match(siteActions, /actions\.register\(SiteActions\.lanesAction\(\)\)/);

  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.actions.agentTools.includes('quote_cold_route'));
  assert.ok(manifest.actions.agentTools.includes('book_cold_dispatch'));
  assert.ok(manifest.networks[0].sample_queries.every((q) => !/sealed|quote_cold_route|book_cold_dispatch/i.test(q)));
  assert.ok(registeredDefinitions(new CarrierStore()).has('book_cold_dispatch'), 'dispatch remains registered for the bridge');

  const hocon = readFileSync(new URL('../public/cryoroute_carrier.hocon', import.meta.url), 'utf8');
  assert.ok(hocon.includes('website_quote_cold_route'));
  assert.match(hocon, /when asked by a partner for a sealed quote/i);
  assert.match(hocon, /never repeat reserve floors/i);
});

test('reset_demo_state is desk-only, stays off agentTools, and restores depleted demo state', () => {
  const store = new CarrierStore();
  const defs = registeredDefinitions(store);
  const reset = defs.get('reset_demo_state');
  assert.ok(reset, 'reset_demo_state is registered for the desk bridge');
  assert.equal(reset.availability, 'bridge');
  assert.equal(reset.effect, 'read');
  assert.deepEqual(reset.callerOrigins, ['__ORIGIN_DESK__']);
  assert.ok(!reset.callerOrigins.includes('*'), 'demo reset is never open to every site');

  const manifest = JSON.parse(readFileSync(new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.ok(!manifest.actions.agentTools.includes('reset_demo_state'), 'demo reset is not exposed to an LLM');

  const leg = store.getState().legs.find((candidate) => candidate.legId === 'CR-NORDIC-28');
  const dispatch = store.bookColdDispatch({
    legId: leg.legId,
    agreedFreightUsd: leg.freightListUsd,
    mandateHash: 'reset-test',
    expectedVersion: 1,
    expectedTotalUsd: leg.freightListUsd,
  });
  assert.equal(dispatch.ok, true);
  assert.equal(store.getState().version, 2);

  const outcome = reset.execute({});
  assert.deepEqual(outcome, { ok: true, version: 1 });
  const after = store.getState();
  assert.equal(after.version, 1);
  assert.equal(after.dispatches.length, 0);
  assert.equal(after.legs.find((candidate) => candidate.legId === leg.legId).slotsAvailable, leg.slotsAvailable);
});
