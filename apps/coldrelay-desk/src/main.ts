// ColdRelay Desk workbench entry.
//
// Loads the one shared desk store from its exact URL (/js/desk-store.js), boots the
// assistant (/site.js), and wires the Mandate Vault, the Pareto Frontier, the receipt
// ledger, the Zero-Key runner, and the commit CTA. Everything shares one desk instance.

import { renderMandateVault } from './components/mandate-vault';
import { renderParetoChart } from './components/pareto-chart';
import { renderReceiptLedger } from './components/receipt-ledger';
import './styles/workbench.css';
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

/** The desk version the current solve was quoted at; a mandate edit makes it stale. */
let solvedVersion: number | null = null;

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

function render(): void {
  renderMandateVault(el('vault'), desk, buildSanitizedPeerRequest, render);
  renderParetoChart(el('pareto'), desk, selectCoalition, selectedCoalitionId);
  renderReceiptLedger(el('ledger'), desk, (write: PeerWrite) =>
    openPeerConfirmationWindow(peerFor(write.peerRole), write.action, write.args));
  const result = desk.getLastResult();
  const state = desk.getDeskState() as { version: number };
  const commitButton = el('commit-hold') as HTMLButtonElement;
  // A mandate edit (any vault input) bumps the version and leaves the last solve
  // stale: the commit stays disabled until the arbiter runs again, so a stale
  // hold can never be sealed from the button.
  const stale = solvedVersion === null || solvedVersion !== state.version;
  commitButton.disabled = !(result && result.nashWinner) || stale;
  commitButton.title = selectedCandidate()
    ? 'Seal the coalition selected on the Pareto frontier.'
    : 'Seal the Nash-recommended coalition.';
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
  const engine = engineOrNull();
  if (!engine) {
    setStatus('The assistant engine is still booting. Try again in a moment.');
    return;
  }
  setStatus('Collecting peer quotes with your consent…');
  const result = await runZeroKeyFederation(engine, desk, buildSanitizedPeerRequest, {
    onPending: (peer) => setStatus(`Asking ${peer.label}…`),
    onDeclined: (peer) => log(`Declined ${peer.label} — no contact made.`),
    onConnected: (peer) => log(`${peer.label} answered.`),
    onError: (peer, error) => log(`${peer.label} error: ${error.message}`),
  });
  if (result) {
    selectedCoalitionId = null;
  }
  solvedVersion = (desk.getDeskState() as { version: number }).version;
  render();
  setStatus(result && result.feasible
    ? `Coalition feasible: ${result.nashWinner ? result.nashWinner.hubs.join(' + ') : 'no winner'}.`
    : 'No peer offers collected, or the mandate is infeasible.');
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
  const confirmed = typeof engine?.onActionConfirm === 'function'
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

  await preloadRuntime();
  await import(/* @vite-ignore */ '/site.js');

  renderPresets();
  render();

  el('run-arbiter').addEventListener('click', runArbiter);
  el('commit-hold').addEventListener('click', commitHold);
  el('reset').addEventListener('click', () => {
    desk.resetDemoState();
    selectedCoalitionId = null;
    solvedVersion = null;
    el('run-log').replaceChildren();
    setStatus('Demo state reset.');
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
