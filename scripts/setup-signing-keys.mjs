#!/usr/bin/env node
// Generate one Ed25519 signing keypair per ColdRelay peer origin for Cloudflare Pages secrets.
//
// Usage:
//   node scripts/setup-signing-keys.mjs [--out <dir>]
//
// Private JWKs are written ONLY outside the repo by default (os.tmpdir()/coldrelay-keys-*)
// with 0600 permissions. Upload each private JWK with `wrangler pages secret put SIGNING_KEY_JWK`.
// Never commit private keys.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PEER_PROJECTS = [
  'nordic-biovault',
  'meridian-pharmahub',
  'cryoroute-carrier',
];

function outDirFromArgs(argv) {
  const index = argv.indexOf('--out');
  if (index !== -1 && argv[index + 1]) return argv[index + 1];
  return join(tmpdir(), `coldrelay-signing-keys-${Date.now()}`);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function main() {
  const outDir = outDirFromArgs(process.argv.slice(2));
  mkdirSync(outDir, { recursive: true, mode: 0o700 });

  console.log(`Writing private Ed25519 JWKs (mode 0600) to: ${outDir}`);
  console.log('Never commit this directory. Upload each file as a Cloudflare Pages secret:\n');

  for (const project of PEER_PROJECTS) {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'Ed25519' },
      true,
      ['sign', 'verify'],
    );
    const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const keyId = (await sha256Hex(privateJwk.x)).slice(0, 12);
    const filePath = join(outDir, `${project}.signing-key.jwk.json`);
    writeFileSync(filePath, JSON.stringify(privateJwk), { mode: 0o600 });
    console.log(`# ${project} (keyId: ${keyId})`);
    console.log(`npx wrangler pages secret put SIGNING_KEY_JWK --project-name=${project} < "${filePath}"\n`);
  }

  console.log('After uploading all 3 secrets, redeploy all 3 peers and verify:');
  for (const project of PEER_PROJECTS) {
    console.log(`curl -sS https://${project}.pages.dev/.well-known/coldrelay-signing-key.json`);
  }
}

main().catch((error) => {
  console.error('Key generation failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
