---
description: How to build, deploy, and verify the four ColdRelay origins on Cloudflare Pages with Wrangler.
universe: live
covers:
  - tests/e2e/cross-origin.test.mjs
last_verified: 2026-12-10
---

**Back:** [00-overview](./00-overview.md)

# Deploy to Cloudflare Pages

Each of the four origins is its own Cloudflare Pages project, built from its own
`apps/<dir>/dist`. The deploy build targets production explicitly, because
`scripts/build-all.mjs` defaults to `local`.

## Contents

- [Build for production](#build-for-production)
- [Deploy each project](#deploy-each-project)
- [When a slug differs](#when-a-slug-differs)
- [Verify after deploy](#verify-after-deploy)
- [Local rehearsal before the deploy](#local-rehearsal-before-the-deploy)

## Build for production

```
node scripts/build-all.mjs --target prod
node scripts/verify-spec.mjs --target prod
```

The build renders every `__ORIGIN_*__` token to the production origin of its
role (`scripts/origins.mjs`, `PROD_ORIGINS`): the desk's Zero-Key runner, each
hub's write window (`CALLERS` in
`apps/nordic-biovault/public/bridge/write-window.js` and its peers'), and each
site's links.json then name the real `*.pages.dev` hosts.
`scripts/verify-spec.mjs` re-runs
`vendor/agentic-web/scripts/build_network.mjs` in `--check` mode, proves
`dist/runtime` is byte-identical to the vendored runtime, and fails on any
leftover placeholder.

## Deploy each project

```
npx wrangler pages deploy apps/nordic-biovault/dist --project-name=nordic-biovault --branch=main
npx wrangler pages deploy apps/meridian-pharmahub/dist --project-name=meridian-pharmahub --branch=main
npx wrangler pages deploy apps/cryoroute-carrier/dist --project-name=cryoroute-carrier --branch=main
npx wrangler pages deploy apps/coldrelay-desk/dist --project-name=coldrelay-desk --branch=main
```

Each project serves its `dist` as-is. Pages honors the `dist/_headers` file
(`scripts/origins.mjs`, `buildHeadersFile`): the public agent JSONs get
`Access-Control-Allow-Origin: *`, `/bridge/*` stays framable with the CORS
header and no `X-Frame-Options`, and `/runtime/sandbox-worker.js` keeps its
blob-only worker CSP. Never add an `X-Frame-Options` or `frame-ancestors`
header in the dashboard: it would block the cross-origin action bridge.

## When a slug differs

If a Pages project name was already taken, the origin is not the default slug.
Set the override once, rebuild, and redeploy all four projects — every origin
names the other three, so a partial redeploy leaves mixed origins behind:

```
COLDRELAY_ORIGINS='{"desk":"https://coldrelay-desk-42.pages.dev","nordic":"https://nordic-biovault-42.pages.dev","meridian":"https://meridian-pharmahub-42.pages.dev","cryoroute":"https://cryoroute-carrier-42.pages.dev"}' node scripts/build-all.mjs --target prod
```

`resolveOrigins` fails closed when the JSON is malformed, a role is missing, or
two roles resolve to the same origin.

## Verify after deploy

Run the partner check for all three peers with the desk as the caller:

```
node vendor/agentic-web/scripts/check_partner.mjs https://nordic-biovault.pages.dev/nordic_biovault --origin https://coldrelay-desk.pages.dev
node vendor/agentic-web/scripts/check_partner.mjs https://meridian-pharmahub.pages.dev/meridian_pharmahub --origin https://coldrelay-desk.pages.dev
node vendor/agentic-web/scripts/check_partner.mjs https://cryoroute-carrier.pages.dev/cryoroute_carrier --origin https://coldrelay-desk.pages.dev
```

Each must print `OK: <peer> can be called from <desk>` and exit `0`. That is the
same protocol check `scripts/verify-spec.mjs` runs against a `dist`, now against
the live public origins. It is the post-deploy smoke test for Task 7.

## Local rehearsal before the deploy

`npm run test:e2e` runs `tests/e2e/cross-origin.test.mjs` (real headless
Chromium) against the four local origins: it spawns `scripts/dev-cluster.mjs`
when nothing answers yet, then runs eight suites — a declined consent card
sends zero requests to that peer; the full split-lot coalition through the
Pareto breakdown and the irreversible commit dialog; all three peer write
windows confirmed for real (Nordic `HOLD-NB-*`, Meridian `HOLD-MP-*`,
CryoRoute `DISPATCH-CR-*`); the `Rabies IG` preset, where every solo leg breaks
the 2h excursion ceiling and the `CR-MILKRUN-28` split wins; the `Ultra-Cold`
preset, where the `CR-MILKRUN-M20` `-20C` split wins; a `390x844` phone viewport
that must not scroll horizontally; a `$100` budget that fails closed with a
`BUDGET_INSUFFICIENT` banner while the `patientCohortNote`
(`Clinic-Alpha-VIP`) never reaches a peer request; and a stale version refused
at both the desk and the Nordic hub. Run `npm run build:all` first so the local
bundles carry the local origins, and rebuild local again after any
`--target prod` build.

The prod build rehearsal also scans the artifacts for local leftovers. Exit `0`
from `verify-spec` means no `__ORIGIN_` token is left; check the origins too:

```
grep -n -E "127\.0\.0\.|localhost|\[::1\]|__ORIGIN_" \
  apps/*/dist/agent-manifest.json \
  apps/*/dist/*.network.json \
  apps/*/dist/*.hocon \
  apps/*/dist/bridge/bridge-actions.js \
  apps/*/dist/bridge/write-window.js \
  apps/*/dist/assets/*.js
```

That grep must print nothing before you deploy.

## Change Impact

- **Hits:** `scripts/origins.mjs` (the origins and the `_headers` each deploy
  serves), `scripts/build-all.mjs` (the `dist` folders and their rendered
  tokens), `tests/e2e/cross-origin.test.mjs` (the pre-deploy rehearsal: every
  peer write window, both extra presets, and the phone viewport).
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the four Pages projects; a peer write window opens on
  the peer project's own origin.

## See

- Origins: `scripts/origins.mjs`
- Build: `scripts/build-all.mjs`
- Cluster: `scripts/dev-cluster.mjs`
- Partner check: `vendor/agentic-web/scripts/check_partner.mjs`