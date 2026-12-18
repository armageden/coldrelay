import test from 'node:test';
import assert from 'node:assert/strict';

import { checkDeskOutcome, parseCaptureArgs } from '../scripts/capture-screenshots.mjs';

test('parseCaptureArgs defaults to the production desk and assets/screenshots', () => {
  const args = parseCaptureArgs([]);
  assert.equal(args.deskUrl, 'https://coldrelay-desk.pages.dev');
  assert.equal(args.local, false);
  assert.match(args.outDir, /assets\/screenshots$/);
});

test('parseCaptureArgs supports --local, --base, and --out', () => {
  const local = parseCaptureArgs(['--local']);
  assert.equal(local.local, true);
  assert.equal(local.deskUrl, 'http://127.0.0.2:8080');
  const custom = parseCaptureArgs(['--base', 'https://example.test', '--out', '/tmp/shots']);
  assert.equal(custom.deskUrl, 'https://example.test');
  assert.equal(custom.outDir, '/tmp/shots');
  assert.throws(() => parseCaptureArgs(['--bogus']), /unknown argument/);
  assert.throws(() => parseCaptureArgs(['--base']), /needs a URL/);
});

test('checkDeskOutcome accepts the verified Insulin result and rejects drift', () => {
  const good = {
    status: 'Coalition feasible: nordic + meridian.',
    breakdown: 'Nash-style pick nordic + meridian via CR-MILKRUN-28 250 × NB-INS-01 ... Landed cost $4,199.06 · shelf-life 67 d',
    delta: 'vs best solo (nordic): −$1,388.92 landed cost, +20 d shelf-life',
  };
  assert.deepEqual(checkDeskOutcome(good), []);
  assert.ok(checkDeskOutcome({ ...good, status: 'No peer offers collected' }).some((error) => error.includes('feasible')));
  assert.ok(checkDeskOutcome({ ...good, breakdown: 'Landed cost $4,299.06' }).some((error) => error.includes('4,199.06')));
  assert.ok(checkDeskOutcome({ ...good, delta: 'vs best solo: −$100.00' }).some((error) => error.includes('1,388.92')));
  assert.ok(checkDeskOutcome({ ...good, delta: '−$1,388.92 landed cost' }).some((error) => error.includes('+20 d')));
});
