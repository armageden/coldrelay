// ColdRelay Desk workbench entry.
//
// Loads the one shared desk store from its exact URL (/js/desk-store.js), boots the
// assistant (/site.js), and wires the Mandate Vault, the Pareto Frontier, the receipt
// ledger, the Zero-Key runner, and the commit CTA. Everything shares one desk instance.

import { renderMandateVault, updateFdaSignal, updateNadacBenchmark, type TemperatureBandCatalog } from './components/mandate-vault';
import { arbiterStatusMessage, maybeScrollParetoIntoView, renderParetoChart } from './components/pareto-chart';
import { clearInFlightWrites, hasInFlightWrites, renderReceiptLedger } from './components/receipt-ledger';
import './styles/workbench.css';
import { createFdaSignalRefresher, getCachedFdaSignal, type FdaSignal } from './lib/fda-signal';
import {
  createNadacBenchmarkRefresher,
  getCachedNadacBenchmark,
  type NadacBenchmark,
} from './lib/nadac-benchmark';
import { evaluateRogueDefense, type RogueDefenseReport, type RogueGateCatalog } from './lib/rogue-peer';
import { assistantCollapsedFor } from './lib/ui-mode';
import {
  PEERS,
  openPeerConfirmationWindow,
  preloadRuntime,
  resetPeerDemoStates,
  runZeroKeyFederation,
} from './lib/zero-key-runner';
import type { BuildSanitizedPeerRequest, Candidate, DeskLike, PeerWrite } from './lib/types';

const PRESET_LABELS: Record<string, string> = {
  insulin400: 'Insulin (400 u, 2–8 °C)',
  rabiesIg250: 'Rabies IG (250 u, 2–8 °C)',
  ultraCold180: 'Ultra-Cold (180 u, −20 °C)',
};

let desk: DeskLike;
let buildSanitizedPeerRequest: BuildSanitizedPeerRequest;
let SCENARIO_PRESETS: Record<string, Record<string, unknown>>;

/** The Pareto dot the visitor last clicked, or null to follow the Nash winner. */
let selectedCoalitionId: string | null = null;

/** Whether the adversarial rogue-peer red-team simulation is active on the next run. */
let roguePeerEnabled = false;

/** Most recent rogue-peer defense summary for the latest solve, or null when off. */
let lastRogueReport: RogueDefenseReport | null = null;

/** Active openFDA signal for the current mandate SKU. */
let currentFdaSignal: FdaSignal | null = null;
const fdaRefresher = createFdaSignalRefresher();

/** Active CMS Medicaid NADAC benchmark for the current mandate SKU. */
let currentNadacBenchmark: NadacBenchmark | null = null;
const nadacRefresher = createNadacBenchmarkRefresher();

/** Whether one Zero-Key federation is already in flight. */
let arbiterRunning = false;

/** Whether one full four-origin reset is already in flight. */
let resetting = false;

/** True when the assistant runtime failed to boot, leaving Zero-Key unavailable. */
let runtimeFailed = false;

/** Whether a coalition hold commit is already in flight. */
let commitRunning = false;

/** Catalog facts used only to evaluate the injected rogue fixture's gate violations. */
type ColdchainCatalogEntry = { maxExcursionHours: number; tempBand: string };
let coldchainCatalog: Record<string, ColdchainCatalogEntry | undefined> = {};

function applyShortageWeights(): void {
  if (arbiterRunning || resetting) return;
  desk.setMandate({ wCost: 0.25, wFreshness: 0.35, wSpeed: 0.25, wThermal: 0.15 });
  setStatus('Applied FDA shortage urgency weights (freshness 0.35, speed 0.25). Re-run the arbiter to re-solve.');
  render();
}

function refreshFdaSignal(sku: string): void {
  currentFdaSignal = getCachedFdaSignal(sku);
  void fdaRefresher.refresh(sku, (signal) => {
    if (desk.mandate().sku !== sku) return;
    currentFdaSignal = signal;
    // Update the existing signal without replacing the vault or dropping focus.
    const vault = el('vault');
    if (!updateFdaSignal(vault, currentFdaSignal, applyShortageWeights)) {
      renderMandateVault(
        vault,
        desk,
        buildSanitizedPeerRequest,
        coldchainCatalog,
        render,
        currentFdaSignal,
        syncCommitButton,
        applyShortageWeights,
        currentNadacBenchmark,
      );
    }
  });
}

