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
  - tests/e2e/cross-origin.test.mjs
last_verified: 2026-12-21
---

**Back:** [00-overview](./00-overview.md)

# Desk UI

The buyer workbench is a Vite/TypeScript page (`apps/coldrelay-desk/index.html`
plus `apps/coldrelay-desk/src/main.ts`) over the shared desk store. This page
covers what the visitor sees and how the workbench behaves: the cold-chain
manifest visual system, first-run guidance, the Pareto chart, the Mandate
Vault, the Receipt Ledger, and the layout and accessibility invariants the
tests pin.

## Contents

- [Visual system](#visual-system)
- [First-run guidance](#first-run-guidance)
- [Interaction](#interaction)
- [Accessibility and layout](#accessibility-and-layout)
- [Tests](#tests)
- [Change Impact](#change-impact)

## Visual system

- **Direction.** The workbench reads as a cold-chain shipping manifest and
  bench instrument rather than a generic dashboard: cold-room paper sheets on a
  pale green-gray ground, petrol ink, cold-pack cobalt for frontier/actions,
  and safety orange reserved for the Nash winner and its delta.
- **Typography.** Barlow (400/500) is the UI face, Barlow Semi Condensed
  (500/600) carries brand, section headings, hero, and breakdown title, and
  IBM Plex Mono (400/500) is limited to lot codes, digests, temperatures, and
  measured data. All six files are self-hosted under
  `apps/coldrelay-desk/public/fonts/` and declared with `@font-face` in
  `apps/coldrelay-desk/src/styles/workbench.css` (CSP `font-src 'self'`).
  Body text is 14px; there are no uppercase tracked labels or italics.
- **Color.** Tokens: ground `#e8efed`, sheet `#fbfdfc`, raised `#eff4f2`,
  ink `#0d2224`, secondary `#3d5458`, muted `#667c7f`, hairlines at 10–22%
  ink, cobalt `#1b5d85` (ink `#114a6a`, tint `#e2eef5`), safety orange
  `#c8511b` (ink `#96400f`, tint `#fbeee6`), and quiet semantic green/red for
  status. The topbar is petrol with a cobalt bottom rule; the active preset is
  a cobalt tab.
- **Surfaces and spacing.** Panels are 5px-radius sheets with hairline borders
  and no drop shadows; controls use 3px corners and badges 2px. The stage hero
  sheet has a cobalt top rule; the three step cells are a ruled three-station
  row with numbered circles on a hairline track. Layout spacing follows the 4px
  grid.
- **Signature.** The Mandate Vault opens with a `.cold-chain-rule` storage
  gauge: a ticked bar from −30 °C to +25 °C with a cobalt block placed by
  `temperatureBandSpan` (`apps/coldrelay-desk/src/components/mandate-vault.ts`)
  for the selected band (`2–8 °C` or `−20 °C`) and the band label in mono. The
  same band appears as a cobalt tag in the chart header.
- **Chart marks.** `apps/coldrelay-desk/src/components/pareto-chart.ts` renders
  a compact `.pareto-kpi-strip` above the SVG (`Nash-style pick`, shelf-life,
  savings vs best solo, freshness gain), quarter gridlines, a dashed cobalt
  step skyline, a dashed orange winner crosshair, and a winner halo. Anchor
  labels avoid both other labels and placed dots (with a tether line when pushed
  clear). Axis labels/ticks are bumped for mobile legibility.
- **Above-the-fold layout.** `.cta-row` sits directly above `#pareto` so both
  primary buttons, the winner KPI strip, and the chart fit at 1440×900 without
  scrolling; `.assistant-privacy-details` keeps the BYOK note collapsed above
  the consent cards.
- **Runtime glyph cleanup.** `AssistantMount.normalizeRuntimeGlyphs`
  (`apps/coldrelay-desk/public/site.js`, observed with a `MutationObserver`)
  strips the vendored runtime's decorative prefixes (consent link glyph, status
  check/cross, settings gear); CSS hides `.ns-aicon` and lays out the runtime
  header as a compact two-column grid (title + badge, breadcrumb + developer
  toggle) so it fits the 344px drawer.

## First-run guidance

- The top of the stage holds a compact `.stage-intro`: a one-sentence product
  explanation (with `cold-chain` marked `.no-break` and `text-wrap: balance`),
  and a three-step `ol.stepper` (`How ColdRelay works`) covering the mandate,
  the consent-gated run, and the peer-site confirmation. There is no decorative
  eyebrow label.
- A static `<details id="arbiter-help">` explains the four objectives
  (cost, delivered shelf-life, transit, thermal margin), the Nash-style pick as
  a 1:1 buyer-vs-coalition score (buyer utility × coalition surplus), and that
  the frontier comes from a bounded heuristic candidate set, not an exhaustive
  search.
- A static `<details id="scope-note">` repeats the demo scope: demo inventories,
  informational openFDA signal, reserve floors as fixtures, browser boundary
  rather than secrecy, local self-signed receipts, and untrusted peer content.
- The topbar groups `#rogue-toggle` (`Simulate rogue bid: Off/ON`) and `#reset`
  inside a `role="group"` labelled `Demo controls`; they stay visible and
  clickable because the tests click both IDs directly. `#mode` reads
  `Zero-Key live`.
- The assistant panel wraps its content in `<details id="assistant-details" open>`.
  `AssistantMount.start` (`apps/coldrelay-desk/public/site.js`) sets
  `document.documentElement.dataset.coldrelayKey = 'missing' | 'present'`;
  `syncAssistantDetails()` in `apps/coldrelay-desk/src/main.ts` closes the disclosure only for Zero-Key
  mode (`assistantCollapsedFor` in `apps/coldrelay-desk/src/lib/ui-mode.ts`). `runArbiter()` opens it
  before starting federation so the three consent cards are visible.

## Interaction

- The Pareto plot (`apps/coldrelay-desk/src/components/pareto-chart.ts`) draws a
  keyboard-accessible dot per coalition (dominated muted, frontier cobalt,
  winner orange with halo). Selecting a dot shows its split and `Selected
  coalition` badge; commit seals that frontier candidate, and selecting it again
  restores the Nash-style pick.
- The primary `.pareto-inspect` row contains frontier candidates and
  `bestSolo(result)`; other dominated chips stay keyboard-inspectable in
  collapsed `.pareto-dominated-details`. Chip labels use comma-separated
  fields (`nordic + meridian, $4,199.06, 67 d`); dot titles use separate lines
  for coalition, hubs, and cost/shelf-life.
- Dots layer dominated → frontier → winner. Labels appear only on anchor dots
  (`Nash-style pick`, `Selected`, `Best solo (…)`), flip near the right edge, and
  are nudged clear of overlaps and the bottom axis; four ticks and a legend orient
  the plot. The delta states all four objectives (cost, shelf-life, transit,
  thermal); a solo winner gets a single-hub note instead of a self-comparison.
- The breakdown badge says `Nash-style pick` (with a title/aria-label naming the
  1:1 buyer-vs-coalition score); the alternate line when another dot is selected
  says `Nash-style pick: …`. Allocation lines stay `units × lot (hub) @ $price`;
  the landed-cost line is comma-separated and carries `.breakdown-metrics`.
- An infeasible solve shows a fail-closed `role="alert"` with every rejection
  reason (for example `BUDGET_INSUFFICIENT` or `INPUT_LIMIT_EXCEEDED`); no commit
  is possible. Before a solve, the muted prompt asks the user to run the arbiter.
  The Pareto DOM renderer keeps winner/frontier/best-solo plus at most 80 dots and
  60 dominated chips, showing a `showing N of M` summary for truncated sets.
- The rogue-bid banner says `Rogue bid rejected by deterministic gates` or
  `Rogue bid not rejected` (status dot via CSS) and states that
  declared-constraint checks do not attest supplier honesty; a lying peer with
  valid fields can win. It remains a local Zero-Key simulation, not a live
  malicious server or LLM red-team.
- The Mandate Vault (`apps/coldrelay-desk/src/components/mandate-vault.ts`) uses
  `onChange` to refresh the private-mandate section and commit state. Its
  full-width cohort note stays local and updates the `Kept local (never sent)`
  list item on every `input` without replacing the control; other inputs commit
  on `change`, while slider `onEdit` immediately disables stale commit without
  rerendering during a drag. Changing SKU commits its catalog temperature band
  with it, while the band remains independently editable; fractional
  `requiredUnits`, `minRemainingShelfLifeDays`, or `maxTransitHours` are reverted
  before commit, matching the peer integer schemas. The openFDA slip renders its
  record detail and update date as two lines.
- `patientCohortNote` is display-only clinic context: `MandateStore` persists it
  in the vault but `toMandate()` omits it, so editing it does not bump the desk
  version or invalidate a solve. Every solver-affecting vault edit still bumps the
  version, as does peer-offer ingest or a commit. `ColdRelayDesk` records
  `solvedVersion` in `solve()` and exposes it on `getDeskState()` (`null` after
  `resetDemoState()`, `clearCoalition()`, or before any solve).
  `apps/coldrelay-desk/src/main.ts` disables `#commit-hold` while
  `solvedVersion === null || solvedVersion !== version`, and `checkCommit`
  itself fails closed on the same condition, so a caller cannot bypass staleness
  by reading the new current version after an edit. Because the store owns the
  value, both the Zero-Key button and the assistant's `solve_coalition` call
  enable the button, and any solver-affecting edit or commit disables it again.
- The Receipt Ledger (`apps/coldrelay-desk/src/components/receipt-ledger.ts`)
  shows readable plan summaries, a truncated SHA-256 with `Copy`, `Test Tamper
  (+1¢)` / `Restore receipt`, `Download Proof JSON`, Ed25519 peer signature
  verification badges (`verifyPeerAttestation` against
  `/.well-known/coldrelay-signing-key.json`), `Confirmed: <ref>` / `Failed:
  <reason>` status text, and `Confirm hold on <peer>` / `Book dispatch with
  <peer>` buttons. The Mandate Vault shows the live openFDA signal (without
  manufacturer names) and a 1-click `Apply shortage weights` button when a
  shortage/discontinued signal is present.
- `runArbiter()` disables `#run-arbiter`, `#reset`, all `#vault` controls,
  `#presets button.chip`, and `#rogue-toggle` until federation settles; preset and
  rogue-toggle handlers are also guarded while running. Reset is guarded during
  commit, during reset, and while a peer confirmation popup is in flight:
  `hasInFlightWrites()` drives `#reset` through a `coldrelay:inflight` event, and
  reset guards plus `syncResetButton()` refuse while a write is pending. If the
  runtime fails to boot, the status names the failure and `#run-arbiter` stays
  disabled with a reload hint instead of claiming the workbench still works.
  Commit-confirmation rejections go to `#status` rather than becoming unhandled
  promises.
- The Zero-Key runner watches for each newly rendered `.ns-consent` card and
  calls `scrollIntoView({ behavior: 'smooth', block: 'nearest' })` while its
  Allow/Decline actions are still present. The watcher is scoped to the peer being
  asked, disconnects after that card scrolls, and is a no-op outside the browser.
  After consent, `runArbiter` scrolls `#pareto` into view at viewport widths ≤1100px.
  `runZeroKeyFederation` uses the pre-consent mandate snapshot for both the request
  card and peer arguments, preventing post-consent edits from changing execution.

## Accessibility and layout

- At 390×844 the desk and each peer page have no horizontal overflow; the
  topbar presets become a horizontally scrolling tab strip inside its own width,
  consent cards scroll into view, `#pareto` scrolls into view after consent, and
  the dominated `<details>` starts closed. At 1440×900 there is no horizontal
  overflow, the vault stays contained, the 64-character digest is visible, and
  at most three `text.dot-label` labels render inside the SVG.
- The brief `<ol class="stepper">` stacks to one column at ≤768px; the existing
  three-column grid collapses at ≤1100px and the vault stacks at ≤480px.
- Pareto dots are `role=button`, `tabindex=0`, keyboard-operable (`Enter`/`Space`),
  and expose an `aria-label` naming the coalition; the infeasible banner is
  `role=alert`; the rogue defense and ledger statuses use `role=status` and
  `aria-live=polite`; `<summary>` elements are natively keyboard-focusable.

## Tests

- `apps/coldrelay-desk/tests/ui-polish.test.mjs` checks the static HTML/CSS/source
  copy: hero and three steps, help and scope notes, demo-controls grouping,
  assistant details, renamed labels, honest rogue-bid wording, the Barlow and
  Plex Mono font declarations, the cold-chain gauge and `temperatureBandSpan`,
  the chart grid/frontier/winner-guide marks, and `formatUsd`/`formatBand`, plus
  `assistantCollapsedFor`.
- `tests/e2e/cross-origin.test.mjs` covers first-load guidance, assistant
  collapse/open on consent, keyboard-opened arbiter help, the renamed breakdown
  badge and rogue banner, ledger status and button copy, zero-overflow layouts
  at 390×844 and 1440×900, and the full four-origin flow. Run `npm run build:all`
  before `npm run test:e2e` so the local `dist` artifacts match the changed
  HTML/CSS/source.

## Change Impact

- **Hits:** `apps/coldrelay-desk/index.html`, `apps/coldrelay-desk/src/main.ts`,
  `apps/coldrelay-desk/src/components/mandate-vault.ts`,
  `apps/coldrelay-desk/src/components/pareto-chart.ts`,
  `apps/coldrelay-desk/src/components/receipt-ledger.ts`,
  `apps/coldrelay-desk/src/styles/workbench.css`,
  `apps/coldrelay-desk/src/lib/format.ts`, `apps/coldrelay-desk/src/lib/ui-mode.ts`,
  `apps/coldrelay-desk/public/site.js`, `apps/coldrelay-desk/public/fonts/`, and
  the desk/UI tests.
- **Does not hit:** `vendor/agentic-web/**` (copied verbatim); the store,
  solver, peer origins, and write windows.
- **External consumers:** none beyond the built desk origin.

## See

- [Desk Workbench](./desk-workbench.md): shared store, runner, commit guard, and privacy invariants.
- Entry and vault: `apps/coldrelay-desk/src/main.ts`, `apps/coldrelay-desk/src/components/mandate-vault.ts`
- Chart and ledger: `apps/coldrelay-desk/src/components/pareto-chart.ts`, `apps/coldrelay-desk/src/components/receipt-ledger.ts`
- Tests: `apps/coldrelay-desk/tests/ui-polish.test.mjs`, `tests/e2e/cross-origin.test.mjs`
