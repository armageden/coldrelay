import test from 'node:test';
import assert from 'node:assert/strict';

import { CARRIER_ID, INITIAL_LEGS, CarrierStore } from '../public/js/carrier-store.js';
import { BridgeActions } from '../public/bridge/bridge-actions.js';
import { handleRequest } from '../public/_worker.js';

// The exact tuned route legs. Change a number here only with the arbiter fixtures: the
// split-lot milk-run proof and the fail-closed excursion gate depend on them.
const EXPECTED_LEGS = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5 },
  { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, freightFloorUsd: 980, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0 },
  { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, freightFloorUsd: 880, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2 },
  { legId: 'CR-EXPRESS-UNSAFE', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 550, freightFloorUsd: 460, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0 },
];

function registeredDefinitions(store) {
  const defs = new Map();
  BridgeActions.registerActions({ register: (definition) => defs.set(definition.name, definition) }, store);
  return defs;
}

test('all six tuned route legs exist with the exact fields', () => {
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

  const mcpCall = await handleRequest(new Request('https://cryoroute-carrier.pages.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_carrier_lanes', arguments: { tempBand: '2-8C' } } }),
  }));
  assert.equal(mcpCall.status, 200);
  assert.equal(mcpCall.headers.get('Access-Control-Allow-Origin'), '*');
  const mcpText = await mcpCall.text();
  assert.ok(mcpText.includes('CR-MILKRUN-28'));
  assert.ok(!mcpText.includes('freightFloorUsd'), 'public /mcp must never leak freight reserve floors');
});