function refreshNadacBenchmark(sku: string): void {
  currentNadacBenchmark = getCachedNadacBenchmark(sku);
  void nadacRefresher.refresh(sku, (benchmark) => {
    if (desk.mandate().sku !== sku) return;
    currentNadacBenchmark = benchmark;
    // Update the existing benchmark box without replacing the vault or dropping focus.
    const vault = el('vault');
    if (!updateNadacBenchmark(vault, benchmark)) {
      renderMandateVault(
        vault,
        desk,
        buildSanitizedPeerRequest,
        coldchainCatalog,
        render,
        currentFdaSignal,
        syncCommitButton,
        applyShortageWeights,
        currentNadacBenchmark,
      );
    }
  });
}

function syncRogueButton(): void {
  const btn = document.getElementById('rogue-toggle');
  if (!btn) return;
  (btn as HTMLButtonElement).disabled = arbiterRunning || resetting;
  btn.setAttribute('aria-pressed', String(roguePeerEnabled));
  btn.classList.toggle('active', roguePeerEnabled);
  btn.textContent = roguePeerEnabled ? 'Simulate rogue bid: ON' : 'Simulate rogue bid: Off';
}

/** Collapse the optional assistant panel on boot in Zero-Key mode; a keyed mode stays open. */
function syncAssistantDetails(): void {
  const details = document.getElementById('assistant-details') as HTMLDetailsElement | null;
  if (!details) return;
  details.open = !assistantCollapsedFor(
    typeof document !== 'undefined' ? document.documentElement.dataset.coldrelayKey : undefined,
  );
}

/**
 * The coalition a commit would seal: the clicked Pareto-frontier dot, or the Nash
 * winner when nothing (or a dominated dot) is selected.
 */
function selectedCandidate(): Candidate | null {
  const result = desk.getLastResult();
  if (!result || !selectedCoalitionId) return null;
  const candidate = result.candidates.find((c) => c.coalitionId === selectedCoalitionId);
  return candidate && result.paretoFrontier.includes(candidate) ? candidate : null;
}

function selectCoalition(id: string): void {
  selectedCoalitionId = selectedCoalitionId === id ? null : id;
  render();
  if (selectedCoalitionId && !selectedCandidate()) {
    setStatus('Dominated option selected for inspection only — only Pareto-frontier coalitions can be committed.');
  }
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
}

function setStatus(message: string): void {
  el('status').textContent = message;
}

function syncResetButton(): void {
  const button = document.getElementById('reset') as HTMLButtonElement | null;
  if (button) button.disabled = arbiterRunning || commitRunning || resetting || hasInFlightWrites();
  const runButton = document.getElementById('run-arbiter') as HTMLButtonElement | null;
  if (runButton) {
    runButton.disabled = arbiterRunning || resetting || runtimeFailed;
    if (runtimeFailed) runButton.title = 'The assistant runtime failed to load. Reload to retry.';
  }
}

function syncVaultInputs(): void {
  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#vault input, #vault select')
    .forEach((input) => { input.disabled = arbiterRunning || resetting; });
}

function log(message: string): void {
  const list = el('run-log');
  const item = document.createElement('li');
  item.textContent = message;
  list.append(item);
}

function peerFor(role: string): { origin: string; label: string } {
  const peer = PEERS.find((candidate) => candidate.role === role);
  if (!peer) throw new Error(`unknown peer ${role}`);
  return { origin: peer.origin, label: peer.label };
}

function syncCommitButton(): void {
  const result = desk.getLastResult();
  const state = desk.getDeskState() as { version: number; solvedVersion: number | null };
  const commitButton = el('commit-hold') as HTMLButtonElement;
  // The desk store records the version its last solve was quoted at. A
  // solver-affecting vault edit or a commit bumps the version and leaves that solve
  // stale, so the commit stays disabled until the arbiter runs again. Both the
  // Zero-Key button and the assistant's own `solve_coalition` set it.
  const stale = state.solvedVersion == null || state.solvedVersion !== state.version;
  const dominatedSelected = Boolean(result && selectedCoalitionId && !selectedCandidate());
  commitButton.disabled = commitRunning || arbiterRunning || resetting || !(result && result.nashWinner) || stale || dominatedSelected;
  commitButton.title = dominatedSelected
    ? 'Only Pareto-frontier options can be committed — select a frontier dot or the Nash-style pick.'
    : selectedCandidate()
      ? 'Seal the coalition selected on the Pareto frontier.'
      : 'Seal the Nash-style coalition pick.';
}

interface FocusSnapshot {
  container: 'vault' | 'pareto' | 'ledger';
  selector: string;
}

