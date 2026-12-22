#!/usr/bin/env node
// ColdRelay Flow 2 smoke test: Live LLM mode against a live desk URL.
//
// Flow 2 is the assistant chat driving the same workbench the Zero-Key button
// drives: the LLM picks `get_sealed_offers`, `quote_cold_route`,
// `solve_coalition` and `commit_coalition_hold`, and the desk's own guards still
// gate every write. This script drives that path in a real headless Chromium and
// fails on a page error, a CORS/CSP console error, a leaked buyer secret, or a
// commit button that the assistant's own solve did not enable.
//
// Opt-in and env-driven, because it spends a real provider key and needs the
// deployed origins:
//
//   COLDRELAY_LLM_KEY=<your-key> node scripts/smoke-flow2.mjs
//
// `COLDRELAY_LLM_ROUTER`, `COLDRELAY_LLM_MODEL` and `COLDRELAY_DESK_URL` have
// defaults. Two more variables are opt-in: `COLDRELAY_LLM_FALLBACK_MODELS` lists
// the models tried in order when the model before them throws, and
// `COLDRELAY_IGNORE_HTTPS_ERRORS` turns TLS verification off for a sandbox desk.
//
// The key is read from the environment only: it is never printed and never put
// in a URL. The live run is not part of `npm test` or `npm run test:e2e`;
// `tests/smoke-flow2.test.mjs` imports the helpers only, so the CLI runner
// stays behind the `import.meta.url` guard at the bottom.

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

/** Buyer secrets that must never reach a peer origin, in a URL or a payload. */
const BUYER_SECRETS = ['Ward-9-Test', 'maxBudgetUsd', '6000'];

/** The three peer roles, by the hostname fragment each origin carries. */
const PEER_ROLES = [
  { role: 'nordic-biovault', host: 'nordic-biovault' },
  { role: 'meridian-pharmahub', host: 'meridian-pharmahub' },
  { role: 'cryoroute-carrier', host: 'cryoroute-carrier' },
];

/** Tab BYOK item names, copied from `vendor/agentic-web/runtime/byok.js`. */
const TAB_ITEMS = {
  key: 'nsweb-byok-tab-key',
  looseKey: 'nsweb-byok-key',
  model: 'nsweb-byok-model',
  router: 'nsweb-byok-router',
};

const TURN_TIMEOUT_MS = 90000;
const NAV_TIMEOUT_MS = 30000;

const USAGE = `ColdRelay Flow 2 smoke test (Live LLM mode)

Set COLDRELAY_LLM_KEY to your provider key, then run:

  COLDRELAY_LLM_KEY=<your-key> node scripts/smoke-flow2.mjs

Optional, with defaults:

  COLDRELAY_LLM_ROUTER  default https://api.otari.ai/api/v1
  COLDRELAY_LLM_MODEL   default alibaba/qwen3.8-flash
  COLDRELAY_DESK_URL    default https://coldrelay-desk.pages.dev

Optional, off by default:

  COLDRELAY_LLM_FALLBACK_MODELS  comma-separated model IDs, tried in order when the model before them throws
  COLDRELAY_IGNORE_HTTPS_ERRORS  1 or true: the browser context accepts invalid certificates (sandboxes only)

Provider examples (the key stays in the environment):

  Otari       COLDRELAY_LLM_ROUTER=https://api.otari.ai/api/v1 COLDRELAY_LLM_MODEL=alibaba/qwen3.8-flash
  OpenRouter  COLDRELAY_LLM_ROUTER=https://openrouter.ai/api/v1 COLDRELAY_LLM_MODEL=anthropic/claude-sonnet-4.5
  Token Harbor COLDRELAY_LLM_ROUTER=https://tokenharbor.ai/v1 COLDRELAY_LLM_MODEL=deepseek-v4.1-flash:free
               COLDRELAY_LLM_FALLBACK_MODELS=deepseek-v4.1-flash,glm-5.3-flash`;

/** Console-error text that means a cross-origin / CSP failure, not a plain 404. */
function isCorsOrCsp(text) {
  return /cors|content security policy|refused to (?:load|display|frame|connect)|blocked (?:by|before)/i
    .test(text);
}

