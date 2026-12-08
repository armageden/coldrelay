// Serve all configured origins on four distinct local hostnames for E2E runs.
//
// Usage:
//   node scripts/dev-cluster.mjs
//
// Spawns one vendor/agentic-web/scripts/serve_site.mjs per role and forwards
// SIGINT / SIGTERM to every child so the cluster exits cleanly.

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { discoverApps } from './build-all.mjs';
import { resolveOrigins } from './origins.mjs';

const ROLE_ORDER = ['desk', 'nordic', 'meridian', 'cryoroute'];

/**
 * Map each role to its `serve_site.mjs` arguments.
 *
 * `localhost` is bound on `127.0.0.1` with `--open-as localhost` so the printed
 * URL keeps the distinct hostname the origin contract requires.
 */
export function buildClusterSpecs(apps, origins) {
  const byRole = new Map();
  for (const app of apps) byRole.set(app.config.role, app);

  const specs = [];
  for (const role of ROLE_ORDER) {
    const app = byRole.get(role);
    if (!app) continue;
    const url = new URL(origins[role]);
    let host = url.hostname;
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    let bindHost = host;
    let openAs = null;
    if (host === 'localhost') {
      bindHost = '127.0.0.1';
      openAs = 'localhost';
    }
    const args = ['--host', bindHost];
    if (openAs) args.push('--open-as', openAs);
    args.push('--port', url.port);
    specs.push({ role, dir: join(app.dir, 'dist'), args });
  }
  return specs;
}

export function main(rootDir = process.cwd()) {
  const apps = discoverApps(rootDir);
  if (apps.length === 0) {
    console.log('No apps configured yet');
    return 0;
  }
  const specs = buildClusterSpecs(apps, resolveOrigins('local'));
  const serveScript = join(rootDir, 'vendor/agentic-web/scripts/serve_site.mjs');
  const children = specs.map((spec) =>
    spawn('node', [serveScript, spec.dir, ...spec.args], { stdio: 'inherit' }),
  );

  const shutdown = () => {
    for (const child of children) {
      if (!child.killed) child.kill('SIGTERM');
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
