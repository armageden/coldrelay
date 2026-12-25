---
description: How to build, verify, and locally serve the four ColdRelay origins with the cross-origin build, verify, and cluster scripts.
universe: live
covers:
  - scripts/build-all.mjs
  - scripts/verify-spec.mjs
  - scripts/dev-cluster.mjs
  - scripts/capture-screenshots.mjs
  - scripts/verify-submission.mjs
symbols:
  - renderAppTokens
  - renderTokensInTree
  - discoverApps
  - stripClientReserves
  - stripReservesForApp
  - verifyRuntimeIntegrity
  - buildClusterSpecs
last_verified: 2026-12-23
---

**Back:** [00-overview](./00-overview.md)

# Build & Verify

Three scripts turn each `apps/<dir>/agentic.config.json` into a deployable
Cloudflare Pages site and check it against the Open Agentic Web profile.

## Contents

- [Commands](#commands)
- [Behavior](#behavior)
- [Edge and browser entry points](#edge-and-browser-entry-points)
- [Change Impact](#change-impact)
- [See](#see)

## Commands

- **Build all origins:** `npm run build:all` (or `node scripts/build-all.mjs --target local`).
- **Verify all origins:** `npm run verify:spec` (or `node scripts/verify-spec.mjs --target local`).
- **Serve the 4 local origins:** `node scripts/dev-cluster.mjs`.
- **Run the 4-origin E2E suite:** `npm run test:e2e` (Playwright Chromium; it
  starts `scripts/dev-cluster.mjs` itself when no cluster answers yet).
- **Capture submission screenshots:** `npm run capture:screenshots` (pass
  `-- --local` to use the local cluster; default is production).
- **Verify the submission bundle:** `npm run verify:submission` (checks the
  Devpost block, five screenshot sizes, video audio/duration via `ffprobe`, and
  the Otari environment fields; see [submit-hackathon](./submit-hackathon.md)).

## Behavior

- `scripts/build-all.mjs` builds `@open-agentic/multi-arbiter` first, then for
  each discovered app assembles `dist`: copies the static (or Vite) output,
  vendors `vendor/agentic-web/runtime/` verbatim, renders `__ORIGIN_*__` tokens
  outside runtime subtrees (`renderTokensInTree` skips those directories),
  strips numeric sealed reserve floors from peer client stores (`stripClientReserves`)
  when `--target prod` so production static bundles do not embed them; the matcher
  covers decimal, exponent, and `Infinity` forms, and it rewrites every peer `.js`
  file under `dist` except `runtime`, `vendor`, and `node_modules`.
  `stripReservesForApp` gates this to `--target prod` and `role !== 'desk'`, so the
  desk bundle keeps its numeric rogue-peer fixture floors. The Cloudflare
  edge supplies floors at runtime only to same-origin bridge fetches. This does not hide
  them from the desk browser after a sealed read returns. The build also writes
  `_headers` (including a real `default-src 'self'; script-src 'self'; …` CSP with
  `frame-src` limited to `'self'` plus the configured peer origins, HSTS, and
  Permissions-Policy) and runs the upstream
  `vendor/agentic-web/scripts/build_network.mjs`.
  Each app also ships a static not-found page at its public root (for example
  `apps/coldrelay-desk/public/404.html`) so unknown static paths return a not-found page.
  `buildHeadersFile` receives `framableBridge: app.config.role !== 'desk'`, so the
  three peer origins keep their cross-origin-framable `/bridge/*` block while
  `coldrelay-desk` (which exposes zero bridge actions and now has no desk bridge
  action module) stays anti-framed on `/bridge/*` too.
  With no configured apps it logs `No apps configured yet` and exits `0`
  (unless `--strict-apps`).
- `scripts/verify-spec.mjs` runs `build_network.mjs --check`, fails on any
  `WARNING:`/`ERROR:` line, confirms `dist/runtime` is byte-identical to the
  vendored runtime, scans JSON, HOCON and JS artifacts for leftover
  `__ORIGIN_`/`TODO` tokens, and on `--target prod` asserts that every peer ships
  an edge worker and route map (from `apps/nordic-biovault/public/_worker.js`,
  `apps/nordic-biovault/public/_routes.json`, and their peer twins) and contains
  zero numeric reserve floors in its built hub or carrier store. For either
  target it also checks the desk's built `allowed_peers` and each peer bridge's
  desk origin against that target, rejecting opposite-target origins. The `<placeholder>`
  scan runs on `.json`/`.hocon` only (HTML tags in JS are literals, not placeholders),
  and `dist/runtime` is skipped because `verifyRuntimeIntegrity` already proves
  it byte-identical.
- `scripts/dev-cluster.mjs` spawns one `vendor/agentic-web/scripts/serve_site.mjs`
  per role, forwards `SIGINT`/`SIGTERM` to all children, and prints a
  `CLUSTER_READY` sentinel line once all four servers answer their manifests.
- `tests/e2e/cross-origin.test.mjs` reuses a running cluster when one answers
  and otherwise spawns `scripts/dev-cluster.mjs` and polls the four
  agent-manifest.json URLs (one per origin root) from `resolveOrigins('local')`
  until HTTP 200 before launching Chromium. If a desk dist manifest exists, it
  must include the local Nordic origin before the test reuses or starts the cluster.
  The suite includes confirming all peer writes, Reset Demo resetting all
  four origins, a repeat run asserting the original `$4,199.06` result, and a
  first-load check that the hero/stepper explains the flow and the Zero-Key
  assistant stays collapsed until a run opens it for consent.
- `scripts/capture-screenshots.mjs` drives the real Insulin flow at 1440×900 and
  390×844, verifies the `$4,199.06` / `$1,388.92` / `+20 d` outcome plus the
  `$6.09 / ML` CMS NADAC benchmark, Best solo diamond, both split lots, and zero
  console/page errors, frames each proof cleanly under Exact `EXPECTED_SCREENSHOTS`
  sizes, confirms all three peer writes for bound Ed25519 badges (or local-only
  ledger state under `--local`), captures the peer-origin strip in a tighter
  1280×800@1.125 popup frame, and writes five exact-viewport PNGs into
  `assets/screenshots/`. `scripts/verify-submission.mjs` parses the Devpost
  paste block, validates PNG IHDR sizes, probes the demo video with `ffprobe`
  for audio and duration, and validates the Otari fields.

## Edge and browser entry points

- Per-app scripts: `apps/nordic-biovault/app.js`, `apps/meridian-pharmahub/app.js`,
  and `apps/cryoroute-carrier/app.js`.
- Cloudflare Pages edge gate, one pair per peer: `apps/nordic-biovault/public/_worker.js`,
  `apps/nordic-biovault/public/_routes.json`, `apps/meridian-pharmahub/public/_worker.js`,
  `apps/meridian-pharmahub/public/_routes.json`, `apps/cryoroute-carrier/public/_worker.js`,
  and `apps/cryoroute-carrier/public/_routes.json`. Each route map includes
  `"/_worker.js"` so the worker also answers that path with a secured JSON `404`.
  They serve sealed reserves only to same-origin bridge reads.
- Browser scripts: `apps/nordic-biovault/public/site.js`, `apps/meridian-pharmahub/public/site.js`,
  `apps/cryoroute-carrier/public/site.js`, and the desk copy `apps/coldrelay-desk/public/site.js`,
  which exports `AssistantMount` with `stripSealedReserves`.
- Desk types: `apps/coldrelay-desk/src/lib/types.ts`.

## Change Impact

- **Hits:** `tests/build-scripts.test.mjs` asserts the pure helpers, runtime-token
  preservation, and the peer manifests' scoped public MCP facade metadata; every peer app must ship an
  `apps/<dir>/agentic.config.json` for discovery.
- **Does not hit:** `vendor/agentic-web/**`, which is copied verbatim and never edited.
- **External consumers:** the Cloudflare Pages deploy reads each `dist` at deploy time.

## See

- Build: `scripts/build-all.mjs`
- Verify: `scripts/verify-spec.mjs`
- Cluster: `scripts/dev-cluster.mjs`
- Launch metadata: `scripts/origins.mjs`
- Screenshots: `scripts/capture-screenshots.mjs`
- Submission gate: `scripts/verify-submission.mjs`
