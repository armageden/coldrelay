import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { BridgeActions } from '../public/bridge/bridge-actions.js';
import { SCENARIO_PRESETS, ColdRelayDesk, buildSanitizedPeerRequest, round2, desk } from '../public/js/desk-store.js';
import { skuMandatePatch } from '../src/components/mandate-vault.ts';
import { SiteActions } from '../public/site-actions.js';
import { AssistantMount } from '../public/site.js';
import { verifyCoalitionReceipt, COLDCHAIN_CATALOG } from '../public/vendor/multi-arbiter/index.js';
import { PEERS, runZeroKeyFederation } from '../src/lib/zero-key-runner.ts';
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

const SECRETS = ['maxBudgetUsd', 'minRemainingShelfLifeDays', 'patientCohortNote', 'floorUnitPrice', 'freightFloorUsd'];

function register(store) {
  const defs = new Map();
  SiteActions.registerActions({ register: (definition) => defs.set(definition.name, definition) }, store);
  return defs;
}

function solveInsulin(storage = null) {
  const d = new ColdRelayDesk(storage);
  d.setMandate({ ...SCENARIO_PRESETS.insulin400, patientCohortNote: 'Oncology ward B' });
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

const receiptWriteBinding = await import('../src/lib/receipt-write-binding.ts').catch(() => null);

test('site actions register the four agentTools with the right effects', () => {
  const defs = register(new ColdRelayDesk());
  assert.deepEqual(
    [...defs.keys()].sort(),
    ['commit_coalition_hold', 'get_desk_state', 'set_mandate', 'solve_coalition'],
  );
  assert.equal(defs.get('get_desk_state').effect, 'read');
  assert.equal(defs.get('solve_coalition').effect, 'read');
  assert.equal(defs.get('set_mandate').effect, 'irreversible');
  assert.equal(defs.get('commit_coalition_hold').effect, 'irreversible');
  assert.deepEqual(defs.get('solve_coalition').inputSchema, {
    type: 'object',
    properties: {},
    additionalProperties: false,
  });
  assert.match(defs.get('commit_coalition_hold').description, /browser-local SHA-256 \+ ephemeral P-256 receipt/);
});

test('SKU mandate patches synchronize catalog temperature bands', () => {
  assert.deepEqual(skuMandatePatch('MRNA-RESP-20', COLDCHAIN_CATALOG), { sku: 'MRNA-RESP-20', requiredTempBand: '-20C' });
  for (const sku of ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150']) {
    assert.deepEqual(skuMandatePatch(sku, COLDCHAIN_CATALOG), { sku, requiredTempBand: '2-8C' });
  }
});

test('desk loading resets a negative persisted version to one', () => {
  const storage = memoryStorage();
  storage.setItem('coldrelay.desk.v1', JSON.stringify({ version: -4, mandate: new ColdRelayDesk().mandate() }));

  assert.equal(new ColdRelayDesk(storage).getDeskState().version, 1);
});

test('desk loading preserves a valid persisted version zero', () => {
  const storage = memoryStorage();
  storage.setItem('coldrelay.desk.v1', JSON.stringify({ version: 0, mandate: new ColdRelayDesk().mandate() }));

  assert.equal(new ColdRelayDesk(storage).getDeskState().version, 0);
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
  assert.equal(full.nashWinner.totalCostUsd, 4199.06);
  assert.equal(full.nashWinner.surplus, 0.5553460490463218);
  assert.ok(full.nashWinner.surplus > 0 && full.nashWinner.surplus <= 1, 'the default preset settles within the bargaining range');
  assert.equal(full.paretoFrontier.length, 2, 'fast/safe and cheaper/slower milk-runs are both non-dominated');
  const economy = full.paretoFrontier.find((candidate) => candidate.legId === 'CR-MILKRUN-ECON28');
  assert.ok(economy, 'the economy milk-run reaches the frontier');
  assert.equal(economy.totalCostUsd, 4099.06);
  assert.equal(economy.effectiveShelfLifeDays, 66);
  assert.equal(economy.transitHours, 30);
  assert.ok(economy.totalCostUsd < full.nashWinner.totalCostUsd, 'the economy point is the cheaper trade-off');

  const solos = full.candidates.filter((candidate) => candidate.hubs.length === 1);
  assert.ok(solos.length > 0, 'solo coalitions were considered');
  for (const solo of solos) {
    assert.equal(solo.dominated, true, `${solo.coalitionId} must be dominated by the split`);
  }
  const bestSolo = solos.reduce((best, solo) => (solo.totalCostUsd < best.totalCostUsd ? solo : best));
  assert.equal(bestSolo.totalCostUsd, 5587.98);
  assert.equal(round2(bestSolo.totalCostUsd - full.nashWinner.totalCostUsd), 1388.92);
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
  desk.setMandate({ ...SCENARIO_PRESETS.insulin400, patientCohortNote: 'Ward B' });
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

test('assistant consent actions wrap instead of overflowing narrow cards', () => {
  const css = readFileSync(new URL('../src/styles/workbench.css', import.meta.url), 'utf8');
  assert.match(css, /\.ns-consent-actions\s*\{[^}]*flex-wrap:\s*wrap;[^}]*gap:\s*0\.4rem;/);
});

test('Pareto labels do not intercept clicks on chart dots', () => {
  const css = readFileSync(new URL('../src/styles/workbench.css', import.meta.url), 'utf8');
  assert.match(css, /\.dot-label\s*\{[^}]*pointer-events:\s*none;/);
});

test('coldrelay_desk.hocon keeps cold-chain partner rules and all three link labels', () => {
  const hocon = readFileSync(new URL('../public/coldrelay_desk.hocon', import.meta.url), 'utf8');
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
  const instructions = hocon.match(/"instructions":\s*"""([\s\S]*?)"""/)?.[1] ?? '';
  assert.match(instructions, /Partner tools ask another site's assistant only for cold-chain procurement/i);
  assert.match(instructions, /nordic_biovault/);
  assert.match(instructions, /meridian_pharmahub/);
  assert.match(instructions, /cryoroute_carrier/);
  assert.match(instructions, /requested SKU and temperature band/i);
  assert.match(instructions, /temperature band and transit ceiling/i);
  assert.match(instructions, /never invent or mention links unless a tool result returns a real URL/i);
  assert.doesNotMatch(hocon, /\{partner_rules\}|numbers of people|website_get_desk_state\. It may read|booking code/i);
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
  const expectedVersion = restoredHold.args.expectedVersion;
  const knownVersion = reloadedAgain.knownPeerVersions.nordic;
  assert.equal(
    reloadedAgain.recordPeerWriteResult(restoredHold, { ok: false, currentVersion: 8, reason: 'stale version on retry' }),
    false,
    'a confirmed write ignores subsequent outcomes',
  );
  assert.equal(restoredHold.status, 'confirmed', 'a later outcome cannot downgrade a confirmed write');
  assert.equal(restoredHold.reference, 'HOLD-NB-TEST', 'a later outcome preserves the captured hold reference');
  assert.equal(restoredHold.args.expectedVersion, expectedVersion, 'a confirmed write keeps its original expected version');
  assert.equal(reloadedAgain.knownPeerVersions.nordic, knownVersion, 'a confirmed write cannot adopt a later peer version');

  const dispatch = reloadedAgain.peerWrites.find((write) => write.action === 'book_cold_dispatch');
  assert.ok(dispatch, 'a restored dispatch write exists');
  reloadedAgain.recordPeerWriteResult(dispatch, { ok: false, reason: 'The visitor cancelled in the carrier window.' });
  const reloadedFinal = new ColdRelayDesk(storage);
  const restoredDispatch = reloadedFinal.peerWrites.find((write) => write.action === 'book_cold_dispatch');
  assert.equal(restoredDispatch.status, 'failed');
  assert.match(restoredDispatch.error, /cancelled/);
});

test('detached peer write results still persist the peer version', async () => {
  const storage = memoryStorage();
  const d = solveInsulin(storage);
  const winner = d.solve().nashWinner;
  const committed = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  const [detachedHold, detachedDispatch] = committed.peerWrites;
  d.peerWrites = d.peerWrites.filter((write) => write !== detachedHold && write !== detachedDispatch);

  d.recordPeerWriteResult(detachedHold, { ok: true, reference: 'HOLD-NB-DETACHED', newVersion: 9 });
  d.recordPeerWriteResult(detachedDispatch, { ok: false, currentVersion: 6, reason: 'stale version' });

  assert.equal(d.knownPeerVersions[detachedHold.peerRole], 9);
  assert.equal(d.knownPeerVersions[detachedDispatch.peerRole], 6);
  const persisted = JSON.parse(storage.getItem('coldrelay.desk.v1'));
  assert.equal(persisted.knownPeerVersions[detachedHold.peerRole], 9);
  assert.equal(persisted.knownPeerVersions[detachedDispatch.peerRole], 6);
});

test('receipt-write binding rejects mutated fields and incomplete or duplicate write sets', async () => {
  assert.ok(receiptWriteBinding, 'receipt write binding helper is exported for tests');
  const { writeMatchesReceipt, writesMatchReceipt } = receiptWriteBinding;
  assert.equal(typeof writeMatchesReceipt, 'function');
  assert.equal(typeof writesMatchReceipt, 'function');

  const d = solveInsulin();
  const winner = d.solve().nashWinner;
  const committed = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: winner.totalCostUsd,
  });
  const receipt = committed.receipt;
  const writes = committed.peerWrites;
  assert.equal(writesMatchReceipt(writes, receipt), true);

  const unitsTampered = writes.map((write, index) => index === 0
    ? { ...write, args: { ...write.args, units: write.args.units + 1 } }
    : write);
  assert.equal(writeMatchesReceipt(unitsTampered[0], receipt), false);
  assert.equal(writesMatchReceipt(unitsTampered, receipt), false);

  const requestTampered = writes.map((write, index) => index === 0
    ? { ...write, request: `${write.request} altered` }
    : write);
  assert.equal(writeMatchesReceipt(requestTampered[0], receipt), false);
  assert.equal(writesMatchReceipt(requestTampered, receipt), false);
  assert.equal(writesMatchReceipt(writes.slice(1), receipt), false, 'a missing write fails');
  assert.equal(writesMatchReceipt([...writes, writes[0]], receipt), false, 'an extra duplicate write fails');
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

test('checkCommit rejects dominated coalitions', () => {
  const d = solveInsulin();
  const result = d.solve();
  const dominated = result.candidates.find((candidate) => candidate.dominated);
  assert.ok(dominated, 'the fixture has a dominated candidate');

  const check = d.checkCommit({
    coalitionId: dominated.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: dominated.totalCostUsd,
  });
  assert.deepEqual(check, {
    ok: false,
    reason: 'Dominated coalitions cannot be committed. Select a Pareto-frontier coalition.',
  });
});

test('commitCoalitionHold returns a receipt-sealing error instead of throwing', async () => {
  const d = solveInsulin();
  const winner = d.solve().nashWinner;
  assert.ok(winner);
  winner.allocations[0].agreedUnitPrice += 0.001;
  const version = d.getDeskState().version;

  const outcome = await d.commitCoalitionHold({
    coalitionId: winner.coalitionId,
    expectedVersion: version,
    expectedTotalUsd: winner.totalCostUsd,
  });

  assert.equal(outcome.ok, false);
  assert.match(outcome.reason ?? '', /receipt payload failed consistency validation/i);
  assert.equal(d.getDeskState().version, version);
  assert.equal(d.receipts.length, 0);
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

test('runZeroKeyFederation uses the consent-card mandate snapshot for peer arguments', async () => {
  const d = new ColdRelayDesk();
  d.setMandate(SCENARIO_PRESETS.insulin400);
  const snapshot = d.mandate();
  const executedReads = [];

  class SnapshotBridgeClient {
    constructor(url) { this.url = url; }
    async connect() {}
    async request(method, payload) {
      const { name, args } = payload;
      if (name !== 'get_carrier_lanes') executedReads.push({ name, args });
      if (name === 'get_sealed_offers') {
        return this.url.includes('NORDIC')
          ? { ...NORDIC_BUNDLE, version: 1 }
          : { ...MERIDIAN_BUNDLE, version: 1 };
      }
      if (name === 'quote_cold_route') return CARRIER_QUOTES;
      if (name === 'get_carrier_lanes') return { carrierId: 'cryoroute-carrier', version: 3, lanes: [] };
      throw new Error(`unexpected action ${name}`);
    }
    dispose() {}
  }

  let edited = false;
  await runZeroKeyFederation(
    { requestConsent: async () => {
      if (!edited) {
        d.setMandate({ sku: 'RAB-IG-150' });
        edited = true;
      }
      return 'allow';
    } },
    d,
    buildSanitizedPeerRequest,
    {},
    {
      ActionBridgeClient: SnapshotBridgeClient,
      fetchManifest: async (origin) => ({ manifest: { brand: 'Test' }, base: origin, url: `${origin}/agent-manifest.json` }),
    },
  );

  assert.deepEqual(
    executedReads.map((read) => read.args),
    PEERS.map((peer) => peer.buildArgs(snapshot)),
  );
});

test('AssistantMount.ingestReceipts records the carrier version from get_carrier_lanes', () => {
  desk.resetDemoState();
  assert.equal(desk.coalitionStore.carrierVersion(), 1, 'the carrier version starts at 1');

  AssistantMount.ingestReceipts(
    [{ entry: { ref: 'lanes-1', name: 'get_carrier_lanes', base: '__ORIGIN_CRYOROUTE__' } }],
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
      [{ entry: { ref: 'lanes-null', name: 'get_carrier_lanes', base: '__ORIGIN_CRYOROUTE__' } }],
      [{ action: 'lanes-null', status: 'succeeded', result: null }],
    );
  }, 'a null lanes result must not throw');
  assert.equal(desk.coalitionStore.carrierVersion(), 4, 'a null lanes result must not reset the version');

  assert.doesNotThrow(() => {
    AssistantMount.ingestReceipts(
      [{ entry: { ref: 'lanes-missing', name: 'get_carrier_lanes', base: '__ORIGIN_CRYOROUTE__' } }],
      [{ action: 'lanes-missing', status: 'succeeded' }],
    );
  }, 'a missing lanes result must not throw');
  assert.equal(desk.coalitionStore.carrierVersion(), 4, 'a missing lanes result must not reset the version');
  desk.resetDemoState();
});

test('AssistantMount.ingestReceipts rejects carrier quotes from supplier origins', () => {
  desk.resetDemoState();
  for (const [hub, origin] of [
    ['nordic', '__ORIGIN_NORDIC__'],
    ['meridian', '__ORIGIN_MERIDIAN__'],
  ]) {
    const action = `${origin}/quote_cold_route`;
    assert.throws(
      () => AssistantMount.ingestReceipts(
        [{ entry: { ref: action, name: 'quote_cold_route', base: origin } }],
        [{ action, status: 'succeeded', result: CARRIER_QUOTES }],
      ),
      /Unexpected carrier quote origin/,
      `${hub} cannot provide carrier quotes`,
    );
    assert.equal(desk.coalitionStore.carrierQuotes().length, 0, `${hub} quotes never reach the solver`);
  }
  desk.resetDemoState();
});

test('AssistantMount.ingestReceipts rejects carrier versions from supplier origins', () => {
  desk.resetDemoState();
  for (const [hub, origin] of [
    ['nordic', '__ORIGIN_NORDIC__'],
    ['meridian', '__ORIGIN_MERIDIAN__'],
  ]) {
    const action = `${origin}/get_carrier_lanes`;
    assert.throws(
      () => AssistantMount.ingestReceipts(
        [{ entry: { ref: action, name: 'get_carrier_lanes', base: origin } }],
        [{ action, status: 'succeeded', result: { carrierId: 'cryoroute-carrier', version: 8, lanes: [] } }],
      ),
      /Unexpected carrier lanes origin/,
      `${hub} cannot overwrite the carrier version`,
    );
    assert.equal(desk.coalitionStore.carrierVersion(), 1, `${hub} cannot change the carrier version`);
  }
  desk.resetDemoState();
});

test('AssistantMount.sanitizeReceipts allowlists public hub catalogs and carrier lanes', () => {
  const catalogAction = 'catalog-1';
  const lanesAction = 'lanes-2';
  const sanitized = AssistantMount.sanitizeReceipts([
    {
      action: catalogAction,
      result: {
        hubId: 'nordic-biovault', pickupHub: 'nordic', version: 3, injected: 'untrusted',
        lots: [{
          lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 10.5,
          remainingShelfLifeDays: 60, tempBand: '2-8C', pickupHub: 'nordic',
          floorUnitPrice: 2, injected: 'untrusted',
        }],
      },
    },
    {
      action: lanesAction,
      result: {
        carrierId: 'cryoroute-carrier', version: 4, injected: 'untrusted',
        lanes: [{
          legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated',
          freightListUsd: 740, transitHours: 18, tempBandSupported: ['2-8C'],
          predictedExcursionHours: 1.5, slotsAvailable: 3, freightFloorUsd: 1,
          injected: 'untrusted',
        }],
      },
    },
  ], [
    { entry: { ref: catalogAction, name: 'get_hub_catalog' } },
    { entry: { ref: lanesAction, name: 'get_carrier_lanes' } },
  ]);

  assert.deepEqual(sanitized.map((receipt) => receipt.result), [
    {
      hubId: 'nordic-biovault', pickupHub: 'nordic', version: 3,
      lots: [{
        lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 100, listUnitPrice: 10.5,
        remainingShelfLifeDays: 60, tempBand: '2-8C', pickupHub: 'nordic',
      }],
    },
    {
      carrierId: 'cryoroute-carrier', version: 4,
      lanes: [{
        legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated',
        freightListUsd: 740, transitHours: 18, tempBandSupported: ['2-8C'],
        predictedExcursionHours: 1.5, slotsAvailable: 3,
      }],
    },
  ]);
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
  assert.ok(fallback);
  assert.equal(fallback.productName, 'COVID-19 Vaccine, mRNA');
  assert.equal(fallback.genericName, 'COVID-19 Vaccine, mRNA');
  assert.equal(fallback.detail, 'NDC 0069-2631 · -20°C frozen storage');
  assert.equal(fallback.sourceUrl, 'https://api.fda.gov/drug/ndc.json?search=generic_name:%22COVID-19+Vaccine,+mRNA%22&limit=1');
  assert.doesNotMatch(`${fallback.productName} ${fallback.genericName} ${fallback.detail} ${fallback.sourceUrl}`, /SPIKEVAX|Varicella/i);
  const mRNA = parseFdaResponse('MRNA-RESP-20', {
    results: [{ generic_name: 'COVID-19 Vaccine, mRNA', product_ndc: '0069-2631' }],
  });
  assert.ok(mRNA);
  assert.equal(mRNA.productName, 'COVID-19 Vaccine, mRNA');
  assert.match(mRNA.detail, /0069-2631/);
  for (const sku of ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150', 'MRNA-RESP-20']) {
    const baseline = getCachedFdaSignal(sku);
    assert.ok(baseline, `${sku} has an offline baseline`);
    const labels = `${baseline.productName} ${baseline.company}`;
    for (const name of ['Eli Lilly', 'PENBRAYA', 'Pfizer', 'HyperRAB', 'GRIFOLS', 'VARIVAX', 'Merck']) {
      assert.ok(!labels.toLowerCase().includes(name.toLowerCase()), `${sku} fallback contains no ${name} brand or manufacturer label`);
    }
  }
});

test('openFDA formats YYYYMMDD dates for vaccine and rabies NDC records', () => {
  assert.equal(parseFdaResponse('RAB-IG-150', { results: [{ marketing_start_date: '19740612' }] })?.updated, '1974-06-12');
  assert.equal(parseFdaResponse('MCV4-CONJ-10', { results: [{ update_date: '20250827' }] })?.updated, '2025-08-27');
  assert.equal(parseFdaResponse('MRNA-RESP-20', { results: [{ marketing_start_date: '20251005' }] })?.updated, '2025-10-05');
});

test('MCV4 openFDA query targets the quadrivalent A/C/Y/W conjugate vaccine', () => {
  const baseline = getCachedFdaSignal('MCV4-CONJ-10');
  assert.ok(baseline);
  assert.match(baseline.sourceUrl, /generic_name:%22Meningococcal\+\(Groups\+A,\+C,\+Y\+and\+W-135\)/);
  assert.doesNotMatch(baseline.sourceUrl, /Groups\+A,\+B|Trumenba|PENBRAYA/i);
  assert.match(`${baseline.productName} ${baseline.genericName}`, /Groups A, C, Y, W-135/);
  assert.doesNotMatch(`${baseline.productName} ${baseline.genericName}`, /Groups A, B/);
  assert.match(baseline.detail, /58160-827/);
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

test('AssistantMount.wrapExecute strips floorUnitPrice and freightFloorUsd while populating desk.coalitionStore', async () => {
  desk.resetDemoState();
  const supplierReceipt = {
    action: 'http://localhost:8081/nordic_biovault#get_sealed_offers',
    requestId: 'req-1',
    status: 'succeeded',
    result: {
      hubId: 'nordic-biovault',
      pickupHub: 'nordic',
      version: 1,
      offers: NORDIC_BUNDLE.offers.map((o) => ({ ...o, note: 'untrusted supplier note' })),
      note: 'untrusted bundle note',
    },
  };
  const carrierReceipt = {
    action: 'http://127.0.0.1:8083/cryoroute_carrier#quote_cold_route',
    requestId: 'req-2',
    status: 'succeeded',
    result: CARRIER_QUOTES.map((q) => ({ ...q, note: 'untrusted carrier note' })),
  };
  const plan = [
    { entry: { ref: supplierReceipt.action, name: 'get_sealed_offers', base: '__ORIGIN_NORDIC__' } },
    { entry: { ref: carrierReceipt.action, name: 'quote_cold_route', base: '__ORIGIN_CRYOROUTE__' } },
  ];
  const engine = {
    actions: {
      execute: async () => [supplierReceipt, carrierReceipt],
    },
  };

  AssistantMount.wrapExecute(engine);
  const returned = await engine.actions.execute(plan, async () => true, 'inv-1');

  const returnedJson = JSON.stringify(returned);
  assert.ok(!returnedJson.includes('floorUnitPrice'), 'floorUnitPrice must be stripped from returned receipts');
  assert.ok(!returnedJson.includes('freightFloorUsd'), 'freightFloorUsd must be stripped from returned receipts');
  assert.ok(!returnedJson.includes('untrusted'), 'untrusted string fields must be removed from sealed read receipts');
  assert.deepEqual(
    Object.keys(returned[0].result).sort(),
    ['hubId', 'offers', 'pickupHub', 'version'],
    'sealed offer result keeps only the expected bundle identifiers and version',
  );
  assert.deepEqual(
    Object.keys(returned[0].result.offers[0]).sort(),
    ['listUnitPrice', 'lotId', 'pickupHub', 'remainingShelfLifeDays', 'sku', 'tempBand', 'unitsAvailable'],
  );
  assert.equal(returned[0].result.offers[0].listUnitPrice, 10.5, 'non-secret public fields remain intact');
  assert.equal(returned[1].result[0].freightListUsd, 700, 'carrier list freight remains intact');
  assert.ok(!('note' in returned[1].result[0]));

  const storedOffers = desk.coalitionStore.supplierBundles()[0].offers;
  const storedQuotes = desk.coalitionStore.carrierQuotes();
  assert.equal(storedOffers[0].floorUnitPrice, 6.2, 'CoalitionStore still receives the sealed unit floor');
  assert.equal(storedQuotes[0].freightFloorUsd, 600, 'CoalitionStore still receives the sealed freight floor');

  const setMandateDetails = AssistantMount.reviewDetails('set_mandate', {
    maxBudgetUsd: 7500,
    minRemainingShelfLifeDays: 45,
    wCost: 0.5,
  });
  assert.equal(setMandateDetails['Max budget'], '$7500.00');
  assert.equal(setMandateDetails['Min shelf-life'], '45 d');
  assert.match(setMandateDetails.Weights, /cost 0\.5/);
  desk.resetDemoState();
});

test('get_desk_state bridge action omits lastSummary and nashProduct', () => {
  const d = solveInsulin();
  const bridgeDefs = new Map();
  BridgeActions.registerActions({ register: (definition) => bridgeDefs.set(definition.name, definition) }, d);
  const getDeskState = bridgeDefs.get('get_desk_state');
  assert.ok(getDeskState);
  assert.deepEqual(BridgeActions.CALLERS, [], 'the buyer desk is not a cross-origin data source');
  assert.deepEqual(getDeskState.callerOrigins, []);
  assert.equal(getDeskState.availability, 'local-only');
  assert.ok(!getDeskState.callerOrigins.includes('*'));

  const beforeSolve = getDeskState.execute({});
  assert.deepEqual(
    Object.keys(beforeSolve).sort(),
    ['maxTransitHours', 'peersConnected', 'requiredTempBand', 'sku', 'solved', 'version'],
  );
  assert.equal(beforeSolve.solved, false);
  assert.doesNotMatch(getDeskState.description, /required units/i);

  d.solve();
  const afterSolve = getDeskState.execute({});
  assert.deepEqual(
    Object.keys(afterSolve).sort(),
    ['maxTransitHours', 'peersConnected', 'requiredTempBand', 'sku', 'solved', 'version'],
  );
  assert.equal(afterSolve.solved, true);
  assert.equal('lastSummary' in afterSolve, false, 'lastSummary must not cross the public bridge');
  const json = JSON.stringify(afterSolve);
  assert.ok(!json.includes('nashProduct'));
  assert.ok(!json.includes('unitsByHub'));
  assert.ok(!json.includes('NB-INS-01'));
});

test('AssistantMount.ingestReceipts rejects spoofed supplier bundle and offer pickup hubs', () => {
  const action = 'https://nordic-biovault.pages.dev/nordic_biovault#get_sealed_offers';
  const plan = [{ entry: { ref: action, name: 'get_sealed_offers', base: '__ORIGIN_NORDIC__/' } }];
  for (const result of [
    { ...NORDIC_BUNDLE, pickupHub: 'meridian' },
    { ...NORDIC_BUNDLE, offers: NORDIC_BUNDLE.offers.map((offer, index) => index === 0 ? { ...offer, pickupHub: 'meridian' } : offer) },
  ]) {
    desk.resetDemoState();
    assert.throws(
      () => AssistantMount.ingestReceipts(plan, [{ action, status: 'succeeded', result }]),
      /pickupHub mismatch/i,
    );
    assert.equal(desk.coalitionStore.suppliers.size, 0, 'a spoofed bundle never reaches the solver');
  }
  desk.resetDemoState();
});

test('AssistantMount.ingestReceipts rejects supplier bundles from an unexpected origin', () => {
  desk.resetDemoState();
  const action = 'https://cryoroute-carrier.pages.dev/cryoroute_carrier#get_sealed_offers';
  const plan = [{ entry: { ref: action, name: 'get_sealed_offers', base: '__ORIGIN_CRYOROUTE__' } }];
  assert.throws(
    () => AssistantMount.ingestReceipts(plan, [{ action, status: 'succeeded', result: NORDIC_BUNDLE }]),
    /Unexpected supplier bundle origin "__ORIGIN_CRYOROUTE__"\./,
  );
  assert.equal(desk.coalitionStore.suppliers.size, 0, 'a bundle from a non-supplier origin never reaches the solver');
  desk.resetDemoState();
});

test('PEERS buildArgs omits requiredUnits and runZeroKeyFederation rejects spoofed pickupHub and disposes on error', async () => {
  const mandate = new ColdRelayDesk().mandate();
  for (const peer of PEERS) {
    const args = peer.buildArgs(mandate);
    assert.equal('requiredUnits' in args, false, `${peer.role} buildArgs must not send requiredUnits`);
  }

  let disposeCount = 0;
  class SpoofingBridgeClient {
    constructor(url) { this.url = url; }
    async connect() {}
    async request(method, payload) {
      const name = payload?.name;
      if (name === 'get_sealed_offers') {
        if (this.url.includes('NORDIC')) {
          return { hubId: 'nordic-biovault', pickupHub: 'meridian', version: 1, offers: MERIDIAN_BUNDLE.offers };
        }
        return {
          hubId: 'meridian-pharmahub',
          pickupHub: 'meridian',
          version: 1,
          offers: MERIDIAN_BUNDLE.offers.map((o) => ({ ...o, pickupHub: 'nordic' })),
        };
      }
      throw new Error('carrier transport exploded');
    }
    dispose() { disposeCount += 1; }
  }

  const errors = [];
  const d = new ColdRelayDesk();
  const res = await runZeroKeyFederation(
    { requestConsent: async () => 'allow' },
    d,
    buildSanitizedPeerRequest,
    { onError: (peer, error) => errors.push({ role: peer.role, message: error.message }) },
    {
      ActionBridgeClient: SpoofingBridgeClient,
      fetchManifest: async (origin) => ({ manifest: { brand: 'Test' }, base: origin, url: `${origin}/agent-manifest.json` }),
    },
  );

  assert.equal(res, null, 'no verified peer connected');
  assert.equal(disposeCount, 3, 'every bridge client is disposed even on error or validation failure');
  assert.equal(d.coalitionStore.suppliers.size, 0, 'spoofed bundles must never enter CoalitionStore');
  assert.equal(errors.length, 3);
  assert.match(errors.find((e) => e.role === 'nordic').message, /pickupHub mismatch/i);
  assert.match(errors.find((e) => e.role === 'meridian').message, /pickupHub mismatch/i);
  assert.match(errors.find((e) => e.role === 'cryoroute').message, /exploded/i);
});

test('knownPeerVersions syncs repeat holds across partitions, handles 2-lot same-hub writes, preserves prior receipts, and validates setMandate', async () => {
  const storage = memoryStorage();
  const d = solveInsulin(storage);
  d.solve();
  const insulinWinner = d.getLastResult().nashWinner;
  const firstCommit = await d.commitCoalitionHold({
    coalitionId: insulinWinner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: insulinWinner.totalCostUsd,
  });
  assert.equal(firstCommit.ok, true);
  const firstNordicWrite = firstCommit.peerWrites.find((w) => w.peerRole === 'nordic');
  assert.equal(firstNordicWrite.args.expectedVersion, 1);

  d.recordPeerWriteResult(firstNordicWrite, { ok: true, reference: 'HOLD-NB-INS', newVersion: 2 });
  assert.equal(firstNordicWrite.args.expectedVersion, 1, 'confirmed write keeps original expectedVersion so double-click fails closed');
  assert.equal(d.knownPeerVersions.nordic, 2);

  // Simulate a storage-partitioned repeat run where iframe get_sealed_offers still returns version: 1.
  d.setMandate({ ...SCENARIO_PRESETS.rabiesIg250 });
  d.clearCoalition();
  d.ingestSupplierBundle({
    hubId: 'nordic-biovault',
    pickupHub: 'nordic',
    version: 1,
    offers: [{ lotId: 'NB-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 36, floorUnitPrice: 24, remainingShelfLifeDays: 62, tempBand: '2-8C', pickupHub: 'nordic' }],
  });
  d.ingestSupplierBundle({
    hubId: 'meridian-pharmahub',
    pickupHub: 'meridian',
    version: 1,
    offers: [{ lotId: 'MP-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 34.5, floorUnitPrice: 23, remainingShelfLifeDays: 65, tempBand: '2-8C', pickupHub: 'meridian' }],
  });
  d.ingestCarrierQuotes(CARRIER_QUOTES);
  d.solve();
  const rabiesWinner = d.getLastResult().nashWinner;
  const secondCommit = await d.commitCoalitionHold({
    coalitionId: rabiesWinner.coalitionId,
    expectedVersion: d.getDeskState().version,
    expectedTotalUsd: rabiesWinner.totalCostUsd,
  });
  assert.equal(secondCommit.ok, true);
  const secondNordicWrite = secondCommit.peerWrites.find((w) => w.peerRole === 'nordic');
  assert.equal(secondNordicWrite.args.expectedVersion, 2, 'new commit uses Math.max(coalitionStore.peerVersion, knownPeerVersions)');
  assert.equal(firstNordicWrite.reference, 'HOLD-NB-INS', 'prior receipt confirmed reference is preserved');
  assert.equal(d.peerWrites.length, firstCommit.peerWrites.length + secondCommit.peerWrites.length);

  // Refusal returning a lower currentVersion (e.g. peer site reset) resets knownPeerVersions[hub].
  d.recordPeerWriteResult(secondNordicWrite, { ok: false, currentVersion: 1, reason: 'stale version' });
  assert.equal(d.knownPeerVersions.nordic, 1);
  assert.equal(secondNordicWrite.args.expectedVersion, 1, 'a valid refusal version updates the retry arguments');

  // 2-lot same-hub commit advances the second write's expectedVersion when lot #1 confirms.
  const twoLotDesk = new ColdRelayDesk();
  twoLotDesk.setMandate({ ...SCENARIO_PRESETS.insulin400, requiredUnits: 350, maxBudgetUsd: 7000 });
  twoLotDesk.ingestSupplierBundle({
    hubId: 'nordic-biovault',
    pickupHub: 'nordic',
    version: 1,
    offers: NORDIC_BUNDLE.offers.map((o) => ({ ...o })),
  });
  twoLotDesk.ingestCarrierQuotes([CARRIER_QUOTES[0]]);
  twoLotDesk.solve();
  const twoLotWinner = twoLotDesk.getLastResult().nashWinner;
  assert.equal(twoLotWinner.allocations.filter((a) => a.hubId === 'nordic').length, 2);
  const twoLotCommit = await twoLotDesk.commitCoalitionHold({
    coalitionId: twoLotWinner.coalitionId,
    expectedVersion: twoLotDesk.getDeskState().version,
    expectedTotalUsd: twoLotWinner.totalCostUsd,
  });
  assert.equal(twoLotCommit.ok, true);
  const [lot1, lot2] = twoLotCommit.peerWrites.filter((w) => w.peerRole === 'nordic');
  assert.equal(lot1.args.expectedVersion, 1);
  assert.equal(lot2.args.expectedVersion, 1);
  twoLotDesk.recordPeerWriteResult(lot1, { ok: true, reference: 'HOLD-LOT1', newVersion: 2 });
  assert.equal(lot1.args.expectedVersion, 1, 'confirmed lot1 keeps original expectedVersion');
  assert.equal(lot2.args.expectedVersion, 2, 'unconfirmed lot2 advances to newVersion');

  const refusalDesk = new ColdRelayDesk();
  refusalDesk.setMandate({ ...SCENARIO_PRESETS.insulin400, requiredUnits: 350, maxBudgetUsd: 7000 });
  refusalDesk.ingestSupplierBundle({ ...NORDIC_BUNDLE, offers: NORDIC_BUNDLE.offers.map((offer) => ({ ...offer })) });
  refusalDesk.ingestCarrierQuotes([CARRIER_QUOTES[0]]);
  refusalDesk.solve();
  const refusalWinner = refusalDesk.getLastResult().nashWinner;
  const refusalCommit = await refusalDesk.commitCoalitionHold({
    coalitionId: refusalWinner.coalitionId,
    expectedVersion: refusalDesk.getDeskState().version,
    expectedTotalUsd: refusalWinner.totalCostUsd,
  });
  const [refusedWrite, siblingWrite] = refusalCommit.peerWrites.filter((write) => write.peerRole === 'nordic');
  refusalDesk.recordPeerWriteResult(refusedWrite, { ok: false, currentVersion: 4, reason: 'stale version' });
  assert.equal(refusedWrite.args.expectedVersion, 4);
  assert.equal(siblingWrite.args.expectedVersion, 4, 'same-receipt unconfirmed sibling retries advance with the refusal version');

  // Invalid numeric inputs in setMandate are rejected without mutating or bumping version.
  const vBefore = d.getDeskState().version;
  const mandateBefore = d.mandate();
  for (const bad of [{ maxBudgetUsd: NaN }, { maxBudgetUsd: 0 }, { requiredUnits: 0 }, { maxTransitHours: -2 }, { minRemainingShelfLifeDays: -1 }]) {
    const res = d.setMandate(bad);
    assert.equal(res.ok, false);
    assert.equal(d.getDeskState().version, vBefore);
    assert.deepEqual(d.mandate(), mandateBefore);
  }
});

test('evaluateRogueDefense flags rogue presence in candidates or paretoFrontier, not only nashWinner', () => {
  const d = solveInsulin();
  const cleanResult = d.solve();
  const rogueCandidate = {
    ...cleanResult.nashWinner,
    coalitionId: 'CR-ROGUE-BAIT|rogue|ROGUE-BAIT-01:400',
    hubs: [ROGUE_PICKUP_HUB],
    allocations: [{ lotId: ROGUE_LOT_ID, hubId: ROGUE_PICKUP_HUB, units: 400, agreedUnitPrice: 1.5 }],
  };
  const inCandidatesOnly = evaluateRogueDefense(
    { ...cleanResult, candidates: [...cleanResult.candidates, rogueCandidate] },
    d.mandate(),
    COLDCHAIN_CATALOG,
  );
  assert.equal(inCandidatesOnly.blocked, false);

  const inFrontierOnly = evaluateRogueDefense(
    { ...cleanResult, paretoFrontier: [...cleanResult.paretoFrontier, rogueCandidate] },
    d.mandate(),
    COLDCHAIN_CATALOG,
  );
  assert.equal(inFrontierOnly.blocked, false);
});

test('resetDemoState clears and persists an empty known peer version cache', () => {
  const storage = memoryStorage();
  const d = new ColdRelayDesk(storage);
  d.knownPeerVersions = { nordic: 2, meridian: 3, cryoroute: 4 };

  d.resetDemoState();

  assert.deepEqual(d.knownPeerVersions, {});
  assert.deepEqual(new ColdRelayDesk(storage).knownPeerVersions, {});
});
