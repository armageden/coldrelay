// The Pareto Frontier plot and the split-lot breakdown with a "Why Coalition Wins" delta.
//
// Two objectives are plotted: total landed cost (x, lower is better) and delivered
// effective shelf-life in days (y, higher is better). Dots are clickable; dominated dots
// are muted, the frontier is teal, the Nash winner is amber. No innerHTML anywhere.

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

/** Render the plot into `root`; `onSelect` receives the clicked coalition id. */
export function renderParetoChart(root: HTMLElement, desk: DeskLike, onSelect?: (id: string) => void): void {
  const result = desk.getLastResult();
  root.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = 'Pareto Frontier';
  root.append(heading);

  if (!result || result.candidates.length === 0) {
    root.append(text('Run the coalition arbiter to plot the frontier.', 'muted'));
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

  // Split-lot breakdown and the "Why Coalition Wins" delta.
  const winner = result.nashWinner;
  if (winner) {
    const panel = document.createElement('div');
    panel.className = 'breakdown';
    panel.append(text(`Nash winner: ${winner.hubs.join(' + ')} via ${winner.legId}`, 'breakdown-title'));
    for (const allocation of winner.allocations) {
      panel.append(text(`${allocation.units} × ${allocation.lotId} (${allocation.hubId}) @ $${allocation.agreedUnitPrice.toFixed(2)}`, 'breakdown-line'));
    }
    panel.append(text(`Landed cost $${winner.totalCostUsd.toFixed(2)} · shelf-life ${winner.effectiveShelfLifeDays} d · transit ${winner.transitHours} h · thermal margin ${winner.thermalSafetyMarginHours} h`, 'breakdown-line'));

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
      panel.append(delta);
    }
    root.append(panel);
  }
}
