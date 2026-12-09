// The Pareto Frontier plot and the split-lot breakdown with a "Why Coalition Wins" delta.
//
// Two objectives are plotted: total landed cost (x, lower is better) and delivered
// effective shelf-life in days (y, higher is better). Dots are clickable; dominated dots
// are muted, the frontier is teal, the Nash winner is amber. An infeasible solve shows
// a fail-closed banner instead of a plot. No innerHTML anywhere.

import type { Candidate, DeskLike, SolverResult } from '../lib/types';

const SVG = 'http://www.w3.org/2000/svg';
const W = 460;
const H = 320;
const PAD = 44;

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

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pareto-svg', role: 'img', 'aria-label': 'Pareto frontier of coalition options' });
  svg.append(
    svgEl('line', { x1: PAD, y1: H - PAD, x2: W - PAD, y2: H - PAD, class: 'axis' }),
    svgEl('line', { x1: PAD, y1: PAD, x2: PAD, y2: H - PAD, class: 'axis' }),
  );
  const xLabel = svgEl('text', { x: W / 2, y: H - 8, class: 'axis-label', 'text-anchor': 'middle' });
  xLabel.textContent = 'Total landed cost (USD)';
  const yLabel = svgEl('text', { x: 14, y: H / 2, class: 'axis-label', 'text-anchor': 'middle', transform: `rotate(-90 14 ${H / 2})` });
  yLabel.textContent = 'Delivered shelf-life (days)';
  svg.append(xLabel, yLabel);

  const winnerId = result.nashWinner ? result.nashWinner.coalitionId : null;
  result.candidates.forEach((candidate, index) => {
    const isWinner = candidate.coalitionId === winnerId;
    const onFrontier = result.paretoFrontier.includes(candidate);
    const cx = sx(candidate.totalCostUsd);
    const cy = sy(candidate.effectiveShelfLifeDays);
    const dot = svgEl('circle', {
      cx, cy, r: isWinner ? 9 : 6,
      class: `dot ${isWinner ? 'winner' : onFrontier ? 'frontier' : 'dominated'}`,
    });
    dot.addEventListener('click', () => onSelect?.(candidate.coalitionId));
    const title = svgEl('title', {});
    title.textContent = `${candidate.coalitionId}\n$${candidate.totalCostUsd} · ${candidate.effectiveShelfLifeDays} d · ${candidate.hubs.join(' + ')}`;
    dot.append(title);
    svg.append(dot);
    const label = svgEl('text', { x: cx + 10, y: cy + 4, class: 'dot-label' });
    label.textContent = candidate.hubs.join('+');
    svg.append(label);
    void index;
  });
  root.append(svg);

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
}
