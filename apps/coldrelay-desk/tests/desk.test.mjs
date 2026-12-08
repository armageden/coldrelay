import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SCENARIO_PRESETS, ColdRelayDesk, buildSanitizedPeerRequest, desk } from '../public/js/desk-store.js';
import { SiteActions } from '../public/site-actions.js';
import { AssistantMount } from '../public/site.js';
import { verifyCoalitionReceipt } from '../public/vendor/multi-arbiter/index.js';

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
];

const SECRETS = ['maxBudgetUsd', 'minRemainingShelfLifeDays', 'patientCohortNote', 'floorUnitPrice', 'freightFloorUsd', 'Northwind'];

function register(store) {
  const defs = new Map();
  SiteActions.registerActions({ register: (definition) => defs.set(definition.name, definition) }, store);
  return defs;
}

function solveInsulin() {
  const d = new ColdRelayDesk();
  d.setMandate({ ...SCENARIO_PRESETS.insulin400, patientCohortNote: 'Oncology ward B', clinicName: 'Northwind Clinic' });
  d.ingestSupplierBundle(NORDIC_BUNDLE);
  d.ingestSupplierBundle(MERIDIAN_BUNDLE);
  d.ingestCarrierQuotes(CARRIER_QUOTES);
  return d;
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
  assert.ok(summary.paretoCount >= 1);

  const json = JSON.stringify(summary);
  assert.ok(!json.includes('floorUnitPrice'));
  assert.ok(!json.includes('freightFloorUsd'));

  const full = d.getLastResult();
  assert.equal(full.feasible, true);
  assert.ok(full.nashWinner, 'a Nash winner exists');
  assert.deepEqual([...full.nashWinner.hubs].sort(), ['meridian', 'nordic'], 'the winner is a two-hub split');
  const solos = full.candidates.filter((candidate) => candidate.hubs.length === 1);
  assert.ok(solos.length > 0, 'solo coalitions were considered');
  for (const solo of solos) {
    assert.equal(solo.dominated, true, `${solo.coalitionId} must be dominated by the split`);
  }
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
