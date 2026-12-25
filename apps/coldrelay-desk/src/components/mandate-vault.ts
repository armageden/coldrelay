// The Mandate Vault rail: the buyer's `sly_data` inputs, the four normalized weight
// sliders, and the Privacy Lock Inspector that contrasts what stays local with the
// short, sanitized string each peer's consent card shows.
//
// No innerHTML: every node is built with createElement/textContent, so the workbench
// works under a Trusted Types policy.

import type { BuildSanitizedPeerRequest, DeskLike } from '../lib/types';
import type { FdaSignal } from '../lib/fda-signal';
import type { NadacBenchmark } from '../lib/nadac-benchmark';
import { formatBand, formatUsd } from '../lib/format.ts';

const SKUS = ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150', 'MRNA-RESP-20'];
const BANDS = ['2-8C', '-20C'];
const WEIGHTS: Array<[keyof ReturnType<DeskLike['mandate']>, string]> = [
  ['wCost', 'Landed cost'],
  ['wFreshness', 'Freshness'],
  ['wSpeed', 'Speed'],
  ['wThermal', 'Thermal margin'],
];
const PEER_ROLES = ['nordic', 'meridian', 'cryoroute'];

export type TemperatureBandCatalog = Record<string, { tempBand: string } | undefined>;

/** Map the selected storage band onto a −30..+25 °C gauge scale (percent start/width). */
export function temperatureBandSpan(band: string): { start: number; width: number } {
  const normalized = band.trim().toUpperCase();
  const [low, high] = normalized === '-20C' ? [-22, -18] : [2, 8];
  const min = -30;
  const max = 25;
  const clamp = (value: number) => Math.max(0, Math.min(100, value));
  const start = clamp(((low - min) / (max - min)) * 100);
  const end = clamp(((high - min) / (max - min)) * 100);
  return { start: Number(start.toFixed(2)), width: Number((end - start).toFixed(2)) };
}

export function skuMandatePatch(sku: string, catalog: TemperatureBandCatalog): { sku: string; requiredTempBand: string } {
  return {
    sku,
    requiredTempBand: catalog[sku]?.tempBand ?? '2-8C',
  };
}

function field(label: string, control: HTMLElement, className = ''): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = className ? `vault-field ${className}` : 'vault-field';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, control);
  return wrap;
}

function select(id: string, options: string[], value: string, onChange: (value: string) => void): HTMLSelectElement {
  const node = document.createElement('select');
  node.id = id;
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

/** Parse a vault numeric field; `null` means the input reverts to its prior value. */
export function parseVaultNumber(
  raw: string,
  min: number,
  integer = false,
): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || (integer && !Number.isInteger(parsed))) return null;
  return parsed;
}

/**
 * Apply one `change` on a numeric vault field.
 *
 * The field keeps its previous value unless the new one is a finite number that
 * clears `min` (and is an integer when `integer` is true), matching the peer
 * schemas that reject fractional transit or shelf-life days.
 */
export function applyVaultNumberInput(
  node: { value: string },
  current: number,
  min: number,
  integer: boolean,
  onChange: (value: number) => void,
): boolean {
  const parsed = parseVaultNumber(node.value, min, integer);
  if (parsed === null) {
    node.value = String(current);
    return false;
  }
  onChange(parsed);
  return true;
}

function number(
  id: string,
  value: number,
  min: number,
  step: number,
  onChange: (value: number) => void,
  integer = false,
): HTMLInputElement {
  const node = document.createElement('input');
  node.id = id;
  node.type = 'number';
  node.value = String(value);
  node.min = String(min);
  node.step = String(step);
  node.addEventListener('change', () => {
    applyVaultNumberInput(node, value, min, integer, onChange);
  });
  return node;
}

function text(id: string, value: string, placeholder: string, onChange: (value: string) => void): HTMLInputElement {
  const node = document.createElement('input');
  node.id = id;
  node.type = 'text';
  node.value = value;
  node.placeholder = placeholder;
  node.addEventListener('input', () => onChange(node.value));
  return node;
}

