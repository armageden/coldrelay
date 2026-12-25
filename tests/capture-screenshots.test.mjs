import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPTURE_POPUP_METRICS,
  checkDeskOutcome,
  checkPeerWindowCopy,
  computeFitScroll,
  parseCaptureArgs,
  visibilityErrors,
} from '../scripts/capture-screenshots.mjs';

test('parseCaptureArgs defaults to production and supports --local, --base, and --out', () => {
  const args = parseCaptureArgs([]);
  assert.equal(args.deskUrl, 'https://coldrelay-desk.pages.dev');
  assert.equal(args.local, false);
  assert.match(args.outDir, /assets\/screenshots$/);

  const local = parseCaptureArgs(['--local']);
  assert.equal(local.local, true);
  assert.equal(local.deskUrl, 'http://127.0.0.2:8080');
  const custom = parseCaptureArgs(['--base', 'https://example.test', '--out', '/tmp/shots']);
  assert.equal(custom.deskUrl, 'https://example.test');
  assert.equal(custom.outDir, '/tmp/shots');
  assert.throws(() => parseCaptureArgs(['--bogus']), /unknown argument/);
  assert.throws(() => parseCaptureArgs(['--base']), /needs a URL/);
});

test('checkDeskOutcome accepts the verified Insulin result with NADAC, both split lots, and the Best solo marker', () => {
  const good = {
    status: 'Coalition feasible: nordic + meridian.',
    breakdown: 'Nash-style pick nordic + meridian via CR-MILKRUN-28 250 × NB-INS-01 (nordic) @ $8.59 150 × MP-INS-01 (meridian) @ $9.04 Landed cost $4,199.06, shelf-life 67 d · Live CMS Medicaid NADAC retail reference: $6.09 / ML, effective 2026-12-23.',
    delta: 'vs best solo (nordic): −$1,388.92 landed cost, +20 d shelf-life',
    nadac: 'Live CMS NADAC · $6.09 / ML (as of 2026-12-23) INSULIN GLARGINE-YFGN U100 VL · NDC 83257001411',
    soloMarker: true,
  };
  assert.deepEqual(checkDeskOutcome(good), []);
  assert.ok(checkDeskOutcome({ ...good, status: 'No peer offers collected' }).some((error) => error.includes('feasible')));
  assert.ok(checkDeskOutcome({ ...good, breakdown: 'Landed cost $4,299.06' }).some((error) => error.includes('4,199.06')));
  assert.ok(checkDeskOutcome({ ...good, delta: 'vs best solo: −$100.00' }).some((error) => error.includes('1,388.92')));
  assert.ok(checkDeskOutcome({ ...good, delta: '−$1,388.92 landed cost' }).some((error) => error.includes('+20 d')));
  assert.ok(checkDeskOutcome({ ...good, nadac: 'Live CMS NADAC · $9.99 / ML' }).some((error) => error.includes('$6.09 / ML')));
  assert.ok(checkDeskOutcome({ ...good, soloMarker: false }).some((error) => error.includes('Best solo')));
  assert.ok(checkDeskOutcome({ ...good, breakdown: 'Landed cost $4,199.06 without the meridian lot' }).some((error) => error.includes('MP-INS-01')));
});

test('proof framing and peer-window helpers keep every screenshot element visible at 1440x900', () => {
  const framed = computeFitScroll({
    viewportHeight: 900,
    required: [
      { name: 'kpi strip', top: 359, bottom: 413 },
      { name: 'breakdown', top: 875, bottom: 1025 },
      { name: 'NADAC benchmark', top: 617, bottom: 757 },
    ],
  });
  assert.equal(framed, 141);
  assert.ok(framed <= 359 - 16, 'the KPI strip stays below the top margin');
  assert.ok(framed <= 617 - 16, 'the NADAC benchmark stays below the top margin');
  assert.equal(
    computeFitScroll({ viewportHeight: 900, required: [{ name: 'card', top: 100, bottom: 400 }] }),
    0,
  );
  assert.equal(computeFitScroll({ viewportHeight: 844, required: [] }), 0);

  const viewport = { width: 1440, height: 900 };
  assert.deepEqual(visibilityErrors({
    viewport,
    elements: [
      { name: 'kpi strip', rect: { top: 20, left: 20, width: 600, height: 50 } },
      { name: 'breakdown', rect: { top: 500, left: 20, width: 600, height: 200 } },
    ],
  }), []);
  const errors = visibilityErrors({
    viewport,
    elements: [
      { name: 'kpi strip', rect: { top: -40, left: 20, width: 600, height: 50 } },
      { name: 'breakdown', rect: { top: 800, left: 20, width: 600, height: 200 } },
      { name: 'NADAC benchmark', rect: null },
    ],
  });
  assert.ok(errors.some((error) => error.includes('kpi strip') && error.includes('top')));
  assert.ok(errors.some((error) => error.includes('breakdown') && error.includes('bottom')));
  assert.ok(errors.some((error) => error.includes('NADAC benchmark') && error.includes('missing')));

  const origin = 'https://nordic-biovault.pages.dev';
  const ok = {
    origin,
    text: `Nordic BioVault Supplier origin: ${origin} Isolated peer origin — irreversible hold executes on this host, not the desk Place this hold`,
  };
  assert.deepEqual(checkPeerWindowCopy(ok), []);
  assert.ok(checkPeerWindowCopy({ ...ok, text: 'Confirm this lot hold Place this hold' }).some((error) => error.includes(origin)));
  assert.ok(checkPeerWindowCopy({ ...ok, text: `Supplier origin: ${origin}` }).some((error) => error.includes('Isolated peer origin')));
  assert.equal(CAPTURE_POPUP_METRICS.width * CAPTURE_POPUP_METRICS.deviceScaleFactor, 1440);
  assert.equal(CAPTURE_POPUP_METRICS.height * CAPTURE_POPUP_METRICS.deviceScaleFactor, 900);
});
