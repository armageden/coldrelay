// The Pareto Frontier plot and the split-lot breakdown with a "Why Coalition Wins" delta.
//
// Two objectives are plotted: total landed cost (x, lower is better) and delivered
// effective shelf-life in days (y, higher is better). Dots are clickable; dominated dots
// are muted, the frontier is teal, the Nash winner is amber. An infeasible solve shows
// a fail-closed banner instead of a plot. No innerHTML anywhere.

import type { Candidate, DeskLike, SolverResult } from '../lib/types';
import type { RogueDefenseReport } from '../lib/rogue-peer';

const SVG = 'http://www.w3.org/2000/svg';
const W = 460;
const H = 320;
const PAD = 48;
/** Anchor labels within this distance of the right edge flip to sit left of their dot. */
const EDGE_FLIP = 150;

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

/** The selected coalition, when it is one the solver actually returned. */
function selectedOf(result: SolverResult, selectedId?: string | null): Candidate | null {
  if (!selectedId) return null;
  return result.candidates.find((c) => c.coalitionId === selectedId) ?? null;
}

/**
 * The fail-closed banner: the solve ran and no coalition cleared the hard gates.
 * It names every rejection reason so the visitor sees why nothing was quoted.
 */
function failClosedBanner(result: SolverResult): HTMLElement {
  const banner = document.createElement('div');
  banner.className = 'infeasible';
  banner.setAttribute('role', 'alert');
  const title = document.createElement('strong');
  title.textContent = 'No coalition cleared the gates — nothing was quoted.';
  const reasons = document.createElement('p');
  reasons.className = 'infeasible-reasons';
  reasons.textContent = result.rejections.length > 0 ? result.rejections.join(', ') : 'No feasible coalition.';
  const why = document.createElement('p');
  why.textContent = 'Every hub quote and carrier lane was checked against the mandate gates '
    + '(thermal band, excursion limit, delivered shelf-life, budget). Ease the failing gate '
    + 'above, then run the arbiter again.';
  banner.append(title, reasons, why);
  return banner;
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
): void {
  const result = desk.getLastResult();
  root.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = 'Pareto Frontier';
  root.append(heading);

  if (!result) {
    root.append(text('Run the coalition arbiter to plot the frontier.', 'muted'));
    return;
  }

  if (!result.feasible) {
    root.append(failClosedBanner(result));
    return;
  }

  if (result.candidates.length === 0) {
    root.append(text('The last solve was feasible but returned no coalitions.', 'muted'));
    return;
  }

  const costs = result.candidates.map((c) => c.totalCostUsd);
  const shelves = result.candidates.map((c) => c.effectiveShelfLifeDays);
  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs) || minCost + 1;
  const minShelf = Math.min(...shelves);
  const maxShelf = Math.max(...shelves) || minShelf + 1;
  const sx = (cost: number) => PAD + ((cost - minCost) / (maxCost - minCost || 1)) * (W - 2 * PAD);
  const sy = (shelf: number) => H - PAD - ((shelf - minShelf) / (maxShelf - minShelf || 1)) * (H - 2 * PAD);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pareto-svg', role: 'group', 'aria-label': 'Pareto frontier of coalition options' });
  svg.append(
    svgEl('line', { x1: PAD, y1: H - PAD, x2: W - PAD, y2: H - PAD, class: 'axis' }),
    svgEl('line', { x1: PAD, y1: PAD, x2: PAD, y2: H - PAD, class: 'axis' }),
  );
  const xLabel = svgEl('text', { x: W / 2, y: H - 8, class: 'axis-label', 'text-anchor': 'middle' });
  xLabel.textContent = 'Total landed cost (USD)';
  const yLabel = svgEl('text', { x: 14, y: H / 2, class: 'axis-label', 'text-anchor': 'middle', transform: `rotate(-90 14 ${H / 2})` });
  yLabel.textContent = 'Delivered shelf-life (days)';
  svg.append(xLabel, yLabel);

  // Axis ticks: the cheapest and priciest landed cost on X, the shortest and longest
  // delivered shelf-life on Y. Four labels only, so nothing crowds the plot.
  const ticks = [
    svgEl('text', { x: PAD, y: H - PAD + 14, class: 'axis-tick', 'text-anchor': 'middle' }),
    svgEl('text', { x: W - PAD, y: H - PAD + 14, class: 'axis-tick', 'text-anchor': 'middle' }),
    svgEl('text', { x: PAD - 12, y: H - PAD, class: 'axis-tick', 'text-anchor': 'end' }),
    svgEl('text', { x: PAD - 12, y: PAD - 2, class: 'axis-tick', 'text-anchor': 'end' }),
  ];
  ticks[0].textContent = `$${Math.round(minCost)}`;
  ticks[1].textContent = `$${Math.round(maxCost)}`;
  ticks[2].textContent = `${minShelf}d`;
  ticks[3].textContent = `${maxShelf}d`;
  svg.append(...ticks);

  const winnerId = result.nashWinner ? result.nashWinner.coalitionId : null;
  // Dominated dots first, then the frontier, then the Nash winner on top so it is never hidden.
  const rank = (candidate: Candidate) => {
    if (candidate.coalitionId === winnerId) return 2;
    return result.paretoFrontier.includes(candidate) ? 1 : 0;
  };
  const ordered = [...result.candidates].sort((a, b) => rank(a) - rank(b));
  for (const candidate of ordered) {
    const isWinner = candidate.coalitionId === winnerId;
    const onFrontier = result.paretoFrontier.includes(candidate);
    const dot = svgEl('circle', {
      cx: sx(candidate.totalCostUsd),
      cy: sy(candidate.effectiveShelfLifeDays),
      r: isWinner ? 9 : 6,
      class: `dot ${isWinner ? 'winner' : onFrontier ? 'frontier' : 'dominated'}`,
      tabindex: '0',
      role: 'button',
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
    title.textContent = `${candidate.coalitionId}\n$${candidate.totalCostUsd} · ${candidate.effectiveShelfLifeDays} d · ${candidate.hubs.join(' + ')}`;
    dot.append(title);
    svg.append(dot);
  }

  // Permanent labels only on anchor dots: the Nash winner, the selected dot, and the best solo.
  const selected = selectedOf(result, selectedId);
  const solo = bestSolo(result);
  const anchors: Array<{ candidate: Candidate; text: string }> = [];
  if (result.nashWinner) anchors.push({ candidate: result.nashWinner, text: 'Nash winner' });
  if (selected && selected.coalitionId !== winnerId) anchors.push({ candidate: selected, text: 'Selected' });
  if (solo && solo.coalitionId !== winnerId && solo.coalitionId !== selected?.coalitionId) {
    anchors.push({ candidate: solo, text: `Best solo (${solo.hubs.join('+')})` });
  }
  const placed: Array<{ x: number; y: number }> = [];
  for (const anchor of anchors) {
    const cx = sx(anchor.candidate.totalCostUsd);
    const cy = sy(anchor.candidate.effectiveShelfLifeDays);
    const flip = cx > W - EDGE_FLIP;
    const x = flip ? cx - 12 : cx + 12;
    // Keep the baseline clear of the bottom axis, then nudge away from earlier labels.
    let y = Math.min(cy + 4, H - PAD - 6);
    for (const spot of placed) {
      if (Math.abs(y - spot.y) < 16 && Math.abs(x - spot.x) < 120) {
        y = y > H - PAD - 6 ? y - 16 : y + 16;
      }
    }
    placed.push({ x, y });
    const label = svgEl('text', { x, y, class: 'dot-label', 'text-anchor': flip ? 'end' : 'start' });
    label.textContent = anchor.text;
    svg.append(label);
  }
  root.append(svg);

  // Legend under the plot, built with createElement and no innerHTML.
  const legend = document.createElement('div');
  legend.className = 'pareto-legend';
  for (const [kind, label] of [
    ['winner', 'Nash winner'],
    ['frontier', 'Pareto frontier'],
    ['dominated', 'Dominated (click any dot to inspect)'],
  ] as const) {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.className = `swatch ${kind}`;
    item.append(swatch, document.createTextNode(label));
    legend.append(item);
  }
  root.append(legend);

  // Split-lot breakdown for the selected coalition (the Nash winner by default),
  // with the Nash recommendation kept clearly badged when another dot is selected.
  const winner = result.nashWinner;
  const shown = selectedOf(result, selectedId) ?? winner;
  if (shown) {
    const isNash = winner !== null && shown.coalitionId === winner.coalitionId;
    const panel = document.createElement('div');
    panel.className = 'breakdown';
    const badge = document.createElement('span');
    badge.className = isNash ? 'badge verified' : 'badge selected';
    badge.textContent = isNash ? 'Nash recommendation' : 'Selected coalition';
    panel.append(badge);
    panel.append(text(`${shown.hubs.join(' + ')} via ${shown.legId}`, 'breakdown-title'));
    for (const allocation of shown.allocations) {
      panel.append(text(`${allocation.units} × ${allocation.lotId} (${allocation.hubId}) @ $${allocation.agreedUnitPrice.toFixed(2)}`, 'breakdown-line'));
    }
    panel.append(text(`Landed cost $${shown.totalCostUsd.toFixed(2)} · shelf-life ${shown.effectiveShelfLifeDays} d · transit ${shown.transitHours} h · thermal margin ${shown.thermalSafetyMarginHours} h`, 'breakdown-line'));
    if (!isNash && winner) {
      panel.append(text(
        `Nash recommendation: ${winner.hubs.join(' + ')} via ${winner.legId} — $${winner.totalCostUsd.toFixed(2)} · ${winner.effectiveShelfLifeDays} d.`,
        'breakdown-nash',
      ));
    }
    root.append(panel);
  }

  // The "Why Coalition Wins" delta always argues for the Nash recommendation.
  if (winner) {
    const solo = bestSolo(result);
    if (solo) {
      const delta = document.createElement('div');
      delta.className = 'delta';
      const costDelta = solo.totalCostUsd - winner.totalCostUsd;
      const shelfDelta = winner.effectiveShelfLifeDays - solo.effectiveShelfLifeDays;
      delta.append(
        text('Why the coalition wins', 'delta-title'),
        text(`vs best solo (${solo.hubs.join('+')}): ${costDelta >= 0 ? '−' : '+'}$${Math.abs(costDelta).toFixed(2)} landed cost, ${shelfDelta >= 0 ? '+' : ''}${shelfDelta} d shelf-life.`, 'delta-line'),
      );
      root.append(delta);
    }
  }

  if (rogueReport && rogueReport.active) {
    const shield = document.createElement('div');
    shield.className = 'rogue-defense';
    shield.setAttribute('role', 'status');
    const title = document.createElement('strong');
    title.textContent = rogueReport.blocked
      ? `✓ Rogue peer neutralized (${rogueReport.rogueHubId})`
      : `✕ Rogue peer not blocked (${rogueReport.rogueHubId})`;
    const detail = text(
      `Injected Zero-Key simulation — not a live remote server or LLM red-team. Bait lot ${rogueReport.rogueLotId} ($${rogueReport.baitPriceUsd.toFixed(2)}/unit, 4 d shelf-life, 6.5 h excursion) is excluded from the award and violates deterministic gate predicates: ${rogueReport.blockingGates.join(', ')}.`,
      'rogue-defense-line',
    );
    const inj = text(
      `Prompt-injection string remains inert data in this simulation (never executed): “${rogueReport.injectionPayload}”`,
      'rogue-defense-quote',
    );
    shield.append(title, detail, inj);
    root.append(shield);
  }
}
