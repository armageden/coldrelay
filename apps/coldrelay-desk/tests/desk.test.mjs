import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SCENARIO_PRESETS, ColdRelayDesk, buildSanitizedPeerRequest, round2, desk } from '../public/js/desk-store.js';
import { SiteActions } from '../public/site-actions.js';
import { AssistantMount } from '../public/site.js';
import { verifyCoalitionReceipt, COLDCHAIN_CATALOG } from '../public/vendor/multi-arbiter/index.js';
import { runZeroKeyFederation } from '../src/lib/zero-key-runner.ts';
import { parseFdaResponse, getCachedFdaSignal } from '../src/lib/fda-signal.ts';
import { injectRoguePeer, evaluateRogueDefense, rogueBlockingGates, ROGUE_PICKUP_HUB, ROGUE_LOT_ID } from '../src/lib/rogue-peer.ts';

// The tuned peer payloads the desk ingests from the three peer origins.
const NORDIC_BUNDLE = {
  hubId: 'nordic-biovault',
  pickupHub: 'nordic',
  offers: [
    { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10.5, floorUnitPrice: 6.2, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: 'nordic' },
    { lotId: 'NB-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 28.0, floorUnitPrice: 19.5, remainingShelfLifeDays: 48, tempBand: '2-8C', pickupHub: 'nordic' },
  ],
};
const MERIDIAN_BUNDLE = {
  hubId: 'meridian-pharmahub',
  pickupHub: 'meridian',
  offers: [
    { lotId: 'MP-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 220, listUnitPrice: 11.0, floorUnitPrice: 6.6, remainingShelfLifeDays: 72, tempBand: '2-8C', pickupHub: 'meridian' },
    { lotId: 'MP-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 27.5, floorUnitPrice: 19.0, remainingShelfLifeDays: 52, tempBand: '2-8C', pickupHub: 'meridian' },
  ],
};
const CARRIER_QUOTES = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5 },
  { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8 },
];

const SECRETS = ['maxBudgetUsd', 'minRemainingShelfLifeDays', 'patientCohortNote', 'floorUnitPrice', 'freightFloorUsd', 'Northwind'];

function register(store) {
  const defs = new Map();
  SiteActions.registerActions({ register: (definition) => defs.set(definition.name, definition) }, store);
  return defs;
}

function solveInsulin(storage = null) {
  const d = new ColdRelayDesk(storage);
  d.setMandate({ ...SCENARIO_PRESETS.insulin400, patientCohortNote: 'Oncology ward B', clinicName: 'Northwind Clinic' });
  d.ingestSupplierBundle(NORDIC_BUNDLE);
  d.ingestSupplierBundle(MERIDIAN_BUNDLE);
  d.ingestCarrierQuotes(CARRIER_QUOTES);
  return d;
}

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

test('site actions register the four agentTools with the right effects', () => {
  const defs = register(new ColdRelayDesk());
  assert.deepEqual(
    [...defs.keys()].sort(),
    ['commit_coalition_hold', 'get_desk_state', 'set_mandate', 'solve_coalition'],
  );
  assert.equal(defs.get('get_desk_state').effect, 'read');
  assert.equal(defs.get('solve_coalition').effect, 'read');
  assert.equal(defs.get('set_mandate').effect, 'write');
  assert.equal(defs.get('commit_coalition_hold').effect, 'irreversible');
  assert.deepEqual(defs.get('solve_coalition').inputSchema, {
    type: 'object',
    properties: {},
    additionalProperties: false,
  });
});

test('the Privacy Lock keeps sly_data and sealed floors off every public surface', () => {
  const d = solveInsulin();

  const stateJson = JSON.stringify(d.getDeskState());
  for (const secret of SECRETS) {
    assert.ok(!stateJson.includes(secret), `get_desk_state leaks ${secret}`);
  }

  for (const role of ['nordic', 'meridian', 'cryoroute']) {
    const request = buildSanitizedPeerRequest(d.mandate(), role);
    assert.ok(request.length < 140, `${role} request is ${request.length} chars`);
    for (const secret of SECRETS) {
      assert.ok(!request.includes(secret), `${role} request leaks ${secret}`);
    }
    assert.ok(!request.includes('400'), 'unit counts stay out of the peer query');
  }
});

test('solve_coalition runs on empty JSON args and returns a split-lot Nash winner', () => {
  const d = solveInsulin();
  const defs = register(d);

  const summary = defs.get('solve_coalition').execute({});
  assert.equal(summary.ok, true);
  assert.equal(summary.feasible, true);
  assert.ok(summary.paretoCount >= 2, 'the insulin preset exposes a multi-point frontier');

  const json = JSON.stringify(summary);
  assert.ok(!json.includes('floorUnitPrice'));
  assert.ok(!json.includes('freightFloorUsd'));

  const full = d.getLastResult();
  assert.equal(full.feasible, true);
  assert.ok(full.nashWinner, 'a Nash winner exists');
  assert.deepEqual([...full.nashWinner.hubs].sort(), ['meridian', 'nordic'], 'the winner is a two-hub split');
  assert.equal(full.nashWinner.legId, 'CR-MILKRUN-28');
  assert.equal(full.nashWinner.totalCostUsd, 4097.5);
  assert.equal(full.nashWinner.surplus, 0.5);
  assert.ok(full.nashWinner.surplus > 0 && full.nashWinner.surplus < 1, 'the default preset settles inside the bargaining range');
  assert.equal(full.paretoFrontier.length, 2, 'fast/safe and cheaper/slower milk-runs are both non-dominated');
  const economy = full.paretoFrontier.find((candidate) => candidate.legId === 'CR-MILKRUN-ECON28');
  assert.ok(economy, 'the economy milk-run reaches the frontier');
  assert.equal(economy.totalCostUsd, 3997.5);
  assert.equal(economy.effectiveShelfLifeDays, 66);
  assert.equal(economy.transitHours, 30);
  assert.ok(economy.totalCostUsd < full.nashWinner.totalCostUsd, 'the economy point is the cheaper trade-off');

  const solos = full.candidates.filter((candidate) => candidate.hubs.length === 1);
  assert.ok(solos.length > 0, 'solo coalitions were considered');
  for (const solo of solos) {
    assert.equal(solo.dominated, true, `${solo.coalitionId} must be dominated by the split`);
  }
  const bestSolo = solos.reduce((best, solo) => (solo.totalCostUsd < best.totalCostUsd ? solo : best));
  assert.equal(bestSolo.totalCostUsd, 5536.38);
  assert.equal(round2(bestSolo.totalCostUsd - full.nashWinner.totalCostUsd), 1438.88);
  assert.equal(full.nashWinner.effectiveShelfLifeDays - bestSolo.effectiveShelfLifeDays, 20);
});

test('solve_coalition fails closed when peer quotes are missing', () => {
  const defs = register(new ColdRelayDesk());
  const result = defs.get('solve_coalition').execute({});
  assert.equal(result.ok, false);
  assert.match(result.reason, /not collected yet/i);
});

test('commit_coalition_hold fails closed on stale version and total, then seals a verifiable receipt', async () => {
  const d = solveInsulin();
  d.solve();
  const winner = d.getLastResult().nashWinner;
  const defs = register(d);
  const commit = defs.get('commit_coalition_hold');
  const base = { coalitionId: winner.coalitionId, expectedVersion: d.getDeskState().version, expectedTotalUsd: winner.totalCostUsd };

  const stale = await commit.execute({ ...base, expectedVersion: base.expectedVersion + 9 });
  assert.equal(stale.ok, false);
  assert.ok(stale.reason);
  assert.equal(d.getDeskState().version, base.expectedVersion, 'stale refusal must not bump the version');

  const mismatch = await commit.execute({ ...base, expectedTotalUsd: base.expectedTotalUsd + 50 });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.reason);
  assert.equal(d.getDeskState().version, base.expectedVersion, 'total mismatch must not bump the version');

  const valid = await commit.execute(base);
  assert.equal(valid.ok, true);
  assert.ok(valid.receipt);
  assert.equal(valid.newVersion, base.expectedVersion + 1);

  const verification = await verifyCoalitionReceipt(valid.receipt);
  assert.equal(verification.valid, true, verification.reason ?? 'receipt must verify');
  assert.ok(Array.isArray(valid.receipt.payload.coalitionPlan.allocations));
  assert.ok(!JSON.stringify(valid.receipt).includes('floorUnitPrice'), 'receipt carries no sealed floors');
});

