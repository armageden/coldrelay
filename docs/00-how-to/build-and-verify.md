---
description: How to build, verify, and locally serve the four ColdRelay origins with the Task 3 scripts.
universe: live
covers:
  - scripts/build-all.mjs
  - scripts/verify-spec.mjs
  - scripts/dev-cluster.mjs
symbols:
  - renderAppTokens
  - discoverApps
  - verifyRuntimeIntegrity
  - buildClusterSpecs
last_verified: 2026-12-10
---

**Back:** [00-overview](./00-overview.md)

# Build & Verify

Three scripts turn each `apps/<dir>/agentic.config.json` into a deployable
Cloudflare Pages site and check it against the Open Agentic Web profile.

## Commands

- **Build all origins:** `npm run build:all` (or `node scripts/build-all.mjs --target local`).
- **Verify all origins:** `npm run verify:spec` (or `node scripts/verify-spec.mjs --target local`).
- **Serve the 4 local origins:** `node scripts/dev-cluster.mjs`.
- **Run the 4-origin E2E suite:** `npm run test:e2e` (Playwright Chromium; it
  starts `scripts/dev-cluster.mjs` itself when no cluster answers yet).

## Behavior

- `scripts/build-all.mjs` builds `@open-agentic/multi-arbiter` first, then for
  each discovered app assembles `dist`: copies the static (or Vite) output,
  vendors `vendor/agentic-web/runtime/` verbatim, renders `__ORIGIN_*__` tokens,
  writes `_headers`, and runs the upstream `vendor/agentic-web/scripts/build_network.mjs`.
  With no configured apps it logs `No apps configured yet` and exits `0`
  (unless `--strict-apps`).
- `scripts/verify-spec.mjs` runs `build_network.mjs --check`, fails on any
  `WARNING:`/`ERROR:` line, confirms `dist/runtime` is byte-identical to the
  vendored runtime, and scans JSON, HOCON and JS artifacts for leftover
  `__ORIGIN_`/`TODO` tokens. The `<placeholder>` scan runs on `.json`/`.hocon`
  only (HTML tags in JS are literals, not placeholders), and `dist/runtime` is
  skipped because `verifyRuntimeIntegrity` already proves it byte-identical.
- `scripts/dev-cluster.mjs` spawns one `vendor/agentic-web/scripts/serve_site.mjs`
  per role, forwards `SIGINT`/`SIGTERM` to all children, and prints a
  `CLUSTER_READY` sentinel line once all four servers answer their manifests.
- `tests/e2e/cross-origin.test.mjs` reuses a running cluster when one answers
  and otherwise spawns `scripts/dev-cluster.mjs` and polls the four
  agent-manifest.json URLs (one per origin root) from `resolveOrigins('local')`
  until HTTP 200 before launching Chromium.

## Change Impact

- **Hits:** `tests/build-scripts.test.mjs` asserts the pure helpers; Task 4–7 apps
  must ship an `apps/<dir>/agentic.config.json` for discovery.
- **Does not hit:** `vendor/agentic-web/**`, which is copied verbatim and never edited.
- **External consumers:** the Cloudflare Pages deploy reads each `dist` at deploy time.

## See

- Build: `scripts/build-all.mjs`
- Verify: `scripts/verify-spec.mjs`
- Cluster: `scripts/dev-cluster.mjs`
- Origins: `scripts/origins.mjs`
