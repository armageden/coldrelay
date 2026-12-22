---
description: Four-distinct-origin topology plus the origin resolver and `_headers` builder in scripts/origins.mjs.
universe: live
covers:
  - scripts/origins.mjs
symbols:
  - resolveOrigins
  - buildHeadersFile
last_verified: 2026-12-21
---

**Back:** [00-overview](./00-overview.md)

# System Topology

ColdRelay is four agentic websites deployed on four distinct origins. A shared
`scripts/origins.mjs` module resolves the four role URLs per target and builds
each origin's Cloudflare `_headers` rules.

## Roles

| Role key | Production origin | Local dev origin |
|---|---|---|
| `desk` | `https://coldrelay-desk.pages.dev` | `http://127.0.0.2:8080` |
| `nordic` | `https://nordic-biovault.pages.dev` | `http://localhost:8081` |
| `meridian` | `https://meridian-pharmahub.pages.dev` | `http://[::1]:8082` |
| `cryoroute` | `https://cryoroute-carrier.pages.dev` | `http://127.0.0.1:8083` |

The caller (`desk`) takes `127.0.0.2` and the `cryoroute` peer takes `127.0.0.1`,
so every origin the desk lists as a partner tool hosts one the vendored
`vendor/agentic-web/scripts/build_network.mjs` accepts over `http` (its loopback
allowlist is `localhost`, `127.0.0.1` and `[::1]`; it rejects `127.0.0.2`). All
four hostnames stay distinct, so cookie/localStorage isolation is preserved.

## Invariants & Behavior

- The four origins must be **distinct** (host + port + scheme) and use `http:`
  or `https:`; `resolveOrigins` fails closed otherwise. Local dev therefore
  binds four separate loopback hostnames rather than four ports on one host.
- `resolveOrigins(target, envOverride)` accepts `'local'` or `'prod'` and merges
  a JSON `COLDRELAY_ORIGINS` override on top of the target defaults before
  validating.
- `buildHeadersFile(allowedPeers, protocolName, networkJsonPath, framableBridge)`
  marks the public agent JSON artifacts (`/agent-manifest.json`, `/links.json`,
  `/agent-mcp.json`, `/.well-known/<protocol>.json`, `/.well-known/<protocol>-agent.json`,
  `/.well-known/coldrelay-signing-key.json`,
  plus an optional network JSON path) as cross-origin readable. Its global `/*`
  rule anti-frames ordinary pages with `X-Frame-Options: DENY` and a real CSP. The
  `frame-src` allowlist contains `'self'` plus the exact `allowedPeers` origins
  (for the desk, the three configured peer origins; peers get `'self'`), while
  `connect-src` retains `'self' https: http:` so visitor-chosen BYOK provider
  routers still work. Each app also ships a static not-found page (for example
  `apps/coldrelay-desk/public/404.html`) so unknown paths return a real not-found page instead of the SPA index.
- Cloudflare Pages combines every matching `_headers` rule in file order rather
  than letting a narrower block replace a broader one. `/bridge/*` therefore
  explicitly detaches `X-Frame-Options` and `Content-Security-Policy`, re-emits
  `Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'`
  (no `frame-ancestors`), and sets `Access-Control-Allow-Origin: *`. The result has
  **no** `X-Frame-Options` and **no** `frame-ancestors`, so public read-only peer
  bridges (`callerOrigins: ["*"]` on the hub catalogs, never on the desk) stay
  framable by external callers. `coldrelay-desk` builds with
  `framableBridge: false` as the fourth `buildHeadersFile` argument, so it emits
  no `/bridge/*` override and stays anti-framed on every path, including `/bridge/*`.
  The desk has no public bridge action module; its generated bridge catalog is
  empty. The splat covers both `/bridge/action-bridge.html` and Cloudflare's
  pretty-URL target `/bridge/action-bridge`.
- `/runtime/sandbox-worker.js` first detaches the global anti-framing CSP and
  then sets exactly one blob-only worker CSP:
  `default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'`.
- `vendor/agentic-web/runtime/` is a verbatim copy of upstream and is never edited.

## Change Impact

- **Hits:** `tests/origins.test.mjs` asserts the exact local/prod origins, the
  anti-framing headers applied to `/` and `/index.html`, exact-peer `frame-src`,
  the detached framable `/bridge/*` exception, the exact sandbox-worker CSP, and the
  public CORS rules; any downstream build script consumes `resolveOrigins`.
- **Does not hit:** `vendor/agentic-web/runtime/`, which is upstream and untouched.
- **External consumers:** Cloudflare Pages reads the generated `_headers` at deploy time.

## See

- Source: `scripts/origins.mjs`
- Test: `tests/origins.test.mjs`
