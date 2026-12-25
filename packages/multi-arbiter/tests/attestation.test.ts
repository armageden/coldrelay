import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildProofBundle,
  canonicalJson,
  sealCoalitionReceipt,
  sha256Hex,
  verifyPeerAttestation,
} from '../src/receipt.js';
import type { PeerAttestation } from '../src/types.js';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function makeAttestation(origin: string, overrides: Record<string, unknown> = {}) {
  const keyPair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const keyId = (await sha256Hex(publicKeyJwk.x as string)).slice(0, 12);
  const payload = {
    kind: 'hold',
    origin,
    reference: 'HOLD-NB-1234ABCD',
    lotId: 'NB-INS-01',
    units: 250,
    agreedUnitPrice: 8.59,
    totalUsd: 2147.5,
    mandateHash: '0be8c6f7',
    newVersion: 2,
    issuedAt: '2026-12-21T12:00:00.000Z',
    expiresAt: '2026-12-22T12:00:00.000Z',
    ...overrides,
  };
  const canonical = canonicalJson(payload);
  const sig = await globalThis.crypto.subtle.sign(
    { name: 'Ed25519' },
    keyPair.privateKey,
    new TextEncoder().encode(canonical),
  );
  const attestation: PeerAttestation = {
    algorithm: 'Ed25519',
    keyId,
    origin,
    payload,
    signatureBase64: bytesToBase64(new Uint8Array(sig)),
  };
  return { attestation, publicKeyJwk, privateKeyJwk: await globalThis.crypto.subtle.exportKey('jwk', keyPair.privateKey) };
}

