// Build every configured ColdRelay origin into a deployable Cloudflare Pages site.
//
// Usage:
//   node scripts/build-all.mjs [--target local|prod] [--strict-apps]
//
// For each apps/<dir>/agentic.config.json it assembles apps/<dir>/dist/: copies
// the site's static (or Vite) output, vendors runtime/ verbatim, renders
// __ORIGIN_*__ tokens, writes _headers, then runs the upstream build_network.mjs.
// With no configured apps it exits 0 (unless --strict-apps) so the workspace can
// be bootstrapped before any app lands.

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildHeadersFile, resolveOrigins } from './origins.mjs';

const ROLE_TOKEN_RE = /__ORIGIN_(DESK|NORDIC|MERIDIAN|CRYOROUTE)__/g;
const TEXT_EXTENSIONS = new Set([
  '.json', '.jsonc', '.hocon', '.js', '.mjs', '.cjs', '.html', '.css',
  '.txt', '.md', '.svg', '.webmanifest',
]);
const ROOT_STATIC_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.mjs', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.webmanifest',
]);

/** Replace every `__ORIGIN_<ROLE>__` token with the resolved origin for that role. */
export function renderAppTokens(text, origins) {
  return text.replace(ROLE_TOKEN_RE, (_match, role) => {
    const key = role.toLowerCase();
    const value = origins[key];
    if (!value) throw new Error(`renderAppTokens: no origin for role "${key}"`);
    return value;
  });
}

/** Discover `apps/<dir>/agentic.config.json` entries, sorted by directory path. */
export function discoverApps(rootDir = process.cwd()) {
  const appsDir = join(rootDir, 'apps');
  if (!existsSync(appsDir)) return [];
  const entries = [];
  for (const name of readdirSync(appsDir).sort()) {
    const dir = join(appsDir, name);
    if (!statSync(dir).isDirectory()) continue;
    const configPath = join(dir, 'agentic.config.json');
    if (!existsSync(configPath)) continue;
    entries.push({ dir, config: JSON.parse(readFileSync(configPath, 'utf8')) });
  }
  return entries.sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

function copyRootStatics(appDir, dist) {
  for (const name of readdirSync(appDir)) {
    const src = join(appDir, name);
    if (!statSync(src).isFile()) continue;
    const ext = name.slice(name.lastIndexOf('.'));
    if (ROOT_STATIC_EXTENSIONS.has(ext)) {
      cpSync(src, join(dist, name));
    }
  }
}

export function renderTokensInTree(dir, origins) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === 'runtime') continue;
      renderTokensInTree(path, origins);
      continue;
    }
    const ext = name.slice(name.lastIndexOf('.'));
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const before = readFileSync(path, 'utf8');
    const after = renderAppTokens(before, origins);
    if (after !== before) writeFileSync(path, after);
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`);
  }
}

/** Strip sealed reserve numbers from browser-served peer stores in prod builds. */
export function stripClientReserves(text) {
  const numeric = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|Infinity`;
  return text.replace(new RegExp(`\\b(floorUnitPrice|freightFloorUsd)\\s*:\\s*(?:${numeric})\\b`, 'g'), '$1: null');
}

function stripReservesInPeerDist(dist) {
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name === 'runtime' || name === 'vendor' || name === 'node_modules') continue;
        walk(path);
        continue;
      }
      if (!name.endsWith('.js')) continue;
      const before = readFileSync(path, 'utf8');
      const after = stripClientReserves(before);
      if (after !== before) writeFileSync(path, after);
    }
  };
  walk(dist);
}

/**
 * Strip sealed reserve numbers from prod peer bundles only.
 * The desk's bundled rogue-peer fixture needs its numeric floors for local simulation.
 */
export function stripReservesForApp(dist, appConfig, target) {
  if (target !== 'prod' || appConfig?.role === 'desk') return false;
  stripReservesInPeerDist(dist);
  return true;
}

/** Build one app into its `dist/` directory. */
export function buildApp(app, origins, rootDir = process.cwd(), target = 'local') {
  const dist = join(app.dir, 'dist');
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  if (app.config.hasViteBuild) {
    run('npm', ['run', 'build'], app.dir);
  } else {
    const publicDir = join(app.dir, 'public');
    if (existsSync(publicDir)) cpSync(publicDir, dist, { recursive: true });
    copyRootStatics(app.dir, dist);
  }

  const runtimeSrc = join(rootDir, 'vendor/agentic-web/runtime');
  cpSync(runtimeSrc, join(dist, 'runtime'), {
    recursive: true,
    filter: (src) => src === runtimeSrc || !basename(src).startsWith('.'),
  });
  renderTokensInTree(dist, origins);
  stripReservesForApp(dist, app.config, target);

  const peerOrigins = (app.config.partnerRoles ?? []).map((role) => origins[role]).filter(Boolean);
  const networkJsonPath = `/${app.config.network}.network.json`;
  writeFileSync(
    join(dist, '_headers'),
    buildHeadersFile(peerOrigins, app.config.protocolName, networkJsonPath, app.config.role !== 'desk'),
  );

  run('node', [
    join(rootDir, 'vendor/agentic-web/scripts/build_network.mjs'),
    join(dist, `${app.config.network}.hocon`),
    '--manifest',
    join(dist, 'agent-manifest.json'),
  ]);
  return dist;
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

export function main(argv = process.argv.slice(2)) {
  const { target, strictApps } = parseArgs(argv);
  const rootDir = process.cwd();
  run('npm', ['--workspace', '@open-agentic/multi-arbiter', 'run', 'build'], rootDir);

  const apps = discoverApps(rootDir);
  if (apps.length === 0) {
    if (strictApps) {
      console.error('No apps configured yet (--strict-apps).');
      return 1;
    }
    console.log('No apps configured yet');
    return 0;
  }

  const origins = resolveOrigins(target);
  for (const app of apps) {
    const dist = buildApp(app, origins, rootDir, target);
    console.log(`built ${app.config.role} -> ${dist}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
