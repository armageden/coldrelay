---
description: Desk workbench UI: cold-chain manifest visual system, first-run guidance, Pareto chart, Mandate Vault, Receipt Ledger, and accessibility/layout invariants.
universe: live
covers:
  - apps/coldrelay-desk/index.html
  - apps/coldrelay-desk/src/main.ts
  - apps/coldrelay-desk/src/components/*.ts
  - apps/coldrelay-desk/src/styles/*.css
  - apps/coldrelay-desk/src/lib/format.ts
  - apps/coldrelay-desk/src/lib/ui-mode.ts
  - apps/coldrelay-desk/public/site.js
  - apps/coldrelay-desk/public/fonts/*
  - apps/coldrelay-desk/tests/ui-polish.test.mjs
  - apps/coldrelay-desk/tests/nadac-benchmark.test.mjs
  - apps/coldrelay-desk/tests/ux-polish.test.mjs
  - tests/e2e/cross-origin.test.mjs
last_verified: 2026-12-24
---

**Back:** [00-overview](./00-overview.md)

# Desk UI

The buyer workbench is a Vite/TypeScript page (`apps/coldrelay-desk/index.html` plus `apps/coldrelay-desk/src/main.ts`) over the shared desk store. This page covers the cold-chain manifest visual system, first-run guidance, the Pareto chart, the Mandate Vault, the Receipt Ledger, and the layout/accessibility invariants tests pin.

## Contents

- [Visual system](#visual-system)
- [First-run guidance](#first-run-guidance)
- [Interaction](#interaction)
- [Accessibility and layout](#accessibility-and-layout)
- [Tests](#tests)
- [Change Impact](#change-impact)

## Visual system

- **Direction and type.** The workbench reads as a cold-chain shipping manifest and bench instrument: cold-room paper sheets on a pale green-gray ground, petrol ink, cold-pack cobalt for frontier/actions, and safety orange for the Nash winner and delta. Barlow (400/500) is the UI face, Barlow Semi Condensed (500/600) carries brand/headings/breakdown title, and IBM Plex Mono (400/500) is limited to lot codes, digests, temperatures, and measured data. All six self-hosted font files under `apps/coldrelay-desk/public/fonts/` are declared in `apps/coldrelay-desk/src/styles/workbench.css` (CSP `font-src 'self'`); body text is 14px with no uppercase tracked labels or italics.
- **Color and surfaces.** Tokens: ground `#e8efed`, sheet `#fbfdfc`, raised `#eff4f2`, ink `#0d2224`, secondary `#3d5458`, muted `#667c7f`, hairlines at 10–22% ink, cobalt `#1b5d85` (ink `#114a6a`, tint `#e2eef5`), safety orange `#c8511b` (ink `#96400f`, tint `#fbeee6`), and quiet semantic green/red. Panels are 5px-radius sheets with hairline borders and no shadows; controls use 3px corners, badges 2px, and spacing follows the 4px grid. The topbar is petrol with a cobalt bottom rule; the active preset is a cobalt tab.
- **Signature.** The Mandate Vault opens with a `.cold-chain-rule` storage gauge: a ticked −30..+25 °C bar with a cobalt block placed by `temperatureBandSpan` (`apps/coldrelay-desk/src/components/mandate-vault.ts`) for the selected band (`2–8 °C` or `−20 °C`) and a mono band label; the same band is a cobalt chart tag.
- **Chart marks.** `apps/coldrelay-desk/src/components/pareto-chart.ts` renders a compact `.pareto-kpi-strip` above the SVG (Nash-style pick, shelf-life, savings vs best solo, freshness gain), quarter gridlines, a dashed cobalt step skyline, a dashed orange winner crosshair, and a winner halo. The best-solo dot gets an outlined `.solo-marker.solo-diamond` polygon and a `.swatch.solo` legend item naming the `Best solo → winner` cost/shelf-life jump. Anchor labels avoid labels and placed dots (with tethers when pushed clear); mobile `≤768px` widens the internal SVG margins so the rotated Y-axis label clears tick labels and solo labels stay inside the viewBox.
- **Above-the-fold and mobile.** `.cta-row` sits directly above `#pareto` so primary buttons, the KPI strip, and the chart fit at 1440×900 without scrolling. At `≤768px` CSS orders `.stage` first, then `.drawer`, then `#vault`, lifting the "Run Coalition Arbiter (Zero-Key Live)" CTA near the top of 390×844; preset chips, buttons, and inputs get `min-height: 36px` tap targets with no horizontal overflow. `.assistant-privacy-details` keeps the BYOK note collapsed above the consent cards, and `html[data-coldrelay-key="missing"]` restyles the runtime `.ns-llmbadge.error` as calm muted "Optional BYOK" via CSS `::after` without touching vendored DOM or text.
- **Runtime glyph cleanup.** `AssistantMount.normalizeRuntimeGlyphs` (`apps/coldrelay-desk/public/site.js`, observed with a `MutationObserver`) strips the vendored runtime's decorative prefixes (consent link glyph, status check/cross, settings gear); CSS hides `.ns-aicon` and lays the runtime header out as a compact two-column grid (title + badge, breadcrumb + developer toggle) for the 344px drawer.

## First-run guidance

- The top of the stage holds a compact `.stage-intro`: a one-sentence product explanation (`cold-chain` marked `.no-break` with `text-wrap: balance`) and a three-step `ol.stepper` (`How ColdRelay works`) covering the mandate, the consent-gated run, and peer-site confirmation. There is no decorative eyebrow.
- A static `<details id="arbiter-help">` explains the four objectives (cost, delivered shelf-life, transit, thermal margin), the Nash-style pick as a 1:1 buyer-vs-coalition score (buyer utility × coalition surplus), and the bounded heuristic candidate set rather than an exhaustive search.
- A static `<details id="scope-note">` repeats the demo scope: demo inventories, informational openFDA signal, reserve floors as fixtures, browser boundary rather than secrecy, local self-signed receipts, and untrusted peer content.
- The topbar groups `#rogue-toggle` (`Simulate rogue bid: Off/ON`) and `#reset` in a `role="group"` labelled `Demo controls`; both stay clickable because tests click their IDs directly. `#mode` reads `Zero-Key live`.
- The assistant panel wraps content in `<details id="assistant-details" open>`. `AssistantMount.start` (`apps/coldrelay-desk/public/site.js`) sets `document.documentElement.dataset.coldrelayKey = 'missing' | 'present'`; `syncAssistantDetails()` (`apps/coldrelay-desk/src/main.ts`) collapses it only in Zero-Key mode (`assistantCollapsedFor` in `apps/coldrelay-desk/src/lib/ui-mode.ts`). `runArbiter()` opens it before federation so consent cards are visible, and the Receipt Ledger also opens it when a peer confirmation write starts.

## Interaction

- The Pareto plot (`apps/coldrelay-desk/src/components/pareto-chart.ts`) draws a keyboard-accessible dot per coalition (dominated muted, frontier cobalt, winner orange with halo, best solo outlined diamond). Selecting a dot shows its split and `Selected coalition` badge; commit seals that frontier candidate, and selecting it again restores the Nash-style pick.
- The primary `.pareto-inspect` row holds frontier candidates and `bestSolo(result)`; other dominated chips stay keyboard-inspectable in collapsed `.pareto-dominated-details`. Chip labels use comma-separated fields (`nordic + meridian, $4,199.06, 67 d`); dot titles use separate lines for coalition, hubs, and cost/shelf-life.
- Dots layer dominated → frontier → winner. Labels appear only on anchor dots (`Nash-style pick`, `Selected`, `Best solo (…)`), flip near the right edge, and are nudged clear of overlaps and the bottom axis; four ticks and the legend orient the plot. The delta states all four objectives (cost, shelf-life, transit, thermal); a solo winner gets a single-hub note instead of self-comparison.
- The breakdown badge says `Nash-style pick` (title/aria-label names the 1:1 buyer-vs-coalition score); the alternate line when another dot is selected says `Nash-style pick: …`. Allocation lines stay `units × lot (hub) @ $price`; the landed-cost line is comma-separated and carries `.breakdown-metrics`.
- An infeasible solve shows a fail-closed `role="alert"` with every rejection reason; `BUDGET_INSUFFICIENT` is ordered first before `CAPACITY_INSUFFICIENT`/other lot-level reasons, and no commit is possible. Before a solve, the muted prompt asks the user to run the arbiter. The DOM renderer keeps winner/frontier/best-solo plus at most 80 dots and 60 dominated chips, showing `showing N of M` for truncation.
- The rogue-bid banner says `Rogue bid rejected by deterministic gates` or `Rogue bid not rejected` (CSS status dot) and states declared-constraint checks do not attest supplier honesty; a lying peer with valid fields can win. It remains a local Zero-Key simulation, not a live malicious server or LLM red-team.
- The Mandate Vault (`apps/coldrelay-desk/src/components/mandate-vault.ts`) uses `onChange` to refresh the private-mandate section and commit state. Its full-width cohort note stays local and updates `Kept local (never sent)` on every `input` without replacing the control; other inputs commit on `change`, while slider `onEdit` immediately disables stale commit without rerendering during a drag. Changing SKU commits its catalog temperature band while the band stays editable; fractional `requiredUnits`, `minRemainingShelfLifeDays`, or `maxTransitHours` are reverted before commit, matching the peer integer schemas. The openFDA slip shows record detail and update date as two lines; the live fetch uses an 8s timeout and one retry before `Static FDA baseline`, and failed fetches stay retryable.
- `patientCohortNote` is display-only clinic context: `MandateStore` persists it but `toMandate()` omits it, so editing it does not bump the desk version or stale a solve. Every solver-affecting vault edit still bumps the version, as does peer-offer ingest or a commit. `ColdRelayDesk` records `solvedVersion` in `solve()` and exposes it on `getDeskState()` (`null` after `resetDemoState()`, `clearCoalition()`, or before any solve). `apps/coldrelay-desk/src/main.ts` disables `#commit-hold` while `solvedVersion === null || solvedVersion !== version`, and `checkCommit` fails closed on the same condition, so callers cannot bypass staleness; both the Zero-Key button and assistant `solve_coalition` enable it.
- The Receipt Ledger (`apps/coldrelay-desk/src/components/receipt-ledger.ts`) shows readable plan summaries, a truncated SHA-256 with `Copy`, `Test Tamper (+1¢)` / `Restore receipt`, `Download Proof JSON`, Ed25519 peer signature verification badges (`verifyPeerAttestation` against `/.well-known/coldrelay-signing-key.json`, binding `keyId` and expected write terms), `Confirmed: <ref>` / `Failed: <reason>` status text, and `Confirm hold on <peer>` / `Book dispatch with <peer>` buttons. Confirmed writes without an attestation show `Local hold only (no edge Ed25519 signature)`; failed key fetches are not cached. A peer confirmation click opens `#assistant-details`, marks the write in flight and disables the button before async receipt verification; `Download Proof JSON` is disabled while tampered, embeds verified peer public JWKs, and export failures surface in `#status`. The Mandate Vault shows the live openFDA signal (no manufacturer names) and a 1-click `Apply shortage weights` button routing through the shared callback.
- The Mandate Vault renders `.nadac-benchmark` directly under `.fda-signal` from `apps/coldrelay-desk/src/lib/nadac-benchmark.ts`: a status dot and badge (`CMS NADAC Live` / `CMS NADAC Snapshot` / `Not listed in NADAC`), a link to the exact CMS datastore query, the exact CMS `pricing_unit` and `effective_date` (for example `Live CMS NADAC · $6.09 / ML (as of <effective_date>)`), drug description/NDC, and an honest hospital-only/not-listed note when retail NADAC has no row. The live fetch runs in parallel with `fetchFdaSignal(sku)`, updates in place via `updateNadacBenchmark` without dropping vault focus, and stays retryable after a snapshot fallback. In the Nash winner breakdown, `.breakdown-benchmark` adds one line comparing settled per-unit landed cost (`$10.50 / unit`) beside the live CMS Medicaid NADAC retail reference (`$6.09 / ML, effective 2026-12-23`); `not-listed` SKUs render no fabricated comparison. Both render with `textContent`/`createElement` only.
- `runArbiter()` disables `#run-arbiter`, `#reset`, all `#vault` controls, `#presets button.chip`, and `#rogue-toggle` until federation settles; preset and rogue-toggle handlers are also guarded while running. Reset is guarded during commit, during reset, and while a peer confirmation popup is in flight: `hasInFlightWrites()` drives `#reset` through `coldrelay:inflight`, and reset guards plus `syncResetButton()` refuse while a write is pending. If the runtime fails to boot, status names the failure and `#run-arbiter` stays disabled with a reload hint. Commit-confirmation rejections go to `#status`, never unhandled.
- The Zero-Key runner watches each newly rendered `.ns-consent` card and calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its Allow/Decline actions exist; the watcher is scoped to the peer being asked and disconnects after scrolling. After consent, `runArbiter` calls `maybeScrollParetoIntoView(el('pareto'))` on every viewport, scrolling `#pareto` to the top only when its `getBoundingClientRect().top < 0` (desktop consents can push the KPI strip above the fold). `arbiterStatusMessage(result, connected)` reports `Coalition feasible: …`, `Mandate infeasible — no coalition cleared the gates.` for a connected infeasible solve, or `No peer offers collected.` with zero connected peers. `runZeroKeyFederation` uses the pre-consent mandate snapshot for both the request card and peer arguments, preventing post-consent edits from changing execution.

## Accessibility and layout

- At 390×844 the desk and each peer page have no horizontal overflow; the topbar presets become a horizontally scrolling tab strip, stage precedes vault, tap targets are ≥36px, consent cards scroll into view, `#pareto` scrolls into view after consent, the dominated `<details>` starts closed, and the chart's Y-axis label clears shelf-life ticks while all dot labels stay inside the SVG. At 1440×900 there is no horizontal overflow, the vault stays contained, the 64-character digest is visible, and at most three `text.dot-label` labels render.
- The brief `<ol class="stepper">` stacks to one column at ≤768px; the three-column grid collapses at ≤1100px and the vault stacks at ≤480px.
- Pareto dots are `role=button`, `tabindex=0`, keyboard-operable (`Enter`/`Space`), and expose an `aria-label` naming the coalition; the infeasible banner is `role=alert`; rogue defense and ledger statuses use `role=status` and `aria-live=polite`; `<summary>` elements are natively keyboard-focusable.

## Tests

- `apps/coldrelay-desk/tests/ui-polish.test.mjs` checks static HTML/CSS/source copy: hero and three steps, help and scope notes, demo-controls grouping, assistant details, renamed labels, honest rogue-bid wording, Barlow/Plex Mono declarations, cold-chain gauge/`temperatureBandSpan`, chart grid/frontier/winner-guide marks, `formatUsd`/`formatBand`, and `assistantCollapsedFor`.
- `apps/coldrelay-desk/tests/nadac-benchmark.test.mjs` covers CMS NADAC parsing, retry/fallback, `not-listed` honesty, static no-`sly_data` requests with `referrerPolicy: 'no-referrer'`, and DOM rendering of the Mandate Vault badge and Pareto winner comparison line using textContent only.
- `apps/coldrelay-desk/tests/ux-polish.test.mjs` covers desktop `#pareto` scroll-back, distinct infeasible status and rejection ordering, the Best solo diamond/legend cue, compact mobile SVG margins, missing-space typography guards, mobile ordering/ 36px tap targets, and the Zero-Key "Optional BYOK" CSS rule.
- `tests/e2e/cross-origin.test.mjs` covers first-load guidance, assistant collapse/open on consent, keyboard-opened arbiter help, renamed breakdown badge and rogue banner, ledger status/button copy, the Optional BYOK badge, zero-overflow layouts at 390×844 and 1440×900, mobile stage-before-vault ordering, tap-target heights, mobile chart label clearance, and the full four-origin flow. Run `npm run build:all` before `npm run test:e2e` so `dist` matches source.

## Change Impact

- **Hits:** `apps/coldrelay-desk/index.html`, `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`, `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`, `apps/coldrelay-desk/src/styles/workbench.css`, `apps/coldrelay-desk/src/lib/format.ts`, `apps/coldrelay-desk/src/lib/ui-mode.ts`, `apps/coldrelay-desk/src/lib/nadac-benchmark.ts`, `apps/coldrelay-desk/public/site.js`, `apps/coldrelay-desk/public/fonts/`, and desk/UI tests (`apps/coldrelay-desk/tests/ui-polish.test.mjs`, `apps/coldrelay-desk/tests/nadac-benchmark.test.mjs`, `apps/coldrelay-desk/tests/ux-polish.test.mjs`).
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim); the store, solver, peer origins, and peer write windows.
- **External consumers:** none beyond the built desk origin.

## See

- [Desk Workbench](./desk-workbench.md): shared store, runner, commit guard, and privacy invariants.
- Entry and vault: `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart and ledger: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`
- CMS NADAC benchmark: `apps/coldrelay-desk/src/lib/nadac-benchmark.ts`
- Tests: `apps/coldrelay-desk/tests/ui-polish.test.mjs`, `apps/coldrelay-desk/tests/ux-polish.test.mjs`, `apps/coldrelay-desk/tests/nadac-benchmark.test.mjs`, `tests/e2e/cross-origin.test.mjs`
