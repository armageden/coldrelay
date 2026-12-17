---
description: Hackathon submission pack: paste-ready Devpost copy, a demo video script, and the upstream agentic-websites row.
universe: live
covers:
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/src/lib/zero-key-runner.ts
  - apps/coldrelay-desk/src/lib/rogue-peer.ts
  - packages/multi-arbiter/tests/solver.test.ts
  - tests/*.test.mjs
  - apps/*/tests/*.test.mjs
  - tests/e2e/cross-origin.test.mjs
last_verified: 2026-12-16
---

**Back:** [00-overview](./00-overview.md)

# Submit ColdRelay to the hackathon

What the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/)
needs from this repository, in three parts: the Devpost copy, the demo video
script, and the row in the upstream Agentic Websites table. The deadline on the
challenge page is January 11, 2027, 8:00am PST. Every count, URL and label here
was checked against the code or local test suites; claims that still require a
fresh production deployment or live recheck are marked `Unverified:`.

## Contents

- [Devpost copy](#devpost-copy)
- [Demo video script](#demo-video-script)
- [Upstream agentic-websites row](#upstream-agentic-websites-row)
- [Change Impact](#change-impact)
- [See](#see)

## Devpost copy

Paste the block as written after completing the remaining human steps:

The four Cloudflare Pages projects were rebuilt and redeployed from commit
`68ab78f` (branch `fix/brutal-audit-remediation`), the four gallery screenshots
were recaptured against that deployment, and the production checks below were
rerun. A silent production screen walkthrough is recorded at
`assets/demo/coldrelay-demo.mp4`; the challenge still requires a human-narrated
YouTube video, so the recorded asset is a review/reference cut, not the final
narrated upload. Remaining human steps:
- Record/human-narrate and upload the public YouTube demo video, then replace
  `[YOUTUBE_DEMO_URL]` with its public link.
- Confirm the official DevPost team name and replace `[DEVPOST_TEAM_NAME]` in
  the upstream agentic-websites row.

Unverified: the live Flow 2 Token Harbor pass is only a reported earlier result,
not one re-run for this page, because it spends a provider key. The paste-ready
copy says so explicitly. To upgrade it to a current verified claim instead, rerun
the smoke test and adjust that sentence; a pass prints a JSON summary and exits `0`:

```
COLDRELAY_LLM_KEY=<your-key> COLDRELAY_LLM_ROUTER=https://tokenharbor.ai/v1 \
COLDRELAY_LLM_MODEL=deepseek-v4.1-flash:free node scripts/smoke-flow2.mjs
```


```markdown
## ColdRelay: a four-origin coalition arbiter for medical cold-chain procurement

**Elevator pitch.** ColdRelay is an Open Agentic Web demo (MVP Profile 0.3) in which a clinic's buyer workbench asks two surplus-biologics hubs and one cold-chain carrier, each on its own live website, for sealed offers; solves a split-lot coalition that dominates any single-hub deal; seals the settlement as a browser-local WebCrypto receipt; and asks the visitor to confirm each peer write on that peer's own site. It runs in the browser with no API key.

**Problem.** Clinics, community health centers and NGO pharmacies discard temperature-sensitive biologics near expiry while neighbors face stockouts, and small clinics cannot afford dedicated refrigerated freight. No single supplier covers an urgent shortfall alone, unit cost trades off against delivered shelf-life, thermal margin and arrival time, and no clinic will upload budget ceilings or patient cohort urgency to a central broker, just as no supplier wants to expose private reserve floors broadly to buyers or rivals.

**How it extends the arbiter.** Babak Hodjat's `agent-commerce-demo` runs an arbiter in Python / Neuro-SAN that computes negotiated offers. ColdRelay carries that idea into the Open Agentic Web as `@open-agentic/multi-arbiter` (MIT, zero dependencies): a 4D Pareto frontier over landed cost, delivered shelf-life, transit time and thermal margin, extracted from a bounded heuristic candidate set (10% unit steps, lot caps, budget boundaries; all integer splits for `requiredUnits <= 32`) rather than an exhaustive or guaranteed-global optimum; a cost-weighted `(2·wCost):1` bilateral price split paired with a `1:1` aggregate buyer-vs-coalition Nash score over 1- and 2-hub coalitions, so split deals are not penalized against solo deals; ten fail-closed reasons covering thermal band, excursion, shelf-life, budget, invalid floors/weights, invalid carrier quotes, input limits, transit, and capacity; and browser-local WebCrypto SHA-256 + ephemeral self-signed ECDSA P-256 integrity receipts.

**Current implementation.**

- Four configured Cloudflare Pages origins: `coldrelay-desk.pages.dev` (buyer workbench), `nordic-biovault.pages.dev` and `meridian-pharmahub.pages.dev` (hubs), `cryoroute-carrier.pages.dev` (carrier).
- A public, CORS-enabled, read-only, stateless POST JSON-RPC `/mcp` endpoint on all three peers (`get_hub_catalog` on the hubs, `get_carrier_lanes` on the carrier), serving catalogs and lanes with zero reserve floors; it is not an SSE endpoint.
- Live U.S. FDA grounding: the Mandate Vault queries the openFDA Drug Shortages API for the insulin SKU and the NDC Directory API for the others, and falls back to a verified baseline when offline.
- Rogue Peer Red-Team simulation: one header toggle makes the Zero-Key runner locally inject a simulated rogue supplier/carrier bundle — a $1.50/unit bait lot (4 d shelf-life, 6.5 h excursion) carrying a prompt-injection string. Deterministic gates reject offers that violate self-declared constraints, but do not attest supplier honesty: a lying peer with valid declared fields can win, and a compromised peer can inject text through Flow 2 peer content, so this is not a live malicious-peer or LLM red-team defense. The fixture's injection stays inert data, and the verified coalition still wins.
- Verified preset math: Insulin's `$4,199.06` Nash winner and `$4,099.06` economy frontier point; the best solo is `$5,587.98`, so the winner saves `$1,388.92` and adds `20 d` shelf-life. Rabies IG settles at `$7,966.31` (surplus `0.48803636363636377`), and Ultra-Cold at `$7,930.00` (surplus `0.625`).
- A browser-local WebCrypto SHA-256 + ephemeral ECDSA P-256 self-signed integrity receipt (`ECDSA-P256-SHA256`; public key embedded, anyone with state access can replace and re-sign it, so it is not an authenticity proof or peer countersignature) and, for every irreversible write, a confirmation window on the peer's own origin (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`).
- Hardened boundary: lot/hub/leg/SKU/temp-band IDs match `^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$`; peer payloads are capped at 16 offers or 16 quotes, with solver bounds of 32 total offers, 16 carriers, 128 split sizes, 1200 raw coalitions, and 600 candidates; carrier `kind` must match hub count and `slotsAvailable` must be positive when present; small unit totals enumerate all splits; a commit mutex and Run/Commit UI guards prevent concurrent or stale commits; `Reset Demo` calls each peer's desk-only `reset_demo_state` bridge action to restore all four browser-local origins; Flow 2 guards rewrite consent and remote session requests to the fixed sanitized line, withhold unknown remote actions, replace peer action descriptions/schemas with trusted definitions, and return generic peer errors. All four origins emit a real CSP (`default-src 'self'; script-src 'self'; …` with `frame-src` limited to configured peer origins), HSTS, Permissions-Policy, a static `404.html`, and peer workers return JSON `404` for `/_worker.js`.

**Honest privacy claim.** Buyer `sly_data` (`maxBudgetUsd`, `minRemainingShelfLifeDays`, weights, `patientCohortNote`) stays out of peer requests in both Zero-Key and Flow 2: Zero-Key sends the fixed sanitized line, and Flow 2 guards rewrite network consent `requestText` and remote session `user_message.text` to that same under-140-character line, fail closed for unknown peer origins/refs, withhold unknown remote actions, and replace peer-origin error text with a generic message. In production (`--target prod`), peer reserve floors (`floorUnitPrice`, `freightFloorUsd`) are stripped from browser-served client JS and served only by each peer's Cloudflare Pages `_worker.js` to same-origin bridge fetches carrying the bridge header and `Sec-Fetch-Site: same-origin` (`403` when `Origin` or `Sec-Fetch-Site` is cross-site, or browser fetch metadata is missing), never entering `/mcp`, signed settlement receipts, or buyer UI. This browser boundary is not a secrecy guarantee: a non-browser HTTP client such as `curl` can forge `X-ColdRelay-Bridge: 1` and `Sec-Fetch-Site: same-origin`, and the floors are open-source demo fixtures committed to git; the desk JS heap holds floors for solving. Not cryptographic MPC.

Flow 2 sends chat history, tool definitions, calls, and results to the selected
LLM provider, including any mandate values supplied to `set_mandate`; peer-read
results are sanitized before they return to the provider. A peer can still infer
the buyer's `wCost` algebraically from the accepted settlement price against its
own floor/list range; when `maxBudgetUsd` binds below the coalition list total,
the settled price is `floorTotal + (maxBudgetUsd - floorTotal)/(1 + 2*wCost)`, so
the same peer can also recover the budget cap. The per-solve mandate-hash salt
does not hide either value.

**Verified counts.** `npm test` passed 228/228 tests (48 `@open-agentic/multi-arbiter` + 180 workspace tests), `npm run test:e2e` passed 19/19 local four-origin Chromium tests (including confirm-all peer writes → Reset Demo → repeat-run restoration), and `verify-spec: 4 app(s) OK`. The live checks below were rerun against the `68ab78f` deployment during the release pass: the desk bridge exposes no actions to a foreign origin (`catalog: []`, `get_desk_state` rejected with `Action is not exposed to this caller.`), tampering a persisted peer write renders `✕ Receipt tampered: peer write does not match signed receipt` and disables all `.peer-button`s, non-object `/mcp` params return JSON-RPC `-32602`, all three partner checks print `OK`, and the deployed headers carry CSP/HSTS/Permissions-Policy with exact-peer `frame-src` plus static 404 pages. Flow 2 Token Harbor remains Unverified because it requires a provider key.

**Demo video:** [YOUTUBE_DEMO_URL]
**Open source (MIT):** https://github.com/armageden/coldrelay
```

All four gallery screenshots are under `assets/screenshots`:

- `assets/screenshots/01-pareto-workbench.png`: the Pareto workbench with the Nash winner and the Privacy Lock.
- `assets/screenshots/02-consent-card.png`: the header with the Red-Team toggle, the live openFDA box and the first consent card.
- `assets/screenshots/03-peer-write-window.png`: the Receipt Ledger with a browser-local verified ECDSA P-256 receipt and the three peer buttons.
- `assets/screenshots/04-mobile-390.png`: the stacked phone layout after a full Zero-Key run.

All four files were captured against the `68ab78f` deployment on
`https://coldrelay-desk.pages.dev`. The screenshots show `● openFDA Live`, the
`$4,199.06` Nash winner, and the collapsed `Show 33 dominated options` summary;
`02` shows `● openFDA Live` and the first Nordic consent card; `03` is the desk's
Receipt Ledger with its verified local ECDSA badge, the quote-free
`CR-MILKRUN-28|meridian+nordic|meridian/MP-INS-01:150,nordic/NB-INS-01:250`
coalition id, and three enabled peer confirmation buttons (not a screenshot of
the peer popup itself). The live rows below were observed on the current
deployment:

| Claim | Evidence |
|---|---|
| 228/228 unit tests | `npm test`: package `tests 48 / pass 48`, then workspace `tests 180 / pass 180` |
| 19/19 E2E tests | `npm run test:e2e`: `tests 19 / pass 19 / fail 0` (local four-origin Chromium rehearsal; includes receipt-to-write tamper detection, in-flight reset lock, ledger rerender/cancel recovery, four-origin Reset Demo and repeat-run restoration) |
| `verify-spec: 4 app(s) OK` | `npm run verify:spec` for the local target and `node scripts/verify-spec.mjs --target prod` for the production artifact build |
| Partner check | `node vendor/agentic-web/scripts/check_partner.mjs <network> --origin https://coldrelay-desk.pages.dev` printed `OK` for Nordic, Meridian, and CryoRoute on the current `68ab78f` deployment |
| Desk bridge leak closed | On `68ab78f`, live headless Chromium from `https://nordic-biovault.pages.dev` opening the desk bridge: `catalog: []`, `get_desk_state` rejected with `Action is not exposed to this caller.`, no page errors |
| Receipt-write binding live | On `68ab78f`, live desk commit then `peerWrites[0].args.units = 1` in `coldrelay.desk.v1`, reload: badge `✕ Receipt tampered: peer write does not match signed receipt`, all 3 `.peer-button`s disabled, coalition id quote-free |
| `/mcp` params validation | On `68ab78f`, live `POST https://nordic-biovault.pages.dev/mcp` with `"params": "bad"` returned `{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Invalid params"}}` |
| Peer Worker security headers | On `68ab78f`, live `HEAD /api/sealed-offers` on `nordic-biovault.pages.dev` returned `405` with `Allow: GET`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`; `POST /mcp` `initialize` returned `200`, non-JSON `text/plain` `POST /mcp` returned `415`, unsupported `MCP-Protocol-Version` and empty `id` returned `400`, and `GET /mcp/subpath` returned `404 application/json`; `/_worker.js` returned `404 application/json` on all three peers |
| Sealed floors | Live cross-origin `Origin: https://evil.example` received `403` on Nordic (`/api/sealed-offers`), Meridian (`/api/sealed-offers`), and CryoRoute (`/api/sealed-routes`); local peer tests cover same-origin edge floor gates, 404-only local fallback, and floor-free public `/mcp` catalog/lane responses |
| Desk & bridge headers | On `68ab78f`, live `https://coldrelay-desk.pages.dev/` returned `X-Frame-Options: DENY`, HSTS, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, CSP with `frame-src 'self' https://nordic-biovault.pages.dev https://meridian-pharmahub.pages.dev https://cryoroute-carrier.pages.dev` and `frame-ancestors 'none'`, and `404` for an unknown path; `https://nordic-biovault.pages.dev/bridge/action-bridge` returned no `X-Frame-Options` and `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'`; the desk bridge is anti-framed with `X-Frame-Options: DENY` |
| Responsive pages | On `68ab78f`, live headless Chromium on `https://coldrelay-desk.pages.dev` at `1440x900` and `390x844`: `scrollWidth <= innerWidth` with zero console/page errors, plus local E2E checks across all four origins |
| Demo labels | On `68ab78f`, live headless Chromium on `https://coldrelay-desk.pages.dev`: `● openFDA Live`, `$4,199.06` Nash winner, collapsed `Show 33 dominated options`, verified local ECDSA receipt with three enabled peer buttons, preset/rogue lockout during federation, and live ledger re-render/cancel recovery; all four gallery PNGs recaptured there |

## Demo video script

A shot list against `https://coldrelay-desk.pages.dev` that ends at 1:55. The
challenge page asks for a video under two minutes that shows the project running
in a web browser and includes the entrant explaining the project, which it says
must not be AI generated; the video must be public on YouTube. Read the narration
yourself.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:08 | The top of the desk: presets, the Rogue Peer Red-Team chip, the Zero-Key badge | This is ColdRelay: four independent websites that exchange sealed offers and settle a split-lot coalition in your browser. No API key, no central backend or database. |
| 0:08–0:22 | Mandate Vault: Insulin, 400 units, 2-8°C, and the `● openFDA Live` box, then the sly_data Privacy Lock | In this Zero-Key flow, the clinic's mandate stays on this page. Budget, shelf-life floor and patient note are private data. The Privacy Lock shows what never leaves this origin, and the one short line that does go to each supplier. The FDA box is a live query. |
| 0:22–0:42 | Run Coalition Arbiter (Zero-Key Live), then the three consent cards, each naming its `*.pages.dev` origin: Allow | Run the arbiter. Before anything is sent, each supplier asks on a consent card. Allow, and the workbench calls the real site through a sandboxed bridge. |
| 0:42–0:58 | Pareto Frontier: Nash winner against best solo, `nordic + meridian via CR-MILKRUN-28` | The Nash winner splits the order across two hubs on one milk-run: $4,199.06 landed, 67 days of shelf life, $1,388.92 cheaper and 20 days fresher than the best single supplier. The frontier also shows a $4,099.06 economy milk-run that is cheaper but slower and less thermally safe. |
| 0:58–1:12 | Commit Coalition Hold, the review dialog, Commit the hold, then the Receipt Ledger | Commit. The desk seals a SHA-256 digest in the browser with an ephemeral P-256 key — a self-signed local integrity receipt that anyone with state access could re-sign, not an authenticity proof or peer countersignature — and verifies it in the ledger. |
| 1:12–1:28 | Nordic BioVault · Confirm Hold, Open Nordic BioVault, the popup on `nordic-biovault.pages.dev`, Place this hold | Every write finishes on the supplier's own site. Nordic checks the hold and returns its own code. Meridian and the carrier work the same way. |
| 1:28–1:48 | Reset Demo, Rogue Peer Red-Team: ON, run again, then the `✓ Rogue peer neutralized` banner | Now the simulation. Reset Demo restores the desk and all three peer demo origins. The workbench locally injects a rogue-style bid at a dollar fifty a unit, with prompt-injection text buried in the lot. Deterministic gates reject declared-constraint violations, but do not attest supplier honesty; the injection is inert text, and the verified coalition still wins. |
| 1:48–1:55 | Ask ColdRelay Desk: Connect with Otari, Connect with OpenRouter | Prefer to just ask? Bring an Otari or OpenRouter key and the same tools run through the assistant; peer request text is rewritten to the sanitized line before contact. |

- The numbers are those of the Insulin preset with the default mandate; a judge who repeats the run after Reset Demo sees the same: `$4,199.06` winner, `$4,099.06` economy point, and `$1,388.92` vs-solo delta.
- Click Reset Demo first, and let the FDA box reach `● openFDA Live` before recording; it reads `FDA baseline (offline)` until `api.fda.gov` answers.
- The consent card is the runtime's: the peer window opens only after its own Open prompt, a second click at 1:12.
- After upload, replace `[YOUTUBE_DEMO_URL]` in the Devpost copy; replace
  `[DEVPOST_TEAM_NAME]` in the proposed upstream row with the confirmed team name.

## Upstream agentic-websites row

ColdRelay Desk is already listed. [PR #185](https://github.com/cognizant-ai-labs/agentic-web/pull/185)
added the row to [docs/agentic_websites.md](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md)
and was merged on 2026-12-10, so do not append a second row. Its URL and agent
link match HEAD. The **DevPost Team** cell is the remaining human fill-in: replace
`[DEVPOST_TEAM_NAME]` in the proposed row with the entrant's confirmed team name.
The merged row carries `farhantanvir277`, the value PR #185 submitted. Its shorter marketing
description predates the clarified rogue-simulation and receipt-boundary language.
If you open a follow-up PR for the team cell, update the row to this accurate form
at the same time:

```text
|https://coldrelay-desk.pages.dev/|ColdRelay Desk| Four-origin Open Agentic Web (MVP Profile 0.3) Multi-Party, Multi-Issue Coalition Arbiter for medical cold-chain procurement (zero-key workbench + optional Otari/BYOK assistant): grounds SKUs against U.S. FDA Drug Shortages & NDC records (`api.fda.gov`), keeps clinic budget caps, shelf-life floors, weights, and patient cohort notes out of peer requests in `sly_data`, calls three peer origins after `<140`-char consent cards (`https://nordic-biovault.pages.dev/`, `https://meridian-pharmahub.pages.dev/`, `https://cryoroute-carrier.pages.dev/` — each serving sealed reserves only through same-origin Cloudflare Pages edge Worker bridge fetches and exposing public read-only stateless POST JSON-RPC `/mcp`, no SSE), rewrites Flow 2 peer consent/session request text to the same sanitized line, solves 4D Pareto trade-offs with a cost-weighted `(2·wCost):1` bilateral price split and a 1:1 aggregate buyer-vs-coalition Nash score across 1- and 2-hub coalitions behind fail-closed bounded search and ten rejection reasons, includes a 1-click local Zero-Key rogue-peer simulation whose injected prompt text stays inert data, seals browser-local WebCrypto SHA-256 + ephemeral self-signed ECDSA P-256 integrity receipts (not peer-countersigned or an authenticity proof), and confirms each hold/dispatch in a window on that peer's own origin. Ships `@open-agentic/multi-arbiter` (zero-dependency TypeScript/ESM). Open source (MIT): https://github.com/armageden/coldrelay | [DEVPOST_TEAM_NAME] | [Link](https://coldrelay-desk.pages.dev/coldrelay_desk.network.json) |
```

Then open a one-line follow-up PR. Skip the first two lines if the fork is still
cloned:

```bash
gh repo clone armageden/agentic-web
cd agentic-web
git fetch https://github.com/cognizant-ai-labs/agentic-web.git main
git checkout -B update-coldrelay-team FETCH_HEAD
# Replace the one existing ColdRelay row in docs/agentic_websites.md with the row
# above, replacing [DEVPOST_TEAM_NAME] with the confirmed team name. Exactly one line may change.
git diff --stat
git commit -am "Update the ColdRelay Desk row"
git push -u origin update-coldrelay-team
gh pr create --repo cognizant-ai-labs/agentic-web --base main --head armageden:update-coldrelay-team \
  --title "Update the ColdRelay Desk row" \
  --body "Corrects the DevPost Team cell and clarifies the rogue-simulation and receipt-boundary language on the existing ColdRelay Desk row (added in #185)."
```

## Change Impact

- **Hits:** nothing runs from this page. The copy quotes the demo numbers
  (`$4,199.06`, `$4,099.06`, `−$1,388.92`, `+20 d`), the gate names and UI labels of `apps/coldrelay-desk`,
  the counts from `npm test` and `npm run test:e2e`, and the screenshots under
  `assets/screenshots`, so a change there dates the copy. The desk and peer tests
  also pin carrier-origin validation, public-read allowlists, immutable confirmed
  writes, peer list-price ceilings, and receipt-button lockout. The Flow 2 result
  it cites is produced by `scripts/smoke-flow2.mjs`.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the Devpost submission, the YouTube demo, and the
  Agentic Websites table in `cognizant-ai-labs/agentic-web`.

## See

- Live LLM smoke test: [Deploy to Cloudflare Pages](./deploy-cloudflare.md)
- Local build and rehearsal: [Build & Verify](./build-and-verify.md)
- Solver, gates and receipts: [Multi-Arbiter](../02-multi-arbiter/00-overview.md)
- Architecture and origin framing: [Architecture overview](../01-architecture/00-overview.md)
