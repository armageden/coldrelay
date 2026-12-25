import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';

import { fetchFdaSignal, getCachedFdaSignal } from '../apps/coldrelay-desk/src/lib/fda-signal.ts';
import { renderMandateVault } from '../apps/coldrelay-desk/src/components/mandate-vault.ts';

// ---------------------------------------------------------------------------
// Minimal DOM shim + mocked multi-arbiter vendor for testing browser components.
// ---------------------------------------------------------------------------

class MiniText {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
}

function matchesSingle(el, selector) {
  let s = selector.trim();
  const attr = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attr) {
    const value = el.getAttribute(attr[1]);
    return attr[2] === undefined ? value !== null : value === attr[2];
  }
  const id = s.match(/#([\w-]+)/);
  if (id && el.getAttribute('id') !== id[1]) return false;
  const tag = s.match(/^([a-zA-Z][\w-]*)/);
  if (tag && el.localName !== tag[1].toLowerCase()) return false;
  for (const match of s.matchAll(/\.([\w-]+)/g)) {
    if (!el._classes.has(match[1])) return false;
  }
  return true;
}

class MiniElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.localName = String(tag).toLowerCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this._classes = new Set();
    this._text = '';
    this.listeners = new Map();
    this.disabled = false;
    this.hidden = false;
    this.style = { setProperty() {}, removeProperty() {} };
    const el = this;
    this.classList = {
      add(...names) { for (const name of names) if (name) el._classes.add(name); },
      remove(...names) { for (const name of names) el._classes.delete(name); },
      contains(name) { return el._classes.has(name); },
    };
    this.dataset = new Proxy({}, {
      get(_target, prop) {
        const key = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        return el.getAttribute(key);
      },
      set(_target, prop, value) {
        const key = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        el.setAttribute(key, String(value));
        return true;
      },
    });
  }
  get childNodes() { return this.children; }
  get className() { return [...this._classes].join(' '); }
  set className(value) {
    this._classes = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
    this.attributes.set('class', String(value ?? ''));
  }
  get id() { return this.attributes.get('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) {
    this._text = String(value ?? '');
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }
  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === 'class') this._classes = new Set(text.split(/\s+/).filter(Boolean));
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'class') this._classes.clear();
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      if (typeof node === 'string') { this._text += node; continue; }
      if (node.parentNode) {
        const siblings = node.parentNode.children;
        const index = siblings.indexOf(node);
        if (index >= 0) siblings.splice(index, 1);
      }
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this._text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === globalThis.document?.documentElement;
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : event;
    if (!evt.target) evt.target = this;
    for (const fn of [...(this.listeners.get(evt.type) ?? [])]) fn.call(this, evt);
    return true;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }
  matches(selector) {
    return String(selector).split(',').some((part) => matchesSingle(this, part));
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }
  scrollIntoView() {}
  focus() {}
  blur() {}
}

function createMiniDocument() {
  const html = new MiniElement('html');
  const head = new MiniElement('head');
  const body = new MiniElement('body');
  html.append(head, body);
  const allElements = () => {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.nodeType === 1) { out.push(child); walk(child); }
      }
    };
    walk(html);
    return out;
  };
  return {
    documentElement: html,
    head,
    body,
    createElement: (tag) => new MiniElement(tag),
    createTextNode: (text) => new MiniText(text),
    getElementById: (id) => allElements().find((el) => el.getAttribute('id') === id) ?? null,
    querySelector: (selector) => html.querySelector(selector),
    querySelectorAll: (selector) => html.querySelectorAll(selector),
  };
}

function useMiniDocument() {
  const document = createMiniDocument();
  globalThis.document = document;
  return document;
}

const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
};

// Mocked vendor module for receipt-ledger.ts; each test sets behavior on globalThis.
globalThis.__coldrelayVendorMock = {
  verifyCoalitionReceipt: async () => ({ valid: true }),
  verifyPeerAttestation: async () => ({ valid: true }),
  buildProofBundle: (receipt, peerAttestations) => ({
    format: 'coldrelay-proof-bundle/v1',
    receipt,
    peerAttestations,
  }),
};

