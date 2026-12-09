# ColdRelay

ColdRelay is a four-origin Open Agentic Web (MVP Profile 0.3) demo for medical
cold-chain procurement. A buyer workbench asks two surplus-biologics hubs and
one cold-chain carrier for sealed offers, solves a split-lot coalition that
dominates any single-hub deal, and seals each settlement as a WebCrypto receipt
the visitor confirms on the peer's own site.

## The four origins

| App | Role | What it does |
|---|---|---|
| `apps/coldrelay-desk` | desk | Buyer workbench: Mandate Vault (`sly_data`), Pareto frontier, Zero-Key live federation, receipt ledger |
| `apps/nordic-biovault` | nordic | Surplus-biologics hub: public lots, sealed offers, window-confirmed lot holds |
| `apps/meridian-pharmahub` | meridian | Second hub with complementary stock, expiry, and reserve curves |
| `apps/cryoroute-carrier` | cryoroute | Cold-chain carrier: public lanes, sealed route quotes, dispatch booking |

All four run from four distinct origins — locally `127.0.0.2:8080`,
`localhost:8081`, `[::1]:8082`, `127.0.0.1:8083` — because same-host deployment
would share cookies and break the cross-origin demonstration.

## The arbiter

`@open-agentic/multi-arbiter` (`packages/multi-arbiter`) is a zero-dependency
library: a 4D Pareto frontier over landed cost, delivered shelf-life, transit
time, and thermal margin, a 1:1 Nash bargaining winner over the feasible range,
four hard fail-closed gates (`THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`,
`SHELF_LIFE_EXPIRED`, `BUDGET_INSUFFICIENT`), and WebCrypto SHA-256 digest plus
ephemeral ECDSA P-256 receipt sealing with tamper detection.

Privacy invariants, enforced end to end: buyer `sly_data` (`maxBudgetUsd`,
`minRemainingShelfLifeDays`, weights, `patientCohortNote`) never leaves the desk;
peer floors (`floorUnitPrice`, `freightFloorUsd`) stay inside sealed
arbiter-only payloads and never enter a prompt, a request, or the rendered UI.

## Two ways to run the desk

- **Zero-Key Live** (no API key): the visitor's own browser shows a consent
  card per peer and, on Allow, fetches the peer manifest, frames the hidden
  iframe action bridge, and runs the read. Decline means zero requests to that
  origin. Every irreversible write opens on the peer's own site in its own
  popup window.
- **Otari / BYOK Live** (bring your own key): add a provider key in the
  workbench's AI model settings and the same tools run through the assistant.

## Commands

```bash
npm install
npm run build:all          # build all 4 origins for the local target
npm run verify:spec        # check each dist against the agentic-web profile
node scripts/dev-cluster.mjs   # serve all 4 local origins (prints CLUSTER_READY)
npm test                   # unit tests (multi-arbiter, scripts, peers, desk)
npm run test:e2e           # 4-origin Playwright Chromium E2E (needs the cluster)
npm run docs:check         # self-maintaining docs gate
```

For Cloudflare Pages deployment (Wrangler commands per project, the
`COLDRELAY_ORIGINS` slug override, and the post-deploy partner check), see
[docs/00-how-to/deploy-cloudflare.md](docs/00-how-to/deploy-cloudflare.md).
The knowledge base starts at [docs/01-architecture/00-overview.md](docs/01-architecture/00-overview.md).

The vendored `vendor/agentic-web/runtime` is a verbatim upstream copy and is
never edited; `scripts/build-all.mjs` copies it into each site's `dist`.

## License

MIT — see [LICENSE](LICENSE).