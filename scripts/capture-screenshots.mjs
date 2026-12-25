#!/usr/bin/env node
// Capture the five submission screenshots from a real Chromium run.
//
// Default target is the production desk; pass --local for the local four-origin
// cluster (start it with `node scripts/dev-cluster.mjs`). Every screenshot keeps
// the exact submission viewport/pixel size (fullPage: false), drives the real
// Zero-Key flow, frames the winning proof (KPI strip, Pareto chart, split breakdown,
// CMS NADAC benchmark, origin strip, bound Ed25519 badges), asserts the verified
// demo numbers, and fails on console/page errors or wrong image sizes.
//
// Usage:
//   node scripts/capture-screenshots.mjs
//   node scripts/capture-screenshots.mjs --local
//   node scripts/capture-screenshots.mjs --base https://coldrelay-desk.pages.dev --out assets/screenshots

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

import { resolveOrigins } from './origins.mjs';
import { EXPECTED_SCREENSHOTS, pngDimensions } from './verify-submission.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_DESK_URL = 'https://coldrelay-desk.pages.dev';
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

/**
 * Tighter CSS viewport for the peer write-window screenshot at 1.125x scale:
 * 1280 x 800 CSS pixels capture as a crisp 1440 x 900 PNG with the origin strip,
 * hold terms, and confirm button filling the frame instead of dead whitespace.
 */
export const CAPTURE_POPUP_METRICS = Object.freeze({
  width: 1280,
  height: 800,
  deviceScaleFactor: 1.125,
});

/** Parse CLI arguments; pure so it can be unit-tested without launching a browser. */
export function parseCaptureArgs(argv) {
  let base = null;
  let local = false;
  let out = join(ROOT, 'assets/screenshots');
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--local') local = true;
    else if (arg === '--base') {
      base = argv[index + 1];
      if (!base) throw new Error('--base needs a URL');
      index += 1;
    } else if (arg === '--out') {
      out = argv[index + 1];
      if (!out) throw new Error('--out needs a directory');
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true, deskUrl: DEFAULT_DESK_URL, outDir: out, local };
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  const deskUrl = base ?? (local ? resolveOrigins('local').desk : DEFAULT_DESK_URL);
  return { help: false, deskUrl, outDir: resolve(ROOT, out), local };
}

/** Check the settled desk copy against the verified demo numbers and live benchmarks. */
export function checkDeskOutcome({ status, breakdown, delta, nadac, soloMarker }) {
  const errors = [];
  if (!/Coalition feasible/.test(status ?? '')) errors.push(`desk did not settle as feasible: "${status}"`);
  if (!/CR-MILKRUN-28/.test(breakdown ?? '')) errors.push('winner is not the CR-MILKRUN-28 split');
  if (!/4,199\.06/.test(breakdown ?? '')) errors.push('winner landed cost is not $4,199.06');
  if (!/NB-INS-01/.test(breakdown ?? '')) errors.push('winner breakdown is missing the NB-INS-01 split lot');
  if (!/MP-INS-01/.test(breakdown ?? '')) errors.push('winner breakdown is missing the MP-INS-01 split lot');
  if (!/1,388\.92/.test(delta ?? '')) errors.push('delta is missing the $1,388.92 saving');
  if (!/\+20 d shelf-life/.test(delta ?? '')) errors.push('delta is missing the +20 d shelf-life gain');
  const nadacText = nadac ?? '';
  if (!/CMS NADAC/.test(nadacText)) errors.push('Mandate Vault is missing the CMS Medicaid NADAC benchmark');
  if (!/\$6\.09 \/ ML/.test(nadacText)) errors.push('CMS NADAC benchmark is not the verified $6.09 / ML reference');
  if (!/2026-12-23/.test(nadacText)) errors.push('CMS NADAC benchmark is missing its 2026-12-23 effective date');
  if (soloMarker !== true) errors.push('Pareto chart is missing the Best solo diamond marker');
  return errors;
}