test('verifyPeerAttestation accepts valid Ed25519 attestation and rejects tampering, wrong origin, private JWK, floors, and expiry', async () => {
  const origin = 'https://nordic-biovault.pages.dev';
  const { attestation, publicKeyJwk, privateKeyJwk } = await makeAttestation(origin);

  const ok = await verifyPeerAttestation(attestation, publicKeyJwk, {
    expectedOrigin: origin,
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.deepEqual(ok, { valid: true });

  const wrongOrigin = await verifyPeerAttestation(attestation, publicKeyJwk, {
    expectedOrigin: 'https://meridian-pharmahub.pages.dev',
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.equal(wrongOrigin.valid, false);
  assert.match(wrongOrigin.reason ?? '', /origin mismatch/);

  const tampered: PeerAttestation = {
    ...attestation,
    payload: { ...attestation.payload, totalUsd: 2147.51 },
  };
  const tamperedCheck = await verifyPeerAttestation(tampered, publicKeyJwk, {
    expectedOrigin: origin,
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.equal(tamperedCheck.valid, false);
  assert.match(tamperedCheck.reason ?? '', /signature mismatch/);

  const privateReject = await verifyPeerAttestation(attestation, privateKeyJwk, {
    expectedOrigin: origin,
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.equal(privateReject.valid, false);
  assert.match(privateReject.reason ?? '', /public key/);

  const expired = await verifyPeerAttestation(attestation, publicKeyJwk, {
    expectedOrigin: origin,
    now: '2026-12-23T00:00:00.000Z',
  });
  assert.equal(expired.valid, false);
  assert.match(expired.reason ?? '', /expired/);

  const { attestation: withFloor, publicKeyJwk: floorPub } = await makeAttestation(origin, { floorUnitPrice: 6.2 });
  const floorReject = await verifyPeerAttestation(withFloor, floorPub, {
    expectedOrigin: origin,
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.equal(floorReject.valid, false);
  assert.match(floorReject.reason ?? '', /sealed reserves/);
});

test('verifyPeerAttestation rejects an attestation whose keyId does not match the public JWK', async () => {
  const origin = 'https://nordic-biovault.pages.dev';
  const { attestation, publicKeyJwk } = await makeAttestation(origin);
  const wrongKeyId: PeerAttestation = { ...attestation, keyId: '000000000000' };
  const result = await verifyPeerAttestation(wrongKeyId, publicKeyJwk, {
    expectedOrigin: origin,
    now: '2026-12-21T13:00:00.000Z',
  });
  assert.equal(result.valid, false);
  assert.match(result.reason ?? '', /keyId/i);
});

test('verifyPeerAttestation binds expected business terms and rejects replay substitution', async () => {
  const origin = 'https://nordic-biovault.pages.dev';
  const now = '2026-12-21T13:00:00.000Z';
  const { attestation, publicKeyJwk } = await makeAttestation(origin);
  const expected: any = {
    expectedOrigin: origin,
    expectedKind: 'hold' as const,
    expectedReference: 'HOLD-NB-1234ABCD',
    expectedMandateHash: '0be8c6f7',
    expectedLotId: 'NB-INS-01',
    expectedUnits: 250,
    expectedPriceUsd: 8.59,
    expectedTotalUsd: 2147.5,
    now,
  };
  assert.deepEqual(await verifyPeerAttestation(attestation, publicKeyJwk, expected), { valid: true });

  const cases: Array<{
    label: string;
    overrides: Record<string, unknown>;
    expectedOverride: Record<string, unknown>;
    reason: RegExp;
  }> = [
    { label: 'reference', overrides: { reference: 'HOLD-NB-DEADBEEF' }, expectedOverride: {}, reason: /reference/i },
    { label: 'units', overrides: { units: 251 }, expectedOverride: {}, reason: /units/i },
    { label: 'agreedUnitPrice', overrides: { agreedUnitPrice: 8.6 }, expectedOverride: {}, reason: /price/i },
    { label: 'totalUsd', overrides: { totalUsd: 2147.51 }, expectedOverride: {}, reason: /total/i },
    { label: 'lotId', overrides: { lotId: 'NB-INS-02' }, expectedOverride: {}, reason: /lot/i },
    { label: 'mandateHash', overrides: { mandateHash: 'other' }, expectedOverride: {}, reason: /mandate/i },
    { label: 'kind', overrides: {}, expectedOverride: { expectedKind: 'dispatch' }, reason: /kind/i },
    { label: 'legId', overrides: { kind: 'dispatch', legId: 'CR-NORDIC-28', agreedFreightUsd: 8.59, totalUsd: 2147.5 }, expectedOverride: { expectedKind: 'dispatch', expectedLegId: 'CR-MILKRUN-28' }, reason: /leg/i },
  ];
  for (const entry of cases) {
    const { attestation: candidate, publicKeyJwk: pub } = await makeAttestation(origin, entry.overrides);
    const result = await verifyPeerAttestation(candidate, pub, { ...expected, ...entry.expectedOverride });
    assert.equal(result.valid, false, `${entry.label} mismatch must fail`);
    assert.match(result.reason ?? '', entry.reason, `${entry.label} mismatch reason`);
  }

  const subCent = await verifyPeerAttestation(attestation, publicKeyJwk, { ...expected, expectedPriceUsd: 8.594 });
  assert.equal(subCent.valid, false, 'sub-cent expected price must fail closed');
  const nonFinite = await verifyPeerAttestation(attestation, publicKeyJwk, { ...expected, expectedTotalUsd: Number.NaN });
  assert.equal(nonFinite.valid, false, 'non-finite expected total must fail closed');
});

test('buildProofBundle exports a floor-free portable JSON bundle with embedded public keys and rejects mismatches', async () => {
  const origin = 'https://nordic-biovault.pages.dev';
  const { attestation, publicKeyJwk } = await makeAttestation(origin);
  const receipt = await sealCoalitionReceipt({
    mandateHash: '0be8c6f7',
    coalitionPlan: {
      coalitionId: 'CR-MILKRUN-28|meridian+nordic|meridian/MP-INS-01:150,nordic/NB-INS-01:250',
      hubs: ['nordic', 'meridian'],
      legId: 'CR-MILKRUN-28',
      allocations: [
        { lotId: 'NB-INS-01', hubId: 'nordic', units: 250, agreedUnitPrice: 8.59 },
        { lotId: 'MP-INS-01', hubId: 'meridian', units: 150, agreedUnitPrice: 9.04 },
      ],
    },
    exactPrices: { totalCostUsd: 4199.06, agreedFreightUsd: 695.56 },
    expectedVersion: 1,
    totalCostUsd: 4199.06,
    expiresAt: '2026-12-22T12:00:00.000Z',
  });
  const goodEntry: any = {
    peerRole: 'nordic',
    reference: 'HOLD-NB-1234ABCD',
    signingKeyUrl: `${origin}/.well-known/coldrelay-signing-key.json`,
    publicKeyJwk,
    attestation,
  };
  const bundle = buildProofBundle(receipt, [goodEntry]);
  assert.equal(bundle.format, 'coldrelay-proof-bundle/v1');
  assert.equal(bundle.peerAttestations.length, 1);
  const embedded = (bundle.peerAttestations[0] as any).publicKeyJwk;
  assert.deepEqual(embedded, publicKeyJwk);
  assert.equal('d' in embedded, false);
  const serialized = JSON.stringify(bundle);
  assert.doesNotMatch(serialized, /floorUnitPrice|freightFloorUsd/);

  assert.throws(() => buildProofBundle(receipt, [{
    ...goodEntry,
    publicKeyJwk: undefined as unknown as JsonWebKey,
  }]), /publicKeyJwk|public key/i);

  const { attestation: wrongMandate } = await makeAttestation(origin, { mandateHash: 'different-mandate' });
  assert.throws(() => buildProofBundle(receipt, [{
    ...goodEntry,
    attestation: wrongMandate,
  }]), /mandateHash/i);

  const { attestation: wrongUnits } = await makeAttestation(origin, { units: 249 });
  assert.throws(() => buildProofBundle(receipt, [{
    ...goodEntry,
    attestation: wrongUnits,
  }]), /write terms|allocation|units/i);

  assert.throws(() => buildProofBundle(receipt, [{
    ...goodEntry,
    attestation: { ...attestation, payload: { ...attestation.payload, floorUnitPrice: 6.2 } },
  }]), /sealed reserve/);
});