function fdaSignalElement(fdaSignal: FdaSignal, onApplyShortage?: () => void): HTMLElement {
  const fda = document.createElement('div');
  fda.className = 'fda-signal';
  fda.setAttribute('aria-label', 'Live U.S. FDA clinical signal');
  const head = document.createElement('div');
  head.className = 'fda-signal-head';
  const pill = document.createElement('span');
  pill.className = `badge ${fdaSignal.source === 'openFDA live' ? 'verified' : 'selected'}`;
  pill.textContent = fdaSignal.source === 'openFDA live' ? 'openFDA Live' : 'Static FDA baseline';
  const link = document.createElement('a');
  link.href = fdaSignal.sourceUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = fdaSignal.endpointLabel;
  head.append(pill, link);

  const prod = document.createElement('p');
  prod.className = 'fda-signal-product';
  prod.textContent = fdaSignal.genericName ?? fdaSignal.productName;

  const meta = document.createElement('p');
  meta.className = 'fda-signal-meta';
  const detail = document.createElement('span');
  detail.textContent = fdaSignal.detail;
  meta.append(detail);
  const updated = document.createElement('span');
  updated.className = 'fda-signal-updated';
  updated.textContent = `Updated ${fdaSignal.updated}`;
  meta.append(updated);

  const isShortage = /discontinued|current|shortage/i.test(fdaSignal.detail);
  fda.append(head, prod, meta);
  if (isShortage && onApplyShortage) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fda-shortage-btn';
    btn.textContent = 'Apply shortage weights';
    btn.title = 'Shift mandate weights toward freshness (0.35) and speed (0.25) in response to the FDA shortage signal.';
    btn.addEventListener('click', onApplyShortage);
    fda.append(btn);
  }

  const note = document.createElement('p');
  note.className = 'fda-signal-note';
  note.textContent = 'Demo inventory & openFDA informational signal — not clinical guidance';
  fda.append(note);
  return fda;
}

export function updateFdaSignal(root: HTMLElement, fdaSignal: FdaSignal, onApplyShortage?: () => void): boolean {
  const current = root.querySelector<HTMLElement>('.fda-signal');
  if (!current) return false;
  const updated = fdaSignalElement(fdaSignal, onApplyShortage);
  current.replaceChildren(...Array.from(updated.childNodes));
  return true;
}

function nadacBenchmarkElement(benchmark: NadacBenchmark): HTMLElement {
  const box = document.createElement('div');
  box.className = 'nadac-benchmark';
  box.dataset.source = benchmark.source;
  box.setAttribute('aria-label', 'CMS Medicaid NADAC federal price benchmark');
  const head = document.createElement('div');
  head.className = 'nadac-benchmark-head';
  const dot = document.createElement('span');
  dot.className = 'nadac-status-dot';
  dot.setAttribute('aria-hidden', 'true');
  const pill = document.createElement('span');
  pill.className = `badge ${benchmark.source === 'live' ? 'verified' : 'selected'}`;
  pill.textContent = benchmark.source === 'live'
    ? 'CMS NADAC Live'
    : benchmark.source === 'snapshot'
      ? 'CMS NADAC Snapshot'
      : 'Not listed in NADAC';
  const link = document.createElement('a');
  link.href = benchmark.sourceUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'CMS Medicaid NADAC';
  head.append(dot, pill, link);

  const label = document.createElement('p');
  label.className = 'nadac-benchmark-label';
  label.textContent = benchmark.label;
  box.append(head, label);

  if (benchmark.ndcDescription) {
    const product = document.createElement('p');
    product.className = 'nadac-benchmark-product';
    product.textContent = benchmark.ndc
      ? `${benchmark.ndcDescription} · NDC ${benchmark.ndc}`
      : benchmark.ndcDescription;
    box.append(product);
  }
  if (benchmark.nadacPerUnit !== null && benchmark.pricingUnit && benchmark.effectiveDate) {
    const meta = document.createElement('p');
    meta.className = 'nadac-benchmark-meta';
    meta.textContent = `${formatUsd(benchmark.nadacPerUnit)} / ${benchmark.pricingUnit} · effective ${benchmark.effectiveDate}`;
    box.append(meta);
  }
  const note = document.createElement('p');
  note.className = 'nadac-benchmark-note';
  note.textContent = benchmark.note;
  box.append(note);
  return box;
}