/** Check that a peer write window proves its own origin and isolated-host copy. */
export function checkPeerWindowCopy({ text, origin }) {
  const body = text ?? '';
  const errors = [];
  if (!body.includes(origin)) errors.push(`peer write window does not show its origin ${origin}`);
  if (!/(Supplier|Carrier) origin:/.test(body)) errors.push('peer write window is missing the origin identity label');
  if (!body.includes('Isolated peer origin — irreversible hold executes on this host, not the desk')) {
    errors.push('Isolated peer origin subline is missing from the peer write window');
  }
  return errors;
}

/**
 * Pick the smallest document scrollY that fits every required vertical anchor
 * inside the viewport (document-coordinate top/bottom values), with margin.
 */
export function computeFitScroll({ viewportHeight, required = [], margin = 16 }) {
  if (!Array.isArray(required) || required.length === 0) return 0;
  const minScroll = Math.max(0, ...required.map((item) => item.bottom + margin - viewportHeight));
  const maxScroll = Math.min(...required.map((item) => item.top - margin));
  if (minScroll <= maxScroll) return Math.round(minScroll);
  return Math.round(Math.max(0, minScroll));
}

/** Return framing errors for viewport-relative rects that are missing or clipped. */
export function visibilityErrors({ viewport, elements, margin = 0 }) {
  const errors = [];
  for (const element of elements ?? []) {
    const rect = element?.rect;
    if (!rect) {
      errors.push(`${element?.name ?? 'proof element'} is missing`);
      continue;
    }
    const bottom = rect.top + rect.height;
    const right = rect.left + rect.width;
    if (rect.top < margin) errors.push(`${element.name} is clipped at the top (${Math.round(rect.top)}px)`);
    if (rect.left < margin) errors.push(`${element.name} is clipped at the left (${Math.round(rect.left)}px)`);
    if (bottom > viewport.height - margin) {
      errors.push(`${element.name} is clipped at the bottom (${Math.round(bottom)}px > ${viewport.height - margin}px)`);
    }
    if (right > viewport.width - margin) {
      errors.push(`${element.name} is clipped at the right (${Math.round(right)}px > ${viewport.width - margin}px)`);
    }
  }
  return errors;
}

function isExpectedLocal404(error, localPeers) {
  if (!/\b(404|405)\b/.test(error.text ?? '')) return false;
  if (!localPeers || localPeers.length === 0) return false;
  try {
    const failed = new URL(error.url);
    return localPeers.includes(failed.origin)
      && /^\/api\/(?:sealed-(?:offers|routes)|sign-attestation)$/.test(failed.pathname);
  } catch {
    return false;
  }
}

async function waitForDeskBoot(page) {
  await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
  await page.waitForSelector('#vault .fda-signal', { timeout: 30000 });
  await page.waitForSelector('#vault .nadac-benchmark', { timeout: 30000 });
  // Wait for the live federal responses; verified baselines are acceptable fallbacks if offline.
  await page.waitForFunction(
    () => /openFDA Live/.test(document.querySelector('#vault .fda-signal')?.textContent ?? ''),
    null,
    { timeout: 15000 },
  ).catch(() => {});
  await page.waitForFunction(
    () => /Live CMS NADAC/.test(document.querySelector('#vault .nadac-benchmark')?.textContent ?? ''),
    null,
    { timeout: 15000 },
  ).catch(() => {});
}

async function waitForReset(page) {
  await page.click('#reset');
  await page.waitForFunction(
    () => /Desk and all three peer demo origins reset|Desk reset;/.test(document.querySelector('#status')?.textContent ?? ''),
    null,
    { timeout: 30000 },
  );
  // Drop the transient reset log bullet so the consent screenshot stays clean.
  await page.evaluate(() => {
    document.querySelector('#run-log')?.replaceChildren();
  });
}

