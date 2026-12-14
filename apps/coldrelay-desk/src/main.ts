// ColdRelay Desk workbench entry.
//
// Loads the one shared desk store from its exact URL (/js/desk-store.js), boots the
// assistant (/site.js), and wires the Mandate Vault, the Pareto Frontier, the receipt
// ledger, the Zero-Key runner, and the commit CTA. Everything shares one desk instance.

import { renderMandateVault } from './components/mandate-vault';
import { renderParetoChart } from './components/pareto-chart';
import { renderReceiptLedger } from './components/receipt-ledger';
import './styles/workbench.css';
import { fetchFdaSignal, getCachedFdaSignal, type FdaSignal } from './lib/fda-signal';
import { evaluateRogueDefense, type RogueDefenseReport, type RogueGateCatalog } from './lib/rogue-peer';
import {
  PEERS,
  openPeerConfirmationWindow,
  preloadRuntime,
  runZeroKeyFederation,
} from './lib/zero-key-runner';
import type { BuildSanitizedPeerRequest, Candidate, DeskLike, PeerWrite } from './lib/types';

const PRESET_LABELS: Record<string, string> = {
  insulin400: 'Insulin · 400 · 2-8°C',
  rabiesIg250: 'Rabies IG · 250 · 2-8°C',
  ultraCold180: 'Ultra-Cold · 180 · −20°C',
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
let lastFdaSku = '';

/** Whether one Zero-Key federation is already in flight. */
let arbiterRunning = false;

/** Catalog facts used only to evaluate the injected rogue fixture's gate violations. */
let coldchainCatalog: RogueGateCatalog = {};

function refreshFdaSignal(sku: string): void {
  if (sku === lastFdaSku) return;
  lastFdaSku = sku;
  currentFdaSignal = getCachedFdaSignal(sku);
  fetchFdaSignal(sku).then((signal) => {
    if (signal && desk.mandate().sku === sku) {
      currentFdaSignal = signal;
      // Update only the Mandate Vault so an async FDA response never wipes `#ledger`
      // peer-status spans or interrupts a user typing inside the vault.
      const vault = el('vault');
      if (!vault.contains(document.activeElement)) {
        renderMandateVault(vault, desk, buildSanitizedPeerRequest, render, currentFdaSignal);
      }
    }
  }).catch(() => {});
}

function syncRogueButton(): void {
  const btn = document.getElementById('rogue-toggle');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(roguePeerEnabled));
  btn.classList.toggle('active', roguePeerEnabled);
  btn.textContent = roguePeerEnabled ? 'Rogue Peer Red-Team: ON' : 'Rogue Peer Red-Team: Off';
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
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node;
}

function setStatus(message: string): void {
  el('status').textContent = message;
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
  commitButton.disabled = !(result && result.nashWinner) || stale;
  commitButton.title = selectedCandidate()
    ? 'Seal the coalition selected on the Pareto frontier.'
    : 'Seal the Nash-recommended coalition.';
}

function render(): void {
  refreshFdaSignal(desk.mandate().sku);
  syncRogueButton();
  renderMandateVault(el('vault'), desk, buildSanitizedPeerRequest, render, currentFdaSignal, syncCommitButton);
  renderParetoChart(el('pareto'), desk, selectCoalition, selectedCoalitionId, lastRogueReport);
  renderReceiptLedger(el('ledger'), desk, (write: PeerWrite) =>
    openPeerConfirmationWindow(peerFor(write.peerRole), write.action, write.args));
  syncCommitButton();
}

function renderPresets(): void {
  const bar = el('presets');
  bar.replaceChildren();
  for (const [key, preset] of Object.entries(SCENARIO_PRESETS)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = PRESET_LABELS[key] ?? key;
    chip.addEventListener('click', () => {
      desk.setMandate(preset);
      setStatus(`${PRESET_LABELS[key] ?? key} loaded.`);
      render();
    });
    bar.append(chip);
  }
}