/** Split a comma-separated environment value into its trimmed, non-empty items. */
function splitList(value) {
  return String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

/** Read the config from the environment. Exits 2 when the key is absent. */
export function readConfig(env) {
  const key = String(env.COLDRELAY_LLM_KEY ?? '').trim();
  if (!key) {
    console.error(USAGE);
    process.exit(2);
  }
  // Exact matches only, so no other spelling of the flag turns TLS verification off.
  const ignoreFlag = env.COLDRELAY_IGNORE_HTTPS_ERRORS;
  return {
    key,
    router: String(env.COLDRELAY_LLM_ROUTER ?? 'https://api.otari.ai/api/v1').trim(),
    model: String(env.COLDRELAY_LLM_MODEL ?? 'alibaba/qwen3.8-flash').trim(),
    deskUrl: String(env.COLDRELAY_DESK_URL ?? 'https://coldrelay-desk.pages.dev').trim(),
    fallbackModels: splitList(env.COLDRELAY_LLM_FALLBACK_MODELS),
    ignoreHttpsErrors: ignoreFlag === '1' || ignoreFlag === 'true',
  };
}

/** The primary model, then each fallback once, in the order they are tried. */
export function resolveModelChain(config) {
  const chain = [config.model, ...(config.fallbackModels ?? [])]
    .map((model) => String(model).trim())
    .filter(Boolean);
  return [...new Set(chain)];
}

/** Remove the key from any text that may be printed. */
export function redact(value, key) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return key ? text.split(key).join('[redacted]') : text;
}

/** The peer role a URL belongs to, or null for any other host. */
function peerRoleFor(url) {
  const hit = PEER_ROLES.find((peer) => url.includes(peer.host));
  return hit ? hit.role : null;
}

/**
 * Record every console error, page error, failed request and peer request.
 *
 * The runtime probes `<router origin>/agent-manifest.json` as an optional step, and a
 * third-party router without CORS on that file logs a CORS error. That one probe is
 * expected, so it is skipped; any CORS/CSP error that involves a ColdRelay origin
 * still fails the run.
 */
function watch(page, routerOrigin) {
  const signals = {
    consoleErrors: [],
    corsCspErrors: [],
    pageErrors: [],
    requestFailures: [],
    peerRequests: [],
  };
  const optionalProbe = `${routerOrigin}/agent-manifest.json`;
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    signals.consoleErrors.push(message.text());
    if (!isCorsOrCsp(message.text())) return;
    // The CORS text names the blocked URL, while the location is the page itself.
    if (message.text().includes(`'${optionalProbe}'`)) return;
    signals.corsCspErrors.push(message.text());
  });
  page.on('pageerror', (error) => signals.pageErrors.push(error.message));
  page.on('requestfailed', (request) =>
    signals.requestFailures.push({
      url: request.url(),
      error: request.failure()?.errorText ?? 'unknown',
    }));
  page.on('request', (request) => {
    const role = peerRoleFor(request.url());
    if (role) signals.peerRequests.push({ role, url: request.url(), postData: request.postData() ?? '' });
  });
  return signals;
}

/**
 * Approve every consent card that appeared since the last call and record it.
 *
 * The runtime shows one card per peer origin before any cross-origin call, so the
 * card's own text is the evidence that the sanitized request, not the mandate,
 * went to the peer.
 */
async function approveNewConsentCards(page, state) {
  const cards = page.locator('#ns-msgs .ns-consent');
  const count = await cards.count();
  for (let index = state.approved.size; index < count; index += 1) {
    const card = cards.nth(index);
    const sub = (await card.locator('.ns-consent-sub').textContent()) ?? '';
    const request = (await card.locator('.ns-consent-req').textContent()) ?? '';
    const origin = (sub.match(/https?:\/\/[^\s]+/)?.[0] ?? sub.trim()).replace(/[),.;]+$/, '');
    state.consents.push({ origin, role: peerRoleFor(origin), request: request.trim() });
    await card.locator('button[data-d="allow"]').click();
    state.approved.add(index);
  }
}

/**
 * Send one chat prompt and drive it to `stop`, approving consent cards meanwhile.
 *
 * `stop` is checked after every card pass, so a card that appears at the end of a
 * turn is still answered before the loop leaves.
 */
