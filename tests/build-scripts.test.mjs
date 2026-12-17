import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderAppTokens, renderTokensInTree, discoverApps, stripClientReserves } from '../scripts/build-all.mjs';
import { verifyApp, verifyRuntimeIntegrity, findTokenLeaks } from '../scripts/verify-spec.mjs';
import { buildClusterSpecs } from '../scripts/dev-cluster.mjs';
import { resolveOrigins } from '../scripts/origins.mjs';

const VENDOR_RUNTIME = fileURLToPath(new URL('../vendor/agentic-web/runtime', import.meta.url));
const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));

test('renderAppTokens replaces every __ORIGIN_*__ token for local and prod', () => {
  const template =
    'desk=__ORIGIN_DESK__ nordic=__ORIGIN_NORDIC__ meridian=__ORIGIN_MERIDIAN__ cryoroute=__ORIGIN_CRYOROUTE__';

  for (const target of ['local', 'prod']) {
    const origins = resolveOrigins(target);
    const rendered = renderAppTokens(template, origins);
    assert.ok(!rendered.includes('__ORIGIN_'), `${target}: no __ORIGIN_ tokens may remain`);
    assert.ok(!rendered.includes('TODO'), `${target}: no TODO markers may remain`);
    assert.equal(
      rendered,
      `desk=${origins.desk} nordic=${origins.nordic} meridian=${origins.meridian} cryoroute=${origins.cryoroute}`,
    );
  }

  const local = renderAppTokens(template, resolveOrigins('local'));
  assert.ok(local.includes('http://127.0.0.2:8080'));
  assert.ok(local.includes('http://[::1]:8082'));
});

