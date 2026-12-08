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

test('resolveOrigins("local") returns the exact 4 distinct loopback origins', () => {
  const origins = resolveOrigins('local');
  assert.deepEqual(origins, {
    desk: 'http://127.0.0.1:8080',
    nordic: 'http://localhost:8081',
    meridian: 'http://[::1]:8082',
    cryoroute: 'http://127.0.0.2:8083',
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
});

test('buildHeadersFile adds CORS for an optional network.json path', () => {
  const output = buildHeadersFile([], 'nsdeploy', '/coldrelay_desk.network.json');
  const block = blockFor(output, '/coldrelay_desk.network.json');
  assert.ok(block, 'missing network.json rule block');
  assert.ok(block.includes('Access-Control-Allow-Origin: *'));
});
