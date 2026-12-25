---
description: Hackathon submission pack: human pre-submit checklist, paste-ready Devpost copy, demo video script, evidence, and verifier commands.
universe: live
covers:
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/src/lib/zero-key-runner.ts
  - apps/coldrelay-desk/index.html
  - packages/multi-arbiter/tests/solver.test.ts
  - tests/*.test.mjs
  - apps/*/tests/*.test.mjs
  - tests/e2e/cross-origin.test.mjs
  - scripts/verify-submission.mjs
  - scripts/capture-screenshots.mjs
last_verified: 2026-12-25
---

**Back:** [00-overview](./00-overview.md)

# Submit ColdRelay to the hackathon

What the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/)
needs from this repository, in order: a human-narrated public YouTube video, the
Devpost copy, the screenshots, the Otari account fields, and the verified
submission bundle. The deadline on the challenge page is January 11, 2027,
8:00am PST. Submit early; do not wait for the deadline.

## Contents

- [Pre-submit human checklist](#pre-submit-human-checklist)
- [Devpost copy](#devpost-copy)
- [Submission evidence](#submission-evidence)
- [Demo video script](#demo-video-script)
- [Upstream agentic-websites row](#upstream-agentic-websites-row)
- [Change Impact](#change-impact)
- [See](#see)

## Pre-submit human checklist

- [x] Redeployed all four Cloudflare Pages origins from commit `8df03aa` on
      2026-12-25 with the latest Phase 1 and Phase 2 changes, and updated the
      deployment notes in this file and
      [Deploy to Cloudflare Pages](./deploy-cloudflare.md).
- [ ] Record a **human-narrated** demo video under two minutes (target 100–105s,
      1080p) showing the live browser flow. Use the entrant's own voice; no
      AI/TTS narration. Follow the script below.
- [ ] Upload the video as **public** on YouTube; replace every
      `[YOUTUBE_DEMO_URL]` in this file and `README.md` with its public link,
      then check the link plays in a private/incognito window.
- [ ] Put the final narrated MP4 at `assets/demo/coldrelay-demo.mp4` (replacing
      the silent reference cut).
- [ ] Complete the **Otari account fields** in the Devpost form: your Otari
      account email, one real problem you faced while using Otari, and one
      concrete improvement suggestion. When running the verifier, pass them as
      `COLDRELAY_OTARI_EMAIL` and `COLDRELAY_OTARI_FEEDBACK` (never write them
      into the repo).
- [ ] Recapture the five production screenshots with
      `npm run capture:screenshots`, then upload them to Devpost
      (`01-pareto-workbench.png`, `02-consent-card.png`,
      `03-peer-write-window.png`, `04-receipt-ledger.png`,
      `05-mobile-390.png`).
- [ ] Run the verifier and require exit `0`:
      `COLDRELAY_OTARI_EMAIL=you@example.com COLDRELAY_OTARI_FEEDBACK='...' npm run verify:submission`.
- [ ] Submit on Devpost, then re-open the submission page in a logged-out
      browser to confirm the live URL, public video link, screenshots, and
      repository link all work.

## Devpost copy

Paste this block into the Devpost text description after the checklist is done:

```markdown
## ColdRelay: four independent websites negotiate a cold-chain order in your browser

**Elevator pitch.** ColdRelay is a four-origin Open Agentic Web product where a clinic's buyer workbench negotiates one split-lot medical cold-chain order with two independent biologic hubs and one carrier — entirely inside the visitor's browser, with no central broker, no central database, and no API key required to run live. Each supplier consents on its own origin, the clinic's budget and patient context stay on the desk, a 4D Pareto and Nash-style coalition arbiter finds a split that beats the best single hub by 24.9%, and every irreversible hold or dispatch is confirmed on that supplier's own website with two layers of verifiable proof.

**Try it (90 seconds, no API key):** [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev)

1. Keep the Insulin preset (400 units, 2–8°C) and watch the Mandate Vault load live **openFDA Drug Shortages** plus the weekly **CMS Medicaid NADAC** acquisition-cost benchmark from `data.medicaid.gov` — on Insulin, the live federal retail reference (`$6.09 / ML`, effective `2026-12-23`) appears right beside ColdRelay's settled per-unit landed price.
2. Click *Run Coalition Arbiter (Zero-Key Live)* and allow the three consent cards: Nordic BioVault, Meridian PharmaHub, CryoRoute Carrier.
3. Read the winner: `nordic + meridian` via `CR-MILKRUN-28` at **$4,199.06** landed, 67 d shelf-life — **$1,388.92 (24.9%) cheaper** and **+20 d fresher** than the best solo hub, with the **Best solo** diamond and live CMS Medicaid NADAC reference beside the winning split breakdown (`250× NB-INS-01 + 150× MP-INS-01`). The `$4,099.06` point is the cheaper, slower frontier trade-off.
4. Click *Commit Coalition Hold*, then confirm each write in its real peer-origin window showing its `Supplier origin` header strip. Verify the local WebCrypto ECDSA P-256 receipt and all three peer-bound **Ed25519** badges (`Ed25519 signed · <peer>.pages.dev (<keyId>)`), run the **+1¢ tamper test**, and download the offline-verifiable proof JSON.

**The impact.** Clinics and NGO pharmacies discard temperature-sensitive biologics near expiry while neighbouring clinics face stockouts. No single supplier covers an urgent shortfall alone; landed cost trades off against delivered shelf-life, transit time, and thermal safety; and a clinic will not upload budget ceilings or patient context to a central broker. ColdRelay proves a different architecture: independent supplier origins negotiate directly in the buyer's browser, grounded in real U.S. federal shortage and price benchmarks, and settle only after the buyer approves each peer's own hold or dispatch.

**What happens.**

- Buyer `sly_data` — budget, minimum shelf-life, preference weights, patient note — stays on the desk; each peer receives only a short sanitized request line, and each consent card names the exact peer origin.
- After consent, the desk calls three independent origins on the Open Agentic Web action bridge: `nordic-biovault.pages.dev`, `meridian-pharmahub.pages.dev`, and `cryoroute-carrier.pages.dev`.
- Two live U.S. federal datasets ground market context: **openFDA Drug Shortages / NDC** records and the weekly **CMS Medicaid NADAC** pharmacy acquisition-cost file (`data.medicaid.gov`, with exact CMS pricing units and effective dates; hospital-only biologics and vaccines return an honest "not listed in retail Medicaid NADAC" note rather than a fabricated number).
- `@open-agentic/multi-arbiter` applies ten fail-closed gates, solves solo and split-lot coalitions across cost, shelf-life, transit, and thermal margin, and returns a 4D Pareto frontier with a Nash-style 1:1 buyer-vs-coalition pick.
- The desk seals a browser-local WebCrypto SHA-256 + ephemeral ECDSA P-256 receipt. Each peer window runs on the supplier's own origin, shows a prominent `Supplier origin: https://…` identity strip, and signs confirmed holds/dispatches with its own **Ed25519** edge key.
- Verification binds each peer attestation to `keyId`, `mandateHash`, lot/leg, units, and cent-exact totals; a **+1¢ tamper test** rejects the receipt immediately, and **Download Proof JSON** embeds peer public JWKs for offline verification.

**Open Agentic Web fit.** Each origin serves a public agent manifest and network JSON (`/coldrelay_desk.network.json`), a browser runtime, and a cross-origin action bridge; buyer-private fields use `sly_data`; all three peers expose a public, CORS-enabled, read-only, stateless POST JSON-RPC `/mcp` endpoint for catalogs and lanes with zero reserve floors; and each peer edge worker publishes its Ed25519 public JWK at `/.well-known/coldrelay-signing-key.json`. ColdRelay Desk is listed at row 118 of the upstream `docs/agentic_websites.md` table (PR #185, merged 2026-12-10), and the zero-dependency solver ships in the repo as `@open-agentic/multi-arbiter` (MIT).

**The arbiter and reusable community tooling.** The frontier spans landed cost, delivered shelf-life, transit time, and thermal safety margin; the price split is cost-weighted `(2·wCost):1`; the Nash-style pick is a 1:1 buyer-vs-coalition score (buyer utility × coalition surplus), not a multi-party Nash product. `@open-agentic/multi-arbiter` is catalog-agnostic: `options.catalog` accepts custom non-pharma SKU definitions for freight, perishables, and capacity markets while preserving the 4D Pareto frontier, fail-closed gates, receipt verification, and Ed25519 verification. All three peer origins also answer public `/mcp` catalog and lane reads.

**Proof and verification.** Verified on the Insulin preset: **$4,199.06** landed, **$1,388.92** (24.9%) cheaper than the $5,587.98 best solo hub, **+20 d** shelf-life, and the `$4,099.06` economy frontier point. The repository runs **56 package tests + 241 workspace tests = 297 unit tests** and **20 cross-origin Playwright E2E tests** covering consent decline, split-lot Pareto, peer write windows, bound Ed25519 badges, tamper invalidation, stale versions, reset/replay, mobile 390×844 zero-overflow, desktop 1440×900 layout, and live federal signal focus behavior.

**Scope & Trust Boundaries (honest limitations).** ColdRelay is an open reference architecture for broker-free multi-party procurement demonstrated under live federal cold-chain shortage and price benchmarks; its catalog-agnostic `@open-agentic/multi-arbiter` package generalizes to multi-vendor freight, perishables, and capacity markets. The Pareto search is a bounded heuristic candidate set (10% unit steps, lot caps, budget boundaries; all integer splits for 32 units or fewer), not an exhaustive global optimum. Supplier inventories, lanes, reserve floors, and demo holds are fixtures in public repository data or browser `localStorage`; "sealed" describes a browser boundary, not cryptographic secrecy. Peer Cloudflare Pages Workers are stateless with no user database, so `/api/sealed-offers` and `/api/sign-attestation` are gated by browser fetch metadata (`Sec-Fetch-Site: same-origin` + `X-ColdRelay-Bridge: 1`), which blocks cross-site browser pages but not a non-browser HTTP client that forges headers. The local ECDSA P-256 receipt is a self-signed integrity proof; Ed25519 attestations demonstrate origin-scoped edge signing and binding verification, not a notarized distributed stock lock across two browsers. Deterministic gates check declared constraints and do not attest supplier honesty; peer content is untrusted. In optional BYOK Flow 2, the chosen provider receives chat, tool calls, and mandate values while peer reads are sanitized; a peer can infer `wCost` from the accepted price against its own range. openFDA and CMS NADAC are informational signals, not clinical guidance or available stock.

**Demo video:** [YOUTUBE_DEMO_URL]
**Screenshots:** attached (workbench with KPI, Best solo diamond, split breakdown and CMS NADAC; consent card with federal signals; peer-origin write window with origin strip; receipt ledger with three bound Ed25519 badges; mobile 390).
**Open source (MIT):** https://github.com/armageden/coldrelay
**Team:** farhantanvir277
```

## Submission evidence

Repo-only evidence (not part of the Devpost paste block):

- `npm run verify:submission` parses the Devpost block above, checks all five
  screenshot files for exact viewport dimensions, runs `ffprobe` on the demo
  video (duration 15–120s with audio and video streams), and validates the Otari
  email/feedback environment fields. It exits `1` until every human step is done;
  the only remaining pre-submit errors are the `[YOUTUBE_DEMO_URL]` placeholder,
  the silent reference MP4, and the two `COLDRELAY_OTARI_*` fields.
- `npm test` runs **56 package tests** in `@open-agentic/multi-arbiter` plus
  **241 workspace tests** = **297 unit tests total**, including
  `apps/coldrelay-desk/tests/ui-polish.test.mjs` (cold-chain manifest fonts,
  storage-band gauge, chart marks), `apps/coldrelay-desk/tests/ux-polish.test.mjs`
  (desktop scroll-back, infeasible status/order, Best solo diamond, mobile
  stage-first/tap targets, Optional BYOK badge, typography), `tests/desk-p0-fixes.test.mjs`,
  `tests/verify-submission.test.mjs`, `tests/capture-screenshots.test.mjs`, and
  `tests/package-metadata.test.mjs`.
- `npm run build:all && npm run test:e2e` runs the **20 four-origin Playwright
  E2E tests**, including first-load guidance, Zero-Key consent flow, the full
  split-lot Pareto result, three peer write windows, bound Ed25519 badges, tamper
  invalidation, `$100` fail-closed behavior, mobile/desktop zero-overflow layouts,
  and live openFDA/CMS NADAC/focus behavior.
- `npm run docs:check` and `npm run docs:diff` enforce the docs contract and line
  budget; `node scripts/verify-spec.mjs --target prod` verifies the production
  artifact build.
- Deployment record: all four origins were rebuilt and deployed from commit
  `8df03aa` on `master` on 2026-12-25. Production parity checks passed: four
  origins `200`, three signing-key endpoints `200`, three `/mcp` initialize +
  tools/list `200`, desk assets byte-identical to `apps/coldrelay-desk/dist/`,
  live nordic-biovault.pages.dev/bridge/write-window.js includes
  `.peer-origin-strip`, upstream conformance/check_site.mjs returned `PASS`
  with 27 non-key checks, and `npm run capture:screenshots` recaptured all five
  exact-size PNGs into `assets/screenshots/` (`$4,199.06` / `$1,388.92` /
  `+20 d`).
- Flow 2 status: passed live against `https://coldrelay-desk.pages.dev` via
  Token Harbor (`https://tokenharbor.ai/v1`, `deepseek-v4.1-flash:free`) on
  2026-12-22 (`ok: true`, all 3 peer consents sanitized under 140 chars,
  `reviewTotal: "$4,199.06"`, verified receipt, 3 peer confirm buttons, zero
  page/ColdRelay CORS/CSP errors). Default Otari router test and feedback remain
  pending an Otari key.

## Demo video script

Under two minutes, public on YouTube, entrant's own voice (no AI/TTS). Record
against `https://coldrelay-desk.pages.dev` after `Reset Demo`, wait for
`openFDA Live` and `CMS NADAC Live`, and keep the browser URL bar visible during
peer writes. Target 100–105 seconds.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:08 | Desk top: hero, presets, Zero-Key badge | A clinic needs 400 units of insulin. No single supplier has enough stock and shelf-life. ColdRelay settles the order across four independent websites — in this browser, with no API key and no central broker. |
| 0:08–0:22 | Mandate Vault: live openFDA Drug Shortages and live CMS Medicaid NADAC signal, then Private mandate panel | Two live U.S. federal datasets ground this workbench: FDA Drug Shortages and the weekly CMS Medicaid NADAC pharmacy acquisition cost — on insulin, $6.09 per millilitre, effective December 23. The clinic's budget, shelf-life floor, weights, and patient note stay private on this desk; each supplier sees only one short sanitized request. |
| 0:22–0:36 | Run Coalition Arbiter → three consent cards | Run the coalition arbiter. Each supplier is asked on its own origin through the Open Agentic Web runtime. Allow Nordic BioVault, allow Meridian PharmaHub, allow CryoRoute Carrier. |
| 0:36–0:58 | Pareto Frontier: KPI strip, chart with Best solo diamond, winning split breakdown, CMS NADAC reference line | The solver compares solo and split-lot coalitions across cost, shelf-life, transit time, and thermal margin. The winner: 250 units from Nordic and 150 from Meridian on one milk-run — $4,199.06 landed, $1,388.92 or 24.9% cheaper than the best solo hub, and 20 more days of shelf-life. The Best solo diamond and live CMS Medicaid NADAC reference sit right beside the winning split. The $4,099.06 point is the cheaper, slower trade-off. |
| 0:58–1:14 | Commit dialog → Nordic write window on nordic-biovault.pages.dev with browser URL bar and Supplier origin header strip | Commit the hold. No write happens on the desk. Each hold opens in a confirmation window on the supplier's own site — the URL bar and Supplier origin header prove this is nordic-biovault.pages.dev, not the desk. |
| 1:14–1:28 | Receipt Ledger: verified local ECDSA P-256 receipt, three Ed25519 badges, +1¢ tamper button, Download Proof JSON | The local WebCrypto P-256 receipt verifies, and all three peer writes carry bound Ed25519 badges naming each peer origin and key id. Click +1¢ tamper and the receipt is rejected instantly; Download Proof JSON embeds the peer public keys for offline verification. |
| 1:28–1:40 | 10s live Flow 2/Otari or `/mcp` interop, then `@open-agentic/multi-arbiter` package view | The same tools run through an optional LLM or the public /mcp endpoints, and the catalog-agnostic MIT arbiter package generalizes to freight, perishables, and capacity markets. That's the Open Agentic Web: independent sites negotiating in the browser. |

Notes:

- The numbers are the Insulin preset with the default mandate; after Reset Demo
  a judge repeating the run sees `$4,199.06`, `$4,099.06`, and `$1,388.92` vs
  solo, with Best solo diamond and live CMS NADAC reference.
- Keep the voice track audible and the screen recording legible; judges are not
  required to watch past two minutes.

## Upstream agentic-websites row

ColdRelay Desk is listed at **row 118** of the upstream
docs/agentic_websites.md table (PR #185, merged 2026-12-10) with team value
`farhantanvir277`; PR #185 is already merged, so do not add a second row. If you
open a follow-up PR to update the description, change only row 118 and preserve
the existing row identity.

## Change Impact

- **Hits:** nothing runs from this page. The copy quotes the demo numbers
  (`$4,199.06`, `$4,099.06`, `−$1,388.92`, `+20 d`), UI labels, screenshot
  filenames, exact test counts, and the scripts `scripts/verify-submission.mjs`
  and `scripts/capture-screenshots.mjs`, so changes there date this doc.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the Devpost submission, the YouTube demo, and the
  Agentic Websites table in `cognizant-ai-labs/agentic-web`.

## See

- Deploy and live smoke tests: [Deploy to Cloudflare Pages](./deploy-cloudflare.md)
- Local build and rehearsal: [Build & Verify](./build-and-verify.md)
- Solver, gates and receipts: [Multi-Arbiter](../02-multi-arbiter/00-overview.md)
- Architecture and origin framing: [Architecture overview](../01-architecture/00-overview.md)
- Desk UI: [Desk UI](../01-architecture/desk-ui.md)