async function sendPrompt(page, prompt, state, stop) {
  await page.fill('#ns-input', prompt);
  await page.click('#ns-send');
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  let busy = false;
  while (Date.now() < deadline) {
    await approveNewConsentCards(page, state);
    if ((await page.locator('#ns-msgs .ns-turn-status').count()) > 0) busy = true;
    if (await stop({ busy })) {
      await approveNewConsentCards(page, state); // a late card still needs an answer
      if (await stop({ busy })) return;
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`the turn did not finish within ${TURN_TIMEOUT_MS}ms: "${prompt}"`);
}

/** The visible text of the newest assistant reply, skipping consent cards and status lines. */
async function latestBotText(page) {
  const messages = page.locator('#ns-msgs .ns-msg.bot:not(.ns-consent):not(.ns-turn-status)');
  return (await messages.last().textContent()) ?? '';
}

/** Parse `250x NB-INS-01, 150x MP-INS-01` lot lines without swallowing adjacent `<dt>` text. */
export function extractReviewLots(text) {
  return [...new Set(String(text ?? '').match(/\d+x [A-Z]{2,3}-[A-Z0-9-]+/g) ?? [])];
}

/** Run the two turns and every assertion with one model. Throws on the first failure. */
async function smoke(config, model) {
  const browser = await chromium.launch({ headless: true });
  const summary = {
    ok: false,
    deskUrl: config.deskUrl,
    router: config.router,
    model,
    consents: [],
    peerRequestCount: 0,
    peerRequestRoles: [],
    winner: false,
    commitEnabled: false,
    reviewLots: [],
    reviewTotal: null,
    verifiedReceipt: false,
    peerConfirmButtons: [],
    pageErrors: [],
    corsCspErrors: [],
    consoleErrors: [],
    requestFailures: [],
  };
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: config.ignoreHttpsErrors });
    const page = await context.newPage();
    const signals = watch(page, new URL(config.router).origin);
    const state = { approved: new Set(), consents: summary.consents };

    // Seed the tab's BYOK setup before any page script runs. The runtime reads
    // these four session items at boot; the router item is written last because it
    // marks the setup as complete. The key never goes in the URL.
    await page.addInitScript((items) => {
      try {
        sessionStorage.setItem(items.keyItem, items.key);
        sessionStorage.setItem(items.looseKeyItem, items.key);
        sessionStorage.setItem(items.modelItem, items.model);
        sessionStorage.setItem(items.routerItem, items.router);
      } catch {
        // A blocked storage area is a real failure, and the turn below will show it.
      }
    }, {
      key: config.key,
      keyItem: TAB_ITEMS.key,
      looseKeyItem: TAB_ITEMS.looseKey,
      modelItem: TAB_ITEMS.model,
      routerItem: TAB_ITEMS.router,
      model,
      router: config.router,
    });

    await page.goto(config.deskUrl, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => Boolean(globalThis.__coldrelayEngine), null, {
      timeout: NAV_TIMEOUT_MS,
    });

    // Fresh demo state, one local mandate, and a cohort note that must stay local.
    await page.click('#reset');
    await page.fill('#vault label:has-text("Patient cohort note") input', 'Ward-9-Test');

    // Turn 1: the assistant federates and solves on its own.
    await sendPrompt(page, 'Ask the hubs for sealed offers and solve the coalition.', state, async ({ busy }) =>
      busy
      && (await page.locator('#ns-msgs .ns-turn-status').count()) === 0
      && state.consents.length >= 3
      && (await page.locator('#pareto svg circle.dot.winner').count()) > 0);

    // Every peer was consented, with a short sanitized request and no buyer data.
    const consentedRoles = new Set(state.consents.map((entry) => entry.role).filter(Boolean));
    for (const peer of PEER_ROLES) {
      assert.ok(
        consentedRoles.has(peer.role),
        `the assistant asked to contact ${peer.role}; saw: ${JSON.stringify(state.consents)}`,
      );
    }
    for (const entry of state.consents) {
      assert.ok(entry.request, `the ${entry.role ?? entry.origin} consent card shows its request`);
      assert.ok(
        entry.request.length < 140,
        `the ${entry.role ?? entry.origin} request stays under 140 chars: "${entry.request}"`,
      );
      for (const secret of BUYER_SECRETS) {
        assert.ok(
          !entry.request.includes(secret),
          `${secret} reached the ${entry.role ?? entry.origin} consent card: "${entry.request}"`,
        );
      }
    }

    // The mandate never leaves the desk origin.
    summary.peerRequestCount = signals.peerRequests.length;
    summary.peerRequestRoles = [...new Set(signals.peerRequests.map((entry) => entry.role))].sort();
    for (const entry of signals.peerRequests) {
      assert.ok(
        !entry.url.includes('Ward-9-Test') && !entry.postData.includes('Ward-9-Test'),
        `the cohort note leaked toward ${entry.url}`,
      );
    }

    // Sealed reserves stay sealed in the chat too.
    const reply = await latestBotText(page);
    for (const hidden of ['floorUnitPrice', 'freightFloorUsd']) {
      assert.ok(!reply.includes(hidden), `the assistant reply shows ${hidden}: "${reply.slice(0, 200)}"`);
    }

    // The assistant's own solve enables the commit CTA: the Flow 2 version sync.
    await page.waitForSelector('#pareto svg circle.dot.winner', { timeout: NAV_TIMEOUT_MS });
    summary.winner = true;
    summary.commitEnabled = await page.locator('#commit-hold').isEnabled();
    assert.ok(summary.commitEnabled, '#commit-hold is enabled after the assistant solved the coalition');

    // Turn 2: the assistant proposes the commit, the desk asks, the visitor agrees.
    await sendPrompt(page, 'Commit the winning coalition and hold the stock.', state, async () =>
      (await page.locator('dialog.assistant-review').count()) > 0);

    const dialog = page.locator('dialog.assistant-review');
    await dialog.waitFor({ timeout: NAV_TIMEOUT_MS });
    const dialogText = (await dialog.textContent()) ?? '';
    const lotsDd = dialog.locator('dt:text-is("Lots") + dd');
    const lotsText = (await lotsDd.count()) > 0 ? ((await lotsDd.first().textContent()) ?? '') : dialogText;
    summary.reviewLots = extractReviewLots(lotsText);
    summary.reviewTotal = dialogText.match(/\$\d[\d,]*(?:\.\d{2})?/)?.[0] ?? null;
    assert.ok(summary.reviewLots.length > 0, `the review dialog names the lots: "${dialogText}"`);
    assert.ok(summary.reviewTotal, `the review dialog states the total: "${dialogText}"`);
    await dialog.locator('button:has-text("Commit the hold")').click();

    // Sealed receipt, then one confirm button per peer.
    await page.waitForSelector('#ledger .badge.verified', { timeout: NAV_TIMEOUT_MS });
    summary.verifiedReceipt = true;
    const buttons = await page.locator('#ledger button').allTextContents();
    summary.peerConfirmButtons = buttons.map((text) => text.trim()).filter(Boolean);
    for (const name of ['Nordic', 'Meridian', 'CryoRoute']) {
      assert.ok(
        summary.peerConfirmButtons.some((text) => text.includes(name)),
        `the ledger shows a ${name} confirm button; saw: ${JSON.stringify(summary.peerConfirmButtons)}`,
      );
    }

    summary.pageErrors = signals.pageErrors;
    summary.corsCspErrors = signals.corsCspErrors;
    summary.consoleErrors = signals.consoleErrors;
    summary.requestFailures = signals.requestFailures;
    assert.deepEqual(signals.pageErrors, [], 'no page errors');
    assert.deepEqual(signals.corsCspErrors, [], 'no CORS/CSP console errors');

    summary.ok = true;
    await context.close();
    return summary;
  } finally {
    await browser.close();
  }
}

/**
 * Try each model in the chain in order and keep the first run that passes.
 *
 * A run that throws moves to the next model, so a primary that is unavailable or
 * drives the desk badly costs one attempt instead of the whole run. Each attempt
 * is recorded with the key removed from its error. Throws only when every model
 * failed: the thrown error is the last failure, so its stack still points at what
 * broke, and it carries `attempts`.
 */
export async function runModelChain(config, runOne = smoke) {
  const chain = resolveModelChain(config);
  if (chain.length === 0) throw new Error('no model to run: set COLDRELAY_LLM_MODEL');
  const attempts = [];
  let last = null;
  for (const model of chain) {
    try {
      const summary = await runOne(config, model);
      attempts.push({ model, ok: true });
      return { ...summary, attempts };
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      attempts.push({ model, ok: false, error: redact(failure.message, config.key) });
      last = failure;
    }
  }
  last.message = `every model in the chain failed; last error: ${last.message}`;
  last.attempts = attempts;
  throw last;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = readConfig(process.env);
  try {
    const summary = await runModelChain(config);
    console.log(JSON.stringify(summary, null, 2));
    process.exit(0);
  } catch (error) {
    const diagnostics = {
      ok: false,
      deskUrl: config.deskUrl,
      router: config.router,
      model: config.model,
      attempts: error?.attempts ?? [],
      error: redact(error?.message ?? String(error), config.key),
      stack: redact(error?.stack ?? '', config.key).split('\n').slice(0, 6).join('\n'),
    };
  console.error('Flow 2 smoke test failed.');
  console.error(JSON.stringify(diagnostics, null, 2));
    console.error('Check the desk URL, the provider key, the router and the model, then run again.');
    process.exit(1);
  }
}
