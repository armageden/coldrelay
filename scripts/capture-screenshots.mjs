#!/usr/bin/env node
// Capture the five submission screenshots from a real Chromium run.
//
// Default target is the production desk; pass --local for the local four-origin
// cluster (start it with `node scripts/dev-cluster.mjs`). Every screenshot uses an
// exact viewport (fullPage: false), drives the real Zero-Key flow, asserts the
// verified demo numbers, and fails on console/page errors or wrong image sizes.
//
// Usage:
//   node scripts/capture-screenshots.mjs
//   node scripts/capture-screenshots.mjs --local
//   node scripts/capture-screenshots.mjs --base https://coldrelay-desk.pages.dev --out assets/screenshots

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

import { resolveOrigins } from './origins.mjs';
import { EXPECTED_SCREENSHOTS, pngDimensions } from './verify-submission.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_DESK_URL = 'https://coldrelay-desk.pages.dev';
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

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

/** Check the settled desk copy against the verified demo numbers. */
export function checkDeskOutcome({ status, breakdown, delta }) {
  const errors = [];
  if (!/Coalition feasible/.test(status ?? '')) errors.push(`desk did not settle as feasible: "${status}"`);
  if (!/CR-MILKRUN-28/.test(breakdown ?? '')) errors.push('winner is not the CR-MILKRUN-28 split');
  if (!/4,199\.06/.test(breakdown ?? '')) errors.push('winner landed cost is not $4,199.06');
  if (!/1,388\.92/.test(delta ?? '')) errors.push('delta is missing the $1,388.92 saving');
  if (!/\+20 d shelf-life/.test(delta ?? '')) errors.push('delta is missing the +20 d shelf-life gain');
  return errors;
}

function isExpectedLocal404(error, localPeers) {
  if (!/\b404\b/.test(error.text ?? '')) return false;
  if (!localPeers || localPeers.length === 0) return false;
  try {
    const failed = new URL(error.url);
    return localPeers.includes(failed.origin) && /^\/api\/sealed-(offers|routes)$/.test(failed.pathname);
  } catch {
    return false;
  }
}

async function waitForDeskBoot(page) {
  await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, { timeout: 30000 });
  await page.waitForSelector('#vault .fda-signal', { timeout: 30000 });
  // Wait for the live openFDA response; baseline is an acceptable fallback if the API is unreachable.
  await page.waitForFunction(
    () => /openFDA Live/.test(document.querySelector('#vault .fda-signal')?.textContent ?? ''),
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
      await page.screenshot({ path: join(captureConsent.outDir, '02-consent-card.png'), fullPage: false });
    }
    const card = page.locator('.ns-consent').nth(targetIndex);
    await card.locator('button[data-d="allow"]').click();
  }
  await page.waitForFunction(
    () => /Coalition feasible|No peer offers collected|mandate is infeasible/.test(document.querySelector('#status')?.textContent ?? ''),
    null,
    { timeout: 60000 },
  );
  const outcome = {
    status: (await page.locator('#status').textContent()) ?? '',
    breakdown: (await page.locator('#pareto .breakdown').textContent()) ?? '',
    delta: (await page.locator('#pareto .delta-line').textContent()) ?? '',
  };
  assert.deepEqual(checkDeskOutcome(outcome), [], 'settled desk shows the verified demo numbers');
  return outcome;
}

async function screenshotFile(page, name, outDir) {
  assert.ok(expectedIn(name), `unexpected screenshot ${name}`);
  await page.screenshot({ path: join(outDir, name), fullPage: false });
}

function expectedIn(name) {
  return Object.hasOwn(EXPECTED_SCREENSHOTS, name);
}

async function main() {
  const args = parseCaptureArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/capture-screenshots.mjs [--local] [--base <desk-url>] [--out <dir>]');
    return;
  }
  const localOrigins = args.local ? resolveOrigins('local') : null;
  const localPeers = localOrigins ? [localOrigins.nordic, localOrigins.meridian, localOrigins.cryoroute] : [];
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
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await screenshotFile(page, '01-pareto-workbench.png', args.outDir);

    await page.click('#commit-hold');
    const dialog = page.locator('dialog.assistant-review');
    await dialog.waitFor({ timeout: 30000 });
    await dialog.locator('button:has-text("Commit the hold")').click();
    await page.waitForSelector('#ledger .badge.verified', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#ledger .peer-button').length === 3, null, { timeout: 30000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await screenshotFile(page, '04-receipt-ledger.png', args.outDir);

    const popupPromise = page.waitForEvent('popup', { timeout: 30000 });
    await page.click('#ledger .peer-row:has-text("Nordic") button');
    const prompt = page.locator('.ns-action-window').last();
    await prompt.waitFor({ timeout: 30000 });
    await prompt.locator('button[data-d="open"]').click();
    const popup = await popupPromise;
    wire(popup);
    await popup.waitForLoadState('load');
    await popup.setViewportSize(DESKTOP);
    await popup.waitForSelector('button:has-text("Place this hold")', { timeout: 30000 });
    await popup.waitForFunction(
      () => {
        const sheet = document.head.querySelector('link[rel="stylesheet"]');
        return Boolean(sheet && sheet.sheet);
      },
      null,
      { timeout: 10000 },
    ).catch(() => {});
    await popup.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await popup.waitForTimeout(250);
    await screenshotFile(popup, '03-peer-write-window.png', args.outDir);
    await popup.close().catch(() => {});
    await desktop.close();

    const mobile = await browser.newContext({ viewport: MOBILE });
    const mobilePage = await mobile.newPage();
    wire(mobilePage);
    await mobilePage.goto(args.deskUrl, { waitUntil: 'load', timeout: 60000 });
    await waitForDeskBoot(mobilePage);
    await runInsulin(mobilePage, {});
    await mobilePage.evaluate(() => document.querySelector('#pareto')?.scrollIntoView({ block: 'start' }));
    await mobilePage.waitForTimeout(250);
    await screenshotFile(mobilePage, '05-mobile-390.png', args.outDir);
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
