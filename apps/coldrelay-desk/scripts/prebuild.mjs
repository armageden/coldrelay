// Vendor the built `@open-agentic/multi-arbiter` into this app's public tree so the
// browser loads it from one exact, unhashed URL (/vendor/multi-arbiter/index.js) with
// zero bare npm imports. Runs as the `prebuild` lifecycle step before `vite build`.
//
// The copy keeps the relative import layout (index.js re-exports ./src/index.js), so the
// vendored bundle is self-contained and stays byte-for-byte the package's own output.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = join(appDir, '..', '..');
const srcDir = join(rootDir, 'packages/multi-arbiter/dist');
const destDir = join(appDir, 'public/vendor/multi-arbiter');

const built = spawnSync('npm', ['--workspace', '@open-agentic/multi-arbiter', 'run', 'build'], {
  cwd: rootDir,
  stdio: 'inherit',
});
if (built.status !== 0) {
  throw new Error(`multi-arbiter build failed with status ${built.status}`);
}
if (!existsSync(join(srcDir, 'index.js'))) {
  throw new Error(`no built index.js at ${srcDir}`);
}

rmSync(destDir, { recursive: true, force: true });
mkdirSync(join(destDir, 'src'), { recursive: true });
cpSync(join(srcDir, 'index.js'), join(destDir, 'index.js'));
cpSync(join(srcDir, 'index.d.ts'), join(destDir, 'index.d.ts'));
cpSync(join(srcDir, 'src'), join(destDir, 'src'), { recursive: true });
console.log(`vendored multi-arbiter -> ${destDir}`);
