import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

import { createMiniDocument } from './mini-dom.mjs';
import { PEERS } from '../src/lib/zero-key-runner.ts';

const ORIGINS = {
  nordic: 'https://nordic-biovault.pages.dev',
  meridian: 'https://meridian-pharmahub.pages.dev',
  cryoroute: 'https://cryoroute-carrier.pages.dev',
};
for (const peer of PEERS) {
  if (ORIGINS[peer.role]) peer.origin = ORIGINS[peer.role];
}

const VENDOR_URL = new URL('../../../packages/multi-arbiter/dist/index.js', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/multi-arbiter/index.js') {
      return { url: VENDOR_URL, shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Fall through to the default resolver.
      }
    }
    return nextResolve(specifier, context);
  },
});

const { renderReceiptLedger, clearInFlightWrites } = await import(
  '../src/components/receipt-ledger.ts'
);

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function makeSigningKey() {
  const keyPair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const exported = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const publicKeyJwk = { kty: exported.kty, crv: exported.crv, x: exported.x };
  const keyId = (await sha256Hex(publicKeyJwk.x)).slice(0, 12);
  return { privateKey: keyPair.privateKey, publicKeyJwk, keyId };
}

async function signAttestation(key, origin, payload) {
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'Ed25519' },
    key.privateKey,
    new TextEncoder().encode(canonicalJson(payload)),
  );
  return {
    algorithm: 'Ed25519',
    keyId: key.keyId,
    origin,
    payload,
    signatureBase64: Buffer.from(new Uint8Array(signature)).toString('base64'),
  };
}

function keyDocument(origin, key) {
  return {
    origin,
    role: PEERS.find((peer) => peer.origin === origin)?.role ?? 'peer',
    alg: 'Ed25519',
    keyId: key.keyId,
    publicKeyJwk: key.publicKeyJwk,
  };
}

