import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../packages/multi-arbiter/package.json', import.meta.url), 'utf8'));
const readme = readFileSync(new URL('../packages/multi-arbiter/README.md', import.meta.url), 'utf8');

test('@open-agentic/multi-arbiter is publishable with the expected entry points', () => {
  assert.equal(pkg.name, '@open-agentic/multi-arbiter');
  assert.equal(pkg.private, false, 'the package must be publishable');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.license, 'MIT');
  assert.match(pkg.repository.url, /github\.com\/armageden\/coldrelay/);
  assert.equal(pkg.repository.directory, 'packages/multi-arbiter');
  assert.equal(pkg.exports['.'].import, './dist/index.js');
  assert.equal(pkg.exports['.'].types, './dist/index.d.ts');
  assert.ok(pkg.files.includes('dist/index.js'));
  assert.ok(pkg.files.includes('dist/index.d.ts'));
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.includes('open-agentic-web'));
});

test('the package README documents monorepo build honestly without dead npmjs claims', () => {
  assert.match(readme, /npm --workspace @open-agentic\/multi-arbiter run build/);
  assert.doesNotMatch(readme, /npm install @open-agentic\/multi-arbiter/);
  assert.match(readme, /Nash-style/);
});
