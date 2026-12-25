import test from 'node:test';
import assert from 'node:assert/strict';

import { CarrierStore } from '../public/js/carrier-store.js';

test('idempotent dispatch retries require valid terms, floor, and version', () => {
  const store = new CarrierStore();
  const before = store.getState();
  const args = {
    legId: 'CR-NORDIC-28',
    agreedFreightUsd: 620,
    mandateHash: 'idem-guard-carrier',
    expectedVersion: before.version,
    expectedTotalUsd: 620,
  };
  const first = store.bookColdDispatch(args);
  assert.equal(first.ok, true);
  const currentVersion = store.getState().version;

  const legitimate = store.bookColdDispatch({ ...args, expectedVersion: before.version });
  assert.equal(legitimate.ok, true);
  assert.equal(legitimate.idempotent, true);
  const legitimateCurrent = store.bookColdDispatch({ ...args, expectedVersion: currentVersion });
  assert.equal(legitimateCurrent.ok, true);
  assert.equal(legitimateCurrent.idempotent, true);

  const rejected = [
    ['bogus version', { ...args, expectedVersion: 999 }],
    ['bogus total', { ...args, expectedTotalUsd: 999999 }],
    ['null resolved floor', { ...args, resolvedFloor: null }],
    ['wrong leg', { ...args, legId: 'CR-MILKRUN-ECON28', expectedVersion: currentVersion, expectedTotalUsd: 620 }],
    ['wrong freight', { ...args, agreedFreightUsd: 630, expectedVersion: currentVersion, expectedTotalUsd: 630 }],
  ];
  for (const [label, retryArgs] of rejected) {
    const outcome = store.bookColdDispatch(retryArgs);
    assert.equal(outcome.ok, false, `${label} must not return ok:true`);
    assert.notEqual(outcome.idempotent, true, `${label} must not be treated as an idempotent success`);
    assert.equal(typeof outcome.reason, 'string');
    assert.ok(outcome.reason.length > 0);
  }
  assert.equal(store.getState().version, currentVersion, 'rejected retries never change state');
  assert.equal(store.getState().dispatches.length, 1, 'rejected retries never append dispatches');
});
