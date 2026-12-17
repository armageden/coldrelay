---
description: How to build, deploy, and verify the four ColdRelay origins on Cloudflare Pages with Wrangler.
universe: live
covers:
  - tests/e2e/cross-origin.test.mjs
  - scripts/smoke-flow2.mjs
last_verified: 2026-12-17
---

**Back:** [00-overview](./00-overview.md)

# Deploy to Cloudflare Pages

Each of the four origins is its own Cloudflare Pages project, built from its own
`apps/<dir>/dist`. The deploy build targets production explicitly, because
`scripts/build-all.mjs` defaults to `local`.

> **Current deployment.** All four Pages projects were rebuilt and deployed
> from commit `8169d80`; `coldrelay-desk.pages.dev` serves that build. Local
> remediation changes after `8169d80` (four-origin Reset Demo, Flow 2 request
> guards, solver input limits, exact-peer `frame-src`, the static not-found page
> (`apps/coldrelay-desk/public/404.html`), and
> receipt/binding wording) still require `node scripts/build-all.mjs --target prod`,
> `verify-spec --target prod`, a four-project deploy, and a rerun of the live checks
> in `submit-hackathon.md` before production claims cover them.

## Contents

- [Build for production](#build-for-production)
- [Deploy each project](#deploy-each-project)
- [When a slug differs](#when-a-slug-differs)
- [Verify after deploy](#verify-after-deploy)
- [Local rehearsal before the deploy](#local-rehearsal-before-the-deploy)
- [Live LLM Flow 2 smoke test](#live-llm-flow-2-smoke-test)

## Build for production

```
node scripts/build-all.mjs --target prod
node scripts/verify-spec.mjs --target prod
```

The build renders `__ORIGIN_*__` tokens in built text assets to the production
origin for each role (`scripts/origins.mjs`, `PROD_ORIGINS`). Token-bearing inputs
include `apps/coldrelay-desk/public/coldrelay_desk.hocon`,
`apps/coldrelay-desk/public/agent-manifest.json`, and the Zero-Key runner in
`apps/coldrelay-desk/src/lib/zero-key-runner.ts` (bundled by Vite), plus each
peer's `apps/nordic-biovault/public/bridge/bridge-actions.js` and
`apps/nordic-biovault/public/bridge/write-window.js`, with the same files under
`apps/meridian-pharmahub/public/bridge/` and `apps/cryoroute-carrier/public/bridge/`.
The renderer skips generated runtime output so the copied upstream runtime stays unchanged.
`scripts/verify-spec.mjs` re-runs
`vendor/agentic-web/scripts/build_network.mjs` in `--check` mode, proves
the generated runtime is byte-identical to the vendored runtime, and fails on any
leftover placeholder.

## Deploy each project

```
npx wrangler pages deploy apps/nordic-biovault/dist --project-name=nordic-biovault --branch=main
npx wrangler pages deploy apps/meridian-pharmahub/dist --project-name=meridian-pharmahub --branch=main
npx wrangler pages deploy apps/cryoroute-carrier/dist --project-name=cryoroute-carrier --branch=main
npx wrangler pages deploy apps/coldrelay-desk/dist --project-name=coldrelay-desk --branch=main
```

Each project serves its `dist` as-is. Pages honors `dist/_headers`
(`scripts/origins.mjs`, `buildHeadersFile`) for all static paths because each peer's
route map (`apps/nordic-biovault/public/_routes.json` and its peers') includes
`["/api/*", "/mcp*", "/_worker.js"]` for its edge worker (`apps/nordic-biovault/public/_worker.js`
and its peers'), so the worker also answers `/_worker.js` with a secured JSON `404`:
the public agent JSONs get `Access-Control-Allow-Origin: *`, each peer's `/bridge/*`
stays framable with CORS and no `X-Frame-Options`, `/runtime/sandbox-worker.js` keeps
its blob-only worker CSP, `/api/sealed-offers` and `/api/sealed-routes` stay
same-origin edge-only (403 cross-origin), and `POST /mcp` is a stateless,
read-only JSON-RPC endpoint (no SSE) serving public catalogs/lanes with CORS `*`
and zero reserve floors. The global page rule emits `nosniff`, `no-referrer`,
`X-Frame-Options: DENY`, HSTS, Permissions-Policy, and a real CSP
(`default-src 'self'; script-src 'self'; …`, with `frame-ancestors 'none'` and
`frame-src` limited to `'self'` plus the configured peer origins);
`coldrelay-desk` passes `framableBridge: false`, has no desk bridge action module,
and ships a not-found page (`apps/coldrelay-desk/public/404.html`), so its `/bridge/*` keeps the global anti-framing headers
instead of the peer bridge exception. Never add a dashboard `X-Frame-Options` or
`frame-ancestors` override on a peer: it would block the cross-origin action bridge.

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
the live public origins. It is the post-deploy smoke test for the four-origin deploy.

## Local rehearsal before the deploy

`npm run test:e2e` runs `tests/e2e/cross-origin.test.mjs` (real headless
Chromium) against the four local origins: it spawns `scripts/dev-cluster.mjs`
when nothing answers yet, then runs 19 E2E tests in one suite — consent decline, the full
split-lot coalition through the two-point insulin Pareto breakdown (`$4,199.06`,
surplus `0.5553460490463218`, economy point `$4,099.06`, best-solo savings
`−$1,388.92`/`+20 d`), commit dialog, live
plus persisted receipt-tamper invalidation with peer buttons disabled, tampered
persisted peer writes that fail receipt-to-write binding, in-flight reset lock,
confirmed-write
lockout and stale hub-version refusal, the ledger re-render/cancel recovery, all three peer write windows (`HOLD-NB-*`,
`HOLD-MP-*`, `DISPATCH-CR-*`) with reload-persisted references, confirming all
writes then four-origin Reset Demo and a repeat run restoring `$4,199.06`, the
`Rabies IG` (`$7,966.31`) and `Ultra-Cold` (`$7,930.00`) presets,
display-only cohort-note vs solver-edit staleness semantics plus review-error
status handling, `390x844` zero-overflow checks on the desk and all three peer
sites plus `1440x900` desktop zero-overflow, keyboard-operable Pareto dots and
consent-card scrolling, Rogue Peer simulation attribution with the openFDA signal box, the
`$100` `BUDGET_INSUFFICIENT` fail-closed banner with `Clinic-Alpha-VIP` kept
off the wire, stale-version refusal at desk and hub, collapsed dominated Pareto
chips at desktop/mobile sizes, focus-preserving openFDA refresh, and confirmation
cancel/reset/reconfirm after both desk and peer reset. Every federation also
asserts `#run-arbiter`, `#reset`, preset chips and `#rogue-toggle` are disabled,
`#vault` is locked, and fractional Units are reverted while in flight; controls
are re-enabled after settlement;
only expected local dev-cluster 404s for `/api/sealed-offers` and
`/api/sealed-routes` are excluded from the zero-unexpected-console-errors check.
Run `npm run build:all` first so the local bundles carry the local origins, and
rebuild local again after any `--target prod` build.

The prod build rehearsal also scans the artifacts for local leftovers. Exit `0`
from `verify-spec` means no `__ORIGIN_` token is left; check the origins too:

```
grep -n -E "127\.0\.0\.|localhost|\[::1\]|__ORIGIN_" \
  apps/*/dist/agent-manifest.json \
  apps/*/dist/*.network.json \
  apps/*/dist/*.hocon \
  apps/{nordic-biovault,meridian-pharmahub,cryoroute-carrier}/dist/bridge/bridge-actions.js \
  apps/*/dist/bridge/write-window.js \
  apps/*/dist/assets/*.js
```

That grep must print nothing before you deploy.

## Live LLM Flow 2 smoke test

`scripts/smoke-flow2.mjs` drives Flow 2 — Live LLM mode — against a live desk
URL instead of the local cluster. It is opt-in: it spends a real provider key
and needs the deployed origins, so it is not part of `npm test`.

```
COLDRELAY_LLM_KEY=<your-key> node scripts/smoke-flow2.mjs
```

It reads six environment variables, and the key is the only required one:

| Variable | Default |
|---|---|
| `COLDRELAY_LLM_KEY` | none; the script prints usage and exits `2` |
| `COLDRELAY_LLM_ROUTER` | `https://api.otari.ai/api/v1` |
| `COLDRELAY_LLM_MODEL` | `alibaba/qwen3.8-flash` |
| `COLDRELAY_DESK_URL` | `https://coldrelay-desk.pages.dev` |
| `COLDRELAY_LLM_FALLBACK_MODELS` | none; the primary model is the whole chain |
| `COLDRELAY_IGNORE_HTTPS_ERRORS` | off; certificates are checked |

The script seeds the tab's BYOK setup in `sessionStorage` before the page boots,
so the key never goes in a URL. It then runs two chat turns: the first asks the
assistant to collect sealed offers and solve the coalition, and every `.ns-consent`
card is approved as it appears. The first turn must consent all three peers, keep
each card's request under 140 characters with no cohort note, budget or `6000` in
it, send no peer request carrying the cohort note, keep `floorUnitPrice` and
`freightFloorUsd` out of the reply, plot the Pareto winner, and enable
`#commit-hold`. (Flow 2 guards also rewrite the consent/session request text to
the fixed sanitized line and withhold unknown remote actions.) An enabled button there is the Flow 2 check: the assistant's own
`solve_coalition` call, not a Zero-Key run, recorded the solved version. The
second turn asks for the commit, asserts the review dialog names the lots and the
total, confirms it, then requires the verified receipt badge and the Nordic,
Meridian and CryoRoute confirm buttons. It prints a JSON summary that never
holds the key, and fails a run on any assertion, page error, or CORS/CSP console
error. A turn counts as in progress while `#ns-msgs .ns-turn-status` is present,
and bot replies are read from `.ns-msg.bot` minus consent cards and status lines.
The one tolerated CORS error is the runtime's optional
`<router origin>/agent-manifest.json` probe; a CORS or CSP error naming any
ColdRelay origin still fails the run.

`COLDRELAY_LLM_FALLBACK_MODELS` is a comma-separated list of model IDs to try
after `COLDRELAY_LLM_MODEL`. The chain is the primary model followed by each
fallback, each listed once and in order, with whitespace trimmed and empty
entries dropped. A model whose run fails, for any reason above, hands the whole
run to the next one in a fresh browser, and the first run that passes ends the
chain. The JSON output carries `attempts`, one `{ model, ok, error }` entry per
model tried with the key removed from each error, and the script exits `1` only
when every model in the chain has failed: the primary alone, unless fallbacks
are set. Each extra model is one more full run against the provider key.

Token Harbor example, the free model first:

```
COLDRELAY_LLM_KEY=<your-key> \
COLDRELAY_LLM_ROUTER=https://tokenharbor.ai/v1 \
COLDRELAY_LLM_MODEL=deepseek-v4.1-flash:free \
COLDRELAY_LLM_FALLBACK_MODELS=deepseek-v4.1-flash,glm-5.3-flash \
node scripts/smoke-flow2.mjs
```

`COLDRELAY_IGNORE_HTTPS_ERRORS` is for a sandbox desk that serves a certificate
Chromium does not trust, such as a self-signed one. Only `1` or `true` opt in,
matched exactly: `yes`, `TRUE` or a padded `" true"` keep verification on. When
set, the script passes `ignoreHTTPSErrors` to `browser.newContext`, and the
browser context stops checking certificates for every origin the desk contacts.
Leave it unset for a public desk.

The config, the model chain and the redaction are plain helpers, and `npm test`
covers them through `tests/smoke-flow2.test.mjs` with a stand-in key and no
browser. That import must stay free of side effects: the CLI runner sits behind
an `import.meta.url` guard, so only a direct run reads the environment or exits.

## Change Impact

- **Hits:** `scripts/origins.mjs` (the origins and the `_headers` each deploy
  serves), `scripts/build-all.mjs` (the `dist` folders and their rendered
  tokens), `tests/e2e/cross-origin.test.mjs` (the pre-deploy rehearsal: every
  peer write window, both extra presets, and the phone viewport),
  `scripts/smoke-flow2.mjs` (the opt-in Live LLM smoke test against a live URL),
  `tests/smoke-flow2.test.mjs` (its config, model chain and redaction helpers,
  without a browser).
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the four Pages projects; a peer write window opens on
  the peer project's own origin.

## See

- Origins: `scripts/origins.mjs`
- Build: `scripts/build-all.mjs`
- Cluster: `scripts/dev-cluster.mjs`
- Partner check: `vendor/agentic-web/scripts/check_partner.mjs`