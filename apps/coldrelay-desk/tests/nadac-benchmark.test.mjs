import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMiniDocument } from './mini-dom.mjs';
import {
  clearNadacCache,
  createNadacBenchmarkRefresher,
  fetchNadacBenchmark,
  getCachedNadacBenchmark,
  parseNadacResponse,
} from '../src/lib/nadac-benchmark.ts';
import { renderMandateVault, updateNadacBenchmark } from '../src/components/mandate-vault.ts';
import { renderParetoChart } from '../src/components/pareto-chart.ts';

const LIVE_PAYLOAD = {
  results: [{
    ndc_description: 'INSULIN GLARGINE-YFGN U100 VL',
    ndc: '83257001411',
    nadac_per_unit: '6.08508',
    pricing_unit: 'ML',
    effective_date: '12/23/2026',
  }],
};

const LIVE_BENCHMARK = {
  sku: 'INS-GLAR-100',
  source: 'live',
  ndcDescription: 'INSULIN GLARGINE-YFGN U100 VL',
  ndc: '83257001411',
  nadacPerUnit: 6.08508,
  pricingUnit: 'ML',
  effectiveDate: '2026-12-23',
  sourceUrl: 'https://data.medicaid.gov/api/1/datastore/query/test',
  label: 'Live CMS NADAC · $6.09 / ML (as of 2026-12-23)',
  note: 'Retail Medicaid acquisition reference — informational, not a supplier quote',
};

const SNAPSHOT_BENCHMARK = {
  ...LIVE_BENCHMARK,
  source: 'snapshot',
  label: 'CMS NADAC reference (snapshot 2026-12-23)',
};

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

function mandate(overrides = {}) {
  return {
    sku: 'INS-GLAR-100',
    requiredUnits: 400,
    requiredTempBand: '2-8C',
    maxBudgetUsd: 7500,
    minRemainingShelfLifeDays: 45,
    maxTransitHours: 72,
    wCost: 0.4,
    wFreshness: 0.25,
    wSpeed: 0.2,
    wThermal: 0.15,
    ...overrides,
  };
}

function installMiniDocument() {
  const document = createMiniDocument();
  document.createElementNS = (_ns, tag) => document.createElement(tag);
  globalThis.document = document;
  return document;
}

