# ColdRelay

ColdRelay is a four-origin Open Agentic Web (MVP Profile 0.3) demo for medical
cold-chain procurement. A buyer workbench asks two surplus-biologics hubs and
one cold-chain carrier for sealed offers, solves a split-lot coalition that
dominates any single-hub deal, and seals each settlement as a WebCrypto receipt
the visitor confirms on the peer's own site.

## Live Production Origins (4 Distinct Cloudflare Pages Hosts)

| Origin | App | Live URL |
|---|---|---|
| desk | `coldrelay_desk` | [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) |
| nordic | `nordic_biovault` | [nordic-biovault.pages.dev](https://nordic-biovault.pages.dev) |
| meridian | `meridian_pharmahub` | [meridian-pharmahub.pages.dev](https://meridian-pharmahub.pages.dev) |
| cryoroute | `cryoroute_carrier` | [cryoroute-carrier.pages.dev](https://cryoroute-carrier.pages.dev) |

## 5-Second Judge Walkthrough (Zero API Key)

Open [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) and use only
the workbench. No provider key is needed.

1. **Insulin split-lot + live openFDA signal.** Keep the Insulin preset (400 units,
   2-8°C) — the Mandate Vault fetches live U.S. FDA Drug Shortages data from
   `api.fda.gov` — and click *Run Coalition Arbiter (Zero-Key Live)*. Allow the
   three consent cards. Each peer's Cloudflare Pages edge worker (for example
   `apps/nordic-biovault/public/_worker.js`) supplies its sealed reserves only
   to same-origin bridge execution (stripped from client JS in production), and
   the Nash winner splits across `nordic` and `meridian` to beat any solo hub on
   landed cost (`−$984.26`) and shelf-life (`+20 d`).
2. **Rogue Peer Red-Team.** Toggle *Rogue Peer Red-Team: ON* in the header and
   run again. A malicious peer injects a `$1.50/unit` bait lot (`4 d` shelf-life,
   `6.5 h` excursion) carrying a prompt-injection string; deterministic gates
   neutralize it fail-closed while the verified `nordic + meridian` coalition
   still wins.
3. **Budget fail-closed.** Click *Reset Demo*, set Budget USD to `100`, and run
   again. The solve fails closed with `BUDGET_INSUFFICIENT` and no winner is
   chosen.
4. **Rabies IG & Ultra-Cold corridors.** The Rabies IG preset (250 units, 2-8°C)
   enforces a 2-hour excursion ceiling; the Ultra-Cold preset (180 units, −20°C)
   enforces a 1.5-hour ceiling on the `-20C` corridor.
5. **Per-peer popups & public `/mcp`.** Commit the hold, then confirm each write
   on its own peer origin (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`). All three
   peers also expose a public, CORS-enabled, read-only Streamable HTTP `/mcp`
   endpoint serving catalogs/lanes with zero reserve floors.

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

## Screenshots

![Pareto workbench after a Zero-Key federation, with the Nash winner and Privacy Lock](assets/screenshots/01-pareto-workbench.png)

![Receipt Ledger with a verified ECDSA P-256 receipt and the three peer confirmation buttons](assets/screenshots/03-peer-write-window.png)

## The arbiter

`@open-agentic/multi-arbiter` (`packages/multi-arbiter`) is a zero-dependency
library: a 4D Pareto frontier over landed cost, delivered shelf-life, transit
time, and thermal margin, a 1:1 Nash bargaining winner over the feasible range,
four hard fail-closed gates (`THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`,
`SHELF_LIFE_EXPIRED`, `BUDGET_INSUFFICIENT`), and WebCrypto SHA-256 digest plus
ephemeral ECDSA P-256 receipt sealing with tamper detection.

## Reusable Package: `@open-agentic/multi-arbiter`

The arbiter lives in this monorepo as a standalone package, so other procurement
or logistics tools can reuse the solver, gates, and receipts without the desk.
See [packages/multi-arbiter/README.md](packages/multi-arbiter/README.md) for the
API and the receipt verification contract.

Privacy invariants, enforced end to end: buyer `sly_data` (`maxBudgetUsd`,
`minRemainingShelfLifeDays`, weights, `patientCohortNote`) never leaves the desk;
in production, peer reserve floors (`floorUnitPrice`, `freightFloorUsd`) are
stripped from browser-served JS and served exclusively by each peer's edge
worker (`apps/nordic-biovault/public/_worker.js`,
`apps/meridian-pharmahub/public/_worker.js`, and
`apps/cryoroute-carrier/public/_worker.js`) to same-origin bridge requests
(`403` cross-origin), never entering public `/mcp`, prompts, receipts, or
rendered UI.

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