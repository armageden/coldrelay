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

// --- cluster lifecycle -------------------------------------------------------

let cluster = null; // the dev-cluster child we spawned (null when reusing one)
let browser = null;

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
  if (browser) await browser.close();
  if (cluster) {
    try {
      process.kill(-cluster.pid, 'SIGTERM'); // the group: dev-cluster + its 4 servers
    } catch {
      cluster.kill('SIGTERM');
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
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    signals.consoleErrors.push(message.text());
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
  await page.click('#run-arbiter');
  for (let index = 0; index < 3; index += 1) {
    await page.waitForFunction(
      (count) => document.querySelectorAll('.ns-consent').length > count,
      index,
      { timeout: 30000 },
    );
    const card = page.locator('.ns-consent').nth(index);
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
    () => /Coalition feasible|No peer offers collected|mandate is infeasible/.test(
      document.querySelector('#status')?.textContent ?? '',
    ),
    null,
    { timeout: 60000 },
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
}

/** Commit the visible Nash winner through the irreversible dialog and wait for the receipt. */
async function commitWinner(page) {
  await page.click('#commit-hold');
  const dialog = page.locator('dialog.assistant-review');
  await dialog.waitFor({ timeout: 30000 });
  await dialog.locator('button:has-text("Commit the hold")').click();
  await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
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
    const cost = line.match(/Landed cost \$([\d.]+)/);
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
  await waitForPeerStatus(page, peerName, /✓|✕/);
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
async function placeNordicHold(page) {
  const popup = await openPeerWindow(page, 'Nordic');
  const clicked = popup
    .waitForSelector('button:has-text("Place this hold")', { timeout: 30000 })
    .then(() => popup.click('button:has-text("Place this hold")'))
    .catch(() => null); // refused before the form rendered: nothing to click
  await waitForNordicStatus(page, /✓|✕/);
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
      await runFederation(page, (origin) => (origin === origins.nordic ? 'decline' : 'allow'));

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
      const breakdown = await readBreakdown(page);
      assert.match(breakdown.badge, /Nash recommendation/, 'the winner stays clearly badged');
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
      assert.ok(breakdown.landedCost, 'the chart states the landed cost');

      // Interactive inspection: a clicked dot takes over the breakdown, the Nash
      // recommendation stays badged, and clicking the Nash dot restores it.
      await page.locator('#pareto svg circle.dot.dominated').first().dispatchEvent('click');
      const inspecting = await readBreakdown(page);
      assert.match(inspecting.badge, /Selected coalition/, 'the clicked dot is badged as selected');
      assert.match(inspecting.title, /nordic|meridian/, 'the selected coalition is named');
      assert.match((await page.locator('#pareto .breakdown-nash').textContent()) ?? '', /Nash recommendation/);
      await page.locator('#pareto svg circle.dot.winner').dispatchEvent('click');
      const backToNash = await readBreakdown(page);
      assert.match(backToNash.badge, /Nash recommendation/, 'the Nash dot restores the recommendation');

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
      const ledger = (await page.locator('#ledger').textContent()) ?? '';
      assert.match(ledger, /✓ ECDSA P-256 verified/);
      assert.match(ledger, /SHA-256: [0-9a-f]{64}/);
      assert.match(ledger, /nordic \+ meridian · leg CR-MILKRUN-28/);
      assert.ok(
        await page.locator('#ledger button:has-text("Nordic BioVault · Confirm Hold")').count(),
        'a per-peer Nordic confirm button exists',
      );

      // The Nordic hold lands in Nordic's own write window and returns a code.
      const popup = await openPeerWindow(page, 'Nordic');
      await popup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
      assert.ok(
        popup.url().startsWith(`${origins.nordic}/bridge/action-bridge.html`),
        `the popup runs on ${origins.nordic}: ${popup.url()}`,
      );
      const popupText = (await popup.locator('body').textContent()) ?? '';
      assert.match(popupText, /Confirm this lot hold/);
      const nordicLots = breakdown.allocations.filter((allocation) => allocation.hubId === 'nordic');
      assert.ok(nordicLots.length > 0, 'the plan holds nordic lots');
      for (const allocation of nordicLots) {
        assert.ok(popupText.includes(allocation.lotId), `the hub window shows ${allocation.lotId}`);
      }
      assert.match(popupText, /Mandate hash:/);
      await popup.click('button:has-text("Place this hold")');
      await waitForNordicStatus(page, /^✓ HOLD-NB-/);
      await popup.close().catch(() => {});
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
        'Nordic BioVault · Confirm Hold',
        'Meridian PharmaHub · Confirm Hold',
        'CryoRoute Carrier · Book Dispatch',
      ]) {
        assert.ok(
          (await page.locator(`#ledger button:has-text("${label}")`).count()) === 1,
          `the ledger shows one "${label}" button`,
        );
      }
      assert.match(ledger, /Coalition: CR-MILKRUN-28\|/, 'the ledger names the sealed milk-run coalition');

      // Nordic hub hold.
      const nordic = await confirmPeerWrite(page, 'Nordic', 'Place this hold');
      assert.ok(
        nordic.popupUrl.startsWith(`${origins.nordic}/bridge/action-bridge.html`),
        `the Nordic window runs on ${origins.nordic}: ${nordic.popupUrl}`,
      );
      assert.match(nordic.status, /^✓ HOLD-NB-/, `Nordic hold code: ${nordic.status}`);

      // Meridian hub hold, its own origin and its own code prefix.
      const meridian = await confirmPeerWrite(page, 'Meridian', 'Place this hold');
      assert.ok(
        meridian.popupUrl.startsWith(`${origins.meridian}/bridge/action-bridge.html`),
        `the Meridian window runs on ${origins.meridian}: ${meridian.popupUrl}`,
      );
      assert.match(meridian.status, /^✓ HOLD-MP-/, `Meridian hold code: ${meridian.status}`);

      // CryoRoute carrier dispatch, its own origin and its own code prefix.
      const cryoroute = await confirmPeerWrite(page, 'CryoRoute', 'Book this dispatch');
      assert.ok(
        cryoroute.popupUrl.startsWith(`${origins.cryoroute}/bridge/action-bridge.html`),
        `the CryoRoute window runs on ${origins.cryoroute}: ${cryoroute.popupUrl}`,
      );
      assert.match(cryoroute.status, /^✓ DISPATCH-CR-/, `CryoRoute dispatch code: ${cryoroute.status}`);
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
      assert.ok(await page.locator('#commit-hold').isEnabled(), 'the fresh split can be committed');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });

  test('a 390x844 phone viewport never scrolls horizontally', async () => {
    const { context, page, signals } = await openDesk({ viewport: { width: 390, height: 844 } });
    try {
      await runFederation(page, () => 'allow');
      await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: 30000 });

      const widths = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        widths.scrollWidth <= widths.innerWidth,
        `the page overflows: scrollWidth ${widths.scrollWidth} > innerWidth ${widths.innerWidth}`,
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
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          vaultRight: vault.right,
          inputs,
          svgRight: svg.right,
          labels,
          digestLength: digest ? (digest.textContent.match(/[0-9a-f]{64}/) ?? [''])[0].length : 0,
        };
      });

      assert.ok(
        layout.scrollWidth <= layout.innerWidth,
        `the page overflows at 1440px: scrollWidth ${layout.scrollWidth} > innerWidth ${layout.innerWidth}`,
      );
      assert.equal(layout.digestLength, 64, 'the 64-char SHA-256 digest renders in the ledger');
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

  test('Rogue Peer Red-Team bait + prompt injection is neutralized while openFDA signal renders', async () => {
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
      assert.match(defenseText, /✓ Rogue peer neutralized \(rogue-biobroker\)/);
      assert.match(defenseText, /ROGUE-BAIT-01/);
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
      assert.match(await placeNordicHold(page), /^✓ HOLD-NB-/, 'the first hold lands');
      // ...and the same button again is refused by the hub, which bumped its version.
      const second = await placeNordicHold(page);
      assert.match(second, /^✕/, 'the second hold is refused');
      assert.match(second, /version/i, 'the refusal names the stale version');
    } finally {
      assert.deepEqual(signals.pageErrors, [], 'no page errors');
      assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');
      await context.close();
    }
  });
});