function captureFocus(): FocusSnapshot | null {
  const active = document.activeElement as (HTMLElement | SVGElement | null);
  if (!active) return null;
  const vault = document.getElementById('vault');
  if (vault && vault.contains(active) && active.id) {
    return { container: 'vault', selector: `#${CSS.escape(active.id)}` };
  }
  const pareto = document.getElementById('pareto');
  if (pareto && pareto.contains(active)) {
    const coalitionId = active.getAttribute('data-coalition-id');
    if (coalitionId) return { container: 'pareto', selector: `[data-coalition-id="${CSS.escape(coalitionId)}"]` };
    const inspectId = active.getAttribute('data-inspect-id');
    if (inspectId) return { container: 'pareto', selector: `[data-inspect-id="${CSS.escape(inspectId)}"]` };
  }
  const ledger = document.getElementById('ledger');
  if (ledger && ledger.contains(active)) {
    const writeKey = active.getAttribute('data-write-key');
    if (writeKey) return { container: 'ledger', selector: `[data-write-key="${CSS.escape(writeKey)}"]` };
  }
  return null;
}

function restoreFocus(snapshot: FocusSnapshot | null): void {
  if (!snapshot) return;
  const target = document.getElementById(snapshot.container)?.querySelector(snapshot.selector) as
    | { focus?: (opts?: FocusOptions) => void }
    | null;
  target?.focus?.({ preventScroll: true });
}

function mandateMatchesPreset(mandate: ReturnType<DeskLike['mandate']>, preset: Record<string, unknown>): boolean {
  return (
    mandate.sku === preset.sku
    && mandate.requiredUnits === preset.requiredUnits
    && mandate.requiredTempBand === preset.requiredTempBand
    && mandate.maxBudgetUsd === preset.maxBudgetUsd
    && mandate.minRemainingShelfLifeDays === preset.minRemainingShelfLifeDays
    && mandate.maxTransitHours === preset.maxTransitHours
    && Math.abs(mandate.wCost - Number(preset.wCost)) < 1e-4
    && Math.abs(mandate.wFreshness - Number(preset.wFreshness)) < 1e-4
    && Math.abs(mandate.wSpeed - Number(preset.wSpeed)) < 1e-4
    && Math.abs(mandate.wThermal - Number(preset.wThermal)) < 1e-4
  );
}

function syncPresetButtons(): void {
  const mandate = desk.mandate();
  const chips = document.querySelectorAll<HTMLButtonElement>('#presets button.chip');
  chips.forEach((chip) => {
    chip.disabled = arbiterRunning || resetting;
    const key = chip.dataset.presetKey;
    const preset = key ? SCENARIO_PRESETS[key] : undefined;
    const active = Boolean(preset && mandateMatchesPreset(mandate, preset));
    chip.setAttribute('aria-pressed', String(active));
    chip.classList.toggle('active', active);
  });
}

function render(): void {
  const focus = captureFocus();
  const sku = desk.mandate().sku;
  refreshFdaSignal(sku);
  refreshNadacBenchmark(sku);
  syncRogueButton();
  syncPresetButtons();
  renderMandateVault(
    el('vault'),
    desk,
    buildSanitizedPeerRequest,
    coldchainCatalog,
    render,
    currentFdaSignal,
    syncCommitButton,
    applyShortageWeights,
    currentNadacBenchmark,
  );
  syncVaultInputs();
  renderParetoChart(el('pareto'), desk, selectCoalition, selectedCoalitionId, lastRogueReport, currentNadacBenchmark);
  renderReceiptLedger(el('ledger'), desk, (write: PeerWrite) =>
    openPeerConfirmationWindow(peerFor(write.peerRole), write.action, write.args));
  syncResetButton();
  syncCommitButton();
  restoreFocus(focus);
}

function renderPresets(): void {
  const bar = el('presets');
  bar.replaceChildren();
  for (const [key, preset] of Object.entries(SCENARIO_PRESETS)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.presetKey = key;
    chip.setAttribute('aria-pressed', 'false');
    chip.textContent = PRESET_LABELS[key] ?? key;
    chip.addEventListener('click', () => {
      if (arbiterRunning || resetting) return;
      desk.setMandate(preset);
      setStatus(`${PRESET_LABELS[key] ?? key} loaded.`);
      render();
    });
    bar.append(chip);
  }
  syncPresetButtons();
}

interface ColdRelayEngine {
  onConsent?: (info: unknown) => Promise<string>;
  requestConsent?: (info: unknown) => Promise<string>;
  onActionConfirm?: (items: Array<Record<string, unknown>>) => Promise<boolean>;
  resetHistory?: () => void;
  consent?: Map<string, string>;
}