async function frameRequired(page, specs, label) {
  const doc = await page.evaluate((list) => {
    const scrollY = window.scrollY;
    const scrollX = window.scrollX;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      elements: list.map(({ name, selector }) => {
        const node = document.querySelector(selector);
        if (!node) return { name, rect: null };
        const rect = node.getBoundingClientRect();
        return {
          name,
          rect: {
            top: rect.top + scrollY,
            bottom: rect.bottom + scrollY,
            left: rect.left + scrollX,
            right: rect.right + scrollX,
            width: rect.width,
            height: rect.height,
          },
        };
      }),
    };
  }, specs);
  const required = doc.elements.map((entry) => {
    assert.ok(entry.rect, `${label}: missing ${entry.name}`);
    return { name: entry.name, top: entry.rect.top, bottom: entry.rect.bottom };
  });
  const scrollY = computeFitScroll({ viewportHeight: doc.viewport.height, required });
  await page.evaluate((y) => window.scrollTo(0, y), scrollY);
  await page.waitForTimeout(250);
  const view = await page.evaluate((list) => ({
    viewport: { width: window.innerWidth, height: window.innerHeight },
    elements: list.map(({ name, selector }) => {
      const node = document.querySelector(selector);
      if (!node) return { name, rect: null };
      const rect = node.getBoundingClientRect();
      return {
        name,
        rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      };
    }),
  }), specs);
  const errors = visibilityErrors({ viewport: view.viewport, elements: view.elements });
  assert.deepEqual(errors, [], `${label} elements must stay fully visible: ${errors.join('; ')}`);
  return scrollY;
}

async function captureConsentCard(page, outDir) {
  await page.waitForFunction(
    () => document.querySelectorAll('.ns-consent').length > 0,
    null,
    { timeout: 30000 },
  );
  await frameRequired(page, [
    { name: 'active peer consent card', selector: '.ns-consent' },
    { name: 'live openFDA signal', selector: '#vault .fda-signal' },
    { name: 'live CMS NADAC benchmark', selector: '#vault .nadac-benchmark' },
  ], 'consent card proof');
  const runLog = (await page.locator('#run-log').textContent()) ?? '';
  assert.ok(!/reset/i.test(runLog), 'stale reset log bullet is absent from the consent screenshot');
  await screenshotFile(page, '02-consent-card.png', outDir);
}

async function runInsulin(page, { captureConsent } = {}) {
  await waitForReset(page);
  await page.click('#presets button:has-text("Insulin")');
  const existing = await page.locator('.ns-consent').count();
  await page.click('#run-arbiter');
  for (let index = 0; index < 3; index += 1) {
    const targetIndex = existing + index;
    await page.waitForFunction(
      (count) => document.querySelectorAll('.ns-consent').length > count,
      targetIndex,
      { timeout: 30000 },
    );
    if (captureConsent && index === 0) {
      await captureConsentCard(page, captureConsent.outDir);
    }
    const card = page.locator('.ns-consent').nth(targetIndex);
    await card.locator('button[data-d="allow"]').click();
  }
  await page.waitForFunction(
    () => /Coalition feasible|No peer offers collected|Mandate infeasible/.test(document.querySelector('#status')?.textContent ?? ''),
    null,
    { timeout: 60000 },
  );
  const outcome = {
    status: (await page.locator('#status').textContent()) ?? '',
    breakdown: (await page.locator('#pareto .breakdown').textContent()) ?? '',
    delta: (await page.locator('#pareto .delta-line').textContent()) ?? '',
    nadac: (await page.locator('#vault .nadac-benchmark').textContent()) ?? '',
    soloMarker: (await page.locator('#pareto svg polygon.solo-marker').count()) > 0,
  };
  assert.deepEqual(checkDeskOutcome(outcome), [], 'settled desk shows the verified demo numbers and benchmarks');
  return outcome;
}

async function screenshotFile(page, name, outDir) {
  assert.ok(expectedIn(name), `unexpected screenshot ${name}`);
  await page.screenshot({ path: join(outDir, name), fullPage: false });
}

async function screenshotScaledPopup(popup, name, outDir) {
  assert.ok(expectedIn(name), `unexpected screenshot ${name}`);
  await popup.setViewportSize({ width: CAPTURE_POPUP_METRICS.width, height: CAPTURE_POPUP_METRICS.height });
  const session = await popup.context().newCDPSession(popup);
  const { data } = await session.send('Page.captureScreenshot', {
    format: 'png',
    clip: {
      x: 0,
      y: 0,
      width: CAPTURE_POPUP_METRICS.width,
      height: CAPTURE_POPUP_METRICS.height,
      scale: CAPTURE_POPUP_METRICS.deviceScaleFactor,
    },
    captureBeyondViewport: false,
  });
  writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
}