interface ColdRelayEngine {
  onConsent?: (info: unknown) => Promise<string>;
  requestConsent?: (info: unknown) => Promise<string>;
  onActionConfirm?: (items: Array<Record<string, unknown>>) => Promise<boolean>;
}

function engineOrNull(): ColdRelayEngine | null {
  return (globalThis as unknown as { __coldrelayEngine?: ColdRelayEngine }).__coldrelayEngine ?? null;
}

async function runArbiter(): Promise<void> {
  if (arbiterRunning) return;
  const engine = engineOrNull();
  if (!engine) {
    setStatus('The assistant engine is still booting. Try again in a moment.');
    return;
  }
  const button = el('run-arbiter') as HTMLButtonElement;
  arbiterRunning = true;
  button.disabled = true;
  try {
    setStatus('Collecting peer quotes with your consent…');
    const result = await runZeroKeyFederation(
      engine,
      desk,
      buildSanitizedPeerRequest,
      {
        onPending: (peer) => setStatus(`Asking ${peer.label}…`),
        onDeclined: (peer) => log(`Declined ${peer.label} — no contact made.`),
        onConnected: (peer) => log(`${peer.label} answered.`),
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
      log('Local rogue-peer simulation injected: bait lot ($1.50/u, 4 d, 6.5 h excursion) + inert injection text blocked by deterministic gates.');
    }
    render();
    setStatus(result && result.feasible
      ? `Coalition feasible: ${result.nashWinner ? result.nashWinner.hubs.join(' + ') : 'no winner'}.`
      : 'No peer offers collected, or the mandate is infeasible.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('arbiter run failed', error);
    log(`Arbiter run failed: ${message}`);
    setStatus(`Arbiter run failed: ${message}`);
  } finally {
    arbiterRunning = false;
    button.disabled = false;
  }
}

async function commitHold(): Promise<void> {
  const result = desk.getLastResult();
  if (!result || !result.nashWinner) {
    setStatus('Run the arbiter first.');
    return;
  }
  const winner = selectedCandidate() ?? result.nashWinner;
  const state = desk.getDeskState() as { version: number };
  const engine = engineOrNull();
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
  setStatus(`Sealed. Version ${outcome.newVersion}. Confirm each hold on its peer site below.`);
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
    COLDCHAIN_CATALOG: RogueGateCatalog;
  };
  coldchainCatalog = arbiterMod.COLDCHAIN_CATALOG;

  await preloadRuntime();
  await import(/* @vite-ignore */ '/site.js');

  renderPresets();
  render();

  el('run-arbiter').addEventListener('click', runArbiter);
  el('commit-hold').addEventListener('click', commitHold);
  document.getElementById('rogue-toggle')?.addEventListener('click', () => {
    roguePeerEnabled = !roguePeerEnabled;
    if (!roguePeerEnabled) lastRogueReport = null;
    syncRogueButton();
    setStatus(
      roguePeerEnabled
        ? 'Rogue Peer Red-Team armed: next arbiter run injects a simulated $1.50 bait lot + inert injection text.'
        : 'Rogue Peer Red-Team disabled.',
    );
    render();
  });
  el('reset').addEventListener('click', () => {
    desk.resetDemoState();
    selectedCoalitionId = null;
    roguePeerEnabled = false;
    lastRogueReport = null;
    el('run-log').replaceChildren();
    log('Confirmed peer holds live in each peer origin\'s own localStorage; use that peer site\'s Reset Demo State button if inventory is depleted.');
    setStatus('Desk demo state reset; confirmed peer holds outside this origin were not cleared.');
    render();
  });
  globalThis.addEventListener('coldrelay:update', render);
  globalThis.addEventListener('coldrelay:ready', render);
}

init().catch((error) => {
  console.error('workbench init failed', error);
  const status = document.getElementById('status');
  if (status) status.textContent = 'The workbench failed to load. Check the console.';
});
