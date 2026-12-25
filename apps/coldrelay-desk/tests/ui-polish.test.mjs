import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { assistantCollapsedFor } from '../src/lib/ui-mode.ts';
import { formatBand, formatUsd } from '../src/lib/format.ts';
import { temperatureBandSpan } from '../src/components/mandate-vault.ts';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const html = read('../index.html');
const mandateVault = read('../src/components/mandate-vault.ts');
const paretoChart = read('../src/components/pareto-chart.ts');
const main = read('../src/main.ts');
const site = read('../public/site.js');
const css = read('../src/styles/workbench.css');

test('the first screen explains the product and the three-step flow', () => {
  assert.match(html, /class="stage-intro"/);
  assert.match(html, /Four independent websites negotiate one <span class="no-break">cold-chain<\/span> order in your browser\./);
  assert.match(html, /<ol class="stepper" aria-label="How ColdRelay works">/);
  assert.equal((html.match(/<span class="step-num"/g) ?? []).length, 3, 'the stepper has exactly three steps');
  assert.match(html, /Set the clinic mandate — private fields stay on this page</);
  assert.match(html, /Run the coalition arbiter — each peer consents on its own origin</);
  assert.match(html, /Commit the hold — confirm each write on the supplier's own site</);
  assert.match(html, /id="arbiter-help"/);
  assert.match(html, /bounded heuristic candidate set/);
  assert.match(html, /id="scope-note"/);
  assert.match(html, /not cryptographic secrecy/);
  assert.match(html, /local browser ECDSA P-256 coalition receipt \(self-signed local integrity proof\)/);
  assert.match(html, /per-peer Ed25519 edge attestations verifying origin-signed hold\/dispatch terms/);
  assert.match(html, /role="group" aria-label="Demo controls"/);
  assert.match(html, /<details id="assistant-details" open>/);
});

test('demo controls stay clickable, and the assistant panel starts collapsed for Zero-Key', () => {
  assert.match(html, /class="demo-controls" role="group" aria-label="Demo controls"/);
  const controls = html.match(/<div class="demo-controls"[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.match(controls, /id="rogue-toggle"/);
  assert.match(controls, /id="reset"/);
  assert.match(main, /'Simulate rogue bid: ON' : 'Simulate rogue bid: Off'/);
  assert.match(site, /document\.documentElement\.dataset\.coldrelayKey = needsKey \? 'missing' : 'present'/);
  assert.match(main, /function syncAssistantDetails/);
  assert.doesNotMatch(html, /Rogue Peer Red-Team/);
});

test('public UI labels are plain-language and the limitations are honest', () => {
  const uiSources = [html, mandateVault, paretoChart, main, site, css].join('\n');
  for (const forbidden of [
    'Rogue peer neutralized',
    'Nash recommendation',
    'sly_data Privacy Lock',
    'dominates any single-hub',
    'Rogue Peer Red-Team',
    '✓ Rogue bid',
    '● openFDA',
  ]) {
    assert.ok(!uiSources.includes(forbidden), `UI source must not contain "${forbidden}"`);
  }
  assert.match(mandateVault, /Private mandate — stays on this page/);
  assert.match(mandateVault, /Spec field: sly_data \(local only\)/);
  assert.match(mandateVault, /Kept local \(never sent\)/);
  assert.match(mandateVault, /Sent to each peer via consent \(<140 chars\)/);
  assert.match(mandateVault, /Patient cohort note \(stays on this page\)/);
  assert.match(mandateVault, /cold-chain-rule/);
  assert.match(mandateVault, /temp-gauge/);
  assert.match(mandateVault, /temperatureBandSpan/);
  assert.match(mandateVault, /formatBand\(mandate\.requiredTempBand\)/);
  assert.match(paretoChart, /Rogue bid rejected by deterministic gates/);
  assert.match(paretoChart, /Declared-constraint checks only — does not attest supplier honesty; a lying peer with valid fields can win\./);
  assert.match(paretoChart, /Nash-style pick/);
  assert.match(paretoChart, /Nash-style pick: 1:1 buyer-vs-coalition score/);
  assert.match(paretoChart, /formatUsd\(/);
  assert.match(paretoChart, /frontier-line/);
  assert.match(paretoChart, /winner-guide/);
  assert.match(paretoChart, /grid-line/);
  assert.match(css, /@font-face/);
  assert.match(css, /Barlow Semi Condensed/);
  assert.match(css, /Barlow"/);
  assert.match(css, /\.stage-intro\s*\{/);
  assert.match(css, /\.stepper\s*\{/);
  assert.match(css, /\.demo-controls\s*\{/);
  assert.match(css, /\.assistant-summary\s*\{/);
  assert.match(css, /\.lock-spec\s*\{/);
  assert.match(css, /\.cold-chain-rule\s*\{/);
  assert.match(css, /\.temp-gauge\s*\{/);
  assert.match(css, /\.chart-band\s*\{/);
  assert.doesNotMatch(css, /font-style:\s*italic/);
  assert.doesNotMatch(html, /class="eyebrow"/);
  assert.equal(formatBand('2-8C'), '2–8 °C');
});

test('the cold-chain gauge spans the selected storage band on the −30..+25 °C scale', () => {
  assert.deepEqual(temperatureBandSpan('2-8C'), { start: 58.18, width: 10.91 });
  assert.deepEqual(temperatureBandSpan('-20C'), { start: 14.55, width: 7.27 });
  assert.deepEqual(temperatureBandSpan('unknown'), { start: 58.18, width: 10.91 });
});

test('money and temperature-band formatting stay consistent across the workbench', () => {
  assert.equal(formatUsd(4199.06), '$4,199.06');
  assert.equal(formatUsd(6000), '$6,000.00');
  assert.equal(formatUsd(1.5), '$1.50');
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatBand('2-8C'), '2–8 °C');
  assert.equal(formatBand('-20C'), '−20 °C');
});

test('assistantCollapsedFor only collapses the panel when no key is connected', () => {
  assert.equal(assistantCollapsedFor('missing'), true);
  assert.equal(assistantCollapsedFor('present'), false);
  assert.equal(assistantCollapsedFor(undefined), false);
});

test('CTAs sit above the Pareto chart and ledger exposes tamper test, proof export, and FDA shortage action', () => {
  const ctaIndex = html.indexOf('class="cta-row"');
  const paretoIndex = html.indexOf('id="pareto"');
  assert.ok(ctaIndex > 0 && paretoIndex > ctaIndex, 'CTAs must render above the Pareto chart for 1440×900 above-the-fold visibility');
  assert.match(html, /class="assistant-privacy-details"/);
  assert.match(paretoChart, /pareto-kpi-strip/);
  assert.match(mandateVault, /Apply shortage weights/);
  const ledger = read('../src/components/receipt-ledger.ts');
  assert.match(ledger, /Test Tamper \(\+1¢\)/);
  assert.match(ledger, /Download Proof JSON/);
  assert.match(ledger, /verifyPeerAttestation/);
  assert.match(ledger, /buildProofBundle/);
});
