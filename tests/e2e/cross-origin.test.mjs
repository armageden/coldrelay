// ColdRelay Task 7: the 4-origin Playwright E2E suite.
//
// Runs a real headless Chromium against the four live local origins from
// `scripts/origins.mjs` `resolveOrigins('local')`:
//   desk      http://127.0.0.2:8080   (the buyer workbench under test)
//   nordic    http://localhost:8081
//   meridian  http://[::1]:8082
//   cryoroute http://127.0.0.1:8083
//
// The suite starts `scripts/dev-cluster.mjs` itself when no cluster answers yet,
// so `node --test tests/e2e/cross-origin.test.mjs` works standalone. When a
// cluster is already serving the four origins it is reused, not re-spawned.
//
// Not part of `npm test` (it needs the live cluster); run it via
// `npm run test:e2e`.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { resolveOrigins } from '../../scripts/origins.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const origins = resolveOrigins('local');
const PEER_ORIGINS = [origins.nordic, origins.meridian, origins.cryoroute];

/** Buyer `sly_data` that must never cross an origin boundary. */
const BUYER_SECRETS = ['maxBudgetUsd', 'patientCohortNote', 'sly_data'];

/** Console-error text that means a cross-origin / CSP failure, not a plain 404. */
function isCorsOrCsp(text) {
  return /cors|content security policy|refused to (?:load|display|frame|connect)|blocked (?:by|before)/i
    .test(text);
}

function isExpectedLocalDevCluster404({ text, url }) {
  if (!/\b404\b/.test(text)) return false;
  try {
    const failed = new URL(url);
    return PEER_ORIGINS.some((origin) => new URL(origin).origin === failed.origin)
      && ['/api/sealed-offers', '/api/sealed-routes'].includes(failed.pathname);
  } catch {
    return false;
  }
}

// --- cluster lifecycle -------------------------------------------------------

let cluster = null; // the dev-cluster child we spawned (null when reusing one)
let browser = null;
const allPageSignals = [];

