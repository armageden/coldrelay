---
description: Hackathon submission pack: paste-ready Devpost copy, a demo video script, and the upstream agentic-websites row.
universe: live
last_verified: 2026-12-14
---

**Back:** [00-overview](./00-overview.md)

# Submit ColdRelay to the hackathon

What the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/)
needs from this repository, in three parts: the Devpost copy, the demo video
script, and the row in the upstream Agentic Websites table. The deadline on the
challenge page is January 11, 2027, 8:00am PST. Every count, URL and label here
was checked against the code, the test suites or the live origins; what was not
is marked `Unverified:`.

## Contents

- [Devpost copy](#devpost-copy)
- [Demo video script](#demo-video-script)
- [Upstream agentic-websites row](#upstream-agentic-websites-row)
- [Change Impact](#change-impact)
- [See](#see)

## Devpost copy

Paste the block as written, after filling one placeholder:

- `[YOUTUBE_DEMO_URL]`: the public YouTube link, once the video is uploaded.

Unverified: the live Flow 2 Token Harbor pass in the copy is a reported result, not
one re-run for this page, because it spends a provider key. Confirm it before
pasting; a pass prints a JSON summary and exits `0`:

```
COLDRELAY_LLM_KEY=<your-key> COLDRELAY_LLM_ROUTER=https://tokenharbor.ai/v1 \
COLDRELAY_LLM_MODEL=deepseek-v4.1-flash:free node scripts/smoke-flow2.mjs
```

Unverified: the `1-to-1` description of `agent-commerce-demo` follows
`docs/superpowers/specs/2026-12-06-coldrelay-design.md`; that repository's README
confirms a Python / Neuro-SAN arbiter that computes negotiated offers, and nothing
more specific about its parties.

```markdown
## ColdRelay: a four-origin coalition arbiter for medical cold-chain procurement

**Elevator pitch.** ColdRelay is an Open Agentic Web demo (MVP Profile 0.3) in which a clinic's buyer workbench asks two surplus-biologics hubs and one cold-chain carrier, each on its own live website, for sealed offers; solves a split-lot coalition that dominates any single-hub deal; and seals the settlement as a WebCrypto receipt the visitor confirms on each peer's own site. It runs in the browser with no API key.

**Problem.** Clinics, community health centers and NGO pharmacies discard temperature-sensitive biologics near expiry while neighbors face stockouts, and small clinics cannot afford dedicated refrigerated freight. No single supplier covers an urgent shortfall alone, unit cost trades off against delivered shelf-life, thermal margin and arrival time, and no clinic will upload budget ceilings or patient cohort urgency to a central broker, just as no supplier will expose private reserve floors to buyers or rivals.

**How it extends the arbiter.** Babak Hodjat's `agent-commerce-demo` runs a 1-to-1 arbiter in Python / Neuro-SAN that negotiates a single attribute, price. ColdRelay carries that idea into the Open Agentic Web as `@open-agentic/multi-arbiter` (MIT, zero dependencies): a 4D Pareto frontier over landed cost, delivered shelf-life, transit time and thermal margin; a 1:1 Nash bargaining winner over the feasible range, so a split across two suppliers is not penalized against a solo deal; four fail-closed gates (`THERMAL_BAND_MISMATCH`, `EXCURSION_EXCEEDED`, `SHELF_LIFE_EXPIRED`, `BUDGET_INSUFFICIENT`); and WebCrypto SHA-256 digests with ephemeral ECDSA P-256 receipt sealing and tamper detection.

**Live now.**

- Four live Cloudflare Pages origins: `coldrelay-desk.pages.dev` (buyer workbench), `nordic-biovault.pages.dev` and `meridian-pharmahub.pages.dev` (hubs), `cryoroute-carrier.pages.dev` (carrier).
- A public, CORS-enabled, read-only Streamable HTTP `/mcp` endpoint on all three peers (`get_hub_catalog` on the hubs, `get_carrier_lanes` on the carrier), serving catalogs and lanes with zero reserve floors.
- Live U.S. FDA grounding: the Mandate Vault queries the openFDA Drug Shortages API for the insulin SKU and the NDC Directory API for the others, and falls back to a verified baseline when offline.
- Rogue Peer Red-Team: one header toggle adds a malicious hub offering a $1.50/unit bait lot (4 d shelf-life, 6.5 h excursion) that carries a prompt-injection string; deterministic gates reject it fail-closed, the injection is treated as inert data, and the verified coalition still wins.
- A WebCrypto SHA-256 + ECDSA P-256 receipt (`ECDSA-P256-SHA256`) and, for every irreversible write, a confirmation window on the peer's own origin (`HOLD-NB-*`, `HOLD-MP-*`, `DISPATCH-CR-*`).

**Honest privacy claim.** Buyer `sly_data` (`maxBudgetUsd`, `minRemainingShelfLifeDays`, weights, `patientCohortNote`) never leaves `coldrelay-desk`; peers receive only a sanitized request under 140 characters, shown on a consent card before anything is sent. In production (`--target prod`), peer reserve floors (`floorUnitPrice`, `freightFloorUsd`) are stripped from browser-served JS and served only by each peer's Cloudflare Pages `_worker.js` to same-origin bridge requests (`403` on cross-origin browser requests), never entering `/mcp`, prompts, receipts, or buyer UI.

**Verified counts.** 73/73 unit tests (8 `@open-agentic/multi-arbiter` + 65 workspace/script tests), 10/10 local 4-origin Chromium E2E tests, `verify-spec: 4 app(s) OK`, `check_partner.mjs` pass on all 3 live peers, and a live Flow 2 Token Harbor (`deepseek-v4.1-flash:free`) pass in 36s.

**Demo video:** [YOUTUBE_DEMO_URL]
**Open source (MIT):** https://github.com/armageden/coldrelay
```

Screenshots for the gallery, all under `assets/screenshots`:

- `assets/screenshots/01-pareto-workbench.png`: the Pareto workbench with the Nash winner and the Privacy Lock.
- `assets/screenshots/02-consent-card.png`: the header with the Red-Team toggle, the live openFDA box and the first consent card.
- `assets/screenshots/03-peer-write-window.png`: the Receipt Ledger with a verified ECDSA P-256 receipt and the three peer buttons.
- `assets/screenshots/04-mobile-390.png`: the stacked phone layout after a full Zero-Key run.

`02` and `04` were recaptured against the live desk, so they show the same
`*.pages.dev` origins a visitor sees. How each claim in the copy was checked:

| Claim | Evidence |
|---|---|
| 73/73 unit tests | `npm test`: multi-arbiter `tests 8 / pass 8`, then `tests 65 / pass 65` (54 at `1ca763e` plus 11 from `tests/smoke-flow2.test.mjs`) |
| 10/10 E2E tests | `npm run test:e2e`: `tests 10 / pass 10 / fail 0` |
| `verify-spec: 4 app(s) OK` | `npm run verify:spec` |
| Partner check | `node vendor/agentic-web/scripts/check_partner.mjs <peer> --origin https://coldrelay-desk.pages.dev` prints `OK` for each peer |
| Public `/mcp` | `GET /mcp` on each peer answers `200` with `Access-Control-Allow-Origin: *`; `tools/call` returns the catalog with no floor keys |
| Sealed floors | `GET /api/sealed-offers` (hubs) and `GET /api/sealed-routes` (carrier) with a foreign `Origin` answer `403`; the served peer JS carries `floorUnitPrice: null` |
| Demo labels | Headless Chromium on the live desk: three consent cards naming the `*.pages.dev` origins, `−$984.26` and `+20 d`, the rogue banner, `✓ HOLD-NB-25F4BFE2` |

## Demo video script

A shot list against `https://coldrelay-desk.pages.dev` that ends at 1:55. The
challenge page asks for a video under two minutes that shows the project running
in a web browser and includes the entrant explaining the project, which it says
must not be AI generated; the video must be public on YouTube. Read the narration
yourself.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:08 | The top of the desk: presets, the Rogue Peer Red-Team chip, the Zero-Key badge | This is ColdRelay: four independent websites that negotiate with each other, live, in your browser. No API key, no backend. |
| 0:08–0:22 | Mandate Vault: Insulin, 400 units, 2-8°C, and the `● openFDA Live` box, then the sly_data Privacy Lock | The clinic's mandate stays on this page. Budget, shelf-life floor and patient note are private data. The Privacy Lock shows what never leaves this origin, and the one short line that does go to each supplier. The FDA box is a live query. |
| 0:22–0:42 | Run Coalition Arbiter (Zero-Key Live), then the three consent cards, each naming its `*.pages.dev` origin: Allow | Run the arbiter. Before anything is sent, each supplier asks on a consent card. Allow, and the workbench calls the real site through a sandboxed bridge. |
| 0:42–0:58 | Pareto Frontier: Nash winner against best solo, `nordic + meridian via CR-MILKRUN-28` | The Nash winner splits the order across two hubs on one milk-run: $5,015 landed, 67 days of shelf life, $984.26 cheaper and 20 days fresher than the best single supplier. |
| 0:58–1:12 | Commit Coalition Hold, the review dialog, Commit the hold, then the Receipt Ledger | Commit. The desk seals a SHA-256 digest, signs it with an ephemeral P-256 key, and verifies the receipt in the ledger. |
| 1:12–1:28 | Nordic BioVault · Confirm Hold, Open Nordic BioVault, the popup on `nordic-biovault.pages.dev`, Place this hold | Every write finishes on the supplier's own site. Nordic checks the hold and returns its own code. Meridian and the carrier work the same way. |
| 1:28–1:48 | Reset Demo, Rogue Peer Red-Team: ON, run again, then the `✓ Rogue peer neutralized` banner | Now the red team. A rogue hub bids a dollar fifty a unit, with a prompt injection buried in the lot. The deterministic gates reject it, the injection is just inert text, and the verified coalition still wins. |
| 1:48–1:55 | Ask ColdRelay Desk: Connect with Otari, Connect with OpenRouter | Prefer to just ask? Bring an Otari or OpenRouter key and the same tools run through the assistant. |

- The numbers are those of the Insulin preset with the default mandate; a judge who repeats the run sees the same.
- Click Reset Demo first, and let the FDA box reach `● openFDA Live` before recording; it reads `FDA Baseline` until `api.fda.gov` answers.
- The consent card is the runtime's: the peer window opens only after its own Open prompt, a second click at 1:12.
- The FDA box names a real manufacturer and the settings panel names providers; check the challenge's third-party trademark rule before framing them.
- After upload, replace `[YOUTUBE_DEMO_URL]` in the Devpost copy.

## Upstream agentic-websites row

ColdRelay Desk is already listed. [PR #185](https://github.com/cognizant-ai-labs/agentic-web/pull/185)
added the row to [docs/agentic_websites.md](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md)
and was merged on 2026-12-10, so do not append a second row. Its description and
agent link match HEAD. The one cell to confirm is **DevPost Team**: the merged
row carries `farhantanvir277`, the value PR #185 submitted. If that is your team
name, nothing is left to do here.

If it is not, this is the row as it should read; only the team cell differs:

```text
|https://coldrelay-desk.pages.dev/|ColdRelay Desk| Four-origin Open Agentic Web (MVP Profile 0.3) Multi-Party, Multi-Issue Coalition Arbiter for medical cold-chain procurement (zero-key live workbench + optional Otari/BYOK assistant): grounds SKUs against live U.S. FDA Drug Shortages & NDC records (`api.fda.gov`), keeps clinic budget caps, shelf-life floors, weights, and patient cohort notes strictly local in `sly_data`, calls three distinct live peer origins after `<140`-char consent cards (`https://nordic-biovault.pages.dev/`, `https://meridian-pharmahub.pages.dev/`, `https://cryoroute-carrier.pages.dev/` — each sealing reserves server-side in a Cloudflare Pages edge Worker and exposing public read-only Streamable HTTP `/mcp`), solves 4D Pareto & 1:1 Nash bargaining split-lot coalitions behind four fail-closed gates plus a 1-click Rogue Peer Red-Team prompt-injection defense, seals WebCrypto SHA-256 + ECDSA P-256 receipts, and confirms each hold/dispatch in a window on that peer's own origin. Ships `@open-agentic/multi-arbiter` (zero-dependency TypeScript/ESM). Open source (MIT): https://github.com/armageden/coldrelay | [DEVPOST_TEAM_NAME] | [Link](https://coldrelay-desk.pages.dev/coldrelay_desk.network.json) |
```

Then open a one-line follow-up PR. Skip the first two lines if the fork is still
cloned:

```bash
gh repo clone armageden/agentic-web
cd agentic-web
git fetch https://github.com/cognizant-ai-labs/agentic-web.git main
git checkout -B update-coldrelay-team FETCH_HEAD
# Put your DevPost team name in place of YOUR_TEAM_NAME; exactly one line may change.
sed -i -E 's#^(\|https://coldrelay-desk\.pages\.dev/\|ColdRelay Desk\|[^|]*\|) *farhantanvir277 *\|#\1 YOUR_TEAM_NAME |#' docs/agentic_websites.md
git diff --stat
git commit -am "Update the ColdRelay Desk DevPost team"
git push -u origin update-coldrelay-team
gh pr create --repo cognizant-ai-labs/agentic-web --base main --head armageden:update-coldrelay-team \
  --title "Update the ColdRelay Desk DevPost team" \
  --body "Corrects the DevPost Team cell on the existing ColdRelay Desk row (added in #185)."
```

## Change Impact

- **Hits:** nothing runs from this page. The copy quotes the demo numbers
  (`−$984.26`, `+20 d`), the gate names and UI labels of `apps/coldrelay-desk`,
  the counts from `npm test` and `npm run test:e2e`, and the screenshots under
  `assets/screenshots`, so a change there dates the copy. The Flow 2 result it
  cites is produced by `scripts/smoke-flow2.mjs`.
- **Does not hit:** `vendor/agentic-web/**`, copied verbatim and never edited.
- **External consumers:** the Devpost submission, the YouTube demo, and the
  Agentic Websites table in `cognizant-ai-labs/agentic-web`.

## See

- Live LLM smoke test: [Deploy to Cloudflare Pages](./deploy-cloudflare.md)
- Local build and rehearsal: [Build & Verify](./build-and-verify.md)
- Solver, gates and receipts: [Multi-Arbiter](../02-multi-arbiter/00-overview.md)
- Problem statement and origin framing: [design spec](../superpowers/specs/2026-12-06-coldrelay-design.md)
