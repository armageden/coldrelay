# ColdRelay

ColdRelay lets **four independent live Cloudflare Pages origins** negotiate one
split-lot medical cold-chain order **inside the visitor's browser** — zero central
broker, zero central database, and zero API key required to run live. A clinic's
buyer workbench keeps its budget and patient context private, obtains consent from
two biologic hubs and a carrier on their own origins, solves a 4D Pareto split-lot
coalition, and settles each irreversible hold or dispatch on the supplier's own
website with two layers of verifiable proof.

**Live demo:** [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) ·
**Screenshots:** [assets/screenshots](assets/screenshots) ·
**Demo video (public YouTube):** [YOUTUBE_DEMO_URL] ·
**Reusable package:** [`@open-agentic/multi-arbiter`](packages/multi-arbiter/README.md) (MIT)

## Four live origins, one browser-side negotiation

| Origin | App | Live URL |
|---|---|---|
| desk | `coldrelay_desk` | [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) |
| nordic | `nordic_biovault` | [nordic-biovault.pages.dev](https://nordic-biovault.pages.dev) |
| meridian | `meridian_pharmahub` | [meridian-pharmahub.pages.dev](https://meridian-pharmahub.pages.dev) |
| cryoroute | `cryoroute_carrier` | [cryoroute-carrier.pages.dev](https://cryoroute-carrier.pages.dev) |

Each origin is a separate Cloudflare Pages project on its own hostname, so cookies,
localStorage, consent cards, writes, and Ed25519 signing keys stay origin-isolated.
There is no central API server or shared database in the transaction path.

## Try it in 90 seconds (zero API key)

1. Open [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev), keep the
   **Insulin** preset (400 units, 2–8°C), and watch the Mandate Vault load **live
   openFDA Drug Shortages** and the **live CMS Medicaid NADAC** weekly pharmacy
   acquisition cost benchmark from `data.medicaid.gov` (live federal reference:
   `$6.09 / ML` for `INSULIN GLARGINE-YFGN U100 VL`, effective `2026-12-23`).
2. Click **Run Coalition Arbiter (Zero-Key Live)** and allow the three independent
   consent cards: Nordic BioVault, Meridian PharmaHub, and CryoRoute Carrier.
3. Read the result: `nordic + meridian` via `CR-MILKRUN-28` at **$4,199.06** landed,
   67 days shelf-life — **$1,388.92 (24.9%) cheaper** and **+20 days fresher** than
   the best single hub. The KPI strip, **Best solo** diamond, winning split breakdown
   (`250× NB-INS-01 + 150× MP-INS-01`), and the live **CMS Medicaid NADAC** reference
   (`$6.09 / ML, effective 2026-12-23`) sit side by side; `$4,099.06` is the cheaper,
   slower frontier trade-off.
4. Click **Commit Coalition Hold**, then confirm each write in its real peer-origin
   window (the window shows a `Supplier origin: https://…` identity strip and runs on
   that peer's hostname, not the desk). The desk verifies the local **WebCrypto ECDSA
   P-256** receipt plus all three bound **Ed25519** edge attestations
   (`Ed25519 signed · <peer>.pages.dev (<keyId>)`), rejects a **+1¢** tamper click,
   and exports an offline-verifiable **Download Proof JSON** bundle with peer public
   JWKs embedded.

Other presets: Rabies IG (`$7,966.31`) and Ultra-Cold (`$7,930.00`). A `$100` budget
fails closed with `BUDGET_INSUFFICIENT`; `Reset Demo` restores the desk and all
three peer demo origins.

## What makes it a winning product

- **Four-origin proof, not a single-site agent wrapper.** Three separate peer
  origins each show their own consent card, run their own read/write window, and
  sign their own holds or dispatch with a distinct key.
- **Two live U.S. federal datasets ground the market context.** **openFDA Drug
  Shortages / NDC** data and the weekly **CMS Medicaid NADAC** acquisition-cost file
  (`data.medicaid.gov`, CORS-enabled) sit directly beside ColdRelay's settled
  per-unit landed price, with honest `Not listed in retail Medicaid NADAC` notes for
  hospital-only biologics and vaccines.
- **Two-layer verifiable proofs.** A local WebCrypto ECDSA P-256 coalition receipt
  seals terms in the browser; each peer's edge worker adds an **Ed25519** attestation
  strictly bound to `keyId`, `mandateHash`, lot/leg, units, and cent-exact totals.
  Verification is offline-portable via **Download Proof JSON**, and the **+1¢ tamper
  test** turns the receipt invalid immediately.
- **Reusable community tooling.** The zero-dependency MIT
  `@open-agentic/multi-arbiter` package now accepts custom non-pharma
  `options.catalog` definitions for freight, perishables, capacity, or other
  multi-vendor markets — with the same 4D Pareto frontier, `(2·wCost):1` bilateral
  split, fail-closed gates, receipt verification, and Ed25519 verification. All
  three peer origins also expose public, read-only JSON-RPC `/mcp` endpoints for
  catalogs and lanes with zero reserve floors.
- **Zero-Key by default.** The browser performs the entire federation through the
  Open Agentic Web runtime and action bridge; an optional BYOK/Otari assistant
  drives the same tools through an LLM.
- **An actual arbiter.** 4D Pareto search over cost, shelf-life, transit, and
  thermal margin; `(2·wCost):1` cost-weighted price split; Nash-style 1:1
  buyer-vs-coalition ranking; ten fail-closed gates; `$4,199.06` vs `$5,587.98`
  best solo on Insulin.

## Open Agentic Web fit

- Each origin serves an agent manifest (for example
  `apps/nordic-biovault/public/agent-manifest.json`), a browser runtime under
  `vendor/agentic-web/runtime/`, and a cross-origin action bridge; the desk
  network is published at
  https://coldrelay-desk.pages.dev/coldrelay_desk.network.json.
- The desk exposes no public bridge action module; only the three peer origins
  expose read actions, and sealed/irreversible actions are restricted to the desk
  origin. Cross-origin calls are consented per peer.
- All three peers expose a public, CORS-enabled, read-only, stateless POST
  JSON-RPC `/mcp` endpoint (no SSE) for catalogs and lanes with zero reserve floors.
- Peer write windows explicitly display their live `window.location.origin` in a
  high-contrast header strip, proving in screenshots that the irreversible action
  executes on the peer host rather than the desk.
- The optional assistant (Flow 2) uses the same tools with runtime guards that
  rewrite peer consent/session text to one sanitized line, replace remote action
  schemas with trusted definitions, and withhold unknown actions.

See [Architecture overview](docs/01-architecture/00-overview.md) and
[Desk UI](docs/01-architecture/desk-ui.md).

## Screenshots

![Pareto workbench after a Zero-Key federation, with the KPI strip, Best solo diamond, winning split breakdown, and live CMS NADAC reference](assets/screenshots/01-pareto-workbench.png)

![Consent card naming the Nordic BioVault origin beside the live openFDA and CMS NADAC signals](assets/screenshots/02-consent-card.png)

![Nordic BioVault write window on its own origin with the Supplier origin identity strip](assets/screenshots/03-peer-write-window.png)

![Receipt Ledger with a verified local ECDSA P-256 receipt, three bound Ed25519 badges, Test Tamper (+1¢), and Download Proof JSON](assets/screenshots/04-receipt-ledger.png)

![Mobile 390×844 stage-first layout with the Run CTA, KPI strip, and Pareto chart](assets/screenshots/05-mobile-390.png)

## Reusable package and public `/mcp` endpoints

`@open-agentic/multi-arbiter` lives in `packages/multi-arbiter` (zero dependencies,
MIT-licensed, publish-ready). It exports the solver, gates, catalog, receipt
verification (`verifyCoalitionReceipt`), Ed25519 peer attestation verification
(`verifyPeerAttestation`), and portable proof export (`buildProofBundle`).

`solveCoalitions(mandate, suppliers, carriers, { catalog })` accepts a custom
non-pharma catalog keyed by any non-empty SKU string, so the same fail-closed
arbiter generalizes to multi-vendor freight, perishables, and capacity markets:

```js
import { solveCoalitions } from '@open-agentic/multi-arbiter';

const catalog = {
  'SALMON-CHILL-01': {
    sku: 'SALMON-CHILL-01',
    name: 'Chilled salmon portions',
    tempBand: '0-4C',
    maxExcursionHours: 2,
    minRemainingShelfLifeDays: 5,
  },
};
const result = solveCoalitions(mandate, suppliers, carriers, { catalog });
```

Until it is published to npmjs.org, build and consume it from this repository:

```bash
npm --workspace @open-agentic/multi-arbiter run build
```

The desk consumes the same source through `public/vendor/multi-arbiter`. Each peer
also serves a public `/mcp` endpoint (`nordic-biovault.pages.dev/mcp`,
`meridian-pharmahub.pages.dev/mcp`, `cryoroute-carrier.pages.dev/mcp`) for
read-only catalogs and lanes.

## Run and verify

```bash
npm install
npm run build:all          # build all 4 origins for the local target
npm run verify:spec        # check each dist against the agentic-web profile
npm test                   # 56 package tests + 241 workspace tests = 297 unit tests
npx playwright install chromium   # one-time: browser for the E2E suite
npm run test:e2e           # 20 four-origin Chromium E2E tests
npm run capture:screenshots   # recapture the five exact-size screenshots
npm run verify:submission     # pre-submit gate (video, screenshots, Otari fields)
npm run docs:check         # self-maintaining docs gate
npm run docs:diff          # docs coverage check for changed sources
```

Current verification passes: **56 package tests + 241 workspace tests = 297 unit
tests**, **20 cross-origin Playwright E2E tests**, `verify-spec: 4 app(s) OK`, and
zero-overflow layouts at 390×844 and 1440×900. CI runs the full suite on every push
to `master`; see [CI](.github/workflows/ci.yml).

To keep a local cluster running in its own terminal:

```bash
node scripts/dev-cluster.mjs
```

The E2E suite reuses a cluster already serving the four origins; otherwise it
spawns `scripts/dev-cluster.mjs` and stops it afterwards. On macOS the four loopback
origins need `sudo ifconfig lo0 alias 127.0.0.2 up` once.

For Cloudflare Pages deployment, origin-slug overrides, post-deploy partner checks,
screenshot recapture, and the Flow 2 smoke test, see
[docs/00-how-to/deploy-cloudflare.md](docs/00-how-to/deploy-cloudflare.md). The
knowledge base starts at [docs/01-architecture/00-overview.md](docs/01-architecture/00-overview.md).

## Community listing

ColdRelay Desk is listed at **row 118** of the upstream docs/agentic_websites.md
table (PR #185, merged 2026-12-10, team `farhantanvir277`). Do not add a duplicate
row; update that row in place for any future copy change.

## Scope & Trust Boundaries

- **Bounded heuristic search.** The 4D Pareto frontier comes from a bounded
  heuristic candidate set (10% unit steps, lot caps, budget boundaries; every
  integer split for 32 units or fewer), not an exhaustive search or guaranteed
  global optimum. Ten fail-closed gates cover thermal band, excursion, shelf-life,
  budget, reserve/list validity, weights, carrier quotes, transit, capacity, and
  input limits.
- **Demo fixtures, not a stock ledger.** Supplier inventories, lanes, reserve
  floors, and local demo holds are fixtures and live in browser `localStorage` /
  public repository data. Production strips numeric floors from client JS and gates
  `/api/sealed-offers` and `/api/sign-attestation` with browser fetch metadata
  (`Sec-Fetch-Site: same-origin` + `X-ColdRelay-Bridge: 1`), which blocks cross-site
  browser pages but not a non-browser HTTP client that forges headers. These are
  origin-scoped edge signatures and demo holds, not a notarized distributed stock
  lock across two browsers.
- **Two-layer proofs, honest scope.** The desk receipt is a browser-local
  SHA-256 + ephemeral ECDSA P-256 self-signed integrity proof, not peer
  countersignature or proof of acceptance. Peer edge workers add origin-scoped
  Ed25519 attestations bound to `keyId`, `mandateHash`, lot/leg, units, and
  cent-exact totals; verification checks the published
  `/.well-known/coldrelay-signing-key.json` key and expected terms. Deterministic
  gates check declared constraints and do not attest supplier honesty; peer content
  remains untrusted.
- **Buyer privacy boundary.** Zero-Key keeps `sly_data` (budget, shelf-life floor,
  weights, patient note) on the desk; each peer receives only a short sanitized
  request line. In optional BYOK Flow 2, the chosen provider receives chat history,
  tool calls, results, and `set_mandate` values while peer reads are stripped of
  reserve floors. A peer can infer `wCost` from the accepted price against its own
  range; the per-solve hash salt hides units/transit only.
- **Informational federal data.** openFDA and CMS Medicaid NADAC signals are
  informational market/clinical context, not clinical guidance or available stock.

Full technical detail lives in [docs/](docs/01-architecture/00-overview.md).

## License

MIT — see [LICENSE](LICENSE). The desk's self-hosted Barlow and IBM Plex Mono
fonts under `apps/coldrelay-desk/public/fonts/` are under the SIL Open Font
License 1.1 (see `apps/coldrelay-desk/public/fonts/OFL-Barlow.txt` and
`apps/coldrelay-desk/public/fonts/OFL.txt`).

`vendor/agentic-web/runtime/`, `vendor/agentic-web/scripts/`, and
`vendor/agentic-web/templates/` come from
[cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web),
pinned at the commit recorded in `vendor/agentic-web/PINNED_COMMIT.txt`. That copy is
licensed separately under Apache-2.0 and includes upstream edits to `nsdeploy`; see
[vendor/agentic-web/runtime/LICENSE.txt](vendor/agentic-web/runtime/LICENSE.txt).