export function updateNadacBenchmark(root: HTMLElement, benchmark: NadacBenchmark): boolean {
  const current = root.querySelector<HTMLElement>('.nadac-benchmark');
  if (!current) return false;
  const updated = nadacBenchmarkElement(benchmark);
  current.replaceChildren(...Array.from(updated.childNodes));
  current.dataset.source = benchmark.source;
  return true;
}

/** The raw vault snapshot, for the `sly_data` fields the solver mandate omits. */
function vaultSnapshot(desk: DeskLike): Record<string, unknown> {
  const store = (desk as unknown as { mandateStore?: { snapshot(): Record<string, unknown> } }).mandateStore;
  return typeof store?.snapshot === 'function' ? store.snapshot() : {};
}

/**
 * Render the vault into `root` and wire it to the shared desk.
 *
 * `onChange` runs after an edit lands, so the page can re-render the Privacy Lock
 * readout and the commit button. It fires on `change` (blur, Enter, release)
 * rather than `input`, so dragging a slider or typing the cohort note never
 * destroys the control. `onEdit` is the lightweight live-commit-state sync for
 * solver-affecting slider movement while the drag is still underway.
 * `onApplyShortage` is the shared shortage action (main.ts applies the weights and
 * updates `#status`); it falls back to a local weight patch when not supplied.
 */