function expectedIn(name) {
  return Object.hasOwn(EXPECTED_SCREENSHOTS, name);
}

async function captureParetoProof(page, outDir) {
  await frameRequired(page, [
    { name: 'KPI strip', selector: '#pareto .pareto-kpi-strip' },
    { name: 'Pareto chart', selector: '#pareto svg.pareto-svg' },
    { name: 'Best solo diamond', selector: '#pareto svg polygon.solo-marker' },
    { name: 'winner split breakdown', selector: '#pareto .breakdown' },
    { name: 'coalition delta', selector: '#pareto .delta' },
    { name: 'CMS NADAC benchmark', selector: '#vault .nadac-benchmark' },
  ], 'Pareto workbench proof');
  await screenshotFile(page, '01-pareto-workbench.png', outDir);
}

async function openPeerWindow(page, peerName, wire) {
  const popupPromise = page.waitForEvent('popup', { timeout: 30000 });
  await page.click(`#ledger .peer-row:has-text("${peerName}") button`);
  const prompt = page.locator('.ns-action-window').last();
  await prompt.waitFor({ timeout: 30000 });
  await prompt.locator('button[data-d="open"]').click();
  const popup = await popupPromise;
  wire(popup);
  return popup;
}

async function confirmPeerWrite(page, peerName, confirmLabel, { wire, capture = false, outDir } = {}) {
  const popup = await openPeerWindow(page, peerName, wire);
  await popup.waitForLoadState('load');
  const origin = new URL(popup.url()).origin;
  const confirmSelector = `button:has-text("${confirmLabel}")`;
  await popup.waitForSelector(confirmSelector, { timeout: 30000 });

  if (capture) {
    await popup.setViewportSize({
      width: CAPTURE_POPUP_METRICS.width,
      height: CAPTURE_POPUP_METRICS.height,
    });
    // Trim the tall bottom page padding for the tighter proof frame only.
    await popup.addStyleTag({ content: 'main{padding-bottom:0.75rem;}' });
    await popup.waitForFunction(
      () => {
        const sheet = document.head.querySelector('link[rel="stylesheet"]');
        return Boolean(sheet && sheet.sheet);
      },
      null,
      { timeout: 10000 },
    ).catch(() => {});
    await popup.waitForFunction(
      (expectedOrigin) => {
        const body = document.body.textContent ?? '';
        return body.includes(expectedOrigin) && body.includes('Isolated peer origin');
      },
      origin,
      { timeout: 10000 },
    );
    await popup.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.scrollTo(0, 0);
    });
    await popup.waitForTimeout(250);
    const text = (await popup.locator('body').textContent()) ?? '';
    assert.deepEqual(checkPeerWindowCopy({ text, origin }), [], 'peer write window proves its own origin');
    const layout = await popup.evaluate(() => {
      const rect = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { top: box.top, left: box.left, width: box.width, height: box.height };
      };
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        elements: [
          { name: 'origin identity strip', rect: rect('.peer-origin-strip') },
          { name: 'hold terms card', rect: rect('main .panel') },
          { name: 'confirm actions', rect: rect('main .actions') },
        ],
      };
    });
    const layoutErrors = visibilityErrors(layout);
    assert.deepEqual(layoutErrors, [], `peer write window framing must be clean: ${layoutErrors.join('; ')}`);
    await screenshotScaledPopup(popup, '03-peer-write-window.png', outDir);
  }

  await popup.click(confirmSelector);
  await page.waitForFunction((name) => {
    const row = [...document.querySelectorAll('#ledger .peer-row')]
      .find((candidate) => (candidate.textContent ?? '').includes(name));
    return /Confirmed:|Failed:/.test(row?.querySelector('.peer-status')?.textContent ?? '');
  }, peerName, { timeout: 30000 });
  const status = (await page.locator(`#ledger .peer-row:has-text("${peerName}") .peer-status`).textContent()) ?? '';
  await popup.close().catch(() => {});
  assert.match(status, /^Confirmed:/, `${peerName} write must confirm in its peer window`);
  return { origin, status };
}

