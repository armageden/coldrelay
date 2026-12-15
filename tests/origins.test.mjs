import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveOrigins, buildHeadersFile } from '../scripts/origins.mjs';

/**
 * Return the indented header lines belonging to the first rule block whose
 * path equals `pathToFind`. Cloudflare `_headers` blocks look like:
 *
 *   /some/path
 *     Header: Value
 */
function blockFor(output, pathToFind) {
  const lines = output.split('\n');
  const start = lines.findIndex((line) => line.trim() === pathToFind);
  if (start === -1) return null;
  const header = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') break;
    if (!line.startsWith(' ') && !line.startsWith('\t')) break;
    header.push(line.trim());
  }
  return header;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesHeaderPath(pattern, path) {
  const source = pattern.split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${source}$`).test(path);
}

/**
 * Apply the generated `_headers` rules in file order, including `! Header` detach
 * lines, mirroring Cloudflare Pages' rule combination behavior closely enough for
 * the exact and splat paths this builder emits.
 */
function appliedHeaders(output, path) {
  const blocks = [];
  let current = null;
  for (const line of output.split('\n')) {
    if (line.trim() === '') {
      current = null;
      continue;
    }
    if (!line.startsWith(' ') && !line.startsWith('\t')) {
      current = { path: line.trim(), lines: [] };
      blocks.push(current);
      continue;
    }
    current?.lines.push(line.trim());
  }

  const applied = [];
  for (const block of blocks) {
    if (!matchesHeaderPath(block.path, path)) continue;
    for (const line of block.lines) {
      if (line.startsWith('! ')) {
        const detached = line.slice(2).trim().toLowerCase();
        for (let index = applied.length - 1; index >= 0; index -= 1) {
          if (applied[index].name === detached) applied.splice(index, 1);
        }
        continue;
      }
      const separator = line.indexOf(':');
      applied.push({
        name: line.slice(0, separator).trim().toLowerCase(),
        value: line.slice(separator + 1).trim(),
      });
    }
  }
  return applied;
}

function headerValues(output, path, name) {
  const lower = name.toLowerCase();
  return appliedHeaders(output, path)
    .filter((header) => header.name === lower)
    .map((header) => header.value);
}

test('resolveOrigins("local") returns the exact 4 distinct loopback origins', () => {
  const origins = resolveOrigins('local');
  assert.deepEqual(origins, {
    desk: 'http://127.0.0.2:8080',
    nordic: 'http://localhost:8081',
    meridian: 'http://[::1]:8082',
    cryoroute: 'http://127.0.0.1:8083',
  });

  const distinct = new Set(Object.values(origins).map((u) => new URL(u).origin));
  assert.equal(distinct.size, 4, 'local origins must be 4 distinct origins');
});

test('resolveOrigins("prod") returns 4 distinct https pages.dev origins', () => {
  const origins = resolveOrigins('prod');
  assert.deepEqual(origins, {
    desk: 'https://coldrelay-desk.pages.dev',
    nordic: 'https://nordic-biovault.pages.dev',
    meridian: 'https://meridian-pharmahub.pages.dev',
    cryoroute: 'https://cryoroute-carrier.pages.dev',
  });

  const values = Object.values(origins);
  for (const value of values) {
    assert.equal(new URL(value).protocol, 'https:');
    assert.match(new URL(value).hostname, /\.pages\.dev$/);
  }
  const distinct = new Set(values.map((u) => new URL(u).origin));
  assert.equal(distinct.size, 4, 'prod origins must be 4 distinct origins');
});

test('resolveOrigins("prod", override) applies the JSON override', () => {
  const override = JSON.stringify({
    desk: 'https://custom-desk.pages.dev',
    nordic: 'https://custom-n.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
  const origins = resolveOrigins('prod', override);
  assert.deepEqual(origins, {
    desk: 'https://custom-desk.pages.dev',
    nordic: 'https://custom-n.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
});

test('resolveOrigins throws when two override origins are not distinct', () => {
  const override = JSON.stringify({
    desk: 'https://same.pages.dev',
    nordic: 'https://same.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
  assert.throws(() => resolveOrigins('prod', override), /distinct|duplicate|origin/i);
});

test('resolveOrigins throws when an override origin is not http/https', () => {
  const override = JSON.stringify({
    desk: 'ftp://nope.example.com',
    nordic: 'https://custom-n.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
  assert.throws(() => resolveOrigins('prod', override), /http|scheme|protocol/i);
});

test('buildHeadersFile sets CORS on public JSON artifacts and sandbox CSP', () => {
  const output = buildHeadersFile(['https://nordic-biovault.pages.dev'], 'nsdeploy');

  const corsPaths = [
    '/agent-manifest.json',
    '/links.json',
    '/agent-mcp.json',
    '/.well-known/nsdeploy.json',
    '/.well-known/nsdeploy-agent.json',
  ];
  for (const path of corsPaths) {
    const block = blockFor(output, path);
    assert.ok(block, `missing _headers rule block for ${path}`);
    assert.ok(
      block.includes('Access-Control-Allow-Origin: *'),
      `${path} must set Access-Control-Allow-Origin: *`,
    );
  }

  const workerBlock = blockFor(output, '/runtime/sandbox-worker.js');
  assert.ok(workerBlock, 'missing sandbox-worker.js rule block');
  assert.ok(
    workerBlock.includes(
      "Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'",
    ),
    'sandbox-worker.js must set the blob-only isolation CSP',
  );

  const bridgeBlock = blockFor(output, '/bridge/*');
  assert.ok(bridgeBlock, 'missing /bridge/* rule block');
  assert.ok(
    !bridgeBlock.some((line) => line.startsWith('X-Frame-Options')),
    '/bridge/* must not set X-Frame-Options so external callers can frame it',
  );
  assert.ok(
    !bridgeBlock.some((line) => /frame-ancestors/i.test(line)),
    '/bridge/* must not set a frame-ancestors directive so external callers can frame it',
  );
  assert.ok(
    bridgeBlock.includes("Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'"),
    '/bridge/* must re-emit a non-framing CSP after detaching the global frame-ancestors rule',
  );
});

test('buildHeadersFile anti-frames pages while preserving bridge framing and worker CSP', () => {
  const output = buildHeadersFile(['https://nordic-biovault.pages.dev'], 'nsdeploy');

  for (const path of ['/', '/index.html']) {
    assert.deepEqual(headerValues(output, path, 'X-Frame-Options'), ['DENY'], `${path} must deny framing`);
    assert.deepEqual(
      headerValues(output, path, 'Content-Security-Policy'),
      ["object-src 'none'; base-uri 'self'; frame-ancestors 'none'"],
      `${path} must deny framing and prevent embedded objects/base-uri rewriting`,
    );
  }

  for (const path of ['/bridge/action-bridge', '/bridge/action-bridge.html', '/bridge/anything']) {
    assert.deepEqual(headerValues(output, path, 'X-Frame-Options'), [], `${path} must not carry X-Frame-Options`);
    assert.deepEqual(
      headerValues(output, path, 'Content-Security-Policy'),
      ["default-src 'self'; object-src 'none'; base-uri 'none'"],
      `${path} must carry a non-framing CSP after detaching the broad frame-ancestors rule`,
    );
    assert.deepEqual(
      headerValues(output, path, 'Access-Control-Allow-Origin'),
      ['*'],
      `${path} keeps its bridge CORS header`,
    );
  }

  assert.deepEqual(
    headerValues(output, '/runtime/sandbox-worker.js', 'Content-Security-Policy'),
    ["default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'"],
    'the sandbox worker keeps exactly its blob-only CSP',
  );
});

test('buildHeadersFile adds CORS for an optional network.json path', () => {
  const output = buildHeadersFile([], 'nsdeploy', '/coldrelay_desk.network.json');
  const block = blockFor(output, '/coldrelay_desk.network.json');
  assert.ok(block, 'missing network.json rule block');
  assert.ok(block.includes('Access-Control-Allow-Origin: *'));
});
