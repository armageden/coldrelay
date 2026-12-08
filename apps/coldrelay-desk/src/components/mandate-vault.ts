// The Mandate Vault rail: the buyer's `sly_data` inputs, the four normalized weight
// sliders, and the Privacy Lock Inspector that contrasts what stays local with the
// short, sanitized string each peer's consent card shows.
//
// No innerHTML: every node is built with createElement/textContent, so the workbench
// works under a Trusted Types policy.

import type { BuildSanitizedPeerRequest, DeskLike } from '../lib/types';

const SKUS = ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150', 'MRNA-RESP-20'];
const BANDS = ['2-8C', '-20C'];
const WEIGHTS: Array<[keyof ReturnType<DeskLike['mandate']>, string]> = [
  ['wCost', 'Landed cost'],
  ['wFreshness', 'Freshness'],
  ['wSpeed', 'Speed'],
  ['wThermal', 'Thermal margin'],
];
const PEER_ROLES = ['nordic', 'meridian', 'cryoroute'];

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'vault-field';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, control);
  return wrap;
}

function select(options: string[], value: string, onChange: (value: string) => void): HTMLSelectElement {
  const node = document.createElement('select');
  for (const option of options) {
    const el = document.createElement('option');
    el.value = option;
    el.textContent = option;
    el.selected = option === value;
    node.append(el);
  }
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

function number(value: number, min: number, step: number, onChange: (value: number) => void): HTMLInputElement {
  const node = document.createElement('input');
  node.type = 'number';
  node.value = String(value);
  node.min = String(min);
  node.step = String(step);
  node.addEventListener('change', () => onChange(Number(node.value)));
  return node;
}

/** Render the vault into `root` and wire it to the shared desk. */
export function renderMandateVault(
  root: HTMLElement,
  desk: DeskLike,
  buildSanitizedPeerRequest: BuildSanitizedPeerRequest,
): void {
  const mandate = desk.mandate();
  root.replaceChildren();

  const heading = document.createElement('h2');
  heading.textContent = 'Mandate Vault';
  root.append(heading);

  const grid = document.createElement('div');
  grid.className = 'vault-grid';
  grid.append(
    field('SKU', select(SKUS, mandate.sku, (v) => desk.setMandate({ sku: v }))),
    field('Units', number(mandate.requiredUnits, 1, 10, (v) => desk.setMandate({ requiredUnits: v }))),
    field('Temp band', select(BANDS, mandate.requiredTempBand, (v) => desk.setMandate({ requiredTempBand: v }))),
    field('Budget USD', number(mandate.maxBudgetUsd, 1, 100, (v) => desk.setMandate({ maxBudgetUsd: v }))),
    field('Min shelf-life (d)', number(mandate.minRemainingShelfLifeDays, 0, 1, (v) => desk.setMandate({ minRemainingShelfLifeDays: v }))),
    field('Max transit (h)', number(mandate.maxTransitHours, 1, 1, (v) => desk.setMandate({ maxTransitHours: v }))),
  );
  root.append(grid);

  const weights = document.createElement('div');
  weights.className = 'vault-weights';
  for (const [key, label] of WEIGHTS) {
    const row = document.createElement('div');
    row.className = 'vault-weight-row';
    const span = document.createElement('span');
    span.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.05';
    input.value = String(mandate[key]);
    input.addEventListener('input', () => desk.setMandate({ [key]: Number(input.value) } as Record<string, unknown>));
    row.append(span, input);
    weights.append(row);
  }
  root.append(weights);

  // Privacy Lock Inspector.
  const lock = document.createElement('div');
  lock.className = 'privacy-lock';
  const lockTitle = document.createElement('h3');
  lockTitle.textContent = 'sly_data Privacy Lock';
  const keptLocal = document.createElement('div');
  keptLocal.className = 'lock-col kept';
  const keptTitle = document.createElement('strong');
  keptTitle.textContent = 'Kept local (sly_data)';
  const keptList = document.createElement('ul');
  for (const line of [
    `Budget: $${mandate.maxBudgetUsd}`,
    `Min shelf-life: ${mandate.minRemainingShelfLifeDays} d`,
    `Weights: ${mandate.wCost}/${mandate.wFreshness}/${mandate.wSpeed}/${mandate.wThermal}`,
  ]) {
    const li = document.createElement('li');
    li.textContent = line;
    keptList.append(li);
  }
  keptLocal.append(keptTitle, keptList);

  const sent = document.createElement('div');
  sent.className = 'lock-col sent';
  const sentTitle = document.createElement('strong');
  sentTitle.textContent = 'Sent via Consent Card (<140 chars)';
  const sentList = document.createElement('ul');
  for (const role of PEER_ROLES) {
    const text = buildSanitizedPeerRequest(mandate, role);
    const li = document.createElement('li');
    li.textContent = `${role}: “${text}” (${text.length})`;
    sentList.append(li);
  }
  sent.append(sentTitle, sentList);
  lock.append(lockTitle, keptLocal, sent);
  root.append(lock);
}