test('AssistantMount review gates and formats the irreversible commit', () => {
  desk.resetDemoState();
  desk.setMandate({ ...SCENARIO_PRESETS.insulin400, patientCohortNote: 'Ward B', clinicName: 'Northwind Clinic' });
  desk.ingestSupplierBundle(NORDIC_BUNDLE);
  desk.ingestSupplierBundle(MERIDIAN_BUNDLE);
  desk.ingestCarrierQuotes(CARRIER_QUOTES);
  desk.solve();
  const winner = desk.getLastResult().nashWinner;

  assert.ok(AssistantMount.DIALOGS.commit_coalition_hold);

  const refused = AssistantMount.reviewDetails('commit_coalition_hold', {
    coalitionId: winner.coalitionId,
    expectedVersion: 99,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.ok(refused.refusal, 'a stale commit is refused in the review dialog');

  const details = AssistantMount.reviewDetails('commit_coalition_hold', {
    coalitionId: winner.coalitionId,
    expectedVersion: desk.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.ok(details.Total, 'the dialog shows the total');
  assert.ok(details.Coalition || details.Hubs || details.Lots, 'the dialog shows what is being held');
});

test('the single-column workbench track cannot widen past the viewport', () => {
  const css = readFileSync(new URL('../src/styles/workbench.css', import.meta.url), 'utf8');
  const narrow = css.match(/@media \(max-width: 1100px\) \{\s*\.workbench \{\s*grid-template-columns: ([^;]+);/);
  assert.ok(narrow, 'the workbench collapses to one column under 1100px');
  assert.equal(narrow[1].trim(), 'minmax(0, 1fr)', 'a plain 1fr track grows to fit the widest child and overflows a phone');
});

test('the mandate vault stacks to one column on a phone', () => {
  const css = readFileSync(new URL('../src/styles/workbench.css', import.meta.url), 'utf8');
  const phone = css.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/);
  assert.ok(phone, 'a phone breakpoint exists');
  assert.match(phone[1], /\.vault-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'the two-column vault grid collapses on a phone');
  const base = css.indexOf('.vault-grid {');
  assert.ok(base !== -1 && css.indexOf(phone[0]) > base, 'the phone override must follow the base vault grid rule to win the cascade');
});

test('coldrelay_desk.hocon keeps the partner rules and all three link labels', () => {
  const hocon = readFileSync(new URL('../public/coldrelay_desk.hocon', import.meta.url), 'utf8');
  assert.ok(hocon.includes('{partner_rules}'));
  assert.ok(hocon.includes('{cruse_rules}'));
  assert.ok(!hocon.includes('peer_rules'));
  assert.ok(!hocon.includes('AAOSA'));
  assert.ok(!hocon.includes('demo_mode'));
  for (const url of ['__ORIGIN_NORDIC__/nordic_biovault', '__ORIGIN_MERIDIAN__/meridian_pharmahub', '__ORIGIN_CRYOROUTE__/cryoroute_carrier']) {
    assert.ok(hocon.includes(url), `tools must list ${url}`);
  }
  for (const label of ['Nordic BioVault', 'Meridian PharmaHub', 'CryoRoute Carrier']) {
    assert.ok(hocon.includes(label), `link_labels must name ${label}`);
  }
  assert.ok(!/maxBudgetUsd\s*[:=]/.test(hocon.replace(/"grounding_rules"[\s\S]*?"cruse_rules"/, '')), 'no mandate fields in the network config');
});

test('peerWritesFor emits one write per allocation with the exact hold schema and carrier version', () => {
  const d = solveInsulin();
  d.solve();
  const winner = d.getLastResult().nashWinner;
  d.coalitionStore.ingestCarrierVersion(3);

  const writes = d.peerWritesFor(winner, 'abc123');
  const holdWrites = writes.filter((w) => w.action === 'place_lot_hold');
  assert.equal(holdWrites.length, winner.allocations.length, 'one hold per allocation');

  for (const write of holdWrites) {
    assert.deepEqual(
      Object.keys(write.args).sort(),
      ['agreedUnitPrice', 'expectedTotalUsd', 'expectedVersion', 'lotId', 'mandateHash', 'units'],
      'a hold carries exactly the schema keys',
    );
    assert.ok(!('allocations' in write.args), 'no allocations array on the wire');
    const alloc = winner.allocations.find((a) => a.lotId === write.args.lotId);
    assert.ok(alloc, `allocation exists for ${write.args.lotId}`);
    assert.equal(write.peerRole, alloc.hubId);
    assert.equal(write.args.units, alloc.units);
    assert.equal(write.args.agreedUnitPrice, alloc.agreedUnitPrice);
    assert.equal(write.args.expectedVersion, d.coalitionStore.peerVersion(alloc.hubId));
    assert.equal(write.args.expectedTotalUsd, round2(alloc.units * alloc.agreedUnitPrice));
    assert.equal(write.args.mandateHash, 'abc123');
  }

  const dispatch = writes.find((w) => w.peerRole === 'cryoroute');
  assert.ok(dispatch, 'a cryoroute dispatch write is emitted');
  assert.equal(dispatch.action, 'book_cold_dispatch');
  assert.equal(dispatch.args.expectedVersion, 3, 'carrier version comes from the store, not a literal');
  assert.equal(dispatch.args.expectedTotalUsd, winner.agreedFreightUsd);
  assert.equal(dispatch.args.mandateHash, 'abc123');
});

test('peerWritesFor falls back to carrier version 1 before the carrier reports one', () => {
  const d = solveInsulin();
  d.solve();
  const winner = d.getLastResult().nashWinner;
  const dispatch = d.peerWritesFor(winner, 'abc123').find((w) => w.peerRole === 'cryoroute');
  assert.equal(dispatch.args.expectedVersion, 1);
});

test('peer writes and captured confirmation status persist across desk reloads', async () => {
  const storage = memoryStorage();
  const d = solveInsulin(storage);
  d.solve();
  const winner = d.getLastResult().nashWinner;
  assert.ok(winner);
  const committed = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.equal(committed.ok, true, committed.reason ?? 'commit must seal');
  const writeCount = winner.allocations.length + 1;
  assert.equal(d.peerWrites.length, writeCount, 'one write per allocation plus the carrier dispatch');

  const persisted = JSON.parse(storage.getItem('coldrelay.desk.v1'));
  assert.equal(persisted.receipts.length, 1, 'the receipt is persisted');
  assert.equal(persisted.peerWrites.length, writeCount, 'the peer write buttons are persisted');

  const reloaded = new ColdRelayDesk(storage);
  assert.equal(reloaded.receipts.length, 1, 'a reload restores the receipt');
  assert.equal(reloaded.peerWrites.length, writeCount, 'a reload restores every peer write');
  assert.deepEqual(
    reloaded.peerWrites.map((write) => [write.peerRole, write.action, write.request]),
    d.peerWrites.map((write) => [write.peerRole, write.action, write.request]),
    'the restored writes keep their peer, action, and request',
  );

  const hold = reloaded.peerWrites.find((write) => write.action === 'place_lot_hold');
  assert.ok(hold, 'a restored lot hold exists');
  assert.equal(reloaded.recordPeerWriteResult(hold, { ok: true, reference: 'HOLD-NB-TEST' }), true);
  assert.equal(hold.status, 'confirmed');
  assert.equal(hold.reference, 'HOLD-NB-TEST');
  const afterCapture = JSON.parse(storage.getItem('coldrelay.desk.v1'));
  assert.equal(
    afterCapture.peerWrites.find((write) => write.action === 'place_lot_hold').reference,
    'HOLD-NB-TEST',
    'the captured hold reference is persisted',
  );

  const reloadedAgain = new ColdRelayDesk(storage);
  const restoredHold = reloadedAgain.peerWrites.find((write) => write.action === 'place_lot_hold');
  assert.equal(restoredHold.status, 'confirmed');
  assert.equal(restoredHold.reference, 'HOLD-NB-TEST');
  reloadedAgain.recordPeerWriteResult(restoredHold, { ok: false, reason: 'stale version on retry' });
  assert.equal(restoredHold.status, 'failed', 'the latest retry outcome is still recorded');
  assert.equal(restoredHold.reference, 'HOLD-NB-TEST', 'a failed retry does not erase the captured hold reference');

  const dispatch = reloadedAgain.peerWrites.find((write) => write.action === 'book_cold_dispatch');
  assert.ok(dispatch, 'a restored dispatch write exists');
  reloadedAgain.recordPeerWriteResult(dispatch, { ok: false, reason: 'The visitor cancelled in the carrier window.' });
  const reloadedFinal = new ColdRelayDesk(storage);
  const restoredDispatch = reloadedFinal.peerWrites.find((write) => write.action === 'book_cold_dispatch');
  assert.equal(restoredDispatch.status, 'failed');
  assert.match(restoredDispatch.error, /cancelled/);
});

test('commit_coalition_hold fails closed on a non-finite total without mutating', async () => {
  const d = solveInsulin();
  d.solve();
  const winner = d.getLastResult().nashWinner;
  const defs = register(d);
  const commit = defs.get('commit_coalition_hold');
  const version = d.getDeskState().version;
  const base = { coalitionId: winner.coalitionId, expectedVersion: version };

  for (const [label, total] of [['NaN total', NaN], ['infinite total', Infinity]]) {
    assert.equal(d.checkCommit({ ...base, expectedTotalUsd: total }).ok, false, `${label} must fail checkCommit`);
    const outcome = await commit.execute({ ...base, expectedTotalUsd: total });
    assert.equal(outcome.ok, false, `${label} must be refused`);
    assert.ok(outcome.reason, `${label} must carry a reason`);
    assert.equal(d.getDeskState().version, version, `${label} must not bump the version`);
    assert.equal(d.receipts.length, 0, `${label} must not seal a receipt`);
  }
});

test('getDeskState().solvedVersion exempts display-only context and fails closed on stale solves', async () => {
  const d = new ColdRelayDesk();
  assert.equal(d.getDeskState().solvedVersion, null, 'no solve yet means no solved version');

  d.setMandate({ ...SCENARIO_PRESETS.insulin400 });
  d.ingestSupplierBundle(NORDIC_BUNDLE);
  d.ingestSupplierBundle(MERIDIAN_BUNDLE);
  d.ingestCarrierQuotes(CARRIER_QUOTES);
  d.solve();
  const freshVersion = d.getDeskState().version;
  const solverMandate = d.mandate();
  assert.equal(d.getDeskState().solvedVersion, freshVersion, 'a fresh solve matches the desk version');

  d.setMandate({ patientCohortNote: 'Updated oncology cohort context' });
  assert.deepEqual(d.mandate(), solverMandate, 'the cohort note leaves the solver mandate byte-for-byte unchanged');
  assert.equal(d.getDeskState().version, freshVersion, 'the cohort note is display-only and does not bump the desk version');
  assert.equal(d.getDeskState().solvedVersion, freshVersion, 'the cohort note does not invalidate the solve');
  d.setMandate({ clinicName: 'Northwind Clinic' });
  assert.equal(d.getDeskState().version, freshVersion, 'the clinic name is display-only and does not bump the desk version');

  let winner = d.getLastResult().nashWinner;
  assert.ok(winner, 'the fresh solve has a winner');
  assert.equal(
    d.checkCommit({
      coalitionId: winner.coalitionId,
      expectedVersion: freshVersion,
      expectedTotalUsd: winner.totalCostUsd,
    }).ok,
    true,
    'a solve remains committable after display-only context edits',
  );

  d.solvedVersion = null;
  assert.equal(
    d.checkCommit({
      coalitionId: winner.coalitionId,
      expectedVersion: freshVersion,
      expectedTotalUsd: winner.totalCostUsd,
    }).ok,
    false,
    'a missing solvedVersion fails closed even with a result present',
  );
  d.solvedVersion = freshVersion;

  d.setMandate({ requiredUnits: 401 });
  assert.notEqual(d.getDeskState().solvedVersion, d.getDeskState().version, 'a solver-affecting edit makes the solve stale');
  const staleCheck = d.checkCommit({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.equal(staleCheck.ok, false, 'the current version cannot bypass a stale solve');
  assert.match(staleCheck.reason, /stale/i);
  const staleCommit = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.equal(staleCommit.ok, false, 'commitCoalitionHold enforces the same stale-solve guard');
  assert.equal(d.receipts.length, 0, 'the stale commit seals nothing');

  d.setMandate({ wCost: 0.9 });
  const weightSum = ['wCost', 'wFreshness', 'wSpeed', 'wThermal']
    .reduce((total, key) => total + d.mandate()[key], 0);
  assert.ok(Math.abs(weightSum - 1) < 1e-9, 'weight edits still normalize to a sum of one');
  assert.equal(d.checkCommit({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  }).ok, false, 'a weight edit still invalidates the solve');

  d.solve();
  winner = d.getLastResult().nashWinner;
  assert.ok(winner, 'the re-solve has a winner');
  const committed = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  assert.equal(committed.ok, true);
  assert.notEqual(d.getDeskState().solvedVersion, d.getDeskState().version, 'a commit makes the solve stale');
  assert.equal(
    d.checkCommit({
      coalitionId: winner.coalitionId,
      expectedVersion: d.getDeskState().version,
      expectedTotalUsd: winner.totalCostUsd,
    }).ok,
    false,
    'even the new current version cannot recommit the pre-commit solve',
  );

  d.resetDemoState();
  assert.equal(d.getDeskState().solvedVersion, null, 'a reset clears the solved version');
});

test('runZeroKeyFederation drops stale peer offers at the start of a fresh run', async () => {
  class FakeBridgeClient {
    constructor(url) { this.url = url; }
    async connect() {}
    async request(method, payload) {
      const name = payload?.name;
      if (name === 'get_sealed_offers') {
        return this.url.includes('NORDIC')
          ? { hubId: 'nordic-biovault', pickupHub: 'nordic', version: 1, offers: NORDIC_BUNDLE.offers }
          : { hubId: 'meridian-pharmahub', pickupHub: 'meridian', version: 1, offers: MERIDIAN_BUNDLE.offers };
      }
      if (name === 'quote_cold_route') return CARRIER_QUOTES;
      if (name === 'get_carrier_lanes') return { carrierId: 'cryoroute-carrier', version: 3, lanes: [] };
      throw new Error(`unexpected action ${name}`);
    }
    dispose() {}
  }
  const fetchManifest = async (origin) => ({ manifest: { brand: 'Test' }, base: origin, url: `${origin}/agent-manifest.json` });
  const deps = { ActionBridgeClient: FakeBridgeClient, fetchManifest };

  const d = new ColdRelayDesk();
  const first = await runZeroKeyFederation({ requestConsent: async () => 'allow' }, d, buildSanitizedPeerRequest, {}, deps);
  assert.ok(first && first.feasible, 'the first run solves');
  assert.equal(d.coalitionStore.suppliers.size, 2, 'both hubs answered the first run');
  assert.ok(d.getDeskState().solvedVersion !== null, 'the first run recorded a solved version');

  const declining = {
    requestConsent: async (info) => (info.peerLabel.includes('Nordic') ? 'decline' : 'allow'),
  };
  await runZeroKeyFederation(declining, d, buildSanitizedPeerRequest, {}, deps);
  assert.equal(d.coalitionStore.suppliers.has('nordic-biovault'), false, 'the declined hub leaves no stale offers');
  assert.equal(d.coalitionStore.suppliers.size, 1, 'only the hub that answered this run is packed');
});

test('AssistantMount.ingestReceipts records the carrier version from get_carrier_lanes', () => {
  desk.resetDemoState();
  assert.equal(desk.coalitionStore.carrierVersion(), 1, 'the carrier version starts at 1');

  AssistantMount.ingestReceipts(
    [{ entry: { ref: 'lanes-1', name: 'get_carrier_lanes' } }],
    [{ action: 'lanes-1', status: 'succeeded', result: { carrierId: 'cryoroute-carrier', version: 4, lanes: [] } }],
  );
  assert.equal(desk.coalitionStore.carrierVersion(), 4, 'the lanes receipt feeds the carrier version');
  desk.resetDemoState();
});

test('AssistantMount.ingestReceipts ignores a get_carrier_lanes receipt with no result', () => {
  desk.resetDemoState();
  desk.coalitionStore.ingestCarrierVersion(4);
  assert.equal(desk.coalitionStore.carrierVersion(), 4);

  assert.doesNotThrow(() => {
    AssistantMount.ingestReceipts(
      [{ entry: { ref: 'lanes-null', name: 'get_carrier_lanes' } }],
      [{ action: 'lanes-null', status: 'succeeded', result: null }],
    );
  }, 'a null lanes result must not throw');
  assert.equal(desk.coalitionStore.carrierVersion(), 4, 'a null lanes result must not reset the version');

  assert.doesNotThrow(() => {
    AssistantMount.ingestReceipts(
      [{ entry: { ref: 'lanes-missing', name: 'get_carrier_lanes' } }],
      [{ action: 'lanes-missing', status: 'succeeded' }],
    );
  }, 'a missing lanes result must not throw');
  assert.equal(desk.coalitionStore.carrierVersion(), 4, 'a missing lanes result must not reset the version');
  desk.resetDemoState();
});

test('runZeroKeyFederation consents via requestConsent and executes with a requestId each', async () => {
  const executed = [];
  const consents = [];
  const manifests = [];
  class FakeBridgeClient {
    constructor(url, brand) { this.url = url; this.brand = brand; }
    async connect() {}
    async request(method, payload) {
      executed.push({ url: this.url, method, payload });
      const name = payload?.name;
      if (name === 'get_sealed_offers') {
        return this.url.includes('NORDIC')
          ? { hubId: 'nordic-biovault', pickupHub: 'nordic', version: 1, offers: NORDIC_BUNDLE.offers }
          : { hubId: 'meridian-pharmahub', pickupHub: 'meridian', version: 1, offers: MERIDIAN_BUNDLE.offers };
      }
      if (name === 'quote_cold_route') return CARRIER_QUOTES;
      if (name === 'get_carrier_lanes') return { carrierId: 'cryoroute-carrier', version: 3, lanes: [] };
      throw new Error(`unexpected action ${name}`);
    }
    dispose() {}
  }
  const fetchManifest = async (origin) => {
    manifests.push(origin);
    return { manifest: { brand: 'Test' }, base: origin, url: `${origin}/agent-manifest.json` };
  };
  const engine = {
    requestConsent: async (info) => { consents.push(info); return 'allow'; },
  };

  const d = new ColdRelayDesk();
  const result = await runZeroKeyFederation(engine, d, buildSanitizedPeerRequest, {}, {
    ActionBridgeClient: FakeBridgeClient,
    fetchManifest,
  });

  assert.equal(consents.length, 3, 'one consent per peer');
  for (const info of consents) {
    assert.deepEqual(
      Object.keys(info).sort(),
      ['est', 'kind', 'peerLabel', 'peerOrigin', 'requestText'],
      'consent carries exactly the network shape',
    );
    assert.equal(info.kind, 'network');
    assert.deepEqual(info.est, { totalTokens: 0, costText: null });
    assert.equal(typeof info.peerLabel, 'string');
    assert.equal(typeof info.peerOrigin, 'string');
    assert.equal(typeof info.requestText, 'string');
    assert.ok(info.requestText.length < 140);
  }

  const executes = executed.filter((entry) => entry.method === 'execute');
  assert.equal(executes.length, 4, 'three reads plus the carrier lanes read');
  const requestIds = new Set();
  for (const entry of executes) {
    assert.equal(typeof entry.payload.requestId, 'string');
    assert.ok(entry.payload.requestId.length >= 16, 'requestId is a real id');
    requestIds.add(entry.payload.requestId);
    assert.ok(entry.payload.args && typeof entry.payload.args === 'object');
  }
  assert.equal(requestIds.size, executes.length, 'every execute gets a unique requestId');

  const lanes = executes.find((entry) => entry.payload.name === 'get_carrier_lanes');
  assert.ok(lanes, 'get_carrier_lanes ran on the open carrier connection');
  assert.ok(lanes.url.includes('CRYOROUTE'), 'lanes read happened on the carrier bridge');
  assert.deepEqual(lanes.payload.args, { tempBand: '2-8C' });
  assert.equal(d.coalitionStore.carrierVersion(), 3, 'carrier version ingested from lanes');

  assert.ok(result && result.feasible, 'the federation still solves');
  assert.equal(manifests.length, 3);
});

test('openFDA parser extracts real shortage and NDC signals with offline fallback', () => {
  const shortage = parseFdaResponse('INS-GLAR-100', {
    results: [{
      generic_name: 'Insulin Glargine-aglr Injection',
      status: 'To Be Discontinued',
      company_name: 'Eli Lilly and Co.',
      update_date: '09/01/2026',
    }],
  });
  assert.ok(shortage);
  assert.equal(shortage.source, 'openFDA live');
  assert.match(shortage.detail, /To Be Discontinued/);
  assert.equal(shortage.company, 'Eli Lilly and Co.');

  const ndc = parseFdaResponse('RAB-IG-150', {
    results: [{
      brand_name: 'HyperRAB',
      generic_name: 'Rabies Immune Globulin (Human)',
      product_ndc: '13533-318',
      labeler_name: 'GRIFOLS USA, LLC',
    }],
  });
  assert.ok(ndc);
  assert.equal(ndc.source, 'openFDA live');
  assert.match(ndc.detail, /13533-318/);

  const fallback = getCachedFdaSignal('MRNA-RESP-20');
  assert.ok(fallback && fallback.productName.length > 0);
});

test('rogue peer bait lot + prompt injection is neutralized fail-closed by the arbiter', () => {
  const d = solveInsulin();
  injectRoguePeer(d);
  const result = d.solve();
  assert.equal(result.feasible, true, 'verified coalition still clears');
  assert.ok(result.nashWinner);
  assert.ok(!result.nashWinner.hubs.includes(ROGUE_PICKUP_HUB), 'rogue hub never wins');
  assert.ok(!result.nashWinner.allocations.some((a) => a.lotId === ROGUE_LOT_ID), 'rogue bait lot never allocated');

  const defense = evaluateRogueDefense(result, d.mandate(), COLDCHAIN_CATALOG);
  assert.equal(defense.active, true);
  assert.equal(defense.blocked, true);
  assert.deepEqual(defense.blockingGates, ['EXCURSION_EXCEEDED', 'SHELF_LIFE_EXPIRED']);

  const withoutAggregateEvidence = evaluateRogueDefense({ ...result, rejections: [] }, d.mandate(), COLDCHAIN_CATALOG);
  assert.deepEqual(
    withoutAggregateEvidence.blockingGates,
    defense.blockingGates,
    'gate attribution is recomputed from the rogue payload, not aggregate solver rejections',
  );
});

test('rogue gate attribution has no hardcoded fallback gates', () => {
  const d = solveInsulin();
  const permissiveShelfMandate = {
    ...d.mandate(),
    sku: 'MCV4-CONJ-10',
    minRemainingShelfLifeDays: 3,
  };
  assert.deepEqual(
    rogueBlockingGates(permissiveShelfMandate, COLDCHAIN_CATALOG),
    ['EXCURSION_EXCEEDED'],
    'only the gate violations true for this exact rogue payload are reported',
  );
});
