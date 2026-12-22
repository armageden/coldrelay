---
description: Hackathon submission pack: human pre-submit checklist, paste-ready Devpost copy, demo video script, evidence, and verifier commands.
universe: live
covers:
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/src/lib/zero-key-runner.ts
  - apps/coldrelay-desk/src/lib/rogue-peer.ts
  - apps/coldrelay-desk/index.html
  - packages/multi-arbiter/tests/solver.test.ts
  - tests/*.test.mjs
  - apps/*/tests/*.test.mjs
  - tests/e2e/cross-origin.test.mjs
  - scripts/verify-submission.mjs
  - scripts/capture-screenshots.mjs
last_verified: 2026-12-19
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
- [ ] Upload the five screenshots in `assets/screenshots/` to Devpost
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

**Elevator pitch.** ColdRelay is a four-origin Open Agentic Web demo where a clinic's buyer workbench negotiates a split-lot medical cold-chain order with two independent biologic hubs and one carrier — in the browser, with no API key and no central broker. Each supplier consents on its own origin, the clinic's budget and patient context stay on the desk, a 4D Pareto and Nash-style coalition arbiter finds a split that beats the best single hub by 24.9%, and every irreversible hold is confirmed on that supplier's own website.

**Try it (90 seconds, no API key):** [coldrelay-desk.pages.dev](https://coldrelay-desk.pages.dev)

1. Keep the Insulin preset (400 units, 2–8°C) and click *Run Coalition Arbiter (Zero-Key Live)*.
2. Allow the three consent cards: Nordic BioVault, Meridian PharmaHub, CryoRoute Carrier.
3. Read the winner: $4,199.06 landed, 67 d shelf-life, $1,388.92 cheaper (24.9%) and +20 d fresher than the best solo hub. The $4,099.06 economy point is the cheaper, slower frontier alternative.
4. Click *Commit Coalition Hold*, then confirm each hold in its window on the supplier's own site.

**Problem.** Clinics and NGO pharmacies discard temperature-sensitive biologics near expiry while neighbouring clinics face stockouts. No single supplier covers an urgent shortfall alone; unit cost trades off against delivered shelf-life, transit time, and thermal safety; and a clinic will not upload budget ceilings or patient context to a central broker, just as suppliers do not want to expose reserve floors broadly to buyers or rivals.

**What happens.**

- The clinic's budget, minimum shelf-life, preference weights, and patient cohort note stay in `sly_data` on the desk; each consent card carries only a short sanitized request line.
- After consent, the desk calls three independent origins on the Open Agentic Web action bridge: `nordic-biovault.pages.dev`, `meridian-pharmahub.pages.dev`, and `cryoroute-carrier.pages.dev`.
- `@open-agentic/multi-arbiter` applies ten fail-closed gates, solves solo and split-lot coalitions across four objectives, and returns the 4D Pareto frontier with the Nash-style pick.
- The desk seals a browser-local WebCrypto SHA-256 + ephemeral ECDSA P-256 integrity receipt; each hold (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`) is confirmed in a window on the peer's own origin.

**Open Agentic Web fit.** Each origin serves a public agent manifest and network JSON (`/coldrelay_desk.network.json`), a browser runtime, and a cross-origin action bridge; buyer-private fields use `sly_data`, all three peers expose a public, CORS-enabled, read-only stateless POST JSON-RPC `/mcp` endpoint for catalogs and lanes with zero reserve floors, and each peer edge worker signs confirmed hold/dispatch attestations with its own Ed25519 key (`/.well-known/coldrelay-signing-key.json`). ColdRelay Desk is listed in the upstream `agentic-websites` table (PR #185, merged 2026-12-10), and the zero-dependency solver ships in the repo as `@open-agentic/multi-arbiter` (MIT).

**The arbiter.** The frontier spans landed cost, delivered shelf-life, transit time, and thermal safety margin. The Nash-style pick is a 1:1 buyer-vs-coalition score (buyer utility × coalition surplus), not a multi-party Nash product. Search is bounded and heuristic (10% unit steps, lot caps, budget boundaries; all integer splits for 32 units or fewer), not an exhaustive global optimum. A solve is infeasible unless at least one coalition clears all ten gates.

**Impact and reuse.** On the Insulin preset the coalition saves $1,388.92 (24.9%) and delivers 20 extra days of shelf-life versus the best single hub while replacing two trips with one milk-run. The reusable solver, public `/mcp` endpoints, and MIT license let other procurement or logistics sites adopt the same broker-free negotiation layer; the next step is a pilot with a clinic network or group purchasing organization.

**Scope & limitations.** Desk receipts are local self-signed integrity proofs with a 1-click `+1¢` tamper test and portable floor-free JSON export; production peer confirmations also carry edge-signed Ed25519 attestations verified against each peer's `/.well-known/coldrelay-signing-key.json` (origin authenticity, not a distributed stock lock across two browsers). Reserve floors are demo fixtures; "sealed" describes a browser boundary, not cryptographic secrecy. Deterministic gates check declared constraints and do not attest supplier honesty; peer content is untrusted. In the optional BYOK Flow 2, the chosen provider receives chat, tool calls, and mandate values, while peer reads are sanitized.

**Demo video:** [YOUTUBE_DEMO_URL]
**Screenshots:** attached (workbench, consent card, peer write window, receipt ledger, mobile).
**Open source (MIT):** https://github.com/armageden/coldrelay
**Team:** farhantanvir277
```

## Submission evidence

Repo-only evidence (not part of the Devpost paste block):

- `npm run verify:submission` parses the Devpost block above, checks all five
  screenshot files for exact viewport dimensions, runs `ffprobe` on the demo
  video (duration 15–120s with audio and video streams), and validates the Otari
  email/feedback environment fields. It exits `1` until every human step is done.
- `npm test` runs the unit suites: `@open-agentic/multi-arbiter` (48 tests) and
  the workspace suites, including `apps/coldrelay-desk/tests/ui-polish.test.mjs`
  (cold-chain manifest fonts, storage-band gauge, chart marks),
  `tests/verify-submission.test.mjs`, `tests/capture-screenshots.test.mjs`, and
  `tests/package-metadata.test.mjs`.
- `npm run build:all && npm run test:e2e` runs the four-origin Chromium suite,
  now including first-load guidance, assistant collapse/open, keyboard help,
  the cold-chain manifest labels, ledger status/button copy, honest rogue-bid
  banner, and the existing zero-overflow layouts at 390×844 and 1440×900.
- `npm run docs:check` and `npm run docs:diff` enforce the docs contract and line
  budget; `node scripts/verify-spec.mjs --target prod` verifies the production
  artifact build.
- The four origins were rebuilt and deployed from commit `9187455`. Post-deploy
  live checks passed: all three partner checks `OK`, `node scripts/capture-screenshots.mjs`
  recaptured the five screenshots from production with the cold-chain manifest
  workbench while asserting the live `$4,199.06` / `$1,388.92` / `+20 d` flow,
  roots returned `200` with `404` for unknown paths, desk CSP kept exact-peer
  `frame-src`, `/mcp` initialize returned `200`, and a cross-origin sealed GET
  returned `403`.
- Flow 2 status: passed live against `https://coldrelay-desk.pages.dev` via
  Token Harbor (`https://tokenharbor.ai/v1`, `deepseek-v4.1-flash:free`) on
  2026-12-22 (`ok: true`, all 3 peer consents sanitized under 140 chars,
  `reviewTotal: "$4,199.06"`, verified receipt, 3 peer confirm buttons, zero
  page/ColdRelay CORS/CSP errors). Default Otari router test and feedback remain
  pending an Otari key.

## Demo video script

Under two minutes, public on YouTube, entrant's own voice (no AI/TTS). Record
against `https://coldrelay-desk.pages.dev` after Reset Demo and wait for
`openFDA Live`. Target 100–105 seconds.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:08 | The desk top: hero, presets, Zero-Key badge | A clinic needs 400 units of insulin. No single supplier has enough stock and shelf-life. ColdRelay settles the order across four independent websites — in this browser, with no API key and no central broker. |
| 0:08–0:24 | Mandate Vault: openFDA Live box, Private mandate panel | The clinic's budget, shelf-life floor, weights, and patient note stay in this vault. The only thing that leaves the desk is a short sanitized request line — here is exactly what each supplier sees. This panel is live FDA Drug Shortages data. |
| 0:24–0:38 | Run Coalition Arbiter → three consent cards | Run the coalition arbiter. Each supplier is asked on its own origin through the Open Agentic Web runtime. Allow Nordic BioVault, allow Meridian PharmaHub, allow CryoRoute Carrier. |
| 0:38–0:58 | Pareto Frontier chart and breakdown | The solver compares solo and split-lot coalitions across cost, shelf-life, transit time, and thermal margin. The winner: 250 units from Nordic and 150 from Meridian on one milk-run. $4,199.06 landed — $1,388.92, or 24.9%, cheaper than the best single hub, with 20 more days of shelf-life. The $4,099.06 point is the cheaper, slower trade-off on the frontier. |
| 0:58–1:10 | Commit dialog → Receipt Ledger | Commit the hold. The desk seals a SHA-256 digest with an ephemeral P-256 key as a local integrity receipt and verifies it. |
| 1:10–1:28 | Peer write window on nordic-biovault.pages.dev, then Meridian and CryoRoute | No write happens on the desk. Each hold opens in a confirmation window on the supplier's own site, with its own confirmation and its own reference code. |
| 1:28–1:42 | Back on the desk, close | The same tools can also run through an LLM assistant with your own key; zero-key mode runs them deterministically. ColdRelay is MIT-licensed and the arbiter is a reusable package. That's the Open Agentic Web: independent sites, negotiating in the browser. |

Notes:

- The numbers are the Insulin preset with the default mandate; after Reset Demo
  a judge repeating the run sees `$4,199.06`, `$4,099.06`, and `$1,388.92` vs solo.
- Do not lead with the rogue-bid simulation in the video; it is a secondary
  deterministic-gate demo, not a live malicious-peer defense.
- Keep the voice track audible and the screen recording legible; judges are not
  required to watch past two minutes.

## Upstream agentic-websites row

ColdRelay Desk is already listed in the upstream `agentic-websites` table
(PR #185, merged 2026-12-10) with team value `farhantanvir277`; do not add a
second row. The merged row's shorter description predates the clarified
rogue-bid and receipt-boundary language. If you open a follow-up PR to update
the description, keep exactly one line changed and use the current description
from the last merged commit's diff rather than adding a duplicate row.

## Change Impact

- **Hits:** nothing runs from this page. The copy quotes the demo numbers
  (`$4,199.06`, `$4,099.06`, `−$1,388.92`, `+20 d`), UI labels, screenshot
  filenames, test counts, and the scripts `scripts/verify-submission.mjs` and
  `scripts/capture-screenshots.mjs`, so changes there date this doc.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the Devpost submission, the YouTube demo, and the
  Agentic Websites table in `cognizant-ai-labs/agentic-web`.

## See

- Deploy and live smoke tests: [Deploy to Cloudflare Pages](./deploy-cloudflare.md)
- Local build and rehearsal: [Build & Verify](./build-and-verify.md)
- Solver, gates and receipts: [Multi-Arbiter](../02-multi-arbiter/00-overview.md)
- Architecture and origin framing: [Architecture overview](../01-architecture/00-overview.md)
- Desk UI: [Desk UI](../01-architecture/desk-ui.md)
