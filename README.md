# ColdRelay

ColdRelay is a four-origin Open Agentic Web (MVP Profile 0.3) demo for medical
cold-chain procurement. A buyer workbench asks two surplus-biologics hubs and
one cold-chain carrier for sealed offers, solves a split-lot coalition that
dominates any single-hub deal, seals each settlement as a browser-local
WebCrypto receipt, and asks the visitor to confirm each peer write on that
peer's own site.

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
   the Nash winner splits across `nordic` and `meridian` to beat the best solo
   hub by `$1,388.92` in landed cost and `20 d` in shelf-life. The insulin
   frontier has two non-dominated milk-run points: the `$4,199.06` fast/safe Nash
   winner and a `$4,099.06` cheaper-but-slower economy alternative.
2. **Rogue Peer simulation (deterministic gate check).** Toggle *Rogue Peer Red-Team: ON*
   in the header and run again. The Zero-Key runner locally injects a simulated rogue
   supplier/carrier bundle: a `$1.50/unit` bait lot (`4 d` shelf-life, `6.5 h`
   excursion) carrying a prompt-injection string. Deterministic gates reject
   offers that violate their self-declared constraints, but do not attest supplier
   honesty; a lying peer with valid declared fields can win, and a compromised peer
   can inject text through Flow 2 peer content, so this is not a live malicious-peer
   or LLM red-team defense. The fixture's injection string stays inert data, and the
   verified `nordic + meridian` coalition still wins.
3. **Budget fail-closed.** Click *Reset Demo* (which resets the desk and all three peer
   browser-local demo origins), set Budget USD to `100`, and run again. The solve fails
   closed with `BUDGET_INSUFFICIENT` and no winner is chosen.
4. **Rabies IG & Ultra-Cold corridors.** The Rabies IG preset (250 units, 2-8°C)
   enforces a 2-hour excursion ceiling and settles the split at `$7,966.31`
   (surplus `0.48803636363636377`); the Ultra-Cold preset (180 units, −20°C)
   enforces a 1.5-hour ceiling on the `-20C` corridor and settles at `$7,930.00`
   (surplus `0.625`).
