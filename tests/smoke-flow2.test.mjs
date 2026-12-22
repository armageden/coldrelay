import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { extractReviewLots, readConfig, redact, resolveModelChain, runModelChain } from '../scripts/smoke-flow2.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/smoke-flow2.mjs', import.meta.url));

// Not a credential: it stands in for the key so `readConfig` does not exit.
const KEY = 'unit-test-placeholder';

test('resolveModelChain keeps the primary first and lists each fallback once', () => {
  const config = readConfig({
    COLDRELAY_LLM_KEY: KEY,
    COLDRELAY_LLM_MODEL: 'deepseek-v4.1-flash:free',
    COLDRELAY_LLM_FALLBACK_MODELS: 'deepseek-v4.1-flash:free,deepseek-v4.1-flash,glm-5.3-flash',
  });

  assert.deepEqual(resolveModelChain(config), [
    'deepseek-v4.1-flash:free',
    'deepseek-v4.1-flash',
    'glm-5.3-flash',
  ]);
});

test('resolveModelChain trims and drops empty entries from any config it is given', () => {
  const config = { model: ' primary-model ', fallbackModels: ['', ' backup-model ', 'primary-model'] };

  assert.deepEqual(resolveModelChain(config), ['primary-model', 'backup-model']);
});

test('resolveModelChain runs the primary model alone when no fallback is set', () => {
  assert.deepEqual(resolveModelChain(readConfig({ COLDRELAY_LLM_KEY: KEY })), ['alibaba/qwen3.8-flash']);
});

test('readConfig defaults the router, model, desk URL, fallbacks and TLS flag', () => {
  assert.deepEqual(readConfig({ COLDRELAY_LLM_KEY: KEY }), {
    key: KEY,
    router: 'https://api.otari.ai/api/v1',
    model: 'alibaba/qwen3.8-flash',
    deskUrl: 'https://coldrelay-desk.pages.dev',
    fallbackModels: [],
    ignoreHttpsErrors: false,
  });
});

test('readConfig splits COLDRELAY_LLM_FALLBACK_MODELS on commas, trimming and dropping empties', () => {
  const config = readConfig({
    COLDRELAY_LLM_KEY: KEY,
    COLDRELAY_LLM_FALLBACK_MODELS: ' , backup-model ,,second-model, ',
  });

  assert.deepEqual(config.fallbackModels, ['backup-model', 'second-model']);
});

test('readConfig opts into ignoreHttpsErrors only for COLDRELAY_IGNORE_HTTPS_ERRORS=1 or true', () => {
  const read = (value) => readConfig({ COLDRELAY_LLM_KEY: KEY, COLDRELAY_IGNORE_HTTPS_ERRORS: value });

  for (const value of ['1', 'true']) {
    assert.equal(read(value).ignoreHttpsErrors, true, `"${value}" opts in`);
  }
  for (const value of [undefined, '', '0', 'false', 'yes', 'TRUE', ' true']) {
    assert.equal(read(value).ignoreHttpsErrors, false, `"${value}" keeps TLS verification on`);
  }
});

test('redact replaces every occurrence of the key with [redacted]', () => {
  const key = 'unit-test-placeholder';

  assert.equal(redact(`rejected ${key}, then ${key} again`, key), 'rejected [redacted], then [redacted] again');
  assert.equal(redact({ error: `bad ${key}` }, key), '{"error":"bad [redacted]"}');
  assert.equal(redact('nothing to hide', ''), 'nothing to hide');
});

test('runModelChain stops at the first model that passes and records every attempt', async () => {
  const tried = [];
  const summary = await runModelChain(
    { key: KEY, model: 'primary-model', fallbackModels: ['backup-model', 'last-model'] },
    async (_config, model) => {
      tried.push(model);
      if (model !== 'backup-model') throw new Error(`${model} rejected ${KEY}`);
      return { ok: true, model };
    },
  );

  assert.deepEqual(tried, ['primary-model', 'backup-model']);
  assert.equal(summary.model, 'backup-model');
  assert.deepEqual(summary.attempts, [
    { model: 'primary-model', ok: false, error: 'primary-model rejected [redacted]' },
    { model: 'backup-model', ok: true },
  ]);
});

test('runModelChain fails only after every model in the chain has thrown', async () => {
  const tried = [];

  await assert.rejects(
    () =>
      runModelChain({ key: KEY, model: 'primary-model', fallbackModels: ['backup-model'] }, async (_config, model) => {
        tried.push(model);
        throw new Error(`${model} is down`);
      }),
    (error) => {
      assert.match(error.message, /every model in the chain failed/);
      assert.deepEqual(error.attempts, [
        { model: 'primary-model', ok: false, error: 'primary-model is down' },
        { model: 'backup-model', ok: false, error: 'backup-model is down' },
      ]);
      return true;
    },
  );

  assert.deepEqual(tried, ['primary-model', 'backup-model']);
});

test('runModelChain fails with a clear error when the chain has no model at all', async () => {
  await assert.rejects(() => runModelChain({ key: KEY, model: ' ' }), /no model to run/);
});

test('the CLI runs only when invoked directly and exits 2 with usage when the key is absent', () => {
  const env = { ...process.env };
  delete env.COLDRELAY_LLM_KEY;
  const run = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 30000 });

  assert.equal(run.status, 2);
  assert.match(run.stderr, /Set COLDRELAY_LLM_KEY to your provider key/);
  assert.match(run.stderr, /COLDRELAY_LLM_FALLBACK_MODELS/);
  assert.match(run.stderr, /COLDRELAY_IGNORE_HTTPS_ERRORS/);
  assert.doesNotMatch(run.stderr, /step-3\.5-flash/);
});

test('reviewTotal regex keeps comma-formatted USD totals intact', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  const match = source.match(/summary\.reviewTotal\s*=\s*dialogText\.match\((\/.+\/)\)/);
  assert.ok(match, 'expected reviewTotal regex in smoke-flow2.mjs');
  const regex = new RegExp(match[1].slice(1, -1));
  assert.equal('Total $4,199.06 for split coalition'.match(regex)?.[0], '$4,199.06');
  assert.equal('Total $600.00'.match(regex)?.[0], '$600.00');
});

test('extractReviewLots parses every lot row without adjacent label bleed', () => {
  assert.deepEqual(extractReviewLots('250x NB-INS-01, 150x MP-INS-01'), ['250x NB-INS-01', '150x MP-INS-01']);
  assert.deepEqual(extractReviewLots('Lots250x NB-INS-01, 150x MP-INS-01'), ['250x NB-INS-01', '150x MP-INS-01']);
});