const MOCK_VENDOR = `
const state = () => globalThis.__coldrelayVendorMock;
export const verifyCoalitionReceipt = (...args) => state().verifyCoalitionReceipt(...args);
export const verifyPeerAttestation = (...args) => state().verifyPeerAttestation(...args);
export const buildProofBundle = (...args) => state().buildProofBundle(...args);
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/multi-arbiter/index.js') {
      return { url: `data:text/javascript,${encodeURIComponent(MOCK_VENDOR)}`, shortCircuit: true };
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

const { renderReceiptLedger, clearInFlightWrites, hasInFlightWrites } = await import(
  '../apps/coldrelay-desk/src/components/receipt-ledger.ts'
);

function receiptFixture(digest, total = 13) {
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
      exactPrices: { totalCostUsd: total, agreedFreightUsd: 1 },
      expectedVersion: 3,
      totalCostUsd: total,
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
  };
}

function writeFixture(digest) {
  return {
    hold: {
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
      status: 'pending',
    },
    dispatch: {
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
      status: 'pending',
    },
  };
}

function renderFixture(digest, openWindow, { openAssistant = false } = {}) {
  clearInFlightWrites();
  const document = useMiniDocument();
  const root = document.createElement('div');
  root.id = 'ledger';
  const status = document.createElement('p');
  status.id = 'status';
  const details = document.createElement('details');
  details.id = 'assistant-details';
  details.open = openAssistant;
  document.body.append(root, status, details);
  const receipt = receiptFixture(digest);
  const { hold, dispatch } = writeFixture(digest);
  const recorded = [];
  const desk = {
    receipts: [receipt],
    peerWrites: [hold, dispatch],
    recordPeerWriteResult(write, result) {
      recorded.push({ write, result });
      if (result?.ok && result.reference) {
        write.status = 'confirmed';
        write.reference = result.reference;
      }
    },
  };
  renderReceiptLedger(root, desk, openWindow);
  return { document, root, status, details, desk, receipt, hold, dispatch, recorded };
}

// ---------------------------------------------------------------------------
// 1. build-all prod reserve stripping must never touch the desk bundle
// ---------------------------------------------------------------------------

test('prod reserve stripping runs only on peer apps, never the desk bundle', async () => {
  const mod = await import('../scripts/build-all.mjs');
  assert.equal(typeof mod.stripReservesForApp, 'function', 'build-all exports the prod reserve-strip gate');

  const root = mkdtempSync(join(tmpdir(), 'coldrelay-strip-'));
  try {
    const cases = [
      { role: 'desk', keep: true },
      { role: 'nordic', keep: false },
      { role: 'meridian', keep: false },
      { role: 'cryoroute', keep: false },
    ];
    for (const entry of cases) {
      const dist = join(root, entry.role);
      mkdirSync(dist, { recursive: true });
      const file = join(dist, 'rogue.js');
      writeFileSync(file, 'const bait={floorUnitPrice: 1.0, freightFloorUsd: 50};');
      mod.stripReservesForApp(dist, { role: entry.role }, 'prod');
      const text = readFileSync(file, 'utf8');
      if (entry.keep) {
        assert.match(text, /floorUnitPrice:\s*1\.0/, `${entry.role} keeps numeric rogue floors`);
        assert.match(text, /freightFloorUsd:\s*50/, `${entry.role} keeps numeric freight floor`);
      } else {
        assert.match(text, /floorUnitPrice:\s*null/, `${entry.role} strips unit floor`);
        assert.match(text, /freightFloorUsd:\s*null/, `${entry.role} strips freight floor`);
        assert.ok(!/\b(floorUnitPrice|freightFloorUsd)\s*:\s*\d/.test(text), `${entry.role} has zero numeric floors`);
      }
    }
    // Local target never strips even peer apps.
    const localDist = join(root, 'nordic-local');
    mkdirSync(localDist, { recursive: true });
    const localFile = join(localDist, 'store.js');
    writeFileSync(localFile, 'const x={floorUnitPrice: 6.2};');
    mod.stripReservesForApp(localDist, { role: 'nordic' }, 'local');
    assert.equal(readFileSync(localFile, 'utf8'), 'const x={floorUnitPrice: 6.2};');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Receipt ledger fixes
// ---------------------------------------------------------------------------

test('receipt ledger opens the collapsed assistant panel when a peer confirmation starts', async () => {
  globalThis.__coldrelayVendorMock.verifyCoalitionReceipt = async () => ({ valid: true });
  let openSawDetails = false;
  const { root, details } = renderFixture('p0-details', async () => {
    openSawDetails = details.open;
    return { ok: true, reference: 'HOLD-NB-DETAILS' };
  });
  await flush();
  assert.equal(details.open, false, 'collapsed before click');
  const holdButton = root.querySelector('.peer-button');
  assert.ok(holdButton);
  assert.equal(holdButton.disabled, false, 'button is enabled after verification');
  holdButton.click();
  await flush();
  assert.equal(details.open, true, 'assistant details opens on peer confirmation click');
  assert.equal(openSawDetails, true, 'details is open before the peer window opens');
});

test('receipt ledger deduplicates a double-click across the async verification tick', async () => {
  let verifyCalls = 0;
  let resolveVerification;
  globalThis.__coldrelayVendorMock.verifyCoalitionReceipt = () => {
    verifyCalls += 1;
    if (verifyCalls === 1) return Promise.resolve({ valid: true });
    return new Promise((resolve) => { resolveVerification = resolve; });
  };
  const openCalls = [];
  const { root, recorded } = renderFixture('p0-double-click', async (write) => {
    openCalls.push(write);
    return { ok: true, reference: 'HOLD-NB-ONCE' };
  });
  await flush();
  const holdButton = root.querySelector('.peer-button');
  assert.equal(holdButton.disabled, false);
  holdButton.click();
  holdButton.click();
  assert.equal(hasInFlightWrites(), true, 'first click marks the write in flight synchronously');
  assert.equal(holdButton.disabled, true, 'first click disables the button before verification resolves');
  assert.equal(verifyCalls, 2, 'only one click enters verification after the initial render verify');
  resolveVerification({ valid: true });
  await flush();
  assert.equal(openCalls.length, 1, 'the peer window opens exactly once');
  assert.equal(recorded.length, 1, 'the peer write result is recorded once');
  assert.equal(hasInFlightWrites(), false, 'in-flight lock is cleaned up');
});

test('receipt ledger blocks Download Proof JSON while the tamper test is active', async () => {
  globalThis.__coldrelayVendorMock.verifyCoalitionReceipt = async (receipt) => (
    receipt?.payload?.totalCostUsd === 13
      ? { valid: true }
      : { valid: false, reason: 'digest mismatch' }
  );
  let buildCalls = 0;
  globalThis.__coldrelayVendorMock.buildProofBundle = () => {
    buildCalls += 1;
    return { format: 'coldrelay-proof-bundle/v1', peerAttestations: [] };
  };
  const downloadCalls = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { downloadCalls.push('blob'); return 'blob:test'; };
  URL.revokeObjectURL = () => {};
  try {
    const { root, status } = renderFixture('p0-tamper-block');
    await flush();
    const tamperBtn = root.querySelector('[data-action="tamper-receipt"]');
    assert.ok(tamperBtn, 'tamper button exists');
    tamperBtn.click();
    await flush();
    const exportBtn = root.querySelector('[data-action="download-proof"]');
    assert.ok(exportBtn, 'export button exists');
    assert.equal(exportBtn.disabled, true, 'Download Proof JSON is disabled while tampered');
    exportBtn.dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(buildCalls === 0, 'buildProofBundle is not called while tampered');
    assert.equal(downloadCalls.length, 0, 'no proof file downloads while tampered');
    assert.match(status.textContent, /tampered|restore/i, 'status explains why proof export is blocked');
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test('receipt ledger surfaces buildProofBundle failures instead of swallowing them', async () => {
  globalThis.__coldrelayVendorMock.verifyCoalitionReceipt = async () => ({ valid: true });
  globalThis.__coldrelayVendorMock.buildProofBundle = () => {
    throw new Error('cannot export proof bundle: sealed reserve key detected');
  };
  const downloadCalls = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { downloadCalls.push('blob'); return 'blob:test'; };
  URL.revokeObjectURL = () => {};
  try {
    const { root, status } = renderFixture('p0-proof-error');
    await flush();
    const exportBtn = root.querySelector('[data-action="download-proof"]');
    assert.ok(exportBtn);
    exportBtn.click();
    await flush();
    assert.match(status.textContent, /Proof export failed: cannot export proof bundle/);
    assert.equal(downloadCalls.length, 0, 'no file downloads on export failure');
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

// ---------------------------------------------------------------------------
// 3. openFDA retry, baseline wording, and refresh/mandate-vault wiring
// ---------------------------------------------------------------------------

test('fetchFdaSignal retries once after an abort/network failure and uses an 8s timeout', async () => {
  const source = readFileSync(new URL('../apps/coldrelay-desk/src/lib/fda-signal.ts', import.meta.url), 'utf8');
  assert.match(source, /AbortSignal\.timeout\(8000\)/, 'openFDA timeout is 8000ms');
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return {
      ok: true,
      json: async () => ({
        results: [{
          generic_name: 'Insulin Glargine-aglr Injection',
          status: 'To Be Discontinued',
          company_name: 'Eli Lilly and Co.',
          update_date: '09/01/2026',
        }],
      }),
    };
  };
  const signal = await fetchFdaSignal('INS-GLAR-100', fetchImpl);
  assert.equal(calls, 2, 'one automatic retry after the first failure');
  assert.equal(signal.source, 'openFDA live');
  assert.match(signal.detail, /To Be Discontinued/);
});

test('fetchFdaSignal falls back to clean static baseline wording after two failures', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new DOMException('aborted', 'AbortError');
    throw new TypeError('network failed');
  };
  const signal = await fetchFdaSignal('RAB-IG-150', fetchImpl);
  assert.equal(calls, 2, 'two attempts before falling back');
  assert.equal(signal.source, 'Static FDA baseline');
  assert.doesNotMatch(JSON.stringify(signal), /offline fixture/i);
  for (const sku of ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150', 'MRNA-RESP-20']) {
    const baseline = getCachedFdaSignal(sku);
    assert.ok(baseline);
    assert.doesNotMatch(JSON.stringify(baseline), /offline fixture|FDA baseline \(offline\)/i);
  }
});

test('main FDA refresher allows retry after a failed/fallback fetch and dedupes live/in-flight', async () => {
  const fda = await import('../apps/coldrelay-desk/src/lib/fda-signal.ts');
  assert.equal(typeof fda.createFdaSignalRefresher, 'function', 'fda-signal exports the main refresher');
  const mainSource = readFileSync(new URL('../apps/coldrelay-desk/src/main.ts', import.meta.url), 'utf8');
  assert.match(mainSource, /createFdaSignalRefresher\(/);
  assert.doesNotMatch(mainSource, /if \(sku === lastFdaSku\) return;/, 'main no longer permanently locks a failed SKU');

  const baseline = getCachedFdaSignal('MRNA-RESP-20');
  const live = { ...baseline, source: 'openFDA live', detail: 'Status: Current' };
  const calls = [];
  const refresher = fda.createFdaSignalRefresher(async (sku) => {
    calls.push(sku);
    return calls.length === 1 ? baseline : live;
  });
  const seen = [];
  await refresher.refresh('MRNA-RESP-20', (signal) => seen.push(signal.source));
  assert.deepEqual(calls, ['MRNA-RESP-20']);
  assert.deepEqual(seen, ['Static FDA baseline']);
  await refresher.refresh('MRNA-RESP-20', (signal) => seen.push(signal.source));
  assert.deepEqual(calls, ['MRNA-RESP-20', 'MRNA-RESP-20'], 'fallback does not permanently dedupe: retry happens');
  assert.equal(seen.at(-1), 'openFDA live');
  await refresher.refresh('MRNA-RESP-20', (signal) => seen.push(signal.source));
  assert.equal(calls.length, 2, 'a live hit dedupes subsequent refreshes');
});

test('initial mandate-vault render routes Apply shortage weights through the passed callback', () => {
  const document = useMiniDocument();
  const root = document.createElement('div');
  root.id = 'vault';
  document.body.append(root);
  const mandate = {
    sku: 'INS-GLAR-100',
    requiredUnits: 400,
    requiredTempBand: '2-8C',
    maxBudgetUsd: 6000,
    minRemainingShelfLifeDays: 30,
    maxTransitHours: 72,
    wCost: 0.4,
    wFreshness: 0.25,
    wSpeed: 0.2,
    wThermal: 0.15,
    patientCohortNote: '',
  };
  const patches = [];
  const desk = {
    mandate: () => mandate,
    setMandate: (patch) => { patches.push(patch); Object.assign(mandate, patch); },
  };
  let applyCalls = 0;
  const baseline = {
    sku: 'INS-GLAR-100',
    source: 'Static FDA baseline',
    endpointLabel: 'U.S. FDA Drug Shortages API',
    sourceUrl: 'https://api.fda.gov/drug/shortages.json',
    productName: 'Insulin Glargine-aglr Injection',
    genericName: 'Insulin Glargine-aglr Injection',
    detail: 'Status: To Be Discontinued',
    company: 'Manufacturer not specified',
    updated: 'Static FDA baseline',
  };
  renderMandateVault(
    root,
    desk,
    () => 'request',
    { 'INS-GLAR-100': { tempBand: '2-8C' } },
    () => {},
    baseline,
    () => {},
    () => { applyCalls += 1; },
  );
  const button = root.querySelector('.fda-shortage-btn');
  assert.ok(button, 'shortage action renders on initial vault paint');
  button.click();
  assert.equal(applyCalls, 1, 'Apply shortage weights calls the main applyShortageWeights callback');
  assert.equal(patches.length, 0, 'the vault does not bypass the status-updating callback');
  const mainSource = readFileSync(new URL('../apps/coldrelay-desk/src/main.ts', import.meta.url), 'utf8');
  assert.match(mainSource, /renderMandateVault\(\s*el\('vault'\)[\s\S]*?applyShortageWeights/, 'main passes applyShortageWeights on render');
});

// ---------------------------------------------------------------------------
// 4. Ignore hygiene
// ---------------------------------------------------------------------------

test('.gitignore ignores local .zcode and .mimosa artifacts', () => {
  const ignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
  const lines = ignore.split(/\r?\n/).map((line) => line.trim());
  assert.ok(lines.includes('.zcode/'), '.zcode/ is ignored');
  assert.ok(lines.includes('.mimosa/'), '.mimosa/ is ignored');
});
