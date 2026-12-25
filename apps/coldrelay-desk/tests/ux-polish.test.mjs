import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMiniDocument } from './mini-dom.mjs';
import {
  arbiterStatusMessage,
  maybeScrollParetoIntoView,
  orderRejections,
  renderParetoChart,
} from '../src/components/pareto-chart.ts';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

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

function makeWinner() {
  return {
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
}

function makeSolo() {
  return {
    coalitionId: 'CR-NORDIC-28|nordic|nordic/NB-INS-01:400',
    hubs: ['nordic'],
    legId: 'CR-NORDIC-28',
    allocations: [{ lotId: 'NB-INS-01', hubId: 'nordic', units: 400, agreedUnitPrice: 12.37 }],
    agreedFreightUsd: 600,
    totalCostUsd: 5587.98,
    effectiveShelfLifeDays: 47,
    transitHours: 20,
    thermalSafetyMarginHours: 3.5,
    dominated: true,
  };
}

function makeResult({ feasible = true } = {}) {
  const winner = makeWinner();
  const solo = makeSolo();
  return {
    mandateHash: 'mh',
    feasible,
    rejections: feasible ? [] : ['CAPACITY_INSUFFICIENT', 'BUDGET_INSUFFICIENT'],
    candidates: feasible ? [winner, solo] : [],
    paretoFrontier: feasible ? [winner] : [],
    nashWinner: feasible ? winner : null,
    publicSummary: null,
  };
}

function installDom() {
  const document = createMiniDocument();
  document.createElementNS = (_ns, tag) => document.createElement(tag);
  globalThis.document = document;
  return document;
}

function withWindowState({ innerWidth }, run) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = { innerWidth };
  try {
    return run();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else delete globalThis.window;
  }
}

test('Zero-Key solve scrolls #pareto back into view on desktop when consents push it above the viewport', () => {
  withWindowState({ innerWidth: 1440 }, () => {
    const calls = [];
    const scrolled = maybeScrollParetoIntoView({
      getBoundingClientRect: () => ({ top: -160 }),
      scrollIntoView: (options) => calls.push(options),
    });
    assert.equal(scrolled, true);
    assert.deepEqual(calls, [{ behavior: 'smooth', block: 'start' }], 'desktop scroll uses the same smooth top alignment');

    let visibleCalls = 0;
    const alreadyVisible = maybeScrollParetoIntoView({
      getBoundingClientRect: () => ({ top: 24 }),
      scrollIntoView: () => { visibleCalls += 1; },
    });
    assert.equal(alreadyVisible, false, 'an already-visible chart is not scrolled');
    assert.equal(visibleCalls, 0);
  });

  const main = read('../src/main.ts');
  assert.match(main, /maybeScrollParetoIntoView\(el\('pareto'\)\)/, 'main.ts scrolls through the viewport-aware helper');
  assert.doesNotMatch(main, /window\.innerWidth\s*<=\s*1100/, 'desktop solves are no longer gated behind a mobile width check');
});

test('infeasible mandate with connected peers reports Mandate infeasible and surfaces BUDGET_INSUFFICIENT first', () => {
  const infeasible = makeResult({ feasible: false });
  assert.equal(
    arbiterStatusMessage(infeasible, 3),
    'Mandate infeasible — no coalition cleared the gates.',
    'connected peers plus an infeasible solve never claims peers failed to respond',
  );
  assert.equal(arbiterStatusMessage(null, 0), 'No peer offers collected.');
  assert.equal(
    arbiterStatusMessage({ ...infeasible, feasible: true, nashWinner: makeWinner() }, 3),
    'Coalition feasible: nordic + meridian.',
  );
  assert.deepEqual(
    orderRejections(['CAPACITY_INSUFFICIENT', 'BUDGET_INSUFFICIENT']),
    ['BUDGET_INSUFFICIENT', 'CAPACITY_INSUFFICIENT'],
    'the budget gate is surfaced before lot-level capacity',
  );

  const document = installDom();
  const root = document.createElement('section');
  const desk = { mandate: () => mandate(), getLastResult: () => infeasible };
  renderParetoChart(root, desk);
  const reasons = root.querySelector('.infeasible-reasons');
  assert.ok(reasons, 'infeasible banner renders rejection reasons');
  assert.match(reasons.textContent, /^BUDGET_INSUFFICIENT, CAPACITY_INSUFFICIENT/, 'BUDGET_INSUFFICIENT renders first');

  const main = read('../src/main.ts');
  assert.match(main, /arbiterStatusMessage\(result,\s*connected\)/, 'main.ts uses the distinct status helper');
});

