// Verify each built origin against the Open Agentic Web profile.
//
// Usage:
//   node scripts/verify-spec.mjs [--target local|prod] [--strict-apps]
//
// For every apps/<dir>/dist/ it: runs the upstream build_network.mjs in --check
// mode (failing on non-zero exit or any WARNING:/ERROR: line), confirms
// dist/runtime/ is byte-identical to vendor/agentic-web/runtime/, and scans
// JSON/HOCON/JS artifacts for leftover placeholder tokens.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { discoverApps } from './build-all.mjs';
import { resolveOrigins } from './origins.mjs';

const LEAK_EXTENSIONS = new Set(['.json', '.jsonc', '.hocon', '.js', '.mjs', '.cjs']);
// `<...>` placeholders are a leak only in data artifacts. In JS bundles a `<div>` is a
// template literal, not an unfilled placeholder, so the generic tag scan must skip them.
const PLACEHOLDER_EXTENSIONS = new Set(['.json', '.hocon']);
const PLACEHOLDER_RE = /<[A-Za-z_][A-Za-z0-9_]*>/g;

function listFiles(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(path).isDirectory()) out.push(...listFiles(path, rel));
    else out.push(rel);
  }
  return out;
}

function findDotEntries(dir, prefix = '') {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (name.startsWith('.')) {
      found.push(rel);
      continue;
    }
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...findDotEntries(path, rel));
  }
  return found;
}

function getTrackedFiles(dir) {
  const result = spawnSync('git', ['-C', dir, 'ls-files'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const files = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  return files.length > 0 ? files : null;
}

/** Compare two runtime directories byte-for-byte. */
export function verifyRuntimeIntegrity(vendorDir, targetDir) {
  if (!existsSync(targetDir)) return { ok: false, reason: `missing directory ${targetDir}` };
  if (!existsSync(vendorDir)) return { ok: false, reason: `missing directory ${vendorDir}` };

  const vendorDots = findDotEntries(vendorDir);
  if (vendorDots.length > 0) {
    return { ok: false, reason: `forbidden dot entry in vendor runtime: ${vendorDots[0]}` };
  }
  const targetDots = findDotEntries(targetDir);
  if (targetDots.length > 0) {
    return { ok: false, reason: `forbidden dot entry in target runtime: ${targetDots[0]}` };
  }

  const vendorFiles = listFiles(vendorDir);
  const trackedFiles = getTrackedFiles(vendorDir);
  if (trackedFiles) {
    const trackedSet = new Set(trackedFiles);
    const vendorSet = new Set(vendorFiles);
    for (const rel of vendorFiles) {
      if (!trackedSet.has(rel)) {
        return { ok: false, reason: `untracked file in vendor runtime: ${rel}` };
      }
    }
    for (const rel of trackedFiles) {
      if (!vendorSet.has(rel)) {
        return { ok: false, reason: `missing tracked file in vendor runtime: ${rel}` };
      }
    }
  }

  const targetFiles = listFiles(targetDir);
  if (vendorFiles.length !== targetFiles.length) {
    return {
      ok: false,
      reason: `file count differs (vendor=${vendorFiles.length}, target=${targetFiles.length})`,
    };
  }
  for (const rel of vendorFiles) {
    const targetPath = join(targetDir, rel);
    if (!existsSync(targetPath)) return { ok: false, reason: `missing file ${rel}` };
    if (!readFileSync(join(vendorDir, rel)).equals(readFileSync(targetPath))) {
      return { ok: false, reason: `modified file ${rel}` };
    }
  }
  return { ok: true };
}

/** Return leftover placeholder markers found in an artifact of the given extension. */
export function findTokenLeaks(text, ext = '.json') {
  const leaks = [];
  if (text.includes('__ORIGIN_')) leaks.push('__ORIGIN_');
  if (text.includes('TODO')) leaks.push('TODO');
  if (PLACEHOLDER_EXTENSIONS.has(ext)) {
    const placeholders = text.match(PLACEHOLDER_RE);
    if (placeholders) leaks.push(...placeholders);
  }
  return leaks;
}

function scanForLeaks(dist) {
  const problems = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        // dist/runtime/ is the vendored runtime: verifyRuntimeIntegrity already
        // proves it byte-identical to vendor/, so scanning it only adds false positives.
        if (name === 'runtime') continue;
        walk(path);
        continue;
      }
      const ext = name.slice(name.lastIndexOf('.'));
      if (!LEAK_EXTENSIONS.has(ext)) continue;
      const leaks = findTokenLeaks(readFileSync(path, 'utf8'), ext);
      if (leaks.length > 0) problems.push(`${path}: ${[...new Set(leaks)].join(', ')}`);
    }
  };
  walk(dist);
  return problems;
}