export function renderMandateVault(
  root: HTMLElement,
  desk: DeskLike,
  buildSanitizedPeerRequest: BuildSanitizedPeerRequest,
  catalog: TemperatureBandCatalog,
  onChange?: () => void,
  fdaSignal?: FdaSignal | null,
  onEdit?: () => void,
  onApplyShortage?: () => void,
  nadacBenchmark?: NadacBenchmark | null,
): void {
  const mandate = desk.mandate();
  const vault = vaultSnapshot(desk);
  const cohortNote = typeof vault.patientCohortNote === 'string' ? vault.patientCohortNote : '';
  const commit = (partial: Record<string, unknown>) => {
    desk.setMandate(partial);
    onChange?.();
  };
  root.replaceChildren();

  const heading = document.createElement('h2');
  heading.textContent = 'Mandate Vault';
  const bandRule = document.createElement('div');
  bandRule.className = 'cold-chain-rule';
  bandRule.setAttribute('aria-hidden', 'true');
  const gauge = document.createElement('div');
  gauge.className = 'temp-gauge';
  const bandSpan = temperatureBandSpan(mandate.requiredTempBand);
  gauge.style.setProperty('--band-start', `${bandSpan.start}%`);
  gauge.style.setProperty('--band-width', `${bandSpan.width}%`);
  const gaugeBand = document.createElement('span');
  gaugeBand.className = 'temp-gauge-band';
  gauge.append(gaugeBand);
  const caption = document.createElement('div');
  caption.className = 'temp-gauge-caption';
  const scaleLow = document.createElement('span');
  scaleLow.textContent = '−30 °C';
  const bandLabel = document.createElement('span');
  bandLabel.className = 'cold-chain-rule-label';
  bandLabel.textContent = formatBand(mandate.requiredTempBand);
  const scaleHigh = document.createElement('span');
  scaleHigh.textContent = '+25 °C';
  caption.append(scaleLow, bandLabel, scaleHigh);
  bandRule.append(gauge, caption);
  root.append(heading, bandRule);

  const grid = document.createElement('div');
  grid.className = 'vault-grid';
  grid.append(
    field('SKU', select('vault-sku', SKUS, mandate.sku, (v) => commit(skuMandatePatch(v, catalog)))),
    field('Units', number('vault-requiredUnits', mandate.requiredUnits, 1, 1, (v) => commit({ requiredUnits: v }), true)),
    field('Temp band', select('vault-requiredTempBand', BANDS, mandate.requiredTempBand, (v) => commit({ requiredTempBand: v }))),
    field('Budget USD', number('vault-maxBudgetUsd', mandate.maxBudgetUsd, 1, 1, (v) => commit({ maxBudgetUsd: v }))),
    field('Min shelf-life (d)', number('vault-minRemainingShelfLifeDays', mandate.minRemainingShelfLifeDays, 0, 1, (v) => commit({ minRemainingShelfLifeDays: v }), true)),
    field('Max transit (h)', number('vault-maxTransitHours', mandate.maxTransitHours, 1, 1, (v) => commit({ maxTransitHours: v }), true)),
    field(
      'Patient cohort note (stays on this page)',
      text('vault-patientCohortNote', cohortNote, 'Optional clinic note (stays local)', (v) => {
        desk.setMandate({ patientCohortNote: v });
        const note = root.querySelector('#vault-cohort-note');
        if (note) note.textContent = `Cohort note: ${v || '—'}`;
      }),
      'vault-field-wide',
    ),
  );
  root.append(grid);

  if (fdaSignal) {
    root.append(fdaSignalElement(
      fdaSignal,
      onApplyShortage ?? (() => commit({ wCost: 0.25, wFreshness: 0.35, wSpeed: 0.25, wThermal: 0.15 })),
    ));
  }
  if (nadacBenchmark) {
    root.append(nadacBenchmarkElement(nadacBenchmark));
  }

  const weights = document.createElement('div');
  weights.className = 'vault-weights';
  const weightOutputs = new Map<keyof ReturnType<DeskLike['mandate']>, HTMLOutputElement>();
  const syncWeightOutputs = () => {
    const latest = desk.mandate();
    for (const [weightKey, out] of weightOutputs) {
      out.textContent = Number(latest[weightKey]).toFixed(2);
    }
  };
  for (const [key, label] of WEIGHTS) {
    const row = document.createElement('div');
    row.className = 'vault-weight-row';
    const inputId = `vault-weight-${String(key)}`;
    const labelEl = document.createElement('label');
    labelEl.htmlFor = inputId;
    labelEl.textContent = label;
    const input = document.createElement('input');
    input.id = inputId;
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.05';
    input.value = String(mandate[key]);
    const output = document.createElement('output');
    output.className = 'vault-weight-value';
    output.htmlFor = inputId;
    output.textContent = Number(mandate[key]).toFixed(2);
    weightOutputs.set(key, output);
    input.addEventListener('input', () => {
      desk.setMandate({ [key]: Number(input.value) } as Record<string, unknown>);
      syncWeightOutputs();
      onEdit?.();
    });
    input.addEventListener('change', () => onChange?.());
    row.append(labelEl, input, output);
    weights.append(row);
  }
  root.append(weights);

  // Privacy Lock Inspector.
  const lock = document.createElement('div');
  lock.className = 'privacy-lock';
  const lockTitle = document.createElement('h3');
  lockTitle.textContent = 'Private mandate — stays on this page';
  const lockSpec = document.createElement('p');
  lockSpec.className = 'lock-spec';
  lockSpec.textContent = 'Spec field: sly_data (local only)';
  const keptLocal = document.createElement('div');
  keptLocal.className = 'lock-col kept';
  const keptTitle = document.createElement('strong');
  keptTitle.textContent = 'Kept local (never sent)';
  const keptList = document.createElement('ul');
  for (const line of [
    `Budget: ${formatUsd(mandate.maxBudgetUsd)}`,
    `Min shelf-life: ${mandate.minRemainingShelfLifeDays} d`,
    `Weights: ${[mandate.wCost, mandate.wFreshness, mandate.wSpeed, mandate.wThermal].map((weight) => Number(weight).toFixed(2)).join('/')}`,
    `Cohort note: ${cohortNote || '—'}`,
  ]) {
    const li = document.createElement('li');
    li.textContent = line;
    if (line.startsWith('Cohort note:')) li.id = 'vault-cohort-note';
    keptList.append(li);
  }
  keptLocal.append(keptTitle, keptList);

  const sent = document.createElement('div');
  sent.className = 'lock-col sent';
  const sentTitle = document.createElement('strong');
  sentTitle.textContent = 'Sent to each peer via consent (<140 chars)';
  const sentList = document.createElement('ul');
  for (const role of PEER_ROLES) {
    const text = buildSanitizedPeerRequest(mandate, role);
    const li = document.createElement('li');
    li.textContent = `${role}: “${text}” (${text.length})`;
    sentList.append(li);
  }
  sent.append(sentTitle, sentList);
  lock.append(lockTitle, lockSpec, keptLocal, sent);
  root.append(lock);
}