5. **Per-peer popups & public `/mcp`.** Commit the hold, then confirm each write
   on its own peer origin (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`). All three
   peers expose a public, CORS-enabled, stateless POST JSON-RPC `/mcp` endpoint
   for read-only catalogs/lanes with zero reserve floors; it does not use SSE.

## The four origins

| App | Role | What it does |
|---|---|---|
| `apps/coldrelay-desk` | desk | Buyer workbench: Mandate Vault (`sly_data`), Pareto frontier, Zero-Key live federation, receipt ledger |
| `apps/nordic-biovault` | nordic | Surplus-biologics hub: public lots, sealed offers, window-confirmed lot holds |
| `apps/meridian-pharmahub` | meridian | Second hub with complementary stock, expiry, and reserve curves |
| `apps/cryoroute-carrier` | cryoroute | Cold-chain carrier: public lanes, sealed route quotes, dispatch booking |

All four run from four distinct origins — locally `127.0.0.2:8080`,
`localhost:8081`, `[::1]:8082`, `127.0.0.1:8083` — because same-host deployment
would share cookies and break the cross-origin demonstration. The desk publishes
no bridge action module at all (the desk public tree has no bridge-actions module), so
no foreign site can call desk state; it is only a caller to the three peer origins.
On commit, the Receipt Ledger rebinds every persisted peer write to the signed
receipt payload: changing any bound field (lot/units/price/mandate hash/freight/
request/action/role) or the write set marks the receipt tampered and disables
every confirmation button. `args.expectedVersion` is intentionally not signed
because it advances after a sibling hold confirms; the peer still rejects stale
versions.
`Reset Demo` resets the desk and calls each peer's desk-only `reset_demo_state`
bridge action, restoring all four browser-local demo origins.

## Screenshots

![Pareto workbench after a Zero-Key federation, with the Nash winner and Privacy Lock](assets/screenshots/01-pareto-workbench.png)

![Receipt Ledger with a browser-local verified ECDSA P-256 receipt and the three peer confirmation buttons](assets/screenshots/03-peer-write-window.png)

## Demo video

[Silent production walkthrough (49s, 1440×900)](assets/demo/coldrelay-demo.mp4) — a
real browser screen recording with captions. It has no human narration yet; the
hackathon requires a human-narrated public YouTube upload before submission.

## The arbiter

`@open-agentic/multi-arbiter` (`packages/multi-arbiter`) is a zero-dependency
library: a 4D Pareto frontier over landed cost, delivered shelf-life, transit
time, and thermal margin; a cost-weighted `(2·wCost):1` bilateral price split;
and a `1:1` aggregate buyer-vs-coalition Nash score across 1- and 2-hub
coalitions (buyer utility times the coalition's equal-share surplus, not a
multi-party Nash product over every supplier and carrier party). The frontier is
extracted from a bounded heuristic candidate set (10% unit steps, lot caps, and
budget boundaries), not an exhaustive search, so it is not a guaranteed global
optimum.
It also applies four hard fail-closed catalog gates (`THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`,
`SHELF_LIFE_EXPIRED`, `BUDGET_INSUFFICIENT`) plus `TRANSIT_EXCEEDED` reporting,
`INVALID_RESERVE_FLOOR`, `INVALID_WEIGHTS`, `INVALID_CARRIER_QUOTE`,
`INPUT_LIMIT_EXCEEDED`, and `CAPACITY_INSUFFICIENT` (ten `RejectionReason` codes
in total). Carrier `kind` must match its hub count and `slotsAvailable` (when
present) must be a positive safe integer; payloads are bounded at 32 total supplier
offers, 16 carrier quotes, 128 split sizes, 1200 raw coalitions, and 600
candidates; small `requiredUnits` (≤32) enumerate every integer split. It also
seals a browser-local WebCrypto SHA-256 digest plus ephemeral ECDSA P-256
self-signed integrity receipt. The public key is embedded in the receipt, so
anyone with state access can replace and re-sign it; it is not an authenticity
proof, peer countersignature, or proof of peer acceptance.

## Reusable Package: `@open-agentic/multi-arbiter`

The arbiter lives in this monorepo as a standalone package, so other procurement
or logistics tools can reuse the solver, gates, and receipts without the desk.
See [packages/multi-arbiter/README.md](packages/multi-arbiter/README.md) for the
API and the receipt verification contract.

Privacy invariants, scoped honestly: buyer `sly_data` (`maxBudgetUsd`,
`minRemainingShelfLifeDays`, weights, `patientCohortNote`) stays out of peer
requests in both Zero-Key and Flow 2. Zero-Key uses the fixed sanitized line; Flow 2
installs guards after runtime boot that rewrite both the network consent card and the
remote session request text to that same `<140`-character line, fail closed for an
unrecognized peer origin/ref, replace peer-supplied remote action descriptions/schemas
with trusted definitions for known bridge actions (unknown remote actions are
withheld), and replace peer-origin error text with a generic message. Peer agent
instructions and returned content remain untrusted data. In Flow 2 the selected
provider still receives chat, tool calls, and `set_mandate` values.
In production, peer reserve floors (`floorUnitPrice`, `freightFloorUsd`) are
stripped from browser-served client JS. Each peer's edge worker
(`apps/nordic-biovault/public/_worker.js`,
`apps/meridian-pharmahub/public/_worker.js`, and
`apps/cryoroute-carrier/public/_worker.js`) serves them only to same-origin bridge
fetches carrying the bridge header and `Sec-Fetch-Site: same-origin`; a cross-site
`Origin` or missing browser fetch metadata receives `403`. Floors never enter public
`/mcp`, signed settlement receipts, or rendered UI.

**wCost side-channel.** The settled unit/freight price is a deterministic function
of the peer's own floor/list range and the buyer's `wCost`, so a peer that knows its
own quote can algebraically recover the cost weight from the accepted price (and
compare settlements across runs). When `maxBudgetUsd` binds below the coalition list
total, the settled total is `floorTotal + (maxBudgetUsd - floorTotal)/(1 + 2*wCost)`,
so the same peer can also recover the buyer's budget cap from the accepted price.
The per-solve salt keeps `requiredUnits` and `maxTransitHours` out of the 32-bit
`mandateHash`, but it cannot hide `wCost` or a budget-bound `maxBudgetUsd` from the
peer whose price was chosen.

The browser-enforced boundary is narrow and explicitly not a secrecy guarantee. The
`Sec-Fetch-Site: same-origin` and `X-ColdRelay-Bridge: 1` checks stop cross-site
scripts and the public `/mcp` endpoint from reading floors. A non-browser HTTP client
(for example `curl`) can forge both fetch-metadata headers, and the floor values are
open-source demo fixtures committed to git. This is not cryptographic MPC and gives no
rival-proof confidentiality against non-browser clients.

`AssistantMount.wrapExecute` ingests the original Flow 2 peer reads into the desk
store, then strips `floorUnitPrice` and `freightFloorUsd` from returned tool receipts
before they reach the LLM runner or TraceBus. The desk browser's JS heap still holds
the values used for solving, so a local user can inspect them with DevTools; this is
not a claim that floors are hidden from that local user.

## Two ways to run the desk

- **Zero-Key Live** (no API key): the visitor's own browser shows a consent
  card per peer and, on Allow, fetches the peer manifest, frames the hidden
  iframe action bridge, and runs the read. Decline means zero requests to that
  origin. Every irreversible write opens on the peer's own site in its own
  popup window.
- **Otari / BYOK Live** (bring your own key): add a provider key in the
  workbench's AI model settings and the same tools run through the assistant.

In Flow 2, the selected LLM provider receives the visitor's chat history, tool
definitions, calls, and results. Sealed reserve fields and untrusted peer-read
fields are filtered before results return to the runner, and peer request text is
rewritten to the fixed sanitized line before peer contact, but this is not privacy
from the provider. Peer network instructions, replies, and any returned values
remain untrusted content; deterministic gates do not attest supplier honesty.

## Commands

```bash
npm install
npm run build:all          # build all 4 origins for the local target
npm run verify:spec        # check each dist against the agentic-web profile
npm test                   # unit tests (multi-arbiter, scripts, peers, desk)
npx playwright install chromium   # one-time: browser for the E2E suite
npm run test:e2e           # 4-origin Playwright Chromium E2E; starts dev-cluster.mjs itself if none answers
npm run docs:check         # self-maintaining docs gate
```

Latest local verification: `npm test` passed 228/228 tests (48 multi-arbiter,
180 workspace); `npm run test:e2e` passed 19/19 four-origin Chromium tests.

To keep a local cluster running in its own foreground terminal, run:

```bash
node scripts/dev-cluster.mjs
```

The E2E suite reuses a cluster that is already serving the four origins. Otherwise it
spawns `scripts/dev-cluster.mjs` and stops it afterwards. `scripts/dev-cluster.mjs` runs
in the foreground, so keep it in its own terminal if you start it yourself. On macOS, the four
loopback origins need an alias for `127.0.0.2` before the local cluster can bind it:
`sudo ifconfig lo0 alias 127.0.0.2 up`.

For Cloudflare Pages deployment (Wrangler commands per project, the
`COLDRELAY_ORIGINS` slug override, and the post-deploy partner check), see
[docs/00-how-to/deploy-cloudflare.md](docs/00-how-to/deploy-cloudflare.md).
The knowledge base starts at [docs/01-architecture/00-overview.md](docs/01-architecture/00-overview.md).

The vendored `vendor/agentic-web/runtime` is a verbatim upstream copy and is
never edited; `scripts/build-all.mjs` copies it into each site's `dist`. Production
`_headers` restrict `frame-src` to `'self'` plus the configured peer origins (while
keeping `connect-src` open to https/http for visitor-chosen BYOK routers), and each
origin ships a static not-found page (`apps/coldrelay-desk/public/404.html` and the
three peer copies).

## License

MIT — see [LICENSE](LICENSE).

`vendor/agentic-web/runtime/`, `vendor/agentic-web/scripts/`, and
`vendor/agentic-web/templates/` come from
[cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web),
pinned at the commit recorded in `vendor/agentic-web/PINNED_COMMIT.txt`. That copy is
licensed separately under Apache-2.0 and includes upstream edits to `nsdeploy`; see
[vendor/agentic-web/runtime/LICENSE.txt](vendor/agentic-web/runtime/LICENSE.txt).