test('renderTokensInTree leaves runtime untouched while rendering other assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'coldrelay-token-tree-'));
  try {
    const runtimeDir = join(root, 'runtime');
    const assetsDir = join(root, 'assets');
    mkdirSync(runtimeDir);
    mkdirSync(assetsDir);
    const runtimeFile = join(runtimeDir, 'upstream.hocon');
    const assetFile = join(assetsDir, 'site.hocon');
    writeFileSync(runtimeFile, 'origin=__ORIGIN_DESK__');
    writeFileSync(assetFile, 'origin=__ORIGIN_DESK__');

    const origins = resolveOrigins('local');
    renderTokensInTree(root, origins);

    assert.equal(readFileSync(runtimeFile, 'utf8'), 'origin=__ORIGIN_DESK__');
    assert.equal(readFileSync(assetFile, 'utf8'), `origin=${origins.desk}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverApps returns configured apps sorted deterministically', () => {
  const root = mkdtempSync(join(tmpdir(), 'coldrelay-apps-'));
  try {
    // No apps/ directory yet -> clean empty result.
    assert.deepEqual(discoverApps(root), []);

    mkdirSync(join(root, 'apps', 'b-app'), { recursive: true });
    mkdirSync(join(root, 'apps', 'a-app'), { recursive: true });
    mkdirSync(join(root, 'apps', 'skip-me'), { recursive: true });
    writeFileSync(
      join(root, 'apps', 'b-app', 'agentic.config.json'),
      JSON.stringify({ role: 'nordic', network: 'nordic_biovault', protocolName: 'nsdeploy', hasViteBuild: false, partnerRoles: ['desk'], callerRoles: ['desk'] }),
    );
    writeFileSync(
      join(root, 'apps', 'a-app', 'agentic.config.json'),
      JSON.stringify({ role: 'desk', network: 'coldrelay_desk', protocolName: 'nsdeploy', hasViteBuild: false, partnerRoles: ['nordic'], callerRoles: ['desk'] }),
    );

    const apps = discoverApps(root);
    assert.equal(apps.length, 2, 'directories without agentic.config.json are ignored');
    assert.equal(apps[0].config.role, 'desk', 'a-app sorts before b-app');
    assert.equal(apps[1].config.role, 'nordic');
    assert.deepEqual(
      apps.map((a) => a.config.role),
      ['desk', 'nordic'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verifyRuntimeIntegrity passes when byte-identical and fails on a 1-byte change', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'coldrelay-runtime-'));
  try {
    const copyDir = join(tmp, 'runtime');
    cpSync(VENDOR_RUNTIME, copyDir, { recursive: true });

    const pristine = verifyRuntimeIntegrity(VENDOR_RUNTIME, copyDir);
    assert.equal(pristine.ok, true, pristine.reason ?? 'byte-identical runtime must pass');

    const target = join(copyDir, 'sandbox-worker.js');
    const bytes = readFileSync(target);
    bytes[0] = bytes[0] ^ 0x01; // flip exactly one byte
    writeFileSync(target, bytes);

    const tampered = verifyRuntimeIntegrity(VENDOR_RUNTIME, copyDir);
    assert.equal(tampered.ok, false, 'a 1-byte modification must be detected');
    assert.ok(typeof tampered.reason === 'string' && tampered.reason.length > 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyRuntimeIntegrity fails when a .mimosa entry is present in vendor or dist/runtime', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'coldrelay-mimosa-'));
  try {
    const vendorCopy = join(tmp, 'vendor-runtime');
    const distCopy = join(tmp, 'dist-runtime');
    cpSync(VENDOR_RUNTIME, vendorCopy, { recursive: true });
    cpSync(VENDOR_RUNTIME, distCopy, { recursive: true });

    // Clean copies match.
    assert.equal(verifyRuntimeIntegrity(vendorCopy, distCopy).ok, true);

    // .mimosa in dist/runtime only -> fails.
    mkdirSync(join(distCopy, '.mimosa'), { recursive: true });
    writeFileSync(join(distCopy, '.mimosa', 'state.json'), '{}');
    const targetDirty = verifyRuntimeIntegrity(vendorCopy, distCopy);
    assert.equal(targetDirty.ok, false, '.mimosa in dist/runtime must fail');
    assert.match(targetDirty.reason, /\.mimosa|dot/i);

    // Identical .mimosa in both vendor and dist/runtime -> still fails.
    mkdirSync(join(vendorCopy, '.mimosa'), { recursive: true });
    writeFileSync(join(vendorCopy, '.mimosa', 'state.json'), '{}');
    const bothDirty = verifyRuntimeIntegrity(vendorCopy, distCopy);
    assert.equal(bothDirty.ok, false, 'identical .mimosa in both vendor and dist/runtime must still fail');
    assert.match(bothDirty.reason, /\.mimosa|dot/i);

    // .mimosa in vendor only -> fails.
    rmSync(join(distCopy, '.mimosa'), { recursive: true, force: true });
    const vendorDirty = verifyRuntimeIntegrity(vendorCopy, distCopy);
    assert.equal(vendorDirty.ok, false, '.mimosa in vendor must fail');
    assert.match(vendorDirty.reason, /\.mimosa|dot/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyApp rejects dist artifacts rendered for the other target', () => {
  for (const [target, renderedTarget] of [['local', 'prod'], ['prod', 'local']]) {
    const expectedOrigins = resolveOrigins(target);
    const renderedOrigins = resolveOrigins(renderedTarget);
    const tmp = mkdtempSync(join(tmpdir(), 'coldrelay-origin-parity-'));
    try {
      const deskDir = join(tmp, 'desk');
      const deskDist = join(deskDir, 'dist');
      mkdirSync(deskDist, { recursive: true });
      writeFileSync(join(deskDist, 'agent-manifest.json'), JSON.stringify({
        allowed_peers: [renderedOrigins.nordic, renderedOrigins.meridian, renderedOrigins.cryoroute],
      }));
      const deskFailures = verifyApp(
        { dir: deskDir, config: { role: 'desk', network: 'coldrelay_desk' } },
        ROOT_DIR,
        target,
      );
      assert.ok(
        deskFailures.some((failure) => failure.includes('allowed_peers') && failure.includes(expectedOrigins.nordic)),
        `desk ${renderedTarget} dist must fail ${target} verification: ${deskFailures.join('; ')}`,
      );
      writeFileSync(join(deskDist, 'agent-manifest.json'), JSON.stringify({
        allowed_peers: [expectedOrigins.nordic, expectedOrigins.meridian, expectedOrigins.cryoroute, renderedOrigins.nordic],
      }));
      const mixedDeskFailures = verifyApp(
        { dir: deskDir, config: { role: 'desk', network: 'coldrelay_desk' } },
        ROOT_DIR,
        target,
      );
      assert.ok(
        mixedDeskFailures.some((failure) => failure.includes(`other-target origin "${renderedOrigins.nordic}"`)),
        `desk ${target} dist must reject opposite-target peers: ${mixedDeskFailures.join('; ')}`,
      );

      for (const role of ['nordic', 'meridian', 'cryoroute']) {
        const peerDir = join(tmp, role);
        const bridgeDir = join(peerDir, 'dist', 'bridge');
        mkdirSync(bridgeDir, { recursive: true });
        for (const file of ['bridge-actions.js', 'write-window.js']) {
          writeFileSync(join(bridgeDir, file), `const caller = '${renderedOrigins.desk}';`);
        }
        const peerFailures = verifyApp(
          { dir: peerDir, config: { role, network: `${role}_network` } },
          ROOT_DIR,
          target,
        );
        assert.ok(
          peerFailures.some((failure) => failure.includes(expectedOrigins.desk)),
          `${role} ${renderedTarget} dist must fail ${target} verification: ${peerFailures.join('; ')}`,
        );
        for (const file of ['bridge-actions.js', 'write-window.js']) {
          writeFileSync(join(bridgeDir, file), `const callers = ['${expectedOrigins.desk}', '${renderedOrigins.desk}'];`);
        }
        const mixedPeerFailures = verifyApp(
          { dir: peerDir, config: { role, network: `${role}_network` } },
          ROOT_DIR,
          target,
        );
        assert.ok(
          mixedPeerFailures.some((failure) => failure.includes(`other-target desk origin "${renderedOrigins.desk}"`)),
          `${role} ${target} dist must reject the opposite-target desk: ${mixedPeerFailures.join('; ')}`,
        );
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('findTokenLeaks flags only real leaks, per artifact extension', () => {
  // HTML tags inside a .js bundle are template literals, not unfilled placeholders.
  assert.deepEqual(findTokenLeaks('const el = "<div class=\\"card\\">ok</div>";', '.js'), []);
  assert.deepEqual(findTokenLeaks('const html = "<div>";', '.js'), []);
  // A <placeholder> in a data artifact is a real leak.
  assert.deepEqual(findTokenLeaks('{"url":"<partner_url>"}', '.json'), ['<partner_url>']);
  assert.deepEqual(findTokenLeaks('url = <partner_url>', '.hocon'), ['<partner_url>']);
  // __ORIGIN_ and TODO are flagged in every artifact kind, including .js.
  const jsLeaks = findTokenLeaks('const x = "__ORIGIN_DESK__"; // TODO', '.js');
  assert.ok(jsLeaks.includes('__ORIGIN_'));
  assert.ok(jsLeaks.includes('TODO'));
});

test('buildClusterSpecs maps each role to exact serve_site.mjs args', () => {
  const origins = resolveOrigins('local');
  const apps = [
    { dir: 'apps/cryoroute-carrier', config: { role: 'cryoroute' } },
    { dir: 'apps/coldrelay-desk', config: { role: 'desk' } },
    { dir: 'apps/meridian-pharmahub', config: { role: 'meridian' } },
    { dir: 'apps/nordic-biovault', config: { role: 'nordic' } },
  ];

  const specs = buildClusterSpecs(apps, origins);
  assert.deepEqual(
    specs.map((s) => s.role),
    ['desk', 'nordic', 'meridian', 'cryoroute'],
  );

  const byRole = Object.fromEntries(specs.map((s) => [s.role, s]));
  assert.deepEqual(byRole.desk.args, ['--host', '127.0.0.2', '--port', '8080']);
  assert.deepEqual(byRole.nordic.args, ['--host', '127.0.0.1', '--open-as', 'localhost', '--port', '8081']);
  assert.deepEqual(byRole.meridian.args, ['--host', '::1', '--port', '8082']);
  assert.deepEqual(byRole.cryoroute.args, ['--host', '127.0.0.1', '--port', '8083']);

  assert.equal(byRole.desk.dir, join('apps/coldrelay-desk', 'dist'));
});

test('stripClientReserves replaces numeric reserve floors with null for prod bundles', () => {
  const src = '{ lotId: "NB-INS-01", listUnitPrice: 10.5, floorUnitPrice: 6.2, freightFloorUsd: 640 }';
  const stripped = stripClientReserves(src);
  assert.ok(stripped.includes('listUnitPrice: 10.5'), 'list price remains');
  assert.ok(stripped.includes('floorUnitPrice: null'), 'unit floor stripped');
  assert.ok(stripped.includes('freightFloorUsd: null'), 'freight floor stripped');
  assert.ok(!/\b(floorUnitPrice|freightFloorUsd)\s*:\s*\d/.test(stripped));

  const variants = '{ floorUnitPrice: 1e3, freightFloorUsd: -6.2, floorUnitPrice: Infinity }';
  const variantStripped = stripClientReserves(variants);
  assert.equal(
    variantStripped,
    '{ floorUnitPrice: null, freightFloorUsd: null, floorUnitPrice: null }',
    'exponent, negative, and Infinity literals are stripped too',
  );
});

test('peer manifests advertise the scoped edge MCP facade', () => {
  const expectedTools = {
    'nordic-biovault': 'get_hub_catalog',
    'meridian-pharmahub': 'get_hub_catalog',
    'cryoroute-carrier': 'get_carrier_lanes',
  };
  for (const [peer, tool] of Object.entries(expectedTools)) {
    const manifest = JSON.parse(readFileSync(new URL(`../apps/${peer}/public/agent-manifest.json`, import.meta.url), 'utf8'));
    assert.equal(manifest.agent_mcp.available, true, `${peer} agent_mcp must advertise the edge facade`);
    assert.equal(manifest.agent_mcp.endpoint, '/mcp');
    assert.equal(manifest.agent_mcp.transport, 'mcp-streamable-http');
    assert.equal(manifest.agent_mcp.protocol_version, '2025-06-18');
    assert.equal(manifest.agent_mcp.read_only, true);
    assert.deepEqual(manifest.agent_mcp.tools, [tool]);
    assert.equal(manifest.deployment.public_mcp_facade, true, `${peer} deployment metadata must match the edge facade`);
  }
});

test('peer write schemas call mandateHash deterministic rather than SHA-256', () => {
  for (const peer of ['nordic-biovault', 'meridian-pharmahub', 'cryoroute-carrier']) {
    const source = readFileSync(new URL(`../apps/${peer}/public/bridge/write-window.js`, import.meta.url), 'utf8');
    assert.ok(source.includes('Deterministic mandate hash'), `${peer} uses the accurate hash description`);
    assert.ok(!source.includes('SHA-256 hash of the buyer mandate'), `${peer} must not describe djb2 as SHA-256`);
  }
});
