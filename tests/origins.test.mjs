import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { resolveOrigins, buildHeadersFile } from '../scripts/origins.mjs';
import { handleRequest as nordicWorker } from '../apps/nordic-biovault/public/_worker.js';
import { handleRequest as meridianWorker } from '../apps/meridian-pharmahub/public/_worker.js';
import { handleRequest as carrierWorker } from '../apps/cryoroute-carrier/public/_worker.js';
import { verifyPeerAttestation } from '../packages/multi-arbiter/dist/index.js';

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

test('resolveOrigins strips trailing slashes from overrides', () => {
  const override = JSON.stringify({
    desk: 'https://custom-desk.pages.dev/',
    nordic: 'https://custom-n.pages.dev/',
    meridian: 'https://custom-m.pages.dev/',
    cryoroute: 'https://custom-c.pages.dev/',
  });
  assert.deepEqual(resolveOrigins('prod', override), {
    desk: 'https://custom-desk.pages.dev',
    nordic: 'https://custom-n.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
});

test('resolveOrigins requires https for the prod target', () => {
  const override = JSON.stringify({
    desk: 'http://insecure.pages.dev',
    nordic: 'https://custom-n.pages.dev',
    meridian: 'https://custom-m.pages.dev',
    cryoroute: 'https://custom-c.pages.dev',
  });
  assert.throws(() => resolveOrigins('prod', override), /https/i);
  assert.equal(resolveOrigins('local', override).desk, 'http://insecure.pages.dev');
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
    bridgeBlock.includes("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'"),
    '/bridge/* must re-emit a non-framing CSP after detaching the global frame-ancestors rule',
  );
});

test('buildHeadersFile anti-frames pages while preserving bridge framing and worker CSP', () => {
  const output = buildHeadersFile(['https://nordic-biovault.pages.dev'], 'nsdeploy');

  for (const path of ['/', '/index.html']) {
    assert.deepEqual(headerValues(output, path, 'X-Frame-Options'), ['DENY'], `${path} must deny framing`);
    assert.deepEqual(
      headerValues(output, path, 'Strict-Transport-Security'),
      ['max-age=31536000; includeSubDomains'],
      `${path} must set HSTS`,
    );
    assert.deepEqual(
      headerValues(output, path, 'Permissions-Policy'),
      ['camera=(), microphone=(), geolocation=()'],
      `${path} must restrict unused device permissions`,
    );
    assert.deepEqual(
      headerValues(output, path, 'Content-Security-Policy'),
      ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https: http:; frame-src 'self' https://nordic-biovault.pages.dev; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"],
      `${path} must deny framing and prevent embedded objects/base-uri rewriting`,
    );
  }

  for (const path of ['/bridge/action-bridge', '/bridge/action-bridge.html', '/bridge/anything']) {
    assert.deepEqual(headerValues(output, path, 'X-Frame-Options'), [], `${path} must not carry X-Frame-Options`);
    assert.deepEqual(
      headerValues(output, path, 'Content-Security-Policy'),
      ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'"],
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

test('buildHeadersFile keeps the desk anti-framed on /bridge/* when framableBridge is false', () => {
  const output = buildHeadersFile([], 'nsdeploy', '/coldrelay_desk.network.json', false);

  assert.equal(blockFor(output, '/bridge/*'), null, 'the desk emits no framable /bridge/* block');
  for (const path of ['/bridge/action-bridge', '/bridge/action-bridge.html', '/bridge/anything']) {
    assert.deepEqual(headerValues(output, path, 'X-Frame-Options'), ['DENY'], `${path} stays anti-framed`);
    assert.deepEqual(
      headerValues(output, path, 'Content-Security-Policy'),
      ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https: http:; frame-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"],
      `${path} keeps the global anti-framing CSP`,
    );
  }
  assert.deepEqual(
    headerValues(output, '/runtime/sandbox-worker.js', 'Content-Security-Policy'),
    ["default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'"],
    'the sandbox worker CSP is unaffected',
  );
});

test('buildHeadersFile adds CORS for an optional network.json path', () => {
  const output = buildHeadersFile([], 'nsdeploy', '/coldrelay_desk.network.json');
  const block = blockFor(output, '/coldrelay_desk.network.json');
  assert.ok(block, 'missing network.json rule block');
  assert.ok(block.includes('Access-Control-Allow-Origin: *'));
});

test('peer workers return secured 404 JSON for /_worker.js and route maps include it', async () => {
  const peers = [
    ['nordic-biovault', nordicWorker],
    ['meridian-pharmahub', meridianWorker],
    ['cryoroute-carrier', carrierWorker],
  ];
  for (const [name, worker] of peers) {
    const response = await worker(new Request('https://example.test/_worker.js'));
    assert.equal(response.status, 404, `${name} /_worker.js must not fall through to SPA HTML`);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    const body = await response.json();
    assert.equal(body.ok, false);

    const routes = JSON.parse(readFileSync(new URL(`../apps/${name}/public/_routes.json`, import.meta.url), 'utf8'));
    assert.ok(routes.include.includes('/_worker.js'), `${name} route map must route /_worker.js to the worker`);
    assert.ok(
      routes.include.includes('/.well-known/coldrelay-signing-key.json'),
      `${name} route map must route /.well-known/coldrelay-signing-key.json to the worker`,
    );
  }
});

test('peer workers publish Ed25519 public keys and sign valid same-origin attestations only', async () => {
  const keyPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const privJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', keyPair.privateKey));
  const env = { SIGNING_KEY_JWK: privJwk };

  const missingKey = await nordicWorker(new Request('https://nordic-biovault.pages.dev/.well-known/coldrelay-signing-key.json'));
  assert.equal(missingKey.status, 503);

  const pubResp = await nordicWorker(new Request('https://nordic-biovault.pages.dev/.well-known/coldrelay-signing-key.json'), env);
  assert.equal(pubResp.status, 200);
  assert.equal(pubResp.headers.get('access-control-allow-origin'), '*');
  const pub = await pubResp.json();
  assert.equal(pub.alg, 'Ed25519');
  assert.equal(pub.role, 'nordic');
  assert.equal('d' in pub.publicKeyJwk, false, 'private key material must never be served');

  const crossOrigin = await nordicWorker(
    new Request('https://nordic-biovault.pages.dev/api/sign-attestation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({}),
    }),
    env,
  );
  assert.equal(crossOrigin.status, 403);

  const badPrice = await nordicWorker(
    new Request('https://nordic-biovault.pages.dev/api/sign-attestation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ColdRelay-Bridge': '1',
        'Sec-Fetch-Site': 'same-origin',
        Origin: 'https://nordic-biovault.pages.dev',
      },
      body: JSON.stringify({
        kind: 'hold',
        reference: 'HOLD-NB-1234ABCD',
        lotId: 'NB-INS-01',
        units: 250,
        agreedUnitPrice: 1.0,
        totalUsd: 250,
        mandateHash: '0be8c6f7',
        newVersion: 2,
      }),
    }),
    env,
  );
  assert.equal(badPrice.status, 400);

  const signedResp = await nordicWorker(
    new Request('https://nordic-biovault.pages.dev/api/sign-attestation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ColdRelay-Bridge': '1',
        'Sec-Fetch-Site': 'same-origin',
        Origin: 'https://nordic-biovault.pages.dev',
      },
      body: JSON.stringify({
        kind: 'hold',
        reference: 'HOLD-NB-1234ABCD',
        lotId: 'NB-INS-01',
        units: 250,
        agreedUnitPrice: 8.59,
        totalUsd: 2147.5,
        mandateHash: '0be8c6f7',
        newVersion: 2,
      }),
    }),
    env,
  );
  assert.equal(signedResp.status, 200);
  const signedBody = await signedResp.json();
  assert.equal(signedBody.ok, true);
  assert.deepEqual(
    await verifyPeerAttestation(signedBody.attestation, pub.publicKeyJwk, {
      expectedOrigin: 'https://nordic-biovault.pages.dev',
    }),
    { valid: true },
  );

  const dispatchResp = await carrierWorker(
    new Request('https://cryoroute-carrier.pages.dev/api/sign-attestation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ColdRelay-Bridge': '1',
        'Sec-Fetch-Site': 'same-origin',
        Origin: 'https://cryoroute-carrier.pages.dev',
      },
      body: JSON.stringify({
        kind: 'dispatch',
        reference: 'DISPATCH-CR-1234ABCD',
        legId: 'CR-MILKRUN-28',
        agreedFreightUsd: 695.56,
        mandateHash: '0be8c6f7',
        newVersion: 2,
      }),
    }),
    env,
  );
  assert.equal(dispatchResp.status, 200);
  const dispatchBody = await dispatchResp.json();
  assert.deepEqual(
    await verifyPeerAttestation(dispatchBody.attestation, pub.publicKeyJwk, {
      expectedOrigin: 'https://cryoroute-carrier.pages.dev',
    }),
    { valid: true },
  );
});
