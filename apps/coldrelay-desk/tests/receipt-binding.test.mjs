import test from 'node:test';
import assert from 'node:assert/strict';

import { writeMatchesReceipt, writesMatchReceipt } from '../src/lib/receipt-write-binding.ts';

function fixture() {
  const receipt = {
    payload: {
      mandateHash: 'mh',
      coalitionPlan: {
        coalitionId: 'leg|nordic|nordic/L:2',
        hubs: ['nordic'],
        legId: 'leg',
        allocations: [{ lotId: 'L', hubId: 'nordic', units: 2, agreedUnitPrice: 5.5 }],
      },
      exactPrices: { totalCostUsd: 12, agreedFreightUsd: 1 },
      expectedVersion: 3,
      totalCostUsd: 12,
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    digestHex: 'digest',
    signatureBase64: 'sig',
    publicKeyJwk: {},
    algorithm: 'ECDSA-P256-SHA256',
  };
  const hold = {
    peerRole: 'nordic',
    action: 'place_lot_hold',
    request: '2x L',
    args: {
      lotId: 'L',
      units: 2,
      agreedUnitPrice: 5.5,
      mandateHash: 'mh',
      expectedVersion: 1,
      expectedTotalUsd: 11,
    },
    receiptDigest: 'digest',
  };
  const dispatch = {
    peerRole: 'cryoroute',
    action: 'book_cold_dispatch',
    request: 'dispatch leg',
    args: {
      legId: 'leg',
      agreedFreightUsd: 1,
      mandateHash: 'mh',
      expectedVersion: 2,
      expectedTotalUsd: 1,
    },
    receiptDigest: 'digest',
  };
  return { receipt, hold, dispatch };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('every receipt-bound hold and dispatch field must match the signed plan', () => {
  const { receipt, hold, dispatch } = fixture();
  assert.equal(writeMatchesReceipt(hold, receipt), true);
  assert.equal(writeMatchesReceipt(dispatch, receipt), true);
  assert.equal(writesMatchReceipt([hold, dispatch], receipt), true);

  const holdMutations = [
    (write) => { write.action = 'book_cold_dispatch'; },
    (write) => { write.peerRole = 'meridian'; },
    (write) => { write.request = '3x L'; },
    (write) => { write.args.lotId = 'OTHER'; },
    (write) => { write.args.units = 3; },
    (write) => { write.args.agreedUnitPrice = 5.6; },
    (write) => { write.args.mandateHash = 'other'; },
    (write) => { write.args.expectedTotalUsd = 12; },
  ];
  for (const mutate of holdMutations) {
    const changed = clone(hold);
    mutate(changed);
    assert.equal(writeMatchesReceipt(changed, receipt), false, `mutated hold must not bind: ${JSON.stringify(changed)}`);
  }

  const dispatchMutations = [
    (write) => { write.peerRole = 'nordic'; },
    (write) => { write.request = 'dispatch other'; },
    (write) => { write.args.legId = 'other'; },
    (write) => { write.args.agreedFreightUsd = 2; },
    (write) => { write.args.mandateHash = 'other'; },
    (write) => { write.args.expectedTotalUsd = 2; },
  ];
  for (const mutate of dispatchMutations) {
    const changed = clone(dispatch);
    mutate(changed);
    assert.equal(writeMatchesReceipt(changed, receipt), false, `mutated dispatch must not bind: ${JSON.stringify(changed)}`);
  }
});

test('expectedVersion is intentionally unbound so sibling writes can adopt the peer version', () => {
  const { receipt, hold, dispatch } = fixture();
  const retriedHold = clone(hold);
  retriedHold.args.expectedVersion = 7;
  const retriedDispatch = clone(dispatch);
  retriedDispatch.args.expectedVersion = 9;
  assert.equal(writeMatchesReceipt(retriedHold, receipt), true);
  assert.equal(writeMatchesReceipt(retriedDispatch, receipt), true);
  assert.equal(writesMatchReceipt([retriedHold, retriedDispatch], receipt), true);

  const badVersion = clone(hold);
  badVersion.args.expectedVersion = -1;
  assert.equal(writeMatchesReceipt(badVersion, receipt), false, 'versions still must be non-negative integers');
});

test('write sets must contain exactly one hold per allocation plus one dispatch', () => {
  const { receipt, hold, dispatch } = fixture();
  assert.equal(writesMatchReceipt([hold], receipt), false, 'missing dispatch');
  assert.equal(writesMatchReceipt([dispatch], receipt), false, 'missing hold');
  assert.equal(writesMatchReceipt([hold, dispatch, clone(hold)], receipt), false, 'duplicate hold');
  assert.equal(writesMatchReceipt([hold, dispatch, clone(dispatch)], receipt), false, 'duplicate dispatch');
});