function engineOrNull(): ColdRelayEngine | null {
  return (globalThis as unknown as { __coldrelayEngine?: ColdRelayEngine }).__coldrelayEngine ?? null;
}

async function runArbiter(): Promise<void> {
  if (arbiterRunning) return;
  if (resetting) {
    setStatus('Wait for the demo reset to finish before running the arbiter.');
    return;
  }
  if (commitRunning) {
    setStatus('Finish or cancel the commit dialog before running the arbiter again.');
    return;
  }
  const engine = engineOrNull();
  if (!engine) {
    setStatus(runtimeFailed
      ? 'The assistant runtime failed to load, so the Zero-Key arbiter cannot run. Reload to retry.'
      : 'The assistant engine is still booting. Try again in a moment.');
    return;
  }
  const button = el('run-arbiter') as HTMLButtonElement;
  const assistantDetails = document.getElementById('assistant-details') as HTMLDetailsElement | null;
  if (assistantDetails) assistantDetails.open = true;
  arbiterRunning = true;
  button.disabled = true;
  syncPresetButtons();
  syncRogueButton();
  syncResetButton();
  syncVaultInputs();
  syncCommitButton();
  try {
    setStatus('Collecting peer quotes with your consent…');
    let connected = 0;
    const result = await runZeroKeyFederation(
      engine,
      desk,
      buildSanitizedPeerRequest,
      {
        onPending: (peer) => setStatus(`Asking ${peer.label}…`),
        onDeclined: (peer) => log(`Declined ${peer.label} — no contact made.`),
        onConnected: (peer) => {
          connected += 1;
          log(`${peer.label} answered.`);
        },
        onError: (peer, error) => log(`${peer.label} error: ${error.message}`),
      },
      {},
      { includeRoguePeer: roguePeerEnabled },
    );
    if (result) {
      selectedCoalitionId = null;
    }
    lastRogueReport = result && roguePeerEnabled ? evaluateRogueDefense(result, desk.mandate(), coldchainCatalog) : null;
    if (lastRogueReport) {
      log('Local rogue-bid simulation injected: bait lot ($1.50/u, 4 d, 6.5 h excursion) + inert injection text rejected by deterministic gates.');
    }
    render();
    maybeScrollParetoIntoView(el('pareto'));
    setStatus(arbiterStatusMessage(result, connected));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('arbiter run failed', error);
    log(`Arbiter run failed: ${message}`);
    setStatus(`Arbiter run failed: ${message}`);
  } finally {
    arbiterRunning = false;
    button.disabled = false;
    syncPresetButtons();
    syncRogueButton();
    syncResetButton();
    syncVaultInputs();
    syncCommitButton();
  }
}

async function commitHold(): Promise<void> {
  if (commitRunning) return;
  if (resetting) {
    setStatus('Wait for the demo reset to finish before committing.');
    return;
  }
  if (arbiterRunning) {
    setStatus('Wait for the arbiter run to finish before committing.');
    return;
  }
  const result = desk.getLastResult();
  if (!result || !result.nashWinner) {
    setStatus('Run the arbiter first.');
    return;
  }
  if (selectedCoalitionId && !selectedCandidate()) {
    setStatus('Dominated option selected for inspection only — only Pareto-frontier coalitions can be committed.');
    return;
  }
  const winner = selectedCandidate() ?? result.nashWinner;
  const state = desk.getDeskState() as { version: number };
  const engine = engineOrNull();
  commitRunning = true;
  (el('commit-hold') as HTMLButtonElement).disabled = true;
  syncResetButton();
  try {
    let confirmed = false;
    try {
      confirmed = typeof engine?.onActionConfirm === 'function'
        ? await engine.onActionConfirm([{
            action: 'commit_coalition_hold',
            description: 'Seal coalition settlement receipt and prepare peer confirmations.',
            origin: location.origin,
            effect: 'irreversible',
            arguments: {
              coalitionId: winner.coalitionId,
              expectedVersion: state.version,
              expectedTotalUsd: winner.totalCostUsd,
            },
          }])
        : false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(`Commit review failed: ${message}`);
      return;
    }
    if (confirmed !== true) {
      setStatus('Commit cancelled — nothing was sealed.');
      return;
    }
    const outcome = await desk.commitCoalitionHold({
      coalitionId: winner.coalitionId,
      expectedVersion: state.version,
      expectedTotalUsd: winner.totalCostUsd,
    });
    if (!outcome.ok) {
      setStatus(`Commit refused: ${outcome.reason}`);
      return;
    }
    selectedCoalitionId = null;
    log(`Sealed receipt for ${winner.coalitionId}${winner === result.nashWinner ? '' : ' (selected coalition)'}.`);
    render();
    setStatus(`Sealed. Version ${outcome.newVersion}. Confirm each hold on its peer site in the Receipt Ledger.`);
  } finally {
    commitRunning = false;
    syncResetButton();
    syncCommitButton();
  }
}

