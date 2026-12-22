# ColdRelay

ColdRelay lets four independent websites negotiate one medical cold-chain order
in the visitor's browser. A clinic's buyer workbench keeps its mandate private,
asks two surplus-biologics hubs and a cold-chain carrier for reserve-anchored
offers, solves a split-lot coalition across cost, shelf-life, transit time, and
thermal margin, seals a local integrity receipt, and confirms every irreversible
write on that supplier's own site. No API key, no central backend or database.

**Live demo:** [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) ·
**Screenshots:** [assets/screenshots](assets/screenshots) ·
**Demo video (public YouTube):** [YOUTUBE_DEMO_URL] ·
**Package:** [`@open-agentic/multi-arbiter`](packages/multi-arbiter/README.md) (MIT)

## Live production origins

| Origin | App | Live URL |
|---|---|---|
| desk | `coldrelay_desk` | [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev) |
| nordic | `nordic_biovault` | [nordic-biovault.pages.dev](https://nordic-biovault.pages.dev) |
| meridian | `meridian_pharmahub` | [meridian-pharmahub.pages.dev](https://meridian-pharmahub.pages.dev) |
| cryoroute | `cryoroute_carrier` | [cryoroute-carrier.pages.dev](https://cryoroute-carrier.pages.dev) |

Each origin is a separate Cloudflare Pages project on its own hostname, so
cookies, localStorage, consent cards, and writes stay origin-isolated.

## Try it in 90 seconds (zero API key)

1. Open [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev), keep the
   **Insulin** preset (400 units, 2–8°C), and watch the Mandate Vault fetch live
   U.S. FDA Drug Shortages data.
2. Click **Run Coalition Arbiter (Zero-Key Live)**. Allow the three consent
   cards: Nordic BioVault, Meridian PharmaHub, CryoRoute Carrier. Each peer is
   contacted on its own origin only after Allow.
3. Read the result: `nordic + meridian` via `CR-MILKRUN-28` lands at
   **$4,199.06**, 67 days shelf-life — **$1,388.92 (24.9%) cheaper** and **+20
   days fresher** than the best single hub. The `$4,099.06` point is the
   cheaper, slower frontier alternative.
4. Click **Commit Coalition Hold**. The desk seals a local WebCrypto receipt
   and shows one confirmation button per peer write. Each popup opens on the
   supplier's own origin (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`).

Other presets: Rabies IG (`$7,966.31`) and Ultra-Cold (`$7,930.00`). A
`$100` budget fails closed with `BUDGET_INSUFFICIENT`. `Reset Demo` restores the
desk and all three peer demo origins.

## Why it is interesting

- **Broker-free multi-party negotiation.** Four live origins, three distinct
  consents, one split-lot outcome — not a single-site agent wrapper.
- **Private by default.** Buyer `sly_data` (budget, shelf-life floor, weights,
  patient note) stays on the desk; each peer receives only a short sanitized
  request line.
- **Judge-testable with no key.** The browser does the federation through the
  Open Agentic Web runtime and action bridge; an optional BYOK assistant runs
  the same tools through an LLM.
- **A real arbiter.** 4D Pareto frontier, cost-weighted `(2·wCost):1` split,
  Nash-style buyer-vs-coalition ranking, ten fail-closed gates, and local
  WebCrypto receipts.
- **Reusable and open.** MIT solver package, public read-only MCP endpoints on
  every peer, and a merged listing in the upstream `agentic-websites` table
  (PR #185).

## How it uses the Open Agentic Web

- Each origin serves an agent manifest (for example
  `apps/nordic-biovault/public/agent-manifest.json`), a browser runtime under
  `vendor/agentic-web/runtime/`, and a cross-origin action bridge; the desk
  network is published at
  https://coldrelay-desk.pages.dev/coldrelay_desk.network.json.
- The desk has no public bridge action module; only the three peer origins
  expose read actions, and sealed/irreversible actions are restricted to the
  desk origin. Cross-origin calls are consented per peer.
- All three peers expose a public, CORS-enabled, read-only, stateless POST
  JSON-RPC `/mcp` endpoint (no SSE) for catalogs and lanes with zero reserve
  floors.
- The optional assistant (Flow 2) uses the same tools with runtime guards that
  rewrite peer consent/session text to the sanitized line, replace remote action
  schemas with trusted definitions, and withhold unknown actions.

See [Architecture overview](docs/01-architecture/00-overview.md) and
[Desk UI](docs/01-architecture/desk-ui.md).

## Screenshots

![Pareto workbench after a Zero-Key federation, with the private-mandate panel and Nash-style pick](assets/screenshots/01-pareto-workbench.png)

![Consent card naming the Nordic BioVault origin beside the live openFDA signal](assets/screenshots/02-consent-card.png)

![Nordic BioVault write window on its own origin](assets/screenshots/03-peer-write-window.png)

![Receipt Ledger with a verified local ECDSA P-256 receipt and the three peer confirmation buttons](assets/screenshots/04-receipt-ledger.png)

![Mobile 390px layout after a full Zero-Key run](assets/screenshots/05-mobile-390.png)

## The arbiter

`@open-agentic/multi-arbiter` (`packages/multi-arbiter`) is a zero-dependency,
browser-native library: a 4D Pareto frontier over landed cost, delivered
shelf-life, transit time, and thermal margin; a cost-weighted `(2·wCost):1`
bilateral price split; and a Nash-style 1:1 buyer-vs-coalition score (buyer
utility × coalition surplus, not a multi-party Nash product). It applies ten
fail-closed `RejectionReason` gates covering thermal band, excursion, shelf-life,
budget, reserve/list validity, weights, carrier quotes, transit, capacity, and
input limits. The frontier is extracted from a bounded heuristic candidate set
(10% unit steps, lot caps, budget boundaries; all integer splits for 32 units or
fewer) — not an exhaustive search or guaranteed global optimum. Receipts are
browser-local SHA-256 + ephemeral ECDSA P-256 self-signed integrity proofs.

## Reusable package

`@open-agentic/multi-arbiter` lives in `packages/multi-arbiter` (zero dependencies,
MIT-licensed, publish-ready). Until it is published to npmjs.org, consume it from
this repository:

```bash
npm --workspace @open-agentic/multi-arbiter run build
```

It exports the solver, gates, catalog, receipt verification, Ed25519 peer
attestation verification (`verifyPeerAttestation`), and portable proof export
(`buildProofBundle`); see [packages/multi-arbiter/README.md](packages/multi-arbiter/README.md).
The desk consumes the same source through `public/vendor/multi-arbiter`.

## Two ways to run the desk

- **Zero-Key Live (default):** no provider key; per-peer consent cards, hidden
  iframe action bridge, and peer-origin write popups.
- **Otari / BYOK Live (optional):** add a provider key in AI model settings and
  the assistant drives the same tools. Peer request text is rewritten to the
  sanitized line before contact; peer reads are sanitized before returning to
  the model.

## Scope & limitations

- **Buyer privacy boundary.** Zero-Key keeps `sly_data` off the wire. In Flow 2
  the chosen provider receives chat history, tool definitions, calls, results,
  and `set_mandate` values; peer reads are stripped of reserve floors before
  returning to the model. This is not privacy from the provider.
- **Reserve floors are demo fixtures.** Production strips `floorUnitPrice` /
  `freightFloorUsd` from client JS and each peer's edge worker serves them only
  to same-origin bridge fetches with `X-ColdRelay-Bridge: 1` and
  `Sec-Fetch-Site: same-origin`. Cross-site pages get `403`, but a non-browser
  client can forge those headers and the fixtures are in this public repository.
  This browser boundary is not cryptographic secrecy; the desk JS heap holds
  floors for solving.
- **Price side-channel.** A peer can infer `wCost` from the accepted settlement
  price against its own floor/list range, and `maxBudgetUsd` when the cap binds
  below the coalition list total. The per-solve hash salt hides units/transit
  only.
- **Deterministic gates do not attest honesty.** They check declared
  constraints; a lying peer with valid fields can win. The rogue-bid toggle is a
  local Zero-Key fixture demo, not a live malicious-peer or LLM red-team defense.
- **Receipts and peer attestations.** The desk seals a local self-signed
  ECDSA P-256 integrity receipt (with a 1-click `+1¢` tamper test and portable
  proof JSON export). On production Cloudflare Pages, each peer edge worker also
  signs confirmed holds/dispatches with its origin-scoped **Ed25519** key
  (`SIGNING_KEY_JWK` secret), publishing the public JWK at
  `/.well-known/coldrelay-signing-key.json`. Because Cloudflare Pages workers
  are stateless and demo stock lives in browser `localStorage`, those signatures
  prove origin authenticity of the attested terms — not a global distributed
  stock lock across two browsers.
- **Demo data.** Inventories and lanes are fixtures; the openFDA box is an
  informational signal, not clinical guidance or available stock.

Full technical detail lives in [docs/](docs/01-architecture/00-overview.md).

## Commands

```bash
npm install
npm run build:all          # build all 4 origins for the local target
npm run verify:spec        # check each dist against the agentic-web profile
npm test                   # unit tests (multi-arbiter, scripts, peers, desk)
npx playwright install chromium   # one-time: browser for the E2E suite
npm run test:e2e           # 4-origin Chromium E2E; starts dev-cluster.mjs itself if needed
npm run capture:screenshots   # recapture the five exact-size screenshots
npm run verify:submission     # pre-submit gate (video, screenshots, Otari fields)
npm run docs:check         # self-maintaining docs gate
npm run docs:diff          # docs coverage check for changed sources
```

Latest local verification is recorded by running those commands (unit tests,
four-origin E2E including first-load guidance and zero-overflow layouts at
390×844 and 1440×900, docs checks, and `verify-spec: 4 app(s) OK`). CI runs the
full suite on every push to `master`; see [CI](.github/workflows/ci.yml).

To keep a local cluster running in its own terminal, run:

```bash
node scripts/dev-cluster.mjs
```

The E2E suite reuses a cluster already serving the four origins; otherwise it
spawns `scripts/dev-cluster.mjs` and stops it afterwards. On macOS the four
loopback origins need `sudo ifconfig lo0 alias 127.0.0.2 up` once.

For Cloudflare Pages deployment, the origin-slug override, the post-deploy
partner checks, and the Flow 2 smoke test, see
[docs/00-how-to/deploy-cloudflare.md](docs/00-how-to/deploy-cloudflare.md).
The knowledge base starts at [docs/01-architecture/00-overview.md](docs/01-architecture/00-overview.md).

The vendored `vendor/agentic-web/runtime` is a verbatim upstream copy and is
never edited. Production `_headers` restrict `frame-src` to `'self'` plus the
configured peer origins (while keeping `connect-src` open to https/http for
visitor-chosen BYOK routers), and each origin ships a static not-found page.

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