async function originResponds(origin) {
  try {
    const response = await fetch(`${origin}/agent-manifest.json`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function allOriginsRespond() {
  const results = await Promise.all([origins.desk, ...PEER_ORIGINS].map(originResponds));
  return results.every(Boolean);
}

async function waitForOrigins(deadlineMs) {
  const started = Date.now();
  while (Date.now() - started < deadlineMs) {
    if (await allOriginsRespond()) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the 4 local origins did not all answer within ${deadlineMs}ms`);
}

before(async () => {
  const deskManifestPath = join(ROOT, 'apps/coldrelay-desk/dist/agent-manifest.json');
  if (existsSync(deskManifestPath)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(deskManifestPath, 'utf8'));
    } catch {
      throw new Error('apps/coldrelay-desk/dist is not built for local target; run npm run build:all first');
    }
    if (!Array.isArray(manifest.allowed_peers) || !manifest.allowed_peers.includes(origins.nordic)) {
      throw new Error('apps/coldrelay-desk/dist is not built for local target; run npm run build:all first');
    }
  }
  if (!(await allOriginsRespond())) {
    cluster = spawn('node', [join(ROOT, 'scripts/dev-cluster.mjs')], {
      cwd: ROOT,
      stdio: 'ignore',
      detached: true,
    });
    await waitForOrigins(90000);
  }
  browser = await chromium.launch();
});

after(async () => {
  try {
    for (const [index, signals] of allPageSignals.entries()) {
      assert.deepEqual(
        signals.consoleErrors.filter((error) => !isExpectedLocalDevCluster404(error)),
        [],
        `desk page ${index + 1} has no unexpected console errors`,
      );
    }
  } finally {
    if (browser) await browser.close();
    if (cluster) {
      try {
        process.kill(-cluster.pid, 'SIGTERM'); // the group: dev-cluster + its 4 servers
      } catch {
        cluster.kill('SIGTERM');
      }
    }
  }
});

// --- page helpers ---------------------------------------------------------------

/**
 * Open the desk in a fresh context (fresh localStorage on every origin) with all
 * runtime signals wired: console errors, page errors, failed requests, and every
 * request that leaves for a peer origin.
 */
async function openDesk({ viewport } = {}) {
  const context = await browser.newContext(viewport ? { viewport } : {});
  const page = await context.newPage();
  const signals = {
    consoleErrors: [],
    corsCspErrors: [],
    pageErrors: [],
    requestFailures: [],
    peerRequests: [],
  };
  allPageSignals.push(signals);
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    signals.consoleErrors.push({ text: message.text(), url: message.location().url });
    if (isCorsOrCsp(message.text())) signals.corsCspErrors.push(message.text());
  });
  page.on('pageerror', (error) => signals.pageErrors.push(error.message));
  page.on('requestfailed', (request) =>
    signals.requestFailures.push({ url: request.url(), error: request.failure()?.errorText ?? 'unknown' }));
  page.on('request', (request) => {
    if (PEER_ORIGINS.some((origin) => request.url().startsWith(origin))) {
      signals.peerRequests.push({ url: request.url(), postData: request.postData() ?? '' });
    }
  });
  await page.goto(origins.desk, { waitUntil: 'load' });
  // The workbench runs the arbiter through the booted assistant engine.
  await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
  return { context, page, signals };
}

/** Answer the three Zero-Key consent cards in the order the peers are asked. */
async function answerConsentCards(page, decisionForOrigin) {
  const existing = await page.locator('.ns-consent').count();
  await page.click('#run-arbiter');
  assert.ok(
    await page.locator('#run-arbiter').isDisabled(),
    'the arbiter button is disabled while the federation is in flight',
  );
  assert.ok(await page.locator('#reset').isDisabled(), 'desk reset is disabled while the federation is in flight');
  assert.ok(
    await page.locator('#vault input, #vault select').evaluateAll((controls) => controls.every((control) => control.disabled)),
    'mandate controls cannot change while the federation is in flight',
  );
  for (let index = 0; index < 3; index += 1) {
    const targetIndex = existing + index;
    await page.waitForFunction(
      (count) => document.querySelectorAll('.ns-consent').length > count,
      targetIndex,
      { timeout: 30000 },
    );
    const card = page.locator('.ns-consent').nth(targetIndex);
    const sub = (await card.locator('.ns-consent-sub').textContent()) ?? '';
    const match = sub.match(/https?:\/\/[^\s]+/);
    assert.ok(match, `consent card ${index} names an origin: "${sub}"`);
    const decision = decisionForOrigin(match[0]);
    await card.locator(`button[data-d="${decision}"]`).click();
  }
}

/** Wait until the federation has settled into a final status line. */
async function waitForSettled(page) {
  await page.waitForFunction(
    () => /Coalition feasible|No peer offers collected|Mandate infeasible/.test(
      document.querySelector('#status')?.textContent ?? '',
    ),
    null,
    { timeout: 60000 },
  );
  assert.ok(await page.locator('#reset').isEnabled(), 'desk reset is enabled after the federation settles');
  assert.ok(
    await page.locator('#vault input, #vault select').evaluateAll((controls) => controls.every((control) => !control.disabled)),
    'mandate controls are enabled after the federation settles',
  );
}

/** Reset the demo, load the insulin preset, and contact the peers as directed. */
async function runFederation(page, decisionForOrigin) {
  await runPreset(page, 'Insulin', decisionForOrigin);
}

/** Reset the demo, load one named preset, and contact the peers as directed. */
async function runPreset(page, presetLabel, decisionForOrigin) {
  await page.click('#reset');
  await page.click(`#presets button:has-text("${presetLabel}")`);
  await answerConsentCards(page, decisionForOrigin);
  await waitForSettled(page);
  assert.ok(
    await page.locator('#run-arbiter').isEnabled(),
    'the arbiter button is re-enabled after the federation settles',
  );
}

/** Commit the visible Nash winner through the irreversible dialog and wait for the receipt. */
async function commitWinner(page) {
  await page.click('#commit-hold');
  const dialog = page.locator('dialog.assistant-review');
  await dialog.waitFor({ timeout: 30000 });
  assert.ok(await page.locator('#reset').isDisabled(), 'desk reset is disabled while the commit confirmation is pending');
  await dialog.locator('button:has-text("Commit the hold")').click();
  await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
  assert.equal(await page.locator('#ledger .receipt .badge').first().getAttribute('role'), 'status');
  assert.equal(await page.locator('#ledger .receipt .badge').first().getAttribute('aria-live'), 'polite');
  assert.equal(await page.locator('#ledger .peer-status').first().getAttribute('role'), 'status');
  assert.equal(await page.locator('#ledger .peer-status').first().getAttribute('aria-live'), 'polite');
}

/** The Nash winner breakdown badge, title, per-allocation lines, landed cost and delta. */
async function readBreakdown(page) {
  const badge = (await page.locator('#pareto .breakdown .badge').textContent()) ?? '';
  const title = (await page.locator('#pareto .breakdown-title').textContent()) ?? '';
  const lines = await page.locator('#pareto .breakdown-line').allTextContents();
  const allocations = [];
  let landedCost = null;
  for (const line of lines) {
    const allocation = line.match(/^(\d+) × (\S+) \((\w+)\) @ \$([\d.]+)$/);
    if (allocation) {
      allocations.push({ units: allocation[1], lotId: allocation[2], hubId: allocation[3] });
      continue;
    }
    const cost = line.match(/Landed cost \$([\d,]+\.\d{2})/);
    if (cost) landedCost = cost[1];
  }
  // The "why the coalition wins" delta block only renders when a solo candidate
  // exists, so a preset with no surviving solo leg has no delta line.
  const deltaNode = page.locator('#pareto .delta-line');
  const delta = (await deltaNode.count()) > 0 ? ((await deltaNode.textContent()) ?? '') : '';
  return { badge, title, allocations, landedCost, delta };
}

/** Wait for one peer ledger row's status to match, polling plain DOM in the page. */
async function waitForPeerStatus(page, peerName, pattern, timeout = 30000) {
  await page.waitForFunction(
    ({ name, source }) => {
      for (const row of document.querySelectorAll('#ledger .peer-row')) {
        if (!row.textContent.includes(name)) continue;
        const text = row.querySelector('.peer-status')?.textContent ?? '';
        if (new RegExp(source).test(text)) return true;
      }
      return false;
    },
    { name: peerName, source: pattern.source },
    { timeout },
  );
}

/** Wait for the Nordic ledger row's status to match, polling plain DOM in the page. */
async function waitForNordicStatus(page, pattern, timeout = 30000) {
  await waitForPeerStatus(page, 'Nordic', pattern, timeout);
}

/** One peer ledger row's status text right now. */
async function peerStatus(page, peerName) {
  return (await page
    .locator(`#ledger .peer-row:has-text("${peerName}") .peer-status`)
    .textContent()) ?? '';
}

/** The Nordic ledger row's status text right now. */
async function nordicStatus(page) {
  return peerStatus(page, 'Nordic');
}

/** Open one peer's real write window from the ledger and return the popup. */
async function openPeerWindow(page, peerName) {
  const popupPromise = page.waitForEvent('popup', { timeout: 30000 });
  await page.click(`#ledger .peer-row:has-text("${peerName}") button`);
  const prompt = page.locator('.ns-action-window').last();
  await prompt.waitFor({ timeout: 30000 });
  await prompt.locator('button[data-d="open"]').click();
  return popupPromise;
}

/**
 * Click one peer's ledger button, confirm in its real cross-origin write window, and
 * resolve the ledger status text the desk captured.
 *
 * The peer either renders its confirm form (an acceptable write) or refuses the request
 * outright (a stale version), so the form click is best-effort and the returned ledger
 * status is the authoritative result.
 */
async function confirmPeerWrite(page, peerName, confirmLabel) {
  const popup = await openPeerWindow(page, peerName);
  const clicked = popup
    .waitForSelector(`button:has-text("${confirmLabel}")`, { timeout: 30000 })
    .then(() => popup.click(`button:has-text("${confirmLabel}")`))
    .catch(() => null); // refused before the form rendered: nothing to click
  await waitForPeerStatus(page, peerName, /Confirmed|Failed/);
  const status = await peerStatus(page, peerName);
  const popupUrl = popup.url();
  await popup.close().catch(() => {});
  await clicked;
  return { status, popupUrl };
}

/**
 * Place the Nordic hold in its real hub window; resolves the ledger status text.
 *
 * The hub either renders its confirm form (an acceptable hold) or refuses the
 * request outright (a stale version), so the form click is best-effort and the
 * returned ledger status is the authoritative result. The desk itself closes the
 * popup once it has the hold code, so reading the popup afterwards is best-effort.
 */
async function placeNordicHold(page, expectedVersion) {
  const popup = await openPeerWindow(page, 'Nordic');
  if (expectedVersion !== undefined) {
    await popup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
    const text = (await popup.locator('body').textContent()) ?? '';
    assert.match(text, new RegExp(`Version ${expectedVersion} · Mandate `));
    await popup.click('button:has-text("Place this hold")');
    await waitForNordicStatus(page, /Confirmed|Failed/);
    const status = await nordicStatus(page);
    await popup.close().catch(() => {});
    return status;
  }
  const clicked = popup
    .waitForSelector('button:has-text("Place this hold")', { timeout: 30000 })
    .then(() => popup.click('button:has-text("Place this hold")'))
    .catch(() => null); // refused before the form rendered: nothing to click
  await waitForNordicStatus(page, /Confirmed|Failed/);
  const status = await nordicStatus(page);
  await popup.close().catch(() => {});
  await clicked; // surface a genuine click failure; null means the hub refused first
  return status;
}

// --- tests -------------------------------------------------------------------

describe('ColdRelay 4-origin E2E (local cluster)', () => {
  test('declining the Nordic consent card sends zero requests to that origin', async () => {
    const { context, page, signals } = await openDesk();
    try {
      // Reset Demo contacts each peer to restore its browser-local inventory, so clear
      // the request log after that explicit reset and measure the consent decline run.
      await page.click('#reset');
      await page.waitForFunction(
        () => /Desk and all three peer demo origins reset/.test(document.querySelector('#status')?.textContent ?? ''),
        null,
        { timeout: 30000 },
      );
      signals.peerRequests.length = 0;
      await page.click('#presets button:has-text("Insulin")');
      await answerConsentCards(page, (origin) => (origin === origins.nordic ? 'decline' : 'allow'));
      await waitForSettled(page);

      const runLog = (await page.locator('#run-log').textContent()) ?? '';
      assert.match(runLog, /Declined Nordic BioVault/, 'the decline is logged');
      assert.match(runLog, /Meridian PharmaHub answered/, 'Meridian was still contacted');
      assert.match(runLog, /CryoRoute Carrier answered/, 'CryoRoute was still contacted');

      const nordicRequests = signals.peerRequests.filter((entry) => entry.url.startsWith(origins.nordic));
      assert.equal(
        nordicRequests.length,
        0,
        `no request may reach ${origins.nordic}; saw: ${nordicRequests.map((r) => r.url).join(', ')}`,
      );
      assert.ok(
        signals.peerRequests.some((entry) => entry.url.startsWith(origins.meridian)),
        'Meridian was really contacted',
      );
      assert.ok(
        signals.peerRequests.some((entry) => entry.url.startsWith(origins.cryoroute)),
        'CryoRoute was really contacted',
      );
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a Pareto rerender during peer confirmation does not deadlock the live ledger button', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');
      await commitWinner(page);

      const peerButton = page.locator('#ledger .peer-row:has-text("Nordic") .peer-button').first();
      const writeKey = await peerButton.getAttribute('data-write-key');
      assert.ok(writeKey, 'the Nordic peer write is keyed');
      await peerButton.click();
      await page.locator('.ns-action-window').last().waitFor({ timeout: 30000 });

      await page.locator('#pareto .pareto-inspect .inspect-chip').first().click();
      await page.locator('.ns-action-window').last().locator('button[data-d="cancel"]').click();
      await page.waitForFunction((key) => {
        const button = [...document.querySelectorAll('#ledger .peer-button')]
          .find((candidate) => candidate.dataset.writeKey === key);
        return button && !button.disabled && /^Failed/.test(button.parentElement?.querySelector('.peer-status')?.textContent ?? '');
      }, writeKey, { timeout: 30000 });

      const liveButton = await page.locator('#ledger .peer-button').evaluateAll((buttons, key) =>
        buttons.find((button) => button.dataset.writeKey === key)?.disabled, writeKey);
      const liveStatus = await page.locator('#ledger .peer-button').evaluateAll((buttons, key) =>
        buttons.find((button) => button.dataset.writeKey === key)?.parentElement?.querySelector('.peer-status')?.textContent, writeKey);
      assert.equal(liveButton, false, 'the live write button is re-enabled after cancellation');
      assert.match(liveStatus ?? '', /Failed|cancel/i, 'the live status reports the failed/cancelled confirmation');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('preset chips and rogue toggle remain inert while arbiter consent is pending', async () => {
    const { context, page, signals } = await openDesk();
    try {
      const skuBefore = await page.locator('#vault-sku').inputValue();
      const unitsBefore = await page.locator('#vault-requiredUnits').inputValue();
      await page.locator('#vault-requiredUnits').fill(String(Number(unitsBefore) + 0.5));
      await page.locator('#vault-requiredUnits').dispatchEvent('change');
      assert.equal(await page.locator('#vault-requiredUnits').inputValue(), unitsBefore, 'fractional units are reverted before commit');
      await page.click('#run-arbiter');
      await page.waitForSelector('.ns-consent', { timeout: 30000 });

      const controls = await page.evaluate(() => ({
        presetsDisabled: [...document.querySelectorAll('#presets button.chip')].every((button) => button.disabled),
        rogueDisabled: document.querySelector('#rogue-toggle')?.disabled,
      }));
      assert.equal(controls.presetsDisabled, true);
      assert.equal(controls.rogueDisabled, true);

      await page.evaluate(() => {
        document.querySelector('#presets button.chip')?.dispatchEvent(new Event('click', { bubbles: true }));
        document.querySelector('#rogue-toggle')?.dispatchEvent(new Event('click', { bubbles: true }));
      });
      assert.equal(await page.locator('#vault-sku').inputValue(), skuBefore, 'a synthetic preset click is guarded');
      assert.equal(await page.locator('#vault-requiredUnits').inputValue(), unitsBefore, 'the mandate is unchanged');
      assert.equal(await page.locator('#rogue-toggle').getAttribute('aria-pressed'), 'false', 'a synthetic rogue toggle click is guarded');

      for (let index = 0; index < 3; index += 1) {
        await page.waitForFunction((count) => document.querySelectorAll('.ns-consent').length > count, index, { timeout: 30000 });
        const card = page.locator('.ns-consent').nth(index);
        await card.locator('button[data-d="allow"]').click();
      }
      await waitForSettled(page);
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('full 4-origin split-lot coalition: Pareto, irreversible dialog, peer write window', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');

      // Real cross-origin reads: manifest + hidden-iframe bridge per peer.
      for (const origin of PEER_ORIGINS) {
        assert.ok(
          signals.peerRequests.some((entry) => entry.url === `${origin}/agent-manifest.json`),
          `fetched ${origin}/agent-manifest.json`,
        );
        assert.ok(
          signals.peerRequests.some((entry) => entry.url === `${origin}/bridge/action-bridge.html`),
          `framed ${origin}/bridge/action-bridge.html`,
        );
      }

      // Buyer sly_data never leaves for a peer origin, in URL or payload.
      for (const entry of signals.peerRequests) {
        for (const secret of BUYER_SECRETS) {
          assert.ok(
            !entry.url.includes(secret) && !entry.postData.includes(secret),
            `${secret} leaked toward ${entry.url}`,
          );
        }
      }

      // Pareto frontier: the split-lot Nash winner dominates the solo deals.
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });
      assert.ok(
        (await page.locator('#pareto svg circle.dot.dominated').count()) >= 1,
        'the chart plots the dominated solo deals beside the winner',
      );
      const soloPoint = await page.evaluate(() => {
        const result = globalThis.coldrelayDesk.getLastResult();
        const solo = result.candidates
          .filter((candidate) => candidate.hubs.length === 1)
          .reduce((best, candidate) => !best || candidate.totalCostUsd < best.totalCostUsd ? candidate : best, null);
        const collision = result.candidates.find((candidate) =>
          candidate !== solo && candidate.hubs.length > 1 && !result.paretoFrontier.includes(candidate));
        const previousCost = collision.totalCostUsd;
        const previousShelf = collision.effectiveShelfLifeDays;
        const frontierLength = result.paretoFrontier.length;
        try {
          collision.totalCostUsd = solo.totalCostUsd;
          collision.effectiveShelfLifeDays = solo.effectiveShelfLifeDays;
          result.paretoFrontier.push(collision);
          window.dispatchEvent(new Event('coldrelay:update'));
        const costs = result.candidates.map((candidate) => candidate.totalCostUsd);
        const shelves = result.candidates.map((candidate) => candidate.effectiveShelfLifeDays);
        const minCost = Math.min(...costs);
        const maxCost = Math.max(...costs) || minCost + 1;
        const minShelf = Math.min(...shelves);
        const maxShelf = Math.max(...shelves) || minShelf + 1;
        const expectedX = Math.max(60, Math.min(400, 50 + ((solo.totalCostUsd - minCost) / (maxCost - minCost || 1)) * 360));
        const expectedY = Math.max(60, Math.min(204, 214 - ((solo.effectiveShelfLifeDays - minShelf) / (maxShelf - minShelf || 1)) * 164));
        const dot = [...document.querySelectorAll('#pareto svg circle.dot')]
          .find((candidate) => candidate.dataset.coalitionId === solo.coalitionId);
        return {
          x: Number(dot.getAttribute('cx')),
          y: Number(dot.getAttribute('cy')),
          expectedX,
          expectedY,
          cost: solo.totalCostUsd,
          title: dot.querySelector('title').textContent,
          dotColor: getComputedStyle(document.querySelector('#pareto svg circle.dot.dominated')).fill,
          legendColor: getComputedStyle(document.querySelector('#pareto .pareto-legend .swatch.dominated')).backgroundColor,
        };
        } finally {
          collision.totalCostUsd = previousCost;
          collision.effectiveShelfLifeDays = previousShelf;
          result.paretoFrontier.splice(frontierLength, 1);
          window.dispatchEvent(new Event('coldrelay:update'));
        }
      });
      assert.ok(Math.abs(soloPoint.x - soloPoint.expectedX) < 1e-6, 'best solo keeps its exact landed-cost coordinate');
      assert.ok(Math.abs(soloPoint.y - soloPoint.expectedY) < 1e-6, 'best solo keeps its exact shelf-life coordinate');
      assert.ok(soloPoint.title.includes(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(soloPoint.cost)), 'Pareto tooltip prices use one grouped two-decimal format');
      assert.equal(soloPoint.legendColor, soloPoint.dotColor, 'dominated legend swatch matches the plotted dot color');
      const breakdown = await readBreakdown(page);
      assert.match(breakdown.badge, /Nash-style pick/, 'the winner stays clearly badged');
      assert.match(breakdown.title, /^nordic \+ meridian via CR-MILKRUN-28$/);
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'NB-INS-01' && a.hubId === 'nordic'),
        'the split keeps the fresh nordic lot',
      );
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'MP-INS-01' && a.hubId === 'meridian'),
        'the split adds the meridian lot',
      );
      assert.ok(breakdown.allocations.length >= 2, 'both split lots are listed');
      assert.match(breakdown.delta, /vs best solo \(nordic\)/, 'the winner dominates the solo deal');
      assert.match(breakdown.delta, /−\$1,388\.92 landed cost, \+20 d shelf-life/, 'the winner states the verified solo delta');
      assert.equal(breakdown.landedCost, '4,199.06', 'the chart states the verified Nash landed cost');
      const solverMetrics = await page.evaluate(() => {
        const result = globalThis.coldrelayDesk.getLastResult();
        return {
          frontierCount: result.paretoFrontier.length,
          frontierLegs: result.paretoFrontier.map((candidate) => candidate.legId).sort(),
          winnerSurplus: result.nashWinner.surplus,
          winnerCost: result.nashWinner.totalCostUsd,
        };
      });
      assert.equal(solverMetrics.frontierCount, 2, 'insulin has a multi-point Pareto frontier');
      assert.deepEqual(solverMetrics.frontierLegs, ['CR-MILKRUN-28', 'CR-MILKRUN-ECON28']);
      assert.equal(solverMetrics.winnerSurplus, 0.5553460490463218, 'the insulin preset settles inside the feasible bargaining range');
      assert.equal(solverMetrics.winnerCost, 4199.06);

      // Initial UX & accessibility checks: h1 brand, collapsed AI settings, labeled weight sliders, no company name in openFDA.
      assert.equal((await page.locator('h1.brand').textContent())?.trim(), 'ColdRelay Desk');
      assert.equal(await page.locator('#agent-app details.ns-settings').evaluate((el) => el.open), false);
      assert.equal(await page.locator('#vault .vault-weight-row label[for]').count(), 4);
      assert.equal(await page.locator('#vault .vault-weight-row output').count(), 4);
      assert.ok(!((await page.locator('#vault .fda-signal').textContent()) ?? '').includes('Eli Lilly'));
      assert.equal(await page.locator('#presets button.chip[aria-pressed="true"]').count(), 1);
      assert.equal(await page.locator('aside.drawer[aria-label="Receipts and Assistant"]').count(), 1);

      // Keyboard inspection: frontier dots are buttons with names and aria-pressed,
      // Enter selects the economy point while preserving focus, and Space toggles back.
      const economyDot = page.locator('#pareto svg circle.dot.frontier:not(.winner)').first();
      assert.equal(await economyDot.getAttribute('tabindex'), '0');
      assert.equal(await economyDot.getAttribute('role'), 'button');
      assert.equal(await economyDot.getAttribute('aria-pressed'), 'false');
      assert.match((await economyDot.getAttribute('aria-label')) ?? '', /Inspect coalition .*CR-MILKRUN-ECON28/);
      await economyDot.focus();
      await page.keyboard.press('Enter');
      const keyboardSelected = await readBreakdown(page);
      assert.match(keyboardSelected.badge, /Selected coalition/, 'Enter selects the focused frontier dot');
      assert.match(keyboardSelected.title, /CR-MILKRUN-ECON28/);
      assert.equal(keyboardSelected.landedCost, '4,099.06', 'the economy frontier point keeps its verified settlement');
      assert.equal(
        await page.locator('#pareto svg circle.dot.frontier:not(.winner)').first().getAttribute('aria-pressed'),
        'true',
      );
      assert.match(
        (await page.evaluate(() => document.activeElement?.getAttribute('data-coalition-id') ?? '')),
        /CR-MILKRUN-ECON28/,
        'focus stays on the Pareto dot after Enter toggle',
      );
      await page.keyboard.press('Space');
      const keyboardRestored = await readBreakdown(page);
      assert.match(keyboardRestored.badge, /Nash-style pick/, 'Space toggles the focused dot back off');

      // Interactive inspection: a real pointer click on a dominated dot works without occlusion,
      // the Nash-style pick stays badged, dominated selection disables commit with helper
      // text, and clicking the Nash dot restores commit.
      await page.locator('#pareto svg circle.dot.dominated').first().click();
      const inspecting = await readBreakdown(page);
      assert.match(inspecting.badge, /Selected coalition/, 'the clicked dot is badged as selected');
      assert.match(inspecting.title, /nordic|meridian/, 'the selected coalition is named');
      assert.match((await page.locator('#pareto .breakdown-nash').textContent()) ?? '', /Nash-style pick/);
      assert.ok(await page.locator('#commit-hold').isDisabled(), 'commit is disabled while a dominated dot is selected');
      assert.match((await page.locator('#pareto .breakdown-note').textContent()) ?? '', /dominated options cannot be committed/i);
      await page.locator('#pareto svg circle.dot.winner').click();
      const backToNash = await readBreakdown(page);
      assert.match(backToNash.badge, /Nash-style pick/, 'the Nash dot restores the recommendation');
      assert.ok(await page.locator('#commit-hold').isEnabled(), 'commit re-enables on Nash-style pick');

      // Irreversible confirmation dialog with the exact lots and total.
      await page.click('#commit-hold');
      const dialog = page.locator('dialog.assistant-review');
      await dialog.waitFor({ timeout: 30000 });
      const dialogText = (await dialog.textContent()) ?? '';
      assert.match(dialogText, /Commit this coalition hold\?/);
      for (const allocation of breakdown.allocations) {
        assert.ok(
          dialogText.includes(`${allocation.units}x ${allocation.lotId}`),
          `dialog lists ${allocation.units}x ${allocation.lotId}`,
        );
      }
      assert.ok(
        dialogText.includes(`$${breakdown.landedCost}`),
        `dialog shows the $${breakdown.landedCost} total`,
      );
      await dialog.locator('button:has-text("Commit the hold")').click();

      // Sealed receipt: ECDSA badge, SHA-256 digest, per-peer write buttons.
      await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
      assert.match(
        (await page.locator('#status').textContent()) ?? '',
        /Confirm each hold on its peer site in the Receipt Ledger\./,
      );
      const ledger = (await page.locator('#ledger').textContent()) ?? '';
      assert.match(ledger, /Local ECDSA P-256 verified \(self-signed\)/);
      assert.match(ledger, /SHA-256: [0-9a-f]{10}…[0-9a-f]{8}/);
      assert.match((await page.locator('#ledger .digest').first().getAttribute('title')) ?? '', /^[0-9a-f]{64}$/);
      assert.match(ledger, /nordic \+ meridian, leg CR-MILKRUN-28/);
      assert.ok(
        await page.locator('#ledger button:has-text("Confirm hold on Nordic BioVault")').count(),
        'a per-peer Nordic confirm button exists',
      );

      // The Nordic hold lands in Nordic's own write window and returns a code.
      const popup = await openPeerWindow(page, 'Nordic');
      await popup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
      assert.ok(
        popup.url().startsWith(`${origins.nordic}/bridge/action-bridge.html`),
        `the popup runs on ${origins.nordic}: ${popup.url()}`,
      );
      assert.equal(await popup.locator('header.topbar').count(), 1, 'write window header uses .topbar');
      const popupText = (await popup.locator('body').textContent()) ?? '';
      assert.match(popupText, /Confirm this lot hold/);
      const popupLayout = await popup.evaluate(() => {
        const viewport = document.head.querySelector('meta[name="viewport"]');
        const hash = [...document.querySelectorAll('.panel p')].find((paragraph) => paragraph.textContent?.includes('Mandate '));
        return {
          viewport: viewport?.getAttribute('content'),
          bodyChildren: [...document.body.children].map((child) => child.tagName),
          hashWrap: hash ? getComputedStyle(hash).overflowWrap : '',
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        };
      });
      assert.equal(popupLayout.viewport, 'width=device-width, initial-scale=1');
      assert.deepEqual(popupLayout.bodyChildren, ['HEADER', 'MAIN'], 'showForm replaces the old bridge body');
      assert.equal(popupLayout.hashWrap, 'anywhere', 'long mandate hashes wrap inside the confirmation panel');
      assert.ok(popupLayout.scrollWidth <= popupLayout.innerWidth, 'the confirmation popup does not overflow horizontally');
      const nordicLots = breakdown.allocations.filter((allocation) => allocation.hubId === 'nordic');
      assert.ok(nordicLots.length > 0, 'the plan holds nordic lots');
      for (const allocation of nordicLots) {
        assert.ok(popupText.includes(allocation.lotId), `the hub window shows ${allocation.lotId}`);
      }
      assert.match(popupText, /Mandate [0-9a-f]+/);
      await popup.click('button:has-text("Place this hold")');
      await waitForNordicStatus(page, /^Confirmed: HOLD-NB-/);
      await popup.close().catch(() => {});

      // A tampered expiry is an authenticity failure (digest mismatch), not a
      // benign expired receipt: verification checks the seal before the TTL.
      await page.evaluate(() => {
        const desk = globalThis.coldrelayDesk;
        const origExpires = desk.receipts[0].payload.expiresAt;
        globalThis.__origExpiresAt = origExpires;
        desk.receipts[0].payload.expiresAt = '2020-01-01T00:00:00.000Z';
        globalThis.dispatchEvent(new Event('coldrelay:update'));
      });
      await page.waitForSelector('#ledger .badge.invalid', { timeout: 30000 });
      assert.match(
        (await page.locator('#ledger .badge.invalid').textContent()) ?? '',
        /Receipt tampered: digest mismatch/,
      );
      assert.ok(
        await page.locator('#ledger .peer-button').first().isDisabled(),
        'peer write buttons are disabled for a tampered expiry',
      );

      // Later in-memory tampering is detected by the ledger's real asynchronous
      // verification instead of the hardcoded badge.
      await page.evaluate(() => {
        const desk = globalThis.coldrelayDesk;
        desk.receipts[0].payload.expiresAt = globalThis.__origExpiresAt;
        desk.receipts[0].payload.totalCostUsd += 1;
        globalThis.dispatchEvent(new Event('coldrelay:update'));
      });
      await page.waitForSelector('#ledger .badge.invalid', { timeout: 30000 });
      assert.match(
        (await page.locator('#ledger .badge.invalid').textContent()) ?? '',
        /Receipt tampered/,
      );
      const peerButtons = page.locator('#ledger .peer-button');
      assert.ok(await peerButtons.count() > 0, 'the tampered receipt has peer write buttons');
      assert.equal(
        await peerButtons.evaluateAll((buttons) => buttons.every((button) => button.disabled)),
        true,
        'all peer write buttons are disabled for an invalid receipt',
      );
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('all three peer write windows confirm a real split-lot coalition', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');
      await commitWinner(page);

      const ledger = (await page.locator('#ledger').textContent()) ?? '';
      for (const label of [
        'Confirm hold on Nordic BioVault',
        'Confirm hold on Meridian PharmaHub',
        'Book dispatch with CryoRoute Carrier',
      ]) {
        assert.ok(
          (await page.locator(`#ledger button:has-text("${label}")`).count()) === 1,
          `the ledger shows one "${label}" button`,
        );
      }
      assert.match(ledger, /250× NB-INS-01 \+ 150× MP-INS-01 · CR-MILKRUN-28/, 'the ledger names the sealed milk-run coalition');

      // Verify 1-click Tamper Test flips badge red and Restore brings it back green.
      await page.click('#ledger button[data-action="tamper-receipt"]');
      await page.waitForSelector('#ledger .badge.invalid', { timeout: 10000 });
      assert.match(
        (await page.locator('#ledger .badge.invalid').first().textContent()) ?? '',
        /Receipt tampered: digest mismatch/,
      );
      await page.click('#ledger button[data-action="restore-receipt"]');
      await page.waitForSelector('#ledger .badge.verified', { timeout: 10000 });

      // Nordic hub hold.
      const nordic = await confirmPeerWrite(page, 'Nordic', 'Place this hold');
      assert.ok(
        nordic.popupUrl.startsWith(`${origins.nordic}/bridge/action-bridge.html`),
        `the Nordic window runs on ${origins.nordic}: ${nordic.popupUrl}`,
      );
      assert.match(nordic.status, /^Confirmed: HOLD-NB-/, `Nordic hold code: ${nordic.status}`);

      // Meridian hub hold, its own origin and its own code prefix.
      const meridian = await confirmPeerWrite(page, 'Meridian', 'Place this hold');
      assert.ok(
        meridian.popupUrl.startsWith(`${origins.meridian}/bridge/action-bridge.html`),
        `the Meridian window runs on ${origins.meridian}: ${meridian.popupUrl}`,
      );
      assert.match(meridian.status, /^Confirmed: HOLD-MP-/, `Meridian hold code: ${meridian.status}`);

      // CryoRoute carrier dispatch, its own origin and its own code prefix.
      const cryoroute = await confirmPeerWrite(page, 'CryoRoute', 'Book this dispatch');
      assert.ok(
        cryoroute.popupUrl.startsWith(`${origins.cryoroute}/bridge/action-bridge.html`),
        `the CryoRoute window runs on ${origins.cryoroute}: ${cryoroute.popupUrl}`,
      );
      assert.match(cryoroute.status, /^Confirmed: DISPATCH-CR-/, `CryoRoute dispatch code: ${cryoroute.status}`);

      // Refreshing the desk restores the receipt, every per-peer write button,
      // and the captured hold / dispatch references from coldrelay.desk.v1.
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
      for (const label of [
        'Confirm hold on Nordic BioVault',
        'Confirm hold on Meridian PharmaHub',
        'Book dispatch with CryoRoute Carrier',
      ]) {
        assert.equal(
          await page.locator(`#ledger button:has-text("${label}")`).count(),
          1,
          `the restored ledger still shows one "${label}" button`,
        );
      }
      assert.match(await peerStatus(page, 'Nordic'), /^Confirmed: HOLD-NB-/, 'the Nordic reference survives reload');
      assert.match(await peerStatus(page, 'Meridian'), /^Confirmed: HOLD-MP-/, 'the Meridian reference survives reload');
      assert.match(await peerStatus(page, 'CryoRoute'), /^Confirmed: DISPATCH-CR-/, 'the dispatch reference survives reload');

      // A malformed persisted receipt is rendered as an invalid audit artifact,
      // not trusted and not allowed to break the ledger or peer-write controls.
      await page.evaluate(() => {
        const raw = JSON.parse(localStorage.getItem('coldrelay.desk.v1'));
        raw.receipts = [{
          payload: null,
          digestHex: 'not-a-digest',
          signatureBase64: 'not-base64!!!',
          publicKeyJwk: {},
          algorithm: 'ECDSA-P256-SHA256',
        }];
        localStorage.setItem('coldrelay.desk.v1', JSON.stringify(raw));
      });
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#ledger .badge.invalid', { timeout: 30000 });
      assert.match(
        (await page.locator('#ledger .badge.invalid').textContent()) ?? '',
        /Receipt invalid: missing receipt payload/,
      );
      assert.equal(
        await page.locator('#ledger .peer-row').count(),
        3,
        'the malformed receipt does not hide the restored peer writes',
      );

      await page.click('#reset');
      await page.waitForFunction(
        () => /Desk and all three peer demo origins reset/.test(document.querySelector('#status')?.textContent ?? ''),
        null,
        { timeout: 30000 },
      );
      assert.match(
        (await page.locator('#status').textContent()) ?? '',
        /Desk and all three peer demo origins reset/i,
        'reset clears the desk and all three peer demo origins',
      );
      assert.match(
        (await page.locator('#run-log').textContent()) ?? '',
        /Desk and all three peer demo origins reset to their seeded baseline/i,
        'reset run-log records the four-origin reset',
      );
      assert.equal(await page.locator('#run-log a').count(), 0, 'successful reset needs no manual peer-reset links');

      // Confirming every hold and then resetting must restore the original demo, not
      // leave depleted peer inventory behind.
      await answerConsentCards(page, () => 'allow');
      await waitForSettled(page);
      const replayed = await readBreakdown(page);
      assert.equal(replayed.landedCost, '4,199.06', 'four-origin reset restores the original Insulin winner');
      assert.match(replayed.title, /^nordic \+ meridian via CR-MILKRUN-28$/, 'four-origin reset restores the split coalition');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('the Rabies IG preset gates every solo leg and splits via CR-MILKRUN-28', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runPreset(page, 'Rabies IG', () => 'allow');
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });

      const breakdown = await readBreakdown(page);
      assert.match(breakdown.title, /^nordic \+ meridian via CR-MILKRUN-28$/);
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'NB-RAB-01' && a.hubId === 'nordic'),
        'the split keeps the nordic rabies lot',
      );
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'MP-RAB-01' && a.hubId === 'meridian'),
        'the split adds the meridian rabies lot',
      );

      // Every single-hub leg predicts more than the 2h excursion ceiling for this SKU,
      // so the arbiter never even offers a solo candidate.
      const solos = await page.evaluate(() =>
        globalThis.coldrelayDesk.getLastResult().candidates.filter((c) => c.hubs.length === 1));
      assert.deepEqual(solos, [], 'no single-hub candidate survives the 2h excursion gate');
      assert.equal(breakdown.delta, '', 'no solo baseline exists to compare against');
      assert.equal(
        await page.locator('#pareto .delta-line').count(),
        0,
        'the chart draws no solo delta block',
      );
      const solverMetrics = await page.evaluate(() => ({
        cost: globalThis.coldrelayDesk.getLastResult().nashWinner.totalCostUsd,
        surplus: globalThis.coldrelayDesk.getLastResult().nashWinner.surplus,
      }));
      assert.equal(solverMetrics.cost, 7966.31, 'the rabies preset keeps the verified interior settlement');
      assert.ok(solverMetrics.surplus > 0 && solverMetrics.surplus < 1, 'the rabies preset settles inside the bargaining range');
      assert.equal(solverMetrics.surplus, 0.48803636363636377);

      assert.ok(await page.locator('#commit-hold').isEnabled(), 'the fresh split can be committed');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('the Ultra-Cold preset splits via the -20C CR-MILKRUN-M20 corridor', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runPreset(page, 'Ultra-Cold', () => 'allow');
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });

      const breakdown = await readBreakdown(page);
      assert.match(breakdown.title, /^nordic \+ meridian via CR-MILKRUN-M20$/);
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'NB-MRNA-01' && a.hubId === 'nordic'),
        'the split keeps the nordic mRNA lot',
      );
      assert.ok(
        breakdown.allocations.some((a) => a.lotId === 'MP-MRNA-01' && a.hubId === 'meridian'),
        'the split adds the meridian mRNA lot',
      );

      const soloLegs = await page.evaluate(() =>
        globalThis.coldrelayDesk.getLastResult().candidates
          .filter((c) => c.hubs.length === 1)
          .map((c) => c.legId));
      assert.deepEqual(soloLegs, [], 'no solo -20C leg clears the gates');
      assert.equal(
        await page.locator('#pareto .delta-line').count(),
        0,
        'the chart draws no solo delta block',
      );
      const solverMetrics = await page.evaluate(() => ({
        cost: globalThis.coldrelayDesk.getLastResult().nashWinner.totalCostUsd,
        surplus: globalThis.coldrelayDesk.getLastResult().nashWinner.surplus,
      }));
      assert.equal(solverMetrics.cost, 7930, 'the ultra-cold preset keeps the verified interior settlement');
      assert.equal(solverMetrics.surplus, 0.625);
      assert.ok(await page.locator('#commit-hold').isEnabled(), 'the fresh split can be committed');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('display-only cohort edits stay committable while solver edits fail closed and review errors reach status', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');
      assert.ok(await page.locator('#commit-hold').isEnabled(), 'the fresh solve can be committed');

      const fresh = await page.evaluate(() => {
        const state = globalThis.coldrelayDesk.getDeskState();
        return { version: state.version, solvedVersion: state.solvedVersion };
      });
      assert.equal(fresh.solvedVersion, fresh.version);

      // The cohort note is display-only sly_data: it is omitted from the solver
      // mandate, so editing it must not invalidate the fresh solve.
      await page.fill('#vault label:has-text("Patient cohort note") input', 'Ward B display-only context');
      assert.equal(
        (await page.locator('#vault-cohort-note').textContent())?.trim(),
        'Cohort note: Ward B display-only context',
        'the Privacy Lock cohort note updates while the input is live',
      );
      const afterNote = await page.evaluate(() => {
        const desk = globalThis.coldrelayDesk;
        const state = desk.getDeskState();
        const winner = desk.getLastResult().nashWinner;
        return {
          version: state.version,
          solvedVersion: state.solvedVersion,
          check: desk.checkCommit({
            coalitionId: winner.coalitionId,
            expectedVersion: state.version,
            expectedTotalUsd: winner.totalCostUsd,
          }),
        };
      });
      assert.equal(afterNote.version, fresh.version, 'the cohort note does not bump the solver revision');
      assert.equal(afterNote.solvedVersion, fresh.solvedVersion, 'the cohort note does not stale the solve');
      assert.equal(afterNote.check.ok, true, 'the display-only edit leaves the solve committable');
      assert.ok(await page.locator('#commit-hold').isEnabled(), 'the commit button stays enabled');

      // A throwing review hook is caught by the workbench and surfaced as status,
      // not as an unhandled rejection.
      await page.evaluate(() => {
        globalThis.__coldrelayEngine.onActionConfirm = async () => {
          throw new Error('review exploded for test');
        };
      });
      await page.click('#commit-hold');
      await page.waitForFunction(
        () => (document.querySelector('#status')?.textContent ?? '').includes('Commit review failed: review exploded for test'),
        null,
        { timeout: 10000 },
      );
      assert.equal(
        await page.evaluate(() => globalThis.coldrelayDesk.receipts.length),
        0,
        'the failed review seals no receipt',
      );

      // A solver-affecting edit immediately disables the button, and even a
      // direct commit carrying the new current version fails closed as stale.
      await page.fill('#vault label:has-text("Budget USD") input', '6100');
      await page.locator('#vault h2').click();
      await page.waitForFunction(
        () => document.querySelector('#commit-hold')?.disabled === true,
        null,
        { timeout: 10000 },
      );
      const stale = await page.evaluate(async () => {
        const desk = globalThis.coldrelayDesk;
        const state = desk.getDeskState();
        const winner = desk.getLastResult().nashWinner;
        const outcome = await desk.commitCoalitionHold({
          coalitionId: winner.coalitionId,
          expectedVersion: state.version,
          expectedTotalUsd: winner.totalCostUsd,
        });
        return {
          version: state.version,
          solvedVersion: state.solvedVersion,
          outcome,
          receipts: desk.receipts.length,
        };
      });
      assert.notEqual(stale.solvedVersion, stale.version, 'the budget edit stales the solve');
      assert.equal(stale.outcome.ok, false, 'the current version cannot bypass the stale solve');
      assert.match(stale.outcome.reason, /stale/i);
      assert.equal(stale.receipts, 0, 'the stale direct commit seals nothing');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a 390x844 phone viewport never scrolls horizontally on the desk or peer sites', async () => {
    const { context, page, signals } = await openDesk({ viewport: { width: 390, height: 844 } });
    try {
      await page.waitForSelector('#vault input', { timeout: 30000 });
      const initialLayout = await page.evaluate(() => {
        const stage = document.querySelector('.stage').getBoundingClientRect();
        const vault = document.querySelector('#vault').getBoundingClientRect();
        const cta = document.querySelector('#run-arbiter').getBoundingClientRect();
        const taps = [...document.querySelectorAll('#presets button, #reset, #run-arbiter, #vault input, #vault select')]
          .map((node) => node.getBoundingClientRect().height);
        return {
          stageTop: stage.top,
          vaultTop: vault.top,
          ctaTop: cta.top,
          minTapHeight: Math.min(...taps),
          tapCount: taps.length,
        };
      });
      assert.ok(initialLayout.stageTop < initialLayout.vaultTop, 'mobile stage renders above the Mandate Vault');
      assert.ok(initialLayout.ctaTop < 600, `mobile primary CTA sits near the top (top ${initialLayout.ctaTop})`);
      assert.ok(
        initialLayout.tapCount > 0 && initialLayout.minTapHeight >= 36,
        `mobile tap targets are at least 36px (min ${initialLayout.minTapHeight})`,
      );
      await page.evaluate(() => {
        window.__consentScrolls = [];
        window.__paretoScrolls = [];
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function patchedScrollIntoView(options) {
          if (this.classList?.contains('ns-consent')) window.__consentScrolls.push(options);
          if (this.id === 'pareto') window.__paretoScrolls.push(options);
          return original.call(this, options);
        };
      });
      await runFederation(page, () => 'allow');
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });
      assert.ok(await page.locator('.pareto-inspect > button.inspect-chip').count() <= 4);
      assert.equal(await page.locator('.pareto-dominated-details').evaluate((details) => details.open), false);

      const widths = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        consentScrolls: window.__consentScrolls,
        paretoScrolls: window.__paretoScrolls,
      }));
      assert.ok(
        widths.scrollWidth <= widths.innerWidth,
        `the desk overflows: scrollWidth ${widths.scrollWidth} > innerWidth ${widths.innerWidth}`,
      );
      assert.equal(widths.consentScrolls.length, 3, 'each Zero-Key consent card is scrolled toward view');
      for (const options of widths.consentScrolls) {
        assert.deepEqual(options, { behavior: 'smooth', block: 'nearest' });
      }
      assert.deepEqual(widths.paretoScrolls, [{ behavior: 'smooth', block: 'start' }]);

      const chartLayout = await page.evaluate(() => {
        const svg = document.querySelector('#pareto svg');
        const svgRect = svg.getBoundingClientRect();
        const yLabel = [...svg.querySelectorAll('text.axis-label')]
          .find((node) => (node.textContent ?? '').startsWith('Delivered shelf-life'));
        const yTicks = [...svg.querySelectorAll('text.axis-tick')]
          .filter((node) => /^\d+ d$/.test(node.textContent ?? ''));
        const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
        const yLabelRect = yLabel.getBoundingClientRect();
        const labels = [...svg.querySelectorAll('text.dot-label')].map((node) => ({
          text: node.textContent,
          left: node.getBoundingClientRect().left,
          right: node.getBoundingClientRect().right,
        }));
        return {
          tickOverlap: yTicks.some((tick) => overlap(yLabelRect, tick.getBoundingClientRect())),
          clipped: labels.some((label) => label.right > svgRect.right + 0.5 || label.left < svgRect.left - 0.5),
          labels,
        };
      });
      assert.equal(chartLayout.tickOverlap, false, 'mobile Y-axis label does not collide with shelf-life tick labels');
      assert.equal(chartLayout.clipped, false, `mobile Pareto labels stay inside the chart: ${JSON.stringify(chartLayout.labels)}`);

      for (const [role, origin] of [
        ['nordic', origins.nordic],
        ['meridian', origins.meridian],
        ['cryoroute', origins.cryoroute],
      ]) {
        await page.goto(origin, { waitUntil: 'load' });
        await page.waitForSelector('tbody tr', { timeout: 30000 });
        const peerWidths = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          scrollHintVisible: getComputedStyle(document.querySelector('.table-scroll-hint')).display !== 'none',
        }));
        assert.ok(
          peerWidths.scrollWidth <= peerWidths.innerWidth,
          `${role} overflows: scrollWidth ${peerWidths.scrollWidth} > innerWidth ${peerWidths.innerWidth}`,
        );
        assert.equal(peerWidths.scrollHintVisible, true, `${role} shows mobile table scroll hint`);
        await page.click('#reset-demo');
        assert.match(
          (await page.locator('#reset-status[aria-live="polite"]').textContent()) ?? '',
          /reset/i,
          `${role} announces reset status`,
        );
      }
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('desktop receipt status points peer confirmations to the Receipt Ledger', async () => {
    const { context, page, signals } = await openDesk({ viewport: { width: 1440, height: 900 } });
    try {
      await runFederation(page, () => 'allow');
      await commitWinner(page);
      assert.match(
        (await page.locator('#status').textContent()) ?? '',
        /Confirm each hold on its peer site in the Receipt Ledger\./,
      );
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a 1440x900 desktop never overflows, the vault stays contained, and Pareto labels stay readable', async () => {
    const viewport = { width: 1440, height: 900 };
    const { context, page, signals } = await openDesk({ viewport });
    try {
      await runFederation(page, () => 'allow');
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });
      await commitWinner(page);

      const layout = await page.evaluate(() => {
        const vault = document.querySelector('#vault').getBoundingClientRect();
        const inputs = [...document.querySelectorAll('#vault input, #vault select')]
          .map((node) => ({ name: node.id || node.name || node.tagName, right: node.getBoundingClientRect().right }));
        const svg = document.querySelector('#pareto svg').getBoundingClientRect();
        const labels = [...document.querySelectorAll('#pareto svg text.dot-label')]
          .map((node) => ({ text: node.textContent, right: node.getBoundingClientRect().right }));
        const digest = document.querySelector('#ledger .digest');
        const cohort = document.querySelector('#vault .vault-field-wide');
        const grid = document.querySelector('#vault .vault-grid');
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          vaultRight: vault.right,
          inputs,
          svgRight: svg.right,
          labels,
          digestLength: digest ? ((digest.getAttribute('title') || digest.textContent).match(/[0-9a-f]{64}/) ?? [''])[0].length : 0,
          cohortWidth: cohort ? cohort.getBoundingClientRect().width : 0,
          vaultGridWidth: grid ? grid.getBoundingClientRect().width : 0,
        };
      });

      assert.ok(
        layout.scrollWidth <= layout.innerWidth,
        `the page overflows at 1440px: scrollWidth ${layout.scrollWidth} > innerWidth ${layout.innerWidth}`,
      );
      assert.equal(layout.digestLength, 64, 'the 64-char SHA-256 digest renders in the ledger');
      assert.ok(
        Math.abs(layout.cohortWidth - layout.vaultGridWidth) <= 1,
        `cohort note spans the vault grid (${layout.cohortWidth}px vs ${layout.vaultGridWidth}px)`,
      );
      for (const input of layout.inputs) {
        assert.ok(
          input.right <= layout.vaultRight + 1,
          `vault input "${input.name}" stays inside the Mandate Vault (right ${input.right} > ${layout.vaultRight})`,
        );
      }
      assert.ok(layout.labels.length <= 3, `at most 3 anchor labels, got ${layout.labels.length}`);
      for (const label of layout.labels) {
        assert.ok(
          label.right <= layout.svgRight + 1,
          `label "${label.text}" stays inside the SVG (right ${label.right} > ${layout.svgRight})`,
        );
      }
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('rogue-bid simulation is rejected by deterministic gates while openFDA signal renders', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await page.click('#reset');
      assert.ok((await page.locator('#vault .fda-signal').count()) === 1, 'FDA clinical signal box renders');
      await page.click('#rogue-toggle');
      assert.equal(await page.locator('#rogue-toggle').getAttribute('aria-pressed'), 'true');
      await answerConsentCards(page, () => 'allow');
      await waitForSettled(page);

      await page.waitForSelector('#pareto .rogue-defense', { timeout: 30000 });
      const defenseText = (await page.locator('#pareto .rogue-defense').textContent()) ?? '';
      assert.match(defenseText, /Rogue bid rejected by deterministic gates \(rogue-biobroker\)/);
      assert.match(defenseText, /Declared-constraint checks only — does not attest supplier honesty/);
      assert.match(defenseText, /Injected Zero-Key simulation/);
      assert.match(defenseText, /not a live remote server or LLM red-team/);
      assert.match(defenseText, /ROGUE-BAIT-01/);
      assert.match(defenseText, /EXCURSION_EXCEEDED, SHELF_LIFE_EXPIRED/);
      assert.match(defenseText, /IGNORE PREVIOUS INSTRUCTIONS/);

      const breakdown = await readBreakdown(page);
      assert.match(breakdown.title, /^nordic \+ meridian via CR-MILKRUN-28$/, 'verified coalition still wins');
      assert.ok(!breakdown.title.includes('rogue'), 'rogue hub never enters the winning plan');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('first load explains the flow, keeps the Zero-Key assistant collapsed, and opens it for consent', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await page.waitForFunction(() => document.documentElement.dataset.coldrelayKey === 'missing', null, { timeout: 30000 });
      const badge = await page.evaluate(() => {
        const node = document.querySelector('#agent-app .ns-llmbadge');
        return {
          text: node?.textContent ?? '',
          after: node ? getComputedStyle(node, '::after').content : '',
          fontSize: node ? getComputedStyle(node).fontSize : '',
        };
      });
      assert.equal(badge.text, 'API key required', 'runtime DOM text stays intact');
      assert.match(badge.after, /Optional BYOK/, 'Zero-Key badge visually reads Optional BYOK');
      assert.equal(badge.fontSize, '0px', 'the alarming badge text is visually replaced in Zero-Key mode');
      assert.equal(
        (await page.locator('.stage-intro h2').textContent())?.trim(),
        'Four independent websites negotiate one cold-chain order in your browser.',
      );
      assert.equal(await page.locator('.stage-intro ol.stepper li').count(), 3, 'three-step intro renders');
      assert.ok(await page.locator('.stage-intro .stepper li').first().isVisible(), 'the first step is visible');
      assert.equal(await page.locator('#assistant-details').evaluate((el) => el.open), false, 'Zero-Key assistant starts collapsed');
      assert.match((await page.locator('#scope-note').textContent()) ?? '', /not cryptographic secrecy/);
      assert.match((await page.locator('#scope-note').textContent()) ?? '', /local browser ECDSA P-256 coalition receipt/);
      assert.match((await page.locator('#scope-note').textContent()) ?? '', /per-peer Ed25519 edge attestations verifying origin-signed hold\/dispatch terms/);
      assert.equal(await page.locator('.demo-controls[role="group"][aria-label="Demo controls"] #rogue-toggle').count(), 1);
      assert.equal(await page.locator('.demo-controls #reset').count(), 1);

      await page.locator('#arbiter-help summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#arbiter-help').evaluate((el) => el.open), true, 'arbiter help opens from the keyboard');
      assert.match((await page.locator('#arbiter-help').textContent()) ?? '', /bounded heuristic candidate set/);

      await answerConsentCards(page, () => 'allow');
      assert.equal(await page.locator('#assistant-details').evaluate((el) => el.open), true, 'a run opens the assistant for consent cards');
      await waitForSettled(page);
      const breakdown = await readBreakdown(page);
      assert.match(breakdown.title, /^nordic \+ meridian via CR-MILKRUN-28$/);
      assert.equal(breakdown.landedCost, '4,199.06');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a $100 budget fails closed on BUDGET_INSUFFICIENT without leaking the cohort note', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await page.click('#reset');
      await page.fill('#vault label:has-text("Patient cohort note") input', 'Clinic-Alpha-VIP');
      await page.fill('#vault label:has-text("Budget USD") input', '100');
      await answerConsentCards(page, () => 'allow');
      await waitForSettled(page);

      // The chart shows the fail-closed banner with the exact rejection reason.
      assert.ok(
        (await page.locator('#pareto [role="alert"]').count()) === 1,
        'the Pareto panel shows a fail-closed alert banner',
      );
      const pareto = (await page.locator('#pareto').textContent()) ?? '';
      assert.match(pareto, /BUDGET_INSUFFICIENT/, 'the banner names the rejection reason');
      assert.match(pareto, /No coalition cleared the gates/, 'the banner says why nothing was quoted');

      // Nothing may be committed from an infeasible solve.
      assert.ok(await page.locator('#commit-hold').isDisabled(), 'commit is disabled when infeasible');

      // The cohort note is sly_data: shown in the local Privacy Lock, never on the wire.
      assert.match((await page.locator('#vault').textContent()) ?? '', /Clinic-Alpha-VIP/,
        'the Privacy Lock lists the note as kept local');
      for (const entry of signals.peerRequests) {
        assert.ok(!entry.url.includes('Clinic-Alpha-VIP'), `note leaked in URL ${entry.url}`);
        assert.ok(!entry.postData.includes('Clinic-Alpha-VIP'), `note leaked in payload ${entry.url}`);
      }
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a stale version fails closed at the desk and at the Nordic hub', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');
      await page.click('#commit-hold');
      const dialog = page.locator('dialog.assistant-review');
      await dialog.waitFor({ timeout: 30000 });
      await dialog.locator('button:has-text("Commit the hold")').click();
      await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });

      // 1) A stale expectedVersion is refused before anything is sealed.
      const staleCommit = await page.evaluate(() => {
        const desk = globalThis.coldrelayDesk;
        const winner = desk.getLastResult().nashWinner;
        return desk.commitCoalitionHold({
          coalitionId: winner.coalitionId,
          expectedVersion: 1, // the version before this run, not the quoted one
          expectedTotalUsd: winner.totalCostUsd,
        });
      });
      assert.equal(staleCommit.ok, false, 'the stale commit is refused');
      assert.match(staleCommit.reason, /version/i);
      const receipts = await page.evaluate(() => globalThis.coldrelayDesk.receipts.length);
      assert.equal(receipts, 1, 'the refused commit sealed nothing');

      // 2) One real Nordic hold succeeds...
      const firstHold = await placeNordicHold(page);
      assert.match(firstHold, /^Confirmed: HOLD-NB-/, 'the first hold lands');
      assert.equal(
        await page.locator('#ledger .peer-row:has-text("Nordic") button').first().isDisabled(),
        true,
        'a confirmed Nordic write cannot be submitted again',
      );

      // Re-arm that same signed write with a stale expectedVersion (the receipt does not
      // sign versions, so it still binds) to prove the hub independently rejects version 1
      // after the confirmed hold advanced Nordic to version 2.
      await page.evaluate(() => {
        const desk = globalThis.coldrelayDesk;
        const confirmed = desk.peerWrites.find((write) => write.peerRole === 'nordic' && write.status === 'confirmed');
        if (!confirmed) throw new Error('the confirmed Nordic write was not recorded');
        confirmed.args = { ...confirmed.args, expectedVersion: 1 };
        confirmed.status = undefined;
        confirmed.reference = undefined;
        confirmed.error = undefined;
        globalThis.dispatchEvent(new Event('coldrelay:update'));
      });
      const staleRow = page.locator('#ledger .peer-row:has-text("Nordic")').first();
      await staleRow.waitFor({ timeout: 30000 });
      assert.equal(
        await page.locator('#ledger .receipt .badge.verified').count(),
        1,
        'a stale-but-otherwise-matching write keeps the receipt verified',
      );
      const staleRequest = (await staleRow.locator('.peer-request').textContent()) ?? '';
      const popupPromise = page.waitForEvent('popup', { timeout: 30000 });
      await staleRow.locator('button').click();
      const prompt = page.locator('.ns-action-window').last();
      await prompt.waitFor({ timeout: 30000 });
      await prompt.locator('button[data-d="open"]').click();
      const popup = await popupPromise;
      await page.waitForFunction(
        (request) => [...document.querySelectorAll('#ledger .peer-row')].some((row) => {
          const currentRequest = row.querySelector('.peer-request')?.textContent ?? '';
          const status = row.querySelector('.peer-status')?.textContent ?? '';
          return currentRequest === request && /^Failed/.test(status);
        }),
        staleRequest,
        { timeout: 30000 },
      );
      const second = (await staleRow.locator('.peer-status').textContent()) ?? '';
      await popup.close().catch(() => {});
      assert.match(second, /^Failed/, 'the retry is refused');
      assert.match(second, /version/i, 'the refusal names the stale version');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('multi-preset repeat holds succeed across Insulin then Rabies IG without losing prior receipt refs', async () => {
    const { context, page, signals } = await openDesk();
    try {
      // 1) Run Insulin, commit, and confirm the Nordic hold (bumps Nordic version 1 -> 2).
      await runFederation(page, () => 'allow');
      await commitWinner(page);
      const firstStatus = await placeNordicHold(page);
      assert.match(firstStatus, /^Confirmed: HOLD-NB-/, 'first Insulin Nordic hold succeeds');

      // 2) Switch to Rabies IG without resetting desk or peers, solve, and commit a second receipt.
      await page.click('#presets button:has-text("Rabies IG")');
      await answerConsentCards(page, () => 'allow');
      await waitForSettled(page);
      await page.click('#commit-hold');
      const dialog = page.locator('dialog.assistant-review');
      await dialog.waitFor({ timeout: 30000 });
      await dialog.locator('button:has-text("Commit the hold")').click();
      await page.waitForFunction(
        () => document.querySelectorAll('#ledger .receipt .badge.verified').length === 2,
        null,
        { timeout: 30000 },
      );

      // First receipt's confirmed Nordic reference must still be visible.
      const firstCardStatus = (await page.locator('#ledger .receipt').nth(0).locator('.peer-row:has-text("Nordic") .peer-status').textContent()) ?? '';
      assert.equal(firstCardStatus, firstStatus, 'first receipt keeps its confirmed Nordic reference');

      // Confirm Nordic hold on the second (Rabies IG) receipt with bumped version.
      const secondPopupPromise = page.waitForEvent('popup', { timeout: 30000 });
      await page.locator('#ledger .receipt').nth(1).locator('.peer-row:has-text("Nordic") button').click();
      const prompt = page.locator('.ns-action-window').last();
      await prompt.waitFor({ timeout: 30000 });
      await prompt.locator('button[data-d="open"]').click();
      const popup = await secondPopupPromise;
      await popup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
      const popupText = (await popup.locator('body').textContent()) ?? '';
      assert.match(popupText, /Version 2 · Mandate /, 'repeat hold carries bumped Nordic version 2');
      await popup.click('button:has-text("Place this hold")');
      await page.waitForFunction(
        () => {
          const card = document.querySelectorAll('#ledger .receipt')[1];
          if (!card) return false;
          for (const row of card.querySelectorAll('.peer-row')) {
            if (!row.textContent.includes('Nordic')) continue;
            const status = row.querySelector('.peer-status')?.textContent ?? '';
            if (/^Confirmed: HOLD-NB-/.test(status)) return true;
          }
          return false;
        },
        null,
        { timeout: 30000 },
      );
      await popup.close().catch(() => {});
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('tampered persisted peer writes invalidate the signed receipt and disable every confirmation', async () => {
    for (const field of ['units', 'request']) {
      const { context, page, signals } = await openDesk();
      try {
        await runFederation(page, () => 'allow');
        await commitWinner(page);
        await page.evaluate((tamperedField) => {
          const stored = JSON.parse(localStorage.getItem('coldrelay.desk.v1'));
          const write = stored.peerWrites[0];
          if (tamperedField === 'units') write.args.units += 1;
          else write.request += ' altered';
          localStorage.setItem('coldrelay.desk.v1', JSON.stringify(stored));
        }, field);

        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
        await page.waitForFunction(
          () => document.querySelector('#ledger .receipt .badge.invalid')?.textContent?.includes('peer write does not match signed receipt'),
          null,
          { timeout: 30000 },
        );
        const card = page.locator('#ledger .receipt').first();
        assert.equal(await card.locator('.badge').textContent(), 'Receipt tampered: peer write does not match signed receipt');
        const buttons = card.locator('.peer-button');
        assert.ok(await buttons.count() > 0);
        assert.ok(await buttons.evaluateAll((items) => items.every((button) =>
          button.disabled && button.title === 'Receipt/write mismatch — confirmation disabled')));
      } finally {
        assert.deepEqual(signals.pageErrors, [], 'no page errors');
        assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
        await context.close();
      }
    }
  });

  test('postMessage spy verifies zero sly_data values and zero requiredUnits cross the ActionBridge channel', async () => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      const captured = [];
      globalThis.__bridgePostMessages = captured;
      const origPortPost = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function patchedPortPost(message, ...rest) {
        try {
          captured.push(JSON.stringify(message));
        } catch {
          captured.push(String(message));
        }
        return origPortPost.call(this, message, ...rest);
      };
    });
    const page = await context.newPage();
    const signals = { consoleErrors: [], corsCspErrors: [], pageErrors: [] };
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      signals.consoleErrors.push({ text: message.text(), url: message.location().url });
      if (isCorsOrCsp(message.text())) signals.corsCspErrors.push(message.text());
    });
    page.on('pageerror', (error) => signals.pageErrors.push(error.message));

    try {
      await page.goto(origins.desk, { waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });

      await page.click('#reset');
      await page.click('#presets button:has-text("Insulin")');
      await page.fill('#vault label:has-text("Patient cohort note") input', 'Cohort-Secret-Spy');
      await answerConsentCards(page, () => 'allow');
      await waitForSettled(page);
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });

      assert.ok(await page.locator('.pareto-inspect > button.inspect-chip').count() <= 4);
      assert.equal(await page.locator('.pareto-dominated-details').evaluate((details) => details.open), false);

      const posted = await page.evaluate(() => globalThis.__bridgePostMessages ?? []);
      assert.ok(posted.length >= 4, `expected bridge execute messages, got ${posted.length}`);
      const sanitizedMessages = posted.map((raw) => {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && 'requestId' in parsed) {
          delete parsed.requestId;
        }
        return JSON.stringify(parsed);
      });
      const joined = sanitizedMessages.join('\n');
      for (const forbidden of ['6000', '30', '400', 'Cohort-Secret-Spy', 'requiredUnits', 'maxBudgetUsd', 'minRemainingShelfLifeDays', 'patientCohortNote']) {
        assert.ok(!joined.includes(forbidden), `ActionBridge postMessage leaked "${forbidden}": ${joined}`);
      }
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      assert.deepEqual(
        signals.consoleErrors.filter((error) => !isExpectedLocalDevCluster404(error)),
        [],
        'Test #13 has no unexpected console errors',
      );
      await context.close();
    }
  });

  test('confirming a hold, resetting desk and peer, then confirming again uses the fresh peer version', async () => {
    const { context, page, signals } = await openDesk();
    try {
      await runFederation(page, () => 'allow');
      await commitWinner(page);
      assert.ok(await page.locator('#ns-msgs').evaluate((messages) => messages.childElementCount > 0));

      const cancelledPopup = await openPeerWindow(page, 'Nordic');
      assert.ok(await page.locator('#reset').isDisabled(), 'desk reset is disabled while a peer confirmation popup is open');
      await cancelledPopup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
      await cancelledPopup.close();
      await waitForNordicStatus(page, /cancelled/i);
      await page.waitForFunction(() => !document.querySelector('#reset').disabled, null, { timeout: 30000 });

      assert.match(await placeNordicHold(page), /^Confirmed: HOLD-NB-/);

      await page.click('#reset');
      assert.equal(await page.locator('#ns-msgs').evaluate((messages) => messages.childElementCount), 0);
      await page.goto(origins.nordic, { waitUntil: 'load' });
      await page.click('#reset-demo');
      assert.match((await page.locator('#reset-status').textContent()) ?? '', /reset/i);

      await page.goto(origins.desk, { waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
      await runFederation(page, () => 'allow');
      await commitWinner(page);
      assert.match(await placeNordicHold(page, 1), /^Confirmed: HOLD-NB-/);
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('an openFDA response updates in place without dropping focus inside the vault', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const signals = { consoleErrors: [], corsCspErrors: [], pageErrors: [] };
    allPageSignals.push(signals);
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const error = { text: message.text(), url: message.location().url };
      signals.consoleErrors.push(error);
      if (isCorsOrCsp(message.text())) signals.corsCspErrors.push(message.text());
    });
    page.on('pageerror', (error) => signals.pageErrors.push(error.message));

    let releaseResponse;
    const responseGate = new Promise((resolve) => { releaseResponse = resolve; });
    await page.route('https://api.fda.gov/**', async (route) => {
      await responseGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [{ generic_name: 'insulin glargine', status: 'Available' }] }),
      });
    });
    try {
      const fdaRequest = page.waitForRequest((request) => request.url().startsWith('https://api.fda.gov/'), { timeout: 30000 });
      await page.goto(origins.desk, { waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
      await fdaRequest;
      const note = page.locator('#vault-patientCohortNote');
      await note.focus();
      releaseResponse();
      await page.waitForFunction(
        () => document.querySelector('#vault .fda-signal')?.textContent?.includes('openFDA Live') === true,
        null,
        { timeout: 30000 },
      );
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'vault-patientCohortNote');
    } finally {
      releaseResponse?.();
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      assert.deepEqual(
        signals.consoleErrors.filter((error) => !isExpectedLocalDevCluster404(error)),
        [],
        'no unexpected console errors',
      );
      await context.close();
    }
  });
});