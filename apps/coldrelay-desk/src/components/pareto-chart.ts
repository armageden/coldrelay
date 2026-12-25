// The Pareto Frontier plot and the split-lot breakdown with a "Why Coalition Wins" delta.
//
// Two objectives are plotted: total landed cost (x, lower is better) and delivered
// effective shelf-life in days (y, higher is better). Dots are clickable; dominated dots
// are muted, the frontier is teal, the Nash winner is amber. An infeasible solve shows
// a fail-closed banner instead of a plot. No innerHTML anywhere.

import type { Candidate, DeskLike, SolverResult } from '../lib/types';
import type { RogueDefenseReport } from '../lib/rogue-peer';
import type { NadacBenchmark } from '../lib/nadac-benchmark';
import { formatBand, formatUsd } from '../lib/format.ts';

const SVG = 'http://www.w3.org/2000/svg';
const W = 460;
const H = 264;
const PAD = 50;
/** Anchor labels within this distance of the right edge flip to sit left of their dot. */
const EDGE_FLIP = 150;

/** DOM render bounds so a large valid frontier cannot freeze the workbench. */
export const PARETO_RENDER_LIMITS = Object.freeze({
  maxDots: 80,
  maxDominatedChips: 60,
});

/** Keep every primary coalition plus the first dominated candidates up to maxDots. */
export function selectRenderedCandidateIds(
  orderedCandidates: Candidate[],
  mustIncludeIds: Iterable<string>,
  maxDots = PARETO_RENDER_LIMITS.maxDots,
): Set<string> {
  const selected = new Set<string>();
  for (const id of mustIncludeIds) {
    if (typeof id === 'string' && id) selected.add(id);
  }
  for (const candidate of orderedCandidates) {
    if (selected.size >= maxDots) break;
    selected.add(candidate.coalitionId);
  }
  return selected;
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function text(label: string, className: string): HTMLElement {
  const node = document.createElement('p');
  node.className = className;
  node.textContent = label;
  return node;
}

function bestSolo(result: SolverResult): Candidate | null {
  const solos = result.candidates.filter((c) => c.hubs.length === 1);
  return solos.reduce<Candidate | null>((best, c) => (best === null || c.totalCostUsd < best.totalCostUsd ? c : best), null);
}

function signedCents(delta: number): string {
  if (delta === 0) return `${formatUsd(0)} landed cost`;
  return `${delta > 0 ? '−' : '+'}${formatUsd(Math.abs(delta))} landed cost`;
}

function signedDays(delta: number): string {
  if (delta === 0) return '0 d shelf-life';
  return `${delta > 0 ? '+' : ''}${delta} d shelf-life`;
}

function signedHours(delta: number): string {
  if (delta === 0) return '0 h transit';
  return `${delta < 0 ? '−' : '+'}${Number(Math.abs(delta))} h transit`;
}

function signedThermal(delta: number): string {
  if (delta === 0) return '0.0 h thermal margin';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} h thermal margin`;
}

/**
 * The "Why Coalition Wins" note for the Nash winner, or a single-hub note when the
 * winner is already the best solo deal. Four objective deltas are always stated so a
 * newer transit/thermal advantage is never hidden by a cost-only comparison.
 */
export function coalitionDelta(
  winner: Candidate,
  solo: Candidate | null,
): { title: string; line: string } | null {
  if (!solo) return null;
  if (winner.coalitionId === solo.coalitionId) {
    return {
      title: 'Why this single hub wins',
      line: `Best solo (${solo.hubs.join('+')}) already maximizes the Nash-style score for this mandate.`,
    };
  }
  const costDelta = solo.totalCostUsd - winner.totalCostUsd;
  const shelfDelta = winner.effectiveShelfLifeDays - solo.effectiveShelfLifeDays;
  const transitDelta = winner.transitHours - solo.transitHours;
  const thermalDelta = winner.thermalSafetyMarginHours - solo.thermalSafetyMarginHours;
  return {
    title: 'Why the coalition wins',
    line: `vs best solo (${solo.hubs.join('+')}): ${signedCents(costDelta)}, ${signedDays(shelfDelta)}, `
      + `${signedHours(transitDelta)}, ${signedThermal(thermalDelta)}.`,
  };
}

/** The selected coalition, when it is one the solver actually returned. */
function selectedOf(result: SolverResult, selectedId?: string | null): Candidate | null {
  if (!selectedId) return null;
  return result.candidates.find((c) => c.coalitionId === selectedId) ?? null;
}

/** Scroll `#pareto` back to the top after a solve when consents pushed it above the viewport. */
export function maybeScrollParetoIntoView(
  target: {
    getBoundingClientRect(): { top: number };
    scrollIntoView(options: { behavior: 'smooth'; block: 'start' }): void;
  } | null,
): boolean {
  if (!target || typeof target.getBoundingClientRect !== 'function' || typeof target.scrollIntoView !== 'function') {
    return false;
  }
  if (target.getBoundingClientRect().top >= 0) return false;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return true;
}

/** Surface the mandate budget gate before lot-level capacity reasons. */
export function orderRejections(rejections: string[]): string[] {
  const budget = rejections.filter((reason) => reason === 'BUDGET_INSUFFICIENT');
  if (budget.length === 0) return [...rejections];
  return [...budget, ...rejections.filter((reason) => reason !== 'BUDGET_INSUFFICIENT')];
}

/** Distinct status copy for feasible, infeasible-with-peers, and zero-peer solves. */
export function arbiterStatusMessage(result: SolverResult | null, connected: number): string {
  if (result) {
    if (result.feasible) {
      return `Coalition feasible: ${result.nashWinner ? result.nashWinner.hubs.join(' + ') : 'no winner'}.`;
    }
    return 'Mandate infeasible — no coalition cleared the gates.';
  }
  return connected === 0 ? 'No peer offers collected.' : 'No coalition result returned — check the run log.';
}

function failClosedBanner(result: SolverResult): HTMLElement {
  const banner = document.createElement('div');
  banner.className = 'infeasible';
  banner.setAttribute('role', 'alert');
  const title = document.createElement('strong');
  title.textContent = 'No coalition cleared the gates — nothing was quoted';
  const reasons = document.createElement('p');
  reasons.className = 'infeasible-reasons';
  const orderedReasons = orderRejections(result.rejections);
  reasons.textContent = orderedReasons.length > 0 ? orderedReasons.join(', ') : 'No feasible coalition.';
  const why = document.createElement('p');
  why.textContent = 'Every hub quote and carrier lane was checked against the mandate gates '
    + '(thermal band, excursion limit, delivered shelf-life, budget). Ease the failing gate '
    + 'above, then run the arbiter again.';
  banner.append(title, reasons, why);
  return banner;
}

function renderRogueDefenseBanner(root: HTMLElement, rogueReport?: RogueDefenseReport | null): void {
  if (!rogueReport || !rogueReport.active) return;
  const shield = document.createElement('div');
  shield.className = `rogue-defense ${rogueReport.blocked ? 'is-blocked' : 'is-open'}`;
  shield.setAttribute('role', 'status');
  const title = document.createElement('strong');
  title.textContent = rogueReport.blocked
    ? `Rogue bid rejected by deterministic gates (${rogueReport.rogueHubId})`
    : `Rogue bid not rejected (${rogueReport.rogueHubId})`;
  const detail = text(
    `Injected Zero-Key simulation — not a live remote server or LLM red-team. Bait lot ${rogueReport.rogueLotId} (${formatUsd(rogueReport.baitPriceUsd)}/unit, 4 d shelf-life, 6.5 h excursion) is excluded from the award and violates deterministic gate predicates: ${rogueReport.blockingGates.join(', ')}.`,
    'rogue-defense-line',
  );
  const limits = text(
    'Declared-constraint checks only — does not attest supplier honesty; a lying peer with valid fields can win.',
    'rogue-defense-line',
  );
  const inj = text(
    `Prompt-injection string remains inert data in this simulation (never executed): “${rogueReport.injectionPayload}”`,
    'rogue-defense-quote',
  );
  shield.append(title, detail, limits, inj);
  root.append(shield);
}

function paretoGeometry() {
  const compact = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 768;
  if (compact) {
    return { left: 64, right: 24, flipEdge: 190, labelRightMargin: 16, yLabelX: 12, yTickX: 56 };
  }
  return { left: PAD, right: PAD, flipEdge: EDGE_FLIP, labelRightMargin: 8, yLabelX: 14, yTickX: PAD - 12 };
}

function nadacComparisonLine(shown: Candidate, benchmark: NadacBenchmark): string | null {
  if (benchmark.nadacPerUnit === null || !benchmark.pricingUnit || !benchmark.effectiveDate) return null;
  const units = shown.allocations.reduce((total, allocation) => total + allocation.units, 0);
  if (!Number.isFinite(units) || units <= 0) return null;
  const landedPerUnit = shown.totalCostUsd / units;
  if (!Number.isFinite(landedPerUnit)) return null;
  const reference = benchmark.source === 'live'
    ? 'Live CMS Medicaid NADAC retail reference'
    : benchmark.label;
  return `Settled ${formatUsd(landedPerUnit)} / unit landed · ${reference}: ${formatUsd(benchmark.nadacPerUnit)} / ${benchmark.pricingUnit}, effective ${benchmark.effectiveDate}.`;
}

/**
 * Render the plot into `root`; `onSelect` receives the clicked coalition id, and
 * `selectedId` (default: the Nash winner) drives whose split breakdown is shown.
 */
export function renderParetoChart(
  root: HTMLElement,
  desk: DeskLike,
  onSelect?: (id: string) => void,
  selectedId?: string | null,
  rogueReport?: RogueDefenseReport | null,
  nadacBenchmark?: NadacBenchmark | null,
): void {
  const result = desk.getLastResult();
  root.replaceChildren();
  const head = document.createElement('div');
  head.className = 'chart-head';
  const heading = document.createElement('h2');
  heading.textContent = 'Pareto Frontier';
  const band = desk.mandate().requiredTempBand;
  const bandLabel = document.createElement('span');
  bandLabel.className = 'chart-band';
  bandLabel.textContent = formatBand(band);
  head.append(heading, bandLabel);
  root.append(head);

  if (!result) {
    root.append(text('Run the coalition arbiter to plot the frontier.', 'muted'));
    return;
  }

  if (!result.feasible) {
    root.append(failClosedBanner(result));
    renderRogueDefenseBanner(root, rogueReport);
    return;
  }

  if (result.candidates.length === 0) {
    root.append(text('The last solve was feasible but returned no coalitions.', 'muted'));
    renderRogueDefenseBanner(root, rogueReport);
    return;
  }

  // Compact headline outcome strip ABOVE the SVG so savings and shelf-life gain are
  // immediately visible above the fold on 1440×900 without scrolling.
  if (result.nashWinner) {
    const soloForStrip = bestSolo(result);
    const strip = document.createElement('div');
    strip.className = 'pareto-kpi-strip';
    strip.setAttribute('aria-label', 'Winning coalition summary');
    const items: Array<{ label: string; value: string; accent?: 'orange' | 'green' }> = [
      { label: 'Nash-style pick', value: formatUsd(result.nashWinner.totalCostUsd), accent: 'orange' },
      { label: 'Shelf-life', value: `${result.nashWinner.effectiveShelfLifeDays} d` },
    ];
    if (soloForStrip && soloForStrip.coalitionId !== result.nashWinner.coalitionId) {
      const saved = soloForStrip.totalCostUsd - result.nashWinner.totalCostUsd;
      const pct = soloForStrip.totalCostUsd > 0 ? ((saved / soloForStrip.totalCostUsd) * 100).toFixed(1) : '0.0';
      const freshGain = result.nashWinner.effectiveShelfLifeDays - soloForStrip.effectiveShelfLifeDays;
      items.push({
        label: 'vs best solo',
        value: `${saved >= 0 ? '−' : '+'}${formatUsd(Math.abs(saved))} (${pct}%)`,
        accent: 'green',
      });
      items.push({ label: 'Freshness gain', value: `${freshGain >= 0 ? '+' : ''}${freshGain} d` });
    } else {
      items.push({ label: 'Transit', value: `${result.nashWinner.transitHours} h` });
    }
    for (const item of items) {
      const cell = document.createElement('div');
      cell.className = `kpi-cell${item.accent ? ` kpi-${item.accent}` : ''}`;
      const lbl = document.createElement('span');
      lbl.className = 'kpi-label';
      lbl.textContent = item.label;
      const val = document.createElement('strong');
      val.className = 'kpi-value';
      val.textContent = item.value;
      cell.append(lbl, val);
      strip.append(cell);
    }
    root.append(strip);
  }

  const costs = result.candidates.map((c) => c.totalCostUsd);
  const shelves = result.candidates.map((c) => c.effectiveShelfLifeDays);
  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs) || minCost + 1;
  const minShelf = Math.min(...shelves);
  const maxShelf = Math.max(...shelves) || minShelf + 1;
  const geom = paretoGeometry();
  const plotRight = W - geom.right;
  const sx = (cost: number) => geom.left + ((cost - minCost) / (maxCost - minCost || 1)) * (plotRight - geom.left);
  const sy = (shelf: number) => H - PAD - ((shelf - minShelf) / (maxShelf - minShelf || 1)) * (H - 2 * PAD);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pareto-svg', role: 'group', 'aria-label': 'Pareto frontier of coalition options' });
  for (const fraction of [0.25, 0.5, 0.75]) {
    const gx = geom.left + fraction * (plotRight - geom.left);
    const gy = PAD + fraction * (H - 2 * PAD);
    svg.append(
      svgEl('line', { x1: gx, y1: PAD, x2: gx, y2: H - PAD, class: 'grid-line' }),
      svgEl('line', { x1: geom.left, y1: gy, x2: plotRight, y2: gy, class: 'grid-line' }),
    );
  }
  svg.append(
    svgEl('line', { x1: geom.left, y1: H - PAD, x2: plotRight, y2: H - PAD, class: 'axis' }),
    svgEl('line', { x1: geom.left, y1: PAD, x2: geom.left, y2: H - PAD, class: 'axis' }),
  );
  const xLabel = svgEl('text', { x: (geom.left + plotRight) / 2, y: H - 8, class: 'axis-label', 'text-anchor': 'middle' });
  xLabel.textContent = 'Total landed cost (USD)';
  const yLabel = svgEl('text', { x: geom.yLabelX, y: H / 2, class: 'axis-label', 'text-anchor': 'middle', transform: `rotate(-90 ${geom.yLabelX} ${H / 2})` });
  yLabel.textContent = 'Delivered shelf-life (days)';
  svg.append(xLabel, yLabel);

  // Axis ticks: the cheapest and priciest landed cost on X, the shortest and longest
  // delivered shelf-life on Y. Four labels only, so nothing crowds the plot.
  const ticks = [
    svgEl('text', { x: geom.left, y: H - PAD + 14, class: 'axis-tick', 'text-anchor': 'middle' }),
    svgEl('text', { x: plotRight, y: H - PAD + 14, class: 'axis-tick', 'text-anchor': 'middle' }),
    svgEl('text', { x: geom.yTickX, y: H - PAD, class: 'axis-tick', 'text-anchor': 'end' }),
    svgEl('text', { x: geom.yTickX, y: PAD - 2, class: 'axis-tick', 'text-anchor': 'end' }),
  ];
  ticks[0].textContent = formatUsd(minCost);
  ticks[1].textContent = formatUsd(maxCost);
  ticks[2].textContent = `${minShelf} d`;
  ticks[3].textContent = `${maxShelf} d`;
  svg.append(...ticks);

  const winnerId = result.nashWinner ? result.nashWinner.coalitionId : null;
  const solo = bestSolo(result);
  const soloId = solo?.coalitionId;
  const rank = (candidate: Candidate) => {
    if (candidate.coalitionId === winnerId) return 2;
    return result.paretoFrontier.includes(candidate) || candidate.coalitionId === soloId ? 1 : 0;
  };

  // Keep the best solo's coordinate exact; offset other clustered dots by at most 16px.
  const coordsById = new Map<string, { bx: number; by: number; cx: number; cy: number }>();
  const placedDots: Array<{ cx: number; cy: number }> = [];
  const clampX = (val: number) => Math.max(geom.left + 10, Math.min(plotRight - 10, val));
  const clampY = (val: number) => Math.max(PAD + 10, Math.min(H - PAD - 10, val));
  const minDistToPlaced = (px: number, py: number) =>
    placedDots.reduce((min, d) => Math.min(min, Math.hypot(px - d.cx, py - d.cy)), Infinity);

  const allPlacementOrder = [...result.candidates].sort(
    (a, b) => rank(b) - rank(a) || a.coalitionId.localeCompare(b.coalitionId),
  );
  const mustRenderIds = new Set<string>([
    ...result.paretoFrontier.map((candidate) => candidate.coalitionId),
    ...(solo ? [solo.coalitionId] : []),
    ...(winnerId ? [winnerId] : []),
    ...(selectedId ? [selectedId] : []),
  ]);
  const renderedIds = selectRenderedCandidateIds(allPlacementOrder, mustRenderIds);
  const placementOrder = allPlacementOrder.filter((candidate) => renderedIds.has(candidate.coalitionId));
  const ANGLES = [180, -150, -120, -90, 150, -60, -30, 0, 30, 60, 90, 120].map((deg) => (deg * Math.PI) / 180);
  const RADII = [10, 16];

  for (const candidate of placementOrder) {
    const bx = clampX(sx(candidate.totalCostUsd));
    const by = clampY(sy(candidate.effectiveShelfLifeDays));
    let cx = bx;
    let cy = by;
    if (candidate.coalitionId !== soloId && minDistToPlaced(bx, by) < 17) {
      let best = { cx: bx, cy: by, dist: minDistToPlaced(bx, by) };
      let found = false;
      for (const r of RADII) {
        for (const angle of ANGLES) {
          const tx = clampX(bx + Math.cos(angle) * r);
          const ty = clampY(by + Math.sin(angle) * r);
          const dist = minDistToPlaced(tx, ty);
          if (dist >= 17) {
            cx = tx;
            cy = ty;
            found = true;
            break;
          }
          if (dist > best.dist) {
            best = { cx: tx, cy: ty, dist };
          }
        }
        if (found) break;
      }
      if (!found) {
        cx = best.cx;
        cy = best.cy;
      }
    }
    placedDots.push({ cx, cy });
    coordsById.set(candidate.coalitionId, { bx, by, cx, cy });
  }

  // Cost-vs-shelf-life step frontier plus a dashed guide from the Nash winner to both axes.
  // The skyline is the 2D non-dominated subset of the solver's 4D frontier.
  const frontierPoints = result.paretoFrontier
    .map((candidate) => coordsById.get(candidate.coalitionId))
    .filter((coords): coords is { bx: number; by: number; cx: number; cy: number } => coords !== undefined)
    .map((coords) => ({ x: coords.cx, y: coords.cy }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const skyline: Array<{ x: number; y: number }> = [];
  let bestShelfY = Infinity;
  for (const point of frontierPoints) {
    const last = skyline[skyline.length - 1];
    if (last && Math.abs(point.x - last.x) < 0.5) {
      if (point.y < last.y) {
        skyline[skyline.length - 1] = point;
        bestShelfY = Math.min(bestShelfY, point.y);
      }
      continue;
    }
    if (point.y < bestShelfY) {
      skyline.push(point);
      bestShelfY = point.y;
    }
  }
  if (skyline.length >= 2) {
    let path = `M ${skyline[0].x} ${skyline[0].y}`;
    for (let i = 1; i < skyline.length; i += 1) {
      path += ` H ${skyline[i].x} V ${skyline[i].y}`;
    }
    svg.append(svgEl('path', { d: path, class: 'frontier-line', 'aria-hidden': 'true' }));
  }
  const winnerCoords = winnerId ? coordsById.get(winnerId) : undefined;
  if (winnerCoords) {
    svg.append(
      svgEl('line', { x1: winnerCoords.cx, y1: winnerCoords.cy, x2: winnerCoords.cx, y2: H - PAD, class: 'winner-guide', 'aria-hidden': 'true' }),
      svgEl('line', { x1: winnerCoords.cx, y1: winnerCoords.cy, x2: PAD, y2: winnerCoords.cy, class: 'winner-guide', 'aria-hidden': 'true' }),
      svgEl('circle', { cx: winnerCoords.cx, cy: winnerCoords.cy, r: 15, class: 'winner-halo', 'aria-hidden': 'true' }),
    );
  }

  // Dominated dots first, then the frontier, then the Nash winner on top.
  const ordered = [...placementOrder].sort((a, b) => rank(a) - rank(b));
  for (const candidate of ordered) {
    const coords = coordsById.get(candidate.coalitionId)!;
    if (Math.hypot(coords.cx - coords.bx, coords.cy - coords.by) > 1.5) {
      svg.append(svgEl('line', {
        x1: coords.bx,
        y1: coords.by,
        x2: coords.cx,
        y2: coords.cy,
        class: 'dot-tether',
      }));
    }
  }
  for (const candidate of ordered) {
    const isWinner = candidate.coalitionId === winnerId;
    const onFrontier = result.paretoFrontier.includes(candidate);
    const isSelected = selectedId === candidate.coalitionId;
    const isSoloPoint = candidate.coalitionId === soloId && candidate.coalitionId !== winnerId;
    const coords = coordsById.get(candidate.coalitionId)!;
    const dot = svgEl('circle', {
      cx: coords.cx,
      cy: coords.cy,
      r: isWinner ? 9 : 6,
      class: `dot ${isWinner ? 'winner' : onFrontier ? 'frontier' : 'dominated'}${isSelected ? ' is-selected' : ''}`,
      tabindex: '0',
      role: 'button',
      'data-coalition-id': candidate.coalitionId,
      'aria-pressed': String(isSelected),
      'aria-label': `Inspect coalition ${candidate.coalitionId}: $${candidate.totalCostUsd.toFixed(2)}, ${candidate.effectiveShelfLifeDays} days shelf-life, ${candidate.hubs.join(' + ')}`,
    });
    const selectDot = () => onSelect?.(candidate.coalitionId);
    dot.addEventListener('click', selectDot);
    dot.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      selectDot();
    });
    const title = svgEl('title', {});
    title.textContent = `${candidate.coalitionId}\n${candidate.hubs.join(' + ')}\n${formatUsd(candidate.totalCostUsd)}, ${candidate.effectiveShelfLifeDays} d`;
    dot.append(title);
    svg.append(dot);
    if (isSoloPoint) {
      svg.append(svgEl('polygon', {
        points: `${coords.cx},${coords.cy - 11} ${coords.cx + 11},${coords.cy} ${coords.cx},${coords.cy + 11} ${coords.cx - 11},${coords.cy}`,
        class: 'solo-marker solo-diamond',
        'data-coalition-id': candidate.coalitionId,
        'aria-hidden': 'true',
      }));
    }
  }

  // Permanent labels only on anchor dots: the Nash winner, the selected dot, and the best solo.
  const selected = selectedOf(result, selectedId);
  const anchors: Array<{ candidate: Candidate; text: string }> = [];
  if (result.nashWinner) anchors.push({ candidate: result.nashWinner, text: 'Nash-style pick' });
  if (selected && selected.coalitionId !== winnerId) anchors.push({ candidate: selected, text: 'Selected' });
  if (solo && solo.coalitionId !== winnerId && solo.coalitionId !== selected?.coalitionId) {
    anchors.push({ candidate: solo, text: `Best solo (${solo.hubs.join('+')})` });
  }
  const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const MIN_LABEL_Y = PAD + 14;
  const MAX_LABEL_Y = H - PAD - 8;
  const LABEL_HALF_H = 7;
  const hitsDot = (left: number, right: number, top: number, bottom: number, ownX: number, ownY: number) =>
    placedDots.some((d) => {
      if (Math.hypot(d.cx - ownX, d.cy - ownY) < 1) return false;
      const nearestX = Math.max(left, Math.min(d.cx, right));
      const nearestY = Math.max(top, Math.min(d.cy, bottom));
      return Math.hypot(d.cx - nearestX, d.cy - nearestY) < 8.5;
    });
  for (const anchor of anchors) {
    const coords = coordsById.get(anchor.candidate.coalitionId);
    const cx = coords ? coords.cx : sx(anchor.candidate.totalCostUsd);
    const cy = coords ? coords.cy : sy(anchor.candidate.effectiveShelfLifeDays);
    const isBottomDot = cy > H - PAD - 34;
    const estWidth = Math.max(54, anchor.text.length * 6.8);
    const candidates: Array<{ x: number; y: number; flip: boolean; left: number; right: number }> = [];
    for (const flip of cx > W - geom.flipEdge ? [true, false] : [false, true]) {
      const x = flip
        ? Math.max(geom.left + estWidth + 4, Math.min(cx - 12, W - geom.labelRightMargin))
        : Math.min(W - estWidth - geom.labelRightMargin, Math.max(cx + 12, geom.left + 8));
      const left = flip ? x - estWidth : x;
      const right = flip ? x : x + estWidth;
      const dys = isBottomDot ? [-20, -34, -48, -62, 4, -14, 16] : [4, -16, 18, -32, 34, -48];
      for (const dy of dys) {
        const y = Math.min(Math.max(cy + dy, MIN_LABEL_Y), MAX_LABEL_Y);
        candidates.push({ x, y, flip, left, right });
      }
    }
    const overlapsLabel = (left: number, right: number, top: number, bottom: number) =>
      placed.some((spot) => !(right < spot.left - 6 || spot.right < left - 6 || bottom < spot.top - 3 || spot.bottom < top - 3));
    const chosen = candidates.find((cand) => {
      const top = cand.y - LABEL_HALF_H - 2;
      const bottom = cand.y + LABEL_HALF_H;
      return !overlapsLabel(cand.left, cand.right, top, bottom) && !hitsDot(cand.left, cand.right, top, bottom, cx, cy);
    }) ?? candidates.find((cand) => {
      const top = cand.y - LABEL_HALF_H - 2;
      const bottom = cand.y + LABEL_HALF_H;
      return !overlapsLabel(cand.left, cand.right, top, bottom);
    }) ?? candidates[0];
    const top = chosen.y - LABEL_HALF_H - 2;
    const bottom = chosen.y + LABEL_HALF_H;
    placed.push({ left: chosen.left, right: chosen.right, top, bottom });
    if (Math.hypot((chosen.left + chosen.right) / 2 - cx, chosen.y - cy) > 40) {
      const targetX = chosen.flip ? chosen.right + 2 : chosen.left - 2;
      svg.append(svgEl('line', {
        x1: cx,
        y1: cy,
        x2: targetX,
        y2: chosen.y - 3,
        class: 'dot-tether',
        'aria-hidden': 'true',
      }));
    }
    const label = svgEl('text', { x: chosen.x, y: chosen.y, class: 'dot-label', 'text-anchor': chosen.flip ? 'end' : 'start' });
    label.textContent = anchor.text;
    svg.append(label);
  }
  root.append(svg);

  // Legend under the plot, built with createElement and no innerHTML.
  const legend = document.createElement('div');
  legend.className = 'pareto-legend';
  const legendItems: Array<[string, string]> = [
    ['winner', 'Nash-style pick'],
    ['frontier', 'Pareto frontier'],
    ['dominated', 'Dominated (click any dot to inspect)'],
  ];
  if (solo && solo.coalitionId !== winnerId && result.nashWinner) {
    const saved = solo.totalCostUsd - result.nashWinner.totalCostUsd;
    const pct = solo.totalCostUsd > 0 ? ((saved / solo.totalCostUsd) * 100).toFixed(1) : '0.0';
    const freshGain = result.nashWinner.effectiveShelfLifeDays - solo.effectiveShelfLifeDays;
    legendItems.push([
      'solo',
      `Best solo → winner: ${saved >= 0 ? '−' : '+'}${pct}% cost / ${freshGain >= 0 ? '+' : ''}${freshGain} d shelf-life`,
    ]);
  }
  for (const [kind, label] of legendItems) {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.className = `swatch ${kind}`;
    item.append(swatch, document.createTextNode(label));
    legend.append(item);
  }
  root.append(legend);

  // Compact inspect strip so clustered or keyboard-navigated candidates stay one click away.
  const inspectBar = document.createElement('div');
  inspectBar.className = 'pareto-inspect';
  inspectBar.setAttribute('role', 'group');
  inspectBar.setAttribute('aria-label', 'Inspect coalition options');
  const primaryIds = new Set([
    ...result.paretoFrontier.map((candidate) => candidate.coalitionId),
    ...(solo ? [solo.coalitionId] : []),
  ]);
  const primaryCandidates = allPlacementOrder.filter((candidate) => primaryIds.has(candidate.coalitionId));
  const allDominatedCandidates = allPlacementOrder.filter((candidate) => !primaryIds.has(candidate.coalitionId));
  const dominatedCandidates = allDominatedCandidates.slice(0, PARETO_RENDER_LIMITS.maxDominatedChips);
  const appendInspectChips = (container: HTMLElement, candidates: Candidate[]) => {
    for (const candidate of candidates) {
      const isWinner = candidate.coalitionId === winnerId;
      const isSelected = selectedId === candidate.coalitionId;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `inspect-chip${isWinner ? ' winner' : candidate.dominated ? ' dominated' : ' frontier'}${isSelected ? ' active' : ''}`;
      chip.dataset.inspectId = candidate.coalitionId;
      chip.setAttribute('aria-pressed', String(isSelected));
      chip.textContent = `${candidate.hubs.join(' + ')}, ${formatUsd(candidate.totalCostUsd)}, ${candidate.effectiveShelfLifeDays} d`;
      chip.addEventListener('click', () => onSelect?.(candidate.coalitionId));
      container.append(chip);
    }
  };
  appendInspectChips(inspectBar, primaryCandidates);
  root.append(inspectBar);
  if (dominatedCandidates.length > 0) {
    const details = document.createElement('details');
    details.className = 'pareto-dominated-details';
    const summary = document.createElement('summary');
    summary.textContent = dominatedCandidates.length === allDominatedCandidates.length
      ? `Show ${allDominatedCandidates.length} dominated options`
      : `Show ${dominatedCandidates.length} of ${allDominatedCandidates.length} dominated options`;
    const options = document.createElement('div');
    options.className = 'pareto-dominated-options';
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', 'Inspect dominated coalition options');
    appendInspectChips(options, dominatedCandidates);
    details.append(summary, options);
    root.append(details);
  }

  // Split-lot breakdown for the selected coalition (the Nash-style pick by default),
  // with the Nash-style pick kept clearly badged when another dot is selected.
  const winner = result.nashWinner;
  const shown = selectedOf(result, selectedId) ?? winner;
  if (shown) {
    const isNash = winner !== null && shown.coalitionId === winner.coalitionId;
    const panel = document.createElement('div');
    panel.className = 'breakdown';
    const badge = document.createElement('span');
    badge.className = isNash ? 'badge verified' : 'badge selected';
    badge.textContent = isNash ? 'Nash-style pick' : 'Selected coalition';
    badge.title = 'Nash-style pick: 1:1 buyer-vs-coalition score';
    badge.setAttribute('aria-label', 'Nash-style pick: 1:1 buyer-vs-coalition score');
    panel.append(badge);
    panel.append(text(`${shown.hubs.join(' + ')} via ${shown.legId}`, 'breakdown-title'));
    for (const allocation of shown.allocations) {
      panel.append(text(`${allocation.units} × ${allocation.lotId} (${allocation.hubId}) @ $${allocation.agreedUnitPrice.toFixed(2)}`, 'breakdown-line'));
    }
    const metrics = text(`Landed cost ${formatUsd(shown.totalCostUsd)}, shelf-life ${shown.effectiveShelfLifeDays} d, transit ${shown.transitHours} h, thermal margin ${Number(shown.thermalSafetyMarginHours.toFixed(2))} h`, 'breakdown-line breakdown-metrics');
    panel.append(metrics);
    if (isNash && nadacBenchmark) {
      const comparison = nadacComparisonLine(shown, nadacBenchmark);
      if (comparison) {
        const benchmarkLine = document.createElement('p');
        benchmarkLine.className = 'breakdown-line breakdown-benchmark';
        benchmarkLine.dataset.benchmarkSource = nadacBenchmark.source;
        benchmarkLine.textContent = comparison;
        panel.append(benchmarkLine);
      }
    }
    if (!isNash && winner) {
      panel.append(text(
        `Nash-style pick: ${winner.hubs.join(' + ')} via ${winner.legId} (${formatUsd(winner.totalCostUsd)}, ${winner.effectiveShelfLifeDays} d)`,
        'breakdown-nash',
      ));
    }
    if (shown.dominated) {
      panel.append(text(
        'Inspection only: dominated options cannot be committed. Select a Pareto-frontier or Nash-style pick dot to commit.',
        'breakdown-note muted',
      ));
    }
    root.append(panel);
  }

  // The "Why Coalition Wins" delta always argues for the Nash-style pick; a solo
  // winner gets a single-hub note instead of a meaningless self-comparison.
  if (winner) {
    const note = coalitionDelta(winner, bestSolo(result));
    if (note) {
      const delta = document.createElement('div');
      delta.className = 'delta';
      delta.append(
        text(note.title, 'delta-title'),
        text(note.line, 'delta-line'),
      );
      root.append(delta);
    }
  }

  renderRogueDefenseBanner(root, rogueReport);
}