async function waitForLedgerProof(page, peerHosts, { requireEd25519 }) {
  await page.waitForFunction(({ hosts, requireVerified }) => {
    const rows = [...document.querySelectorAll('#ledger .peer-row')];
    if (rows.length !== 3) return false;
    const statuses = rows.map((row) => row.querySelector('.peer-status')?.textContent ?? '');
    if (!statuses.every((text) => /^Confirmed:/.test(text))) return false;
    if (!requireVerified) return true;
    const badges = [...document.querySelectorAll('#ledger .peer-sig-badge.verified')]
      .map((node) => (node.textContent ?? '').trim());
    return hosts.every((host) => badges.some((text) => text.startsWith(`Ed25519 signed · ${host} (`)));
  }, { hosts: peerHosts, requireVerified: requireEd25519 }, { timeout: 30000 });

  const audit = await page.evaluate(() => ({
    receiptBadge: document.querySelector('#ledger .receipt .badge.verified')?.textContent ?? '',
    sigBadges: [...document.querySelectorAll('#ledger .peer-sig-badge')].map((node) => ({
      className: node.className,
      hidden: node.hidden,
      text: (node.textContent ?? '').trim(),
    })),
    tamper: document.querySelector('#ledger button[data-action="tamper-receipt"]')?.textContent ?? '',
    download: document.querySelector('#ledger button[data-action="download-proof"]')?.textContent ?? '',
  }));
  assert.match(audit.receiptBadge, /Local ECDSA P-256 verified \(self-signed\)/, 'local receipt verification badge is green');
  assert.equal(audit.tamper, 'Test Tamper (+1¢)', 'tamper test button is visible');
  assert.equal(audit.download, 'Download Proof JSON', 'proof export button is visible');
  if (requireEd25519) {
    const verified = audit.sigBadges.filter((badge) => !badge.hidden && /peer-sig-badge verified/.test(badge.className));
    assert.equal(verified.length, 3, 'all three peer writes show verified Ed25519 badges');
    for (const host of peerHosts) {
      assert.ok(
        verified.some((badge) => badge.text.startsWith(`Ed25519 signed · ${host} (`)),
        `verified Ed25519 badge names ${host}`,
      );
    }
  } else {
    assert.equal(audit.sigBadges.filter((badge) => !badge.hidden).length, 3, 'local ledger shows three peer signature rows');
  }
  return audit;
}

async function captureReceiptLedger(page, outDir) {
  await frameRequired(page, [
    { name: 'receipt tools', selector: '#ledger .ledger-tools' },
    { name: 'verified receipt card', selector: '#ledger .receipt' },
    { name: 'peer write badges', selector: '#ledger .peer-writes' },
  ], 'receipt ledger proof');
  await screenshotFile(page, '04-receipt-ledger.png', outDir);
}

async function captureMobileProof(page, outDir) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, 'mobile page must not overflow horizontally');
  await frameRequired(page, [
    { name: 'Run Coalition Arbiter CTA', selector: '#run-arbiter' },
    { name: 'KPI strip', selector: '#pareto .pareto-kpi-strip' },
    { name: 'Pareto chart', selector: '#pareto svg.pareto-svg' },
  ], 'mobile stage-first proof');
  const chart = await page.evaluate(() => {
    const svg = document.querySelector('#pareto svg');
    if (!svg) return { missing: true };
    const yLabel = [...svg.querySelectorAll('text.axis-label')]
      .find((node) => (node.textContent ?? '').startsWith('Delivered shelf-life'));
    const ticks = [...svg.querySelectorAll('text.axis-tick')]
      .filter((node) => /^\d+ d$/.test(node.textContent ?? ''));
    if (!yLabel) return { missing: true };
    const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const yLabelRect = yLabel.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    const labels = [...svg.querySelectorAll('text.dot-label')];
    return {
      missing: false,
      tickOverlap: ticks.some((tick) => overlap(yLabelRect, tick.getBoundingClientRect())),
      labelClipped: labels.some((label) => {
        const rect = label.getBoundingClientRect();
        return rect.right > svgRect.right + 0.5 || rect.left < svgRect.left - 0.5;
      }),
    };
  });
  assert.equal(chart.missing, false, 'mobile Pareto chart must render');
  assert.equal(chart.tickOverlap, false, 'mobile Y-axis label must not collide with shelf-life ticks');
  assert.equal(chart.labelClipped, false, 'mobile Pareto labels must stay inside the SVG');
  await screenshotFile(page, '05-mobile-390.png', outDir);
}

