import test from 'node:test';
import assert from 'node:assert/strict';

import { resetPeerDemoStates } from '../src/lib/zero-key-runner.ts';

const PEERS = [
  { role: 'nordic', origin: 'https://nordic.example', label: 'Nordic BioVault', network: 'nordic_biovault', readAction: 'get_sealed_offers', buildArgs: () => ({}) },
  { role: 'meridian', origin: 'https://meridian.example', label: 'Meridian PharmaHub', network: 'meridian_pharmahub', readAction: 'get_sealed_offers', buildArgs: () => ({}) },
  { role: 'cryoroute', origin: 'https://carrier.example', label: 'CryoRoute Carrier', network: 'cryoroute_carrier', readAction: 'quote_cold_route', buildArgs: () => ({}) },
];

function makeDeps({ failOrigin = null } = {}) {
  const calls = [];
  const disposed = [];
  class FakeClient {
    constructor(url, brand) {
      this.url = url;
      this.brand = brand;
    }
    async connect() {}
    async request(type, payload) {
      calls.push({ url: this.url, brand: this.brand, type, ...payload });
      if (failOrigin && this.url.startsWith(failOrigin)) throw new Error('peer unreachable');
      return { ok: true, version: 1 };
    }
    dispose() {
      disposed.push(this.url);
    }
  }
  return {
    calls,
    disposed,
    deps: {
      ActionBridgeClient: FakeClient,
      fetchManifest: async (origin) => ({ manifest: { brand: `Brand ${origin}` }, base: origin, url: `${origin}/agent-manifest.json` }),
    },
  };
}

test('resetPeerDemoStates resets every peer through its hidden bridge with unique request ids', async () => {
  const { calls, disposed, deps } = makeDeps();
  const results = await resetPeerDemoStates(PEERS, deps);
  assert.deepEqual(results, [
    { role: 'nordic', origin: 'https://nordic.example', ok: true },
    { role: 'meridian', origin: 'https://meridian.example', ok: true },
    { role: 'cryoroute', origin: 'https://carrier.example', ok: true },
  ]);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.type, 'execute');
    assert.equal(call.name, 'reset_demo_state');
    assert.deepEqual(call.args, {});
    assert.match(call.requestId, /^[0-9a-f-]{36}$/i);
  }
  assert.equal(new Set(calls.map((call) => call.requestId)).size, 3, 'each reset request uses a fresh id');
  assert.ok(calls.every((call) => call.url.endsWith('/bridge/action-bridge.html')));
  assert.equal(disposed.length, 3, 'every bridge client is disposed');
});

test('resetPeerDemoStates aggregates failures without throwing or skipping healthy peers', async () => {
  const { disposed, deps } = makeDeps({ failOrigin: 'https://meridian.example' });
  const results = await resetPeerDemoStates(PEERS, deps);
  assert.equal(results.length, 3);
  assert.equal(results.find((entry) => entry.role === 'nordic').ok, true);
  assert.equal(results.find((entry) => entry.role === 'meridian').ok, false);
  assert.match(results.find((entry) => entry.role === 'meridian').error, /Meridian PharmaHub did not reset/);
  assert.equal(results.find((entry) => entry.role === 'cryoroute').ok, true);
  assert.equal(disposed.length, 3);
});