function holdAttestationPayload(origin, overrides = {}) {
  return {
    kind: 'hold',
    origin,
    role: 'nordic',
    hubId: 'nordic-biovault',
    reference: 'HOLD-NB-1234ABCD',
    lotId: 'L',
    sku: 'INS-GLAR-100',
    units: 2,
    agreedUnitPrice: 5.5,
    totalUsd: 11,
    mandateHash: 'mh',
    newVersion: 2,
    issuedAt: '2026-12-21T12:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function dispatchAttestationPayload(origin, overrides = {}) {
  return {
    kind: 'dispatch',
    origin,
    role: 'cryoroute',
    carrierId: 'cryoroute-carrier',
    reference: 'DISPATCH-CR-1234ABCD',
    legId: 'leg',
    hubsCovered: ['nordic'],
    transitHours: 18,
    agreedFreightUsd: 1,
    totalUsd: 1,
    mandateHash: 'mh',
    newVersion: 2,
    issuedAt: '2026-12-21T12:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeReceipt(digest) {
  return {
    digestHex: digest,
    algorithm: 'ECDSA-P256-SHA256',
    signatureBase64: 'sig',
    publicKeyJwk: {},
    payload: {
      mandateHash: 'mh',
      coalitionPlan: {
        coalitionId: 'leg|nordic',
        hubs: ['nordic'],
        legId: 'leg',
        allocations: [{ lotId: 'L', hubId: 'nordic', units: 2, agreedUnitPrice: 5.5 }],
      },
      exactPrices: { totalCostUsd: 12, agreedFreightUsd: 1 },
      expectedVersion: 3,
      totalCostUsd: 12,
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
  };
}

function makeWrites(digest, { holdAttestation, dispatchAttestation, holdConfirmed = false, dispatchConfirmed = false } = {}) {
  return [
    {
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
      receiptDigest: digest,
      ...(holdConfirmed ? { status: 'confirmed', reference: 'HOLD-NB-1234ABCD' } : {}),
      ...(holdAttestation ? { attestation: holdAttestation } : {}),
    },
    {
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
      receiptDigest: digest,
      ...(dispatchConfirmed ? { status: 'confirmed', reference: 'DISPATCH-CR-1234ABCD' } : {}),
      ...(dispatchAttestation ? { attestation: dispatchAttestation } : {}),
    },
  ];
}

function renderLedger({ digest, writes }) {
  clearInFlightWrites();
  const document = createMiniDocument();
  globalThis.document = document;
  const root = document.createElement('div');
  root.id = 'ledger';
  const status = document.createElement('p');
  status.id = 'status';
  const details = document.createElement('details');
  details.id = 'assistant-details';
  details.open = false;
  document.body.append(root, status, details);
  const desk = {
    receipts: [makeReceipt(digest)],
    peerWrites: writes,
    recordPeerWriteResult() { return true; },
  };
  renderReceiptLedger(root, desk, async () => ({ ok: true, reference: 'HOLD-NB-1234ABCD' }));
  return { document, root, status, details, desk };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function waitForBadge(root, timeoutIterations = 200) {
  for (let i = 0; i < timeoutIterations; i += 1) {
    await flush();
    const badge = root.querySelectorAll('.peer-sig-badge').filter((node) => node.hidden === false).at(-1);
    if (badge && !(badge.textContent ?? '').startsWith('Verifying Ed25519')) {
      return badge;
    }
  }
  return root.querySelectorAll('.peer-sig-badge').filter((node) => node.hidden === false).at(-1) ?? null;
}

function withFetchMock(impl, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return impl(String(url), options, calls.length);
  };
  return Promise.resolve(run(calls)).finally(() => {
    globalThis.fetch = original;
  });
}

test('replayed valid peer attestation with wrong units or mandateHash is rejected, not green', async () => {
  const origin = ORIGINS.nordic;
  const key = await makeSigningKey();
  await withFetchMock(
    async () => ({ ok: true, status: 200, json: async () => keyDocument(origin, key) }),
    async () => {
      const wrongUnits = await signAttestation(key, origin, holdAttestationPayload(origin, { units: 999, totalUsd: 5494.5 }));
      const unitsCase = renderLedger({
        digest: 'replay-units-digest',
        writes: makeWrites('replay-units-digest', { holdConfirmed: true, holdAttestation: wrongUnits }),
      });
      const unitsBadge = await waitForBadge(unitsCase.root);
      assert.ok(unitsBadge);
      assert.match(unitsBadge.className, /\binvalid\b/);
      assert.doesNotMatch(unitsBadge.className, /\bverified\b/);
      assert.match(unitsBadge.textContent ?? '', /Ed25519 invalid/i);
      assert.doesNotMatch(unitsBadge.textContent ?? '', /Ed25519 signed/i);

      const wrongMandate = await signAttestation(key, origin, holdAttestationPayload(origin, { mandateHash: 'other-mandate' }));
      const mandateCase = renderLedger({
        digest: 'replay-mandate-digest',
        writes: makeWrites('replay-mandate-digest', { holdConfirmed: true, holdAttestation: wrongMandate }),
      });
      const mandateBadge = await waitForBadge(mandateCase.root);
      assert.ok(mandateBadge);
      assert.match(mandateBadge.className, /\binvalid\b/);
      assert.doesNotMatch(mandateBadge.className, /\bverified\b/);
      assert.match(mandateBadge.textContent ?? '', /Ed25519 invalid/i);
      assert.doesNotMatch(mandateBadge.textContent ?? '', /Ed25519 signed/i);
    },
  );
});

test('transient signing-key fetch failure is not cached permanently', async () => {
  const origin = ORIGINS.cryoroute;
  const key = await makeSigningKey();
  const doc = keyDocument(origin, key);
  const dispatchAttestation = await signAttestation(key, origin, dispatchAttestationPayload(origin));
  const digest = 'transient-key-digest';
  const writes = makeWrites(digest, { dispatchConfirmed: true, dispatchAttestation });
  let fetchCalls = 0;
  await withFetchMock(
    async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => doc };
    },
    async () => {
      const first = renderLedger({ digest, writes });
      const firstBadge = await waitForBadge(first.root);
      assert.ok(firstBadge);
      assert.match(firstBadge.textContent ?? '', /Edge key unavailable/i);

      // Re-render the same ledger; the failed fetch must not remain cached.
      renderReceiptLedger(first.root, first.desk, async () => ({ ok: true, reference: 'DISPATCH-CR-1234ABCD' }));
      const secondBadge = await waitForBadge(first.root);
      assert.equal(fetchCalls, 2, 'the signing-key fetch retries after the transient failure');
      assert.match(secondBadge.className, /\bverified\b/);
      assert.match(secondBadge.textContent ?? '', /Ed25519 signed/i);
    },
  );
});

test('confirmed write without an edge attestation shows an explicit unsigned-hold warning', async () => {
  const digest = 'unsigned-hold-digest';
  const { root } = renderLedger({
    digest,
    writes: makeWrites(digest, { holdConfirmed: true }),
  });
  await flush();
  const badge = root.querySelector('.peer-sig-badge');
  assert.ok(badge);
  assert.equal(badge.hidden, false, 'unsigned confirmed write badge is visible');
  assert.match(badge.textContent ?? '', /Local hold only \(no edge Ed25519 signature\)/);
});
