// The Zero-Key federated runner.
//
// In Zero-Key Federated mode the visitor's browser does the cross-origin work: it shows a
// real Consent Card for each peer, and on "Allow"/"Always allow" it fetches the peer's
// manifest, connects the hidden-iframe action bridge, and invokes the peer's read. On
// "Decline" it never fetches that peer's manifest or bridge.
//
// The runtime modules are loaded from their exact URLs at runtime, so this file never
// bundles a second copy of them.

import type { BuildSanitizedPeerRequest, DeskLike, PeerWrite } from './types';

export interface Peer {
  role: string;
  origin: string;
  label: string;
  network: string;
  readAction: 'get_sealed_offers' | 'quote_cold_route';
  buildArgs: (mandate: ReturnType<DeskLike['mandate']>) => Record<string, unknown>;
}

/** The three ColdRelay peer origins. The tokens are rewritten at build time. */
export const PEERS: Peer[] = [
  {
    role: 'nordic',
    origin: '__ORIGIN_NORDIC__',
    label: 'Nordic BioVault',
    network: 'nordic_biovault',
    readAction: 'get_sealed_offers',
    buildArgs: (mandate) => ({ sku: mandate.sku, requiredUnits: mandate.requiredUnits }),
  },
  {
    role: 'meridian',
    origin: '__ORIGIN_MERIDIAN__',
    label: 'Meridian PharmaHub',
    network: 'meridian_pharmahub',
    readAction: 'get_sealed_offers',
    buildArgs: (mandate) => ({ sku: mandate.sku, requiredUnits: mandate.requiredUnits }),
  },
  {
    role: 'cryoroute',
    origin: '__ORIGIN_CRYOROUTE__',
    label: 'CryoRoute Carrier',
    network: 'cryoroute_carrier',
    readAction: 'quote_cold_route',
    buildArgs: (mandate) => ({ tempBand: mandate.requiredTempBand, maxTransitHours: mandate.maxTransitHours }),
  },
];

/** Peer origin -> bridge URL, captured as each peer is contacted. */
const bridgeUrls = new Map<string, string>();

let transportCache: { ActionBridgeClient: new (url: string, brand: string) => any } | null = null;
let remoteCache: { fetchManifest: (origin: string) => Promise<{ manifest: any; base: string; url: string }> } | null = null;

function runtimeUrl(name: string): string {
  return `/runtime/${name}`;
}

/** Load (and cache) the runtime modules the runner needs. Safe to call at page init. */
export async function preloadRuntime(): Promise<void> {
  if (transportCache && remoteCache) return;
  const transport = await import(/* @vite-ignore */ runtimeUrl('action-transport.js'));
  const remote = await import(/* @vite-ignore */ runtimeUrl('remote.js'));
  transportCache = transport as typeof transportCache;
  remoteCache = remote as typeof remoteCache;
}

export interface RunnerHandlers {
  onPending?: (peer: Peer, requestText: string) => void;
  onDeclined?: (peer: Peer) => void;
  onConnected?: (peer: Peer, result: unknown) => void;
  onError?: (peer: Peer, error: Error) => void;
}

/**
 * Run the Zero-Key federation for one mandate: consent, read each peer, pack the results
 * into the desk, then solve. Returns the solver result, or null when no peer answered.
 */
export async function runZeroKeyFederation(
  engine: { onConsent?: (info: unknown) => Promise<string> },
  desk: DeskLike,
  buildSanitizedPeerRequest: BuildSanitizedPeerRequest,
  handlers: RunnerHandlers = {},
): Promise<ReturnType<DeskLike['solve']> | null> {
  await preloadRuntime();
  const mandate = desk.mandate();
  let connected = 0;

  for (const peer of PEERS) {
    const requestText = buildSanitizedPeerRequest(mandate, peer.role);
    handlers.onPending?.(peer, requestText);
    const decision = typeof engine.onConsent === 'function'
      ? await engine.onConsent({ peerOrigin: peer.origin, peerLabel: peer.label, requestText })
      : 'allow';
    if (decision === 'decline') {
      handlers.onDeclined?.(peer);
      continue;
    }
    try {
      const { manifest, base } = await remoteCache!.fetchManifest(peer.origin);
      const bridgeUrl = `${base}/bridge/action-bridge.html`;
      bridgeUrls.set(peer.origin, bridgeUrl);
      const client = new transportCache!.ActionBridgeClient(bridgeUrl, manifest.brand);
      await client.connect();
      const result = await client.request('execute', { name: peer.readAction, args: peer.buildArgs(desk.mandate()) });
      client.dispose();
      if (peer.readAction === 'get_sealed_offers') desk.ingestSupplierBundle(result);
      else desk.ingestCarrierQuotes(result);
      connected += 1;
      handlers.onConnected?.(peer, result);
    } catch (error) {
      handlers.onError?.(peer, error as Error);
    }
  }

  return connected > 0 ? desk.solve() : null;
}

/**
 * Open one peer's real write window in an explicit user click, and capture its reference.
 * Must be called directly from a click handler so the popup is allowed.
 */
export async function openPeerConfirmationWindow(peer: { origin: string; label: string }, action: string, args: Record<string, unknown>): Promise<unknown> {
  await preloadRuntime();
  const bridgeUrl = bridgeUrls.get(peer.origin) ?? `${peer.origin.replace(/\/$/, '')}/bridge/action-bridge.html`;
  const client = new transportCache!.ActionBridgeClient(bridgeUrl, peer.label);
  try {
    await client.connect(true); // popup, inside the click's user activation
    return await client.request('execute', { name: action, args });
  } finally {
    client.dispose();
  }
}

export type { PeerWrite };