test('best solo renders a distinct outlined diamond marker and legend jump cue', () => {
  const document = installDom();
  const root = document.createElement('section');
  const winner = makeWinner();
  const solo = makeSolo();
  const result = {
    mandateHash: 'mh',
    feasible: true,
    rejections: [],
    candidates: [winner, solo],
    paretoFrontier: [winner],
    nashWinner: winner,
    publicSummary: null,
  };
  const desk = { mandate: () => mandate(), getLastResult: () => result };
  renderParetoChart(root, desk);

  const marker = root.querySelector('polygon.solo-marker');
  assert.ok(marker, 'best solo has an outlined diamond marker');
  assert.equal(marker.getAttribute('data-coalition-id'), solo.coalitionId);
  const soloDot = root.querySelectorAll('circle.dot').find((dot) => dot.dataset.coalitionId === solo.coalitionId);
  assert.ok(soloDot, 'the keyboard-accessible circle dot remains for the solo point');
  const legend = root.querySelector('.pareto-legend')?.textContent ?? '';
  assert.match(legend, /Dominated \(click any dot to inspect\)/);
  assert.match(legend, /Best solo → winner: .*24\.9%.*\+20 d/, 'legend calls out the jump from best solo to winner');
});

test('compact mobile SVG margins keep the Y-axis label clear of ticks and solo labels inside the viewBox', () => {
  withWindowState({ innerWidth: 390 }, () => {
    const document = installDom();
    const root = document.createElement('section');
    const desk = { mandate: () => mandate(), getLastResult: () => makeResult() };
    renderParetoChart(root, desk);

    const svg = root.querySelector('svg');
    assert.ok(svg, 'chart SVG renders');
    const [viewX, viewY, viewW] = svg.getAttribute('viewBox').split(' ').map(Number);
    assert.equal(viewX, 0);
    assert.equal(viewY, 0);
    const labels = root.querySelectorAll('text.axis-label');
    const yLabel = labels.find((label) => label.textContent === 'Delivered shelf-life (days)');
    assert.ok(yLabel, 'Y-axis label renders');
    const yLabelX = Number(yLabel.getAttribute('x'));
    const yTicks = root.querySelectorAll('text.axis-tick').filter((tick) => /^\d+ d$/.test(tick.textContent));
    assert.equal(yTicks.length, 2);
    for (const tick of yTicks) {
      assert.ok(
        Number(tick.getAttribute('x')) - yLabelX >= 30,
        `Y-axis label x=${yLabelX} clears tick x=${tick.getAttribute('x')}`,
      );
    }
    for (const label of root.querySelectorAll('text.dot-label')) {
      const x = Number(label.getAttribute('x'));
      const anchor = label.getAttribute('text-anchor');
      const estWidth = Math.max(54, label.textContent.length * 6.8);
      const left = anchor === 'end' ? x - estWidth : x;
      const right = anchor === 'end' ? x : x + estWidth;
      assert.ok(left >= 0 && right <= viewW - 8, `label "${label.textContent}" stays inside the mobile viewBox (${left}..${right})`);
    }
  });
});

test('desk UI templates contain no missing-space-before-parenthesis typos', () => {
  const sources = [
    '../index.html',
    '../src/main.ts',
    '../src/components/mandate-vault.ts',
    '../src/components/pareto-chart.ts',
    '../src/components/receipt-ledger.ts',
    '../public/site.js',
  ].map((path) => read(path)).join('\n');
  for (const bad of [
    'Min shelf-life(',
    'Max transit(',
    'cohort note(',
    'Dominated(',
    'provider(optional)',
    'verified(self-signed)',
    'Tamper(+1',
  ]) {
    assert.ok(!sources.includes(bad), `desk UI must not contain "${bad}"`);
  }
  for (const good of [
    'Min shelf-life (d)',
    'Max transit (h)',
    'Patient cohort note (stays on this page)',
    'Dominated (click any dot to inspect)',
    'provider (optional)',
    'Local ECDSA P-256 verified (self-signed)',
    'Test Tamper (+1¢)',
  ]) {
    assert.ok(sources.includes(good), `desk UI should contain "${good}"`);
  }
});

test('mobile CSS reorders stage above vault, raises tap targets to 36px, and calms the Zero-Key BYOK badge', () => {
  const css = read('../src/styles/workbench.css');
  const mobileBlocks = [...css.matchAll(/@media \(max-width: 768px\) \{([\s\S]*?)\n\}/g)].map((match) => match[1]);
  const mobile = mobileBlocks.join('\n');
  assert.ok(mobileBlocks.length >= 1, 'a <=768px media block exists');
  assert.match(mobile, /\.stage\s*\{[^}]*order:\s*1;/);
  assert.match(mobile, /#vault\s*\{[^}]*order:\s*3;/);
  assert.match(mobile, /min-height:\s*36px;/);
  for (const selector of ['.chip', 'button.ghost', 'button.primary', 'button.secondary', '.vault-field input', '.vault-field select']) {
    assert.ok(mobile.includes(selector), `mobile tap-target rule covers ${selector}`);
  }
  assert.match(css, /html\[data-coldrelay-key="missing"\] #agent-app \.ns-llmbadge\.error/);
  assert.match(css, /content:\s*"Optional BYOK"/);
  assert.match(css, /html\[data-coldrelay-key="missing"\] #agent-app \.ns-llmbadge\.error[\s\S]*?font-size:\s*0/);
});