function parseArgs(argv) {
  const options = { target: 'local', strictApps: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--target') options.target = argv[++i];
    else if (argv[i] === '--strict-apps') options.strictApps = true;
  }
  if (options.target !== 'local' && options.target !== 'prod') {
    throw new Error(`--target must be "local" or "prod" (got "${options.target}")`);
  }
  return options;
}

/** Verify one built app. Returns a list of human-readable failures. */
export function verifyApp(app, rootDir = process.cwd(), target = 'local') {
  const dist = join(app.dir, 'dist');
  const failures = [];
  const expectedOrigins = resolveOrigins(target);
  const otherOrigins = resolveOrigins(target === 'local' ? 'prod' : 'local');
  if (!existsSync(dist)) {
    failures.push(`${dist}: missing dist/ (run build-all.mjs first)`);
    return failures;
  }

  const integrity = verifyRuntimeIntegrity(
    join(rootDir, 'vendor/agentic-web/runtime'),
    join(dist, 'runtime'),
  );
  if (!integrity.ok) failures.push(`${dist}/runtime: ${integrity.reason}`);

  const result = spawnSync(
    'node',
    [
      join(rootDir, 'vendor/agentic-web/scripts/build_network.mjs'),
      join(dist, `${app.config.network}.hocon`),
      '--manifest',
      join(dist, 'agent-manifest.json'),
      '--check',
    ],
    { encoding: 'utf8' },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) failures.push(`${dist}: build_network --check exited ${result.status}`);
  for (const line of output.split('\n')) {
    if (line.startsWith('WARNING:') || line.startsWith('ERROR:')) failures.push(`${dist}: ${line}`);
  }

  if (app.config.role === 'desk') {
    const manifestPath = join(dist, 'agent-manifest.json');
    if (!existsSync(manifestPath)) {
      failures.push(`${manifestPath}: missing manifest for ${target} origin verification`);
    } else {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const allowedPeers = Array.isArray(manifest.allowed_peers) ? manifest.allowed_peers : [];
        for (const role of ['nordic', 'meridian', 'cryoroute']) {
          if (!allowedPeers.includes(expectedOrigins[role])) {
            failures.push(`${manifestPath}: allowed_peers is missing expected ${target} origin "${expectedOrigins[role]}"`);
          }
        }
        for (const origin of Object.values(otherOrigins)) {
          if (!Object.values(expectedOrigins).includes(origin) && allowedPeers.includes(origin)) {
            failures.push(`${manifestPath}: allowed_peers includes other-target origin "${origin}"`);
          }
        }
      } catch (error) {
        failures.push(`${manifestPath}: cannot verify ${target} origins (${error.message})`);
      }
    }
  } else if (['nordic', 'meridian', 'cryoroute'].includes(app.config.role)) {
    for (const rel of ['bridge/bridge-actions.js', 'bridge/write-window.js']) {
      const sourcePath = join(dist, rel);
      if (!existsSync(sourcePath)) {
        failures.push(`${sourcePath}: missing peer origin source for ${target} verification`);
        continue;
      }
      const source = readFileSync(sourcePath, 'utf8');
      if (!source.includes(expectedOrigins.desk)) {
        failures.push(`${sourcePath}: does not reference expected ${target} desk origin "${expectedOrigins.desk}"`);
      }
      if (otherOrigins.desk !== expectedOrigins.desk && source.includes(otherOrigins.desk)) {
        failures.push(`${sourcePath}: references other-target desk origin "${otherOrigins.desk}"`);
      }
    }
  }

  if (target === 'prod' && app.config.role !== 'desk') {
    for (const rel of ['_worker.js', '_routes.json']) {
      if (!existsSync(join(dist, rel))) {
        failures.push(`${dist}: missing ${rel} for prod edge-sealed reserves`);
      }
    }
    for (const rel of ['js/hub-store.js', 'js/carrier-store.js']) {
      const storePath = join(dist, rel);
      if (!existsSync(storePath)) continue;
      const body = readFileSync(storePath, 'utf8');
      if (/\b(floorUnitPrice|freightFloorUsd)\s*:\s*-?\d/.test(body)) {
        failures.push(`${storePath}: prod client JS still embeds numeric sealed reserves`);
      }
    }
  }

  failures.push(...scanForLeaks(dist));
  return failures;
}

export function main(argv = process.argv.slice(2)) {
  const { target, strictApps } = parseArgs(argv);
  const rootDir = process.cwd();
  const apps = discoverApps(rootDir);
  if (apps.length === 0) {
    if (strictApps) {
      console.error('No apps configured yet (--strict-apps).');
      return 1;
    }
    console.log('No apps configured yet');
    return 0;
  }

  const failures = [];
  for (const app of apps) {
    failures.push(...verifyApp(app, rootDir, target));
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`ERROR: ${failure}`);
    return 1;
  }
  console.log(`verify-spec: ${apps.length} app(s) OK`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