async function init(): Promise<void> {
  const mod = (await import(/* @vite-ignore */ '/js/desk-store.js')) as unknown as {
    desk: DeskLike;
    buildSanitizedPeerRequest: BuildSanitizedPeerRequest;
    SCENARIO_PRESETS: Record<string, Record<string, unknown>>;
  };
  desk = mod.desk;
  buildSanitizedPeerRequest = mod.buildSanitizedPeerRequest;
  SCENARIO_PRESETS = mod.SCENARIO_PRESETS;

  const arbiterMod = (await import(/* @vite-ignore */ '/vendor/multi-arbiter/index.js')) as unknown as {
    COLDCHAIN_CATALOG: Record<string, ColdchainCatalogEntry>;
  };
  coldchainCatalog = arbiterMod.COLDCHAIN_CATALOG;

  await preloadRuntime();
  await import(/* @vite-ignore */ '/site.js');
  runtimeFailed = engineOrNull() === null;
  syncAssistantDetails();

  renderPresets();
  render();

  el('run-arbiter').addEventListener('click', runArbiter);
  el('commit-hold').addEventListener('click', commitHold);
  document.getElementById('rogue-toggle')?.addEventListener('click', () => {
    if (arbiterRunning || resetting) return;
    roguePeerEnabled = !roguePeerEnabled;
    if (!roguePeerEnabled) {
      lastRogueReport = null;
      // Drop any rogue bundle that was packed into the CoalitionStore this session.
      desk.clearCoalition();
    }
    syncRogueButton();
    setStatus(
      roguePeerEnabled
        ? 'Rogue-bid simulation armed: next arbiter run injects a simulated $1.50 bait lot + inert injection text.'
        : 'Rogue-bid simulation disabled.',
    );
    render();
  });
  el('reset').addEventListener('click', async () => {
    if (arbiterRunning || commitRunning || resetting || hasInFlightWrites()) return;
    resetting = true;
    syncPresetButtons();
    syncRogueButton();
    syncResetButton();
    syncVaultInputs();
    syncCommitButton();
    setStatus('Resetting the desk and three peer demo origins…');
    try {
      desk.resetDemoState();
      clearInFlightWrites();
      document.querySelector('#ns-msgs')?.replaceChildren();
      const engine = engineOrNull();
      engine?.resetHistory?.();
      engine?.consent?.clear?.();
      selectedCoalitionId = null;
      roguePeerEnabled = false;
      lastRogueReport = null;
      const runLog = el('run-log');
      runLog.replaceChildren();
      const peerResults = await resetPeerDemoStates();
      const failed = peerResults.filter((result) => !result.ok);
      const item = document.createElement('li');
      if (failed.length === 0) {
        item.textContent = 'Desk and all three peer demo origins reset to their seeded baseline.';
        runLog.append(item);
        setStatus('Desk and all three peer demo origins reset.');
      } else {
        item.append(
          document.createTextNode(`Desk reset; peer reset failed for ${failed.map((result) => result.role).join(', ')}. Use that peer site's Reset Demo State button: `),
        );
        failed.forEach((result, index) => {
          if (index > 0) item.append(document.createTextNode(', '));
          const peer = PEERS.find((candidate) => candidate.role === result.role);
          const link = document.createElement('a');
          link.href = result.origin;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = peer?.label || result.role;
          item.append(link);
        });
        item.append(document.createTextNode('.'));
        runLog.append(item);
        setStatus('Desk reset; some peer demo origins did not reset.');
      }
      render();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`Reset failed: ${message}`);
      setStatus(`Reset failed: ${message}`);
      render();
    } finally {
      resetting = false;
      syncPresetButtons();
      syncRogueButton();
      syncResetButton();
      syncVaultInputs();
      syncCommitButton();
    }
  });
  globalThis.addEventListener('coldrelay:update', render);
  globalThis.addEventListener('coldrelay:ready', () => {
    syncAssistantDetails();
    render();
  });
  globalThis.addEventListener('coldrelay:inflight', syncResetButton);
}

init().catch((error) => {
  console.error('workbench init failed', error);
  const status = document.getElementById('status');
  if (status) status.textContent = 'The workbench failed to load. Check the console.';
});