async function main() {
  const args = parseCaptureArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/capture-screenshots.mjs [--local] [--base <desk-url>] [--out <dir>]');
    return;
  }
  const localOrigins = args.local ? resolveOrigins('local') : null;
  const localPeers = localOrigins ? [localOrigins.nordic, localOrigins.meridian, localOrigins.cryoroute] : [];
  const targetOrigins = localOrigins ?? resolveOrigins('prod');
  const peerHosts = [targetOrigins.nordic, targetOrigins.meridian, targetOrigins.cryoroute]
    .map((origin) => new URL(origin).host);
  if (args.local) {
    try {
      const probe = await fetch(`${args.deskUrl}/agent-manifest.json`);
      if (!probe.ok) throw new Error(`status ${probe.status}`);
    } catch {
      throw new Error(`Local cluster is not answering at ${args.deskUrl}; start it with \`node scripts/dev-cluster.mjs\` first.`);
    }
  }
  mkdirSync(args.outDir, { recursive: true });

  const browser = await chromium.launch();
  const errors = [];
  const pageErrors = [];
  const wire = (page) => {
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const entry = { text: message.text(), url: message.location().url };
      if (!isExpectedLocal404(entry, localPeers)) errors.push(entry);
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
  };

  try {
    const desktop = await browser.newContext({ viewport: DESKTOP });
    const page = await desktop.newPage();
    wire(page);
    await page.goto(args.deskUrl, { waitUntil: 'load', timeout: 60000 });
    await waitForDeskBoot(page);
    await runInsulin(page, { captureConsent: { outDir: args.outDir } });
    await captureParetoProof(page, args.outDir);

    await page.click('#commit-hold');
    const dialog = page.locator('dialog.assistant-review');
    await dialog.waitFor({ timeout: 30000 });
    await dialog.locator('button:has-text("Commit the hold")').click();
    await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#ledger .peer-button').length === 3, null, { timeout: 30000 });

    const nordic = await confirmPeerWrite(page, 'Nordic', 'Place this hold', {
      wire,
      capture: true,
      outDir: args.outDir,
    });
    assert.equal(nordic.origin, new URL(targetOrigins.nordic).origin, 'Nordic write runs on the Nordic origin');
    const meridian = await confirmPeerWrite(page, 'Meridian', 'Place this hold', { wire });
    assert.equal(meridian.origin, new URL(targetOrigins.meridian).origin, 'Meridian write runs on the Meridian origin');
    const cryoroute = await confirmPeerWrite(page, 'CryoRoute', 'Book this dispatch', { wire });
    assert.equal(cryoroute.origin, new URL(targetOrigins.cryoroute).origin, 'CryoRoute dispatch runs on the CryoRoute origin');

    await waitForLedgerProof(page, peerHosts, { requireEd25519: !args.local });
    await captureReceiptLedger(page, args.outDir);
    await desktop.close();

    const mobile = await browser.newContext({ viewport: MOBILE });
    const mobilePage = await mobile.newPage();
    wire(mobilePage);
    await mobilePage.goto(args.deskUrl, { waitUntil: 'load', timeout: 60000 });
    await waitForDeskBoot(mobilePage);
    await runInsulin(mobilePage, {});
    await captureMobileProof(mobilePage, args.outDir);
    await mobile.close();

    assert.deepEqual(pageErrors, [], 'no page errors during capture');
    assert.deepEqual(errors, [], 'no unexpected console errors during capture');

    const captured = {};
    for (const [name, expected] of Object.entries(EXPECTED_SCREENSHOTS)) {
      const path = join(args.outDir, name);
      assert.ok(existsSync(path), `captured ${name}`);
      const size = pngDimensions(readFileSync(path));
      assert.deepEqual(size, expected, `${name} has the expected viewport size`);
      captured[name] = size;
    }
    console.log(JSON.stringify({ ok: true, deskUrl: args.deskUrl, outDir: args.outDir, screenshots: captured }, null, 2));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Screenshot capture failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