test('parses a real-shaped CMS NADAC payload into a live benchmark with exact units and date', () => {
  const live = parseNadacResponse('INS-GLAR-100', LIVE_PAYLOAD);
  assert.ok(live);
  assert.equal(live.source, 'live');
  assert.equal(live.ndcDescription, 'INSULIN GLARGINE-YFGN U100 VL');
  assert.equal(live.ndc, '83257001411');
  assert.equal(live.nadacPerUnit, 6.08508);
  assert.equal(live.pricingUnit, 'ML');
  assert.equal(live.effectiveDate, '2026-12-23');
  assert.match(live.label, /^Live CMS NADAC · \$6\.09 \/ ML \(as of 2026-12-23\)$/);
  assert.match(live.sourceUrl, /^https:\/\/data\.medicaid\.gov\/api\/1\/datastore\/query\//);

  const iso = parseNadacResponse('INS-GLAR-100', {
    results: [{ ...LIVE_PAYLOAD.results[0], effective_date: '2026-12-23' }],
  });
  assert.equal(iso?.effectiveDate, '2026-12-23');

  assert.equal(parseNadacResponse('INS-GLAR-100', { results: [] }), null, 'empty live row for a priced SKU falls back to snapshot');
  assert.equal(parseNadacResponse('INS-GLAR-100', { results: [{ ...LIVE_PAYLOAD.results[0], nadac_per_unit: 'not-a-number' }] }), null);
  assert.equal(parseNadacResponse('INS-GLAR-100', { results: [{ ...LIVE_PAYLOAD.results[0], pricing_unit: '' }] }), null);
  assert.equal(parseNadacResponse('UNKNOWN-SKU', LIVE_PAYLOAD), null);
  assert.equal(parseNadacResponse('INS-GLAR-100', null), null);
});

test('fetchNadacBenchmark retries once after a timeout/network rejection and succeeds on the second attempt', async () => {
  clearNadacCache();
  await withFetchMock(async (_url, _options, call) => {
    if (call === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return { ok: true, json: async () => LIVE_PAYLOAD };
  }, async (calls) => {
    const result = await fetchNadacBenchmark('INS-GLAR-100');
    assert.ok(result);
    assert.equal(result.source, 'live');
    assert.equal(calls.length, 2, 'one automatic retry after the first failure');
    for (const call of calls) {
      assert.equal(call.options.referrerPolicy, 'no-referrer');
      assert.ok(call.options.signal, 'timeout signal is passed to fetch');
    }
    const third = await fetchNadacBenchmark('INS-GLAR-100');
    assert.equal(third?.source, 'live');
    assert.equal(calls.length, 2, 'a live hit is cached instead of refetched');
  });
});

test('fetchNadacBenchmark falls back to the verified Step-0 snapshot after two failures', async () => {
  clearNadacCache();
  await withFetchMock(async () => {
    throw new Error('offline');
  }, async (calls) => {
    const result = await fetchNadacBenchmark('INS-GLAR-100');
    assert.ok(result);
    assert.equal(calls.length, 2, 'initial attempt plus one retry');
    assert.equal(result.source, 'snapshot');
    assert.equal(result.ndcDescription, 'INSULIN GLARGINE-YFGN U100 VL');
    assert.equal(result.ndc, '83257001411');
    assert.equal(result.nadacPerUnit, 6.08508);
    assert.equal(result.pricingUnit, 'ML');
    assert.equal(result.effectiveDate, '2026-12-23');
    assert.equal(result.label, 'CMS NADAC reference (snapshot 2026-12-23)');
    assert.doesNotMatch(JSON.stringify(result), /offline fixture/i);
  });
});

test('CMS requests use only static SKU-enum URLs, never sly_data or mandate text, and set no-referrer', async () => {
  clearNadacCache();
  for (const sku of ['INS-GLAR-100', 'RAB-IG-150', 'MCV4-CONJ-10', 'MRNA-RESP-20']) {
    await withFetchMock(async (url) => {
      if (sku === 'INS-GLAR-100') return { ok: true, json: async () => LIVE_PAYLOAD };
      return { ok: true, json: async () => ({ results: [], count: 0 }) };
    }, async (calls) => {
      const result = await fetchNadacBenchmark(sku);
      assert.ok(result, `${sku} returns a benchmark or honest not-listed result`);
      assert.equal(calls.length, 1, `${sku} stops after a non-retryable 200 JSON response`);
      const [{ url, options }] = calls;
      assert.match(url, /^https:\/\/data\.medicaid\.gov\/api\/1\/datastore\/query\/8c2b77ba-937e-57b2-bf28-9446e6ce793b\?/);
      assert.equal(options.referrerPolicy, 'no-referrer');
      assert.equal(result.sourceUrl, url);
      for (const forbidden of ['sly_data', 'patientCohortNote', 'Oncology', 'maxBudgetUsd', 'requiredUnits']) {
        assert.ok(!url.includes(forbidden), `${sku} query URL must not contain ${forbidden}`);
      }
    });
  }
});

test('not-listed SKUs return an honest note with null price fields and never fabricate numbers', async () => {
  clearNadacCache();
  const rabies = parseNadacResponse('RAB-IG-150', { results: [], count: 0 });
  assert.ok(rabies);
  assert.equal(rabies.source, 'not-listed');
  assert.equal(rabies.nadacPerUnit, null);
  assert.equal(rabies.pricingUnit, null);
  assert.equal(rabies.effectiveDate, null);
  assert.equal(rabies.ndcDescription, null);
  assert.match(rabies.label, /Not listed in retail Medicaid NADAC/);
  assert.match(rabies.note, /Hospital-administered biologic — not priced in retail Medicaid NADAC/);

  const cached = getCachedNadacBenchmark('MRNA-RESP-20');
  assert.equal(cached?.source, 'not-listed');
  assert.equal(cached?.nadacPerUnit, null);
  assert.match(cached?.label ?? '', /Not listed in retail Medicaid NADAC/);

  await withFetchMock(async () => ({ ok: true, json: async () => ({ results: [], count: 0 }) }), async () => {
    const liveEmpty = await fetchNadacBenchmark('MCV4-CONJ-10');
    assert.equal(liveEmpty?.source, 'not-listed');
    assert.equal(liveEmpty?.nadacPerUnit, null);
    assert.equal(liveEmpty?.pricingUnit, null);
    assert.equal(liveEmpty?.effectiveDate, null);
  });
  assert.equal(getCachedNadacBenchmark('UNKNOWN-SKU'), null);
});

test('refresher retries after a snapshot fallback but dedupes once a live result settles', async () => {
  let calls = 0;
  let live = false;
  const refresher = createNadacBenchmarkRefresher(async () => {
    calls += 1;
    return live ? LIVE_BENCHMARK : SNAPSHOT_BENCHMARK;
  });
  const seen = [];
  await refresher.refresh('INS-GLAR-100', (benchmark) => seen.push(benchmark));
  await refresher.refresh('INS-GLAR-100', (benchmark) => seen.push(benchmark));
  assert.equal(calls, 2, 'a snapshot fallback remains retryable on the next render');
  live = true;
  await refresher.refresh('INS-GLAR-100', (benchmark) => seen.push(benchmark));
  assert.equal(calls, 3);
  await refresher.refresh('INS-GLAR-100', (benchmark) => seen.push(benchmark));
  assert.equal(calls, 3, 'live results are deduped');
  assert.equal(seen.at(-1)?.source, 'live');
});

test('Mandate Vault renders the CMS NADAC benchmark with textContent and updates it in place', () => {
  const document = installMiniDocument();
  const root = document.createElement('aside');
  root.id = 'vault';
  document.body.append(root);
  const desk = {
    mandate: () => mandate(),
    setMandate: () => ({ ok: true, version: 1 }),
    snapshot: () => ({}),
  };
  const fdaSignal = {
    sku: 'INS-GLAR-100',
    source: 'openFDA live',
    endpointLabel: 'U.S. FDA Drug Shortages API',
    sourceUrl: 'https://api.fda.gov/drug/shortages.json?search=test',
    productName: 'Insulin Glargine-aglr Injection',
    genericName: 'Insulin Glargine-aglr Injection',
    detail: 'Status: To Be Discontinued',
    company: 'Manufacturer not specified',
    updated: '2026-09-01',
  };

  renderMandateVault(
    root,
    desk,
    () => 'request',
    { 'INS-GLAR-100': { tempBand: '2-8C' } },
    undefined,
    fdaSignal,
    undefined,
    undefined,
    LIVE_BENCHMARK,
  );

  const box = root.querySelector('.nadac-benchmark');
  assert.ok(box, 'benchmark box renders inside the Mandate Vault');
  const text = box.textContent;
  assert.match(text, /Live CMS NADAC · \$6\.09 \/ ML \(as of 2026-12-23\)/);
  assert.match(text, /INSULIN GLARGINE-YFGN U100 VL/);
  assert.match(text, /\$6\.09 \/ ML/);
  assert.match(text, /2026-12-23/);
  const link = box.querySelector('a');
  assert.equal(link?.href, LIVE_BENCHMARK.sourceUrl);
  assert.equal(link?.rel, 'noopener noreferrer');
  assert.ok(root.querySelector('.fda-signal'), 'openFDA signal still renders above it');

  assert.equal(updateNadacBenchmark(root, SNAPSHOT_BENCHMARK), true);
  const snapshotText = root.querySelector('.nadac-benchmark')?.textContent ?? '';
  assert.match(snapshotText, /CMS NADAC reference \(snapshot 2026-12-23\)/);
  assert.match(snapshotText, /\$6\.09 \/ ML/);
  assert.equal(updateNadacBenchmark(document.createElement('div'), SNAPSHOT_BENCHMARK), false);
});

test('Pareto winner breakdown prints the settled per-unit cost beside the live NADAC retail reference', () => {
  const document = installMiniDocument();
  const root = document.createElement('section');
  root.id = 'pareto';
  document.body.append(root);
  const winner = {
    coalitionId: 'CR-MILKRUN-28|meridian+nordic|meridian/MP-INS-01:150,nordic/NB-INS-01:250',
    hubs: ['nordic', 'meridian'],
    legId: 'CR-MILKRUN-28',
    allocations: [
      { lotId: 'NB-INS-01', hubId: 'nordic', units: 250, agreedUnitPrice: 10.5 },
      { lotId: 'MP-INS-01', hubId: 'meridian', units: 150, agreedUnitPrice: 10.5 },
    ],
    agreedFreightUsd: 640,
    totalCostUsd: 4199.06,
    effectiveShelfLifeDays: 67,
    transitHours: 18,
    thermalSafetyMarginHours: 4.5,
    dominated: false,
  };
  const result = {
    mandateHash: 'mh',
    feasible: true,
    rejections: [],
    candidates: [winner],
    paretoFrontier: [winner],
    nashWinner: winner,
    publicSummary: null,
  };
  const desk = {
    mandate: () => mandate(),
    getLastResult: () => result,
  };

  renderParetoChart(root, desk, undefined, null, null, LIVE_BENCHMARK);
  const line = root.querySelector('.breakdown-benchmark');
  assert.ok(line, 'benchmark comparison line renders in the winner breakdown');
  assert.match(line.textContent, /\$10\.50 \/ unit/);
  assert.match(line.textContent, /\$6\.09 \/ ML, effective 2026-12-23/);
  assert.match(line.textContent, /Live CMS Medicaid NADAC retail reference/);

  root.replaceChildren();
  renderParetoChart(root, desk, undefined, null, null, SNAPSHOT_BENCHMARK);
  const snapshotLine = root.querySelector('.breakdown-benchmark');
  assert.match(snapshotLine?.textContent ?? '', /CMS NADAC reference \(snapshot 2026-12-23\)/);
  assert.match(snapshotLine?.textContent ?? '', /\$10\.50 \/ unit/);

  root.replaceChildren();
  renderParetoChart(root, desk, undefined, null, null, {
    ...LIVE_BENCHMARK,
    source: 'not-listed',
    nadacPerUnit: null,
    pricingUnit: null,
    effectiveDate: null,
    ndcDescription: null,
  });
  assert.equal(root.querySelector('.breakdown-benchmark'), null, 'not-listed SKUs show no fabricated comparison');
});

test('NADAC sources use no innerHTML sinks', () => {
  for (const path of [
    '../src/lib/nadac-benchmark.ts',
    '../src/components/mandate-vault.ts',
    '../src/components/pareto-chart.ts',
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\.innerHTML\s*=/, `${path} must not assign innerHTML`);
    assert.doesNotMatch(source, /innerHTML\s*\+=/, `${path} must not append innerHTML`);
  }
});
