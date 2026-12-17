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
import { injectRoguePeer } from './rogue-peer.ts';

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
    buildArgs: (mandate) => ({ sku: mandate.sku }),
  },
  {
    role: 'meridian',
    origin: '__ORIGIN_MERIDIAN__',
    label: 'Meridian PharmaHub',
    network: 'meridian_pharmahub',
    readAction: 'get_sealed_offers',
    buildArgs: (mandate) => ({ sku: mandate.sku }),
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

type ActionBridgeClientCtor = new (url: string, brand: string) => any;
type FetchManifest = (origin: string) => Promise<{ manifest: any; base: string; url: string }>;

/** Test seam: swap the runtime transport (bridge client + manifest fetcher). */
export interface ZeroKeyDeps {
  ActionBridgeClient?: ActionBridgeClientCtor;
  fetchManifest?: FetchManifest;
}

let transportCache: { ActionBridgeClient: ActionBridgeClientCtor } | null = null;
let remoteCache: { fetchManifest: FetchManifest } | null = null;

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

async function resolveActionBridgeClient(deps: ZeroKeyDeps): Promise<ActionBridgeClientCtor> {
  if (deps.ActionBridgeClient) return deps.ActionBridgeClient;
  await preloadRuntime();
  return transportCache!.ActionBridgeClient;
}

async function resolveFetchManifest(deps: ZeroKeyDeps): Promise<FetchManifest> {
  if (deps.fetchManifest) return deps.fetchManifest;
  await preloadRuntime();
  return remoteCache!.fetchManifest;
}

interface ConsentEngine {
  requestConsent?: (info: unknown) => Promise<string> | string;
  onConsent?: (info: unknown) => Promise<string> | string;
}

/**
 * Ask the visitor to approve contacting a peer, preferring the engine's
 * `requestConsent` (which also records "always allow" grants). The payload is the
 * runtime's network-consent shape, with a zero-cost estimate: the desk pays nothing
 * and sends only the sanitized request text.
 */
async function askConsent(engine: ConsentEngine, peer: Peer, requestText: string): Promise<string> {
  const info = {
    kind: 'network',
    peerLabel: peer.label,
    peerOrigin: peer.origin,
    requestText,
    est: { totalTokens: 0, costText: null },
  };
  if (typeof engine?.requestConsent === 'function') return engine.requestConsent(info);
  if (typeof engine?.onConsent === 'function') return engine.onConsent(info);
  return 'decline';
}

/**
 * Scroll the first newly rendered, still-actionable consent card for `peer`
 * toward the viewport. Returns a cleanup function; a no-op outside the browser.
 */
export function scrollConsentCardIntoView(peer: Peer): () => void {
  if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
    return () => {};
  }

  let observer: MutationObserver | null = null;
  const scrollIfMatch = (el: Element): boolean => {
    if (!el.classList.contains('ns-consent') || !el.querySelector('.ns-consent-actions')) return false;
    const text = el.textContent ?? '';
    if (!text.includes(peer.label) || !text.includes(peer.origin)) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    observer?.disconnect();
    return true;
  };
  const scanAddedNode = (node: Node): void => {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (scrollIfMatch(el)) return;
    for (const card of el.querySelectorAll('.ns-consent')) scrollIfMatch(card);
  };

  observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) scanAddedNode(node);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  for (const card of document.querySelectorAll('.ns-consent')) scrollIfMatch(card);
  return () => observer?.disconnect();
}

const MAX_OFFERS_PER_BUNDLE = 16;
const MAX_CARRIER_QUOTES = 16;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$/;

function safeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

function validateSupplierBundle(result: unknown, peer: Peer): void {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error(`${peer.label} returned an invalid supplier bundle.`);
  }
  const bundle = result as Record<string, unknown>;
  if (!safeId(bundle.hubId)) {
    throw new Error(`${peer.label} returned a bundle without a valid hubId.`);
  }
  if (bundle.pickupHub !== peer.role) {
    throw new Error(`${peer.label} pickupHub mismatch: expected "${peer.role}", got "${String(bundle.pickupHub)}".`);
  }
  if (!Array.isArray(bundle.offers)) {
    throw new Error(`${peer.label} returned a bundle without an offers array.`);
  }
  if (bundle.offers.length > MAX_OFFERS_PER_BUNDLE) {
    throw new Error(`${peer.label} returned too many offers.`);
  }
  for (const offer of bundle.offers) {
    if (!offer || typeof offer !== 'object' || Array.isArray(offer)) {
      throw new Error(`${peer.label} returned a malformed lot offer.`);
    }
    const lot = offer as Record<string, unknown>;
    if (lot.pickupHub !== peer.role) {
      throw new Error(`${peer.label} offer pickupHub mismatch: expected "${peer.role}", got "${String(lot.pickupHub)}".`);
    }
    if (!safeId(lot.lotId) || !safeId(lot.sku) || !safeId(lot.tempBand)) {
      throw new Error(`${peer.label} returned a lot with an unsafe identifier.`);
    }
  }
}

function validateCarrierQuotes(result: unknown, peer: Peer): void {
  if (!Array.isArray(result)) {
    throw new Error(`${peer.label} returned an invalid carrier quote list.`);
  }
  if (result.length > MAX_CARRIER_QUOTES) {
    throw new Error(`${peer.label} returned too many carrier quotes.`);
  }
  for (const quote of result) {
    if (!quote || typeof quote !== 'object' || Array.isArray(quote)) {
      throw new Error(`${peer.label} returned a malformed carrier quote.`);
    }
    const leg = quote as Record<string, unknown>;
    if (!safeId(leg.legId)) {
      throw new Error(`${peer.label} returned a malformed carrier quote.`);
    }
    if (!Array.isArray(leg.hubsCovered)
      || leg.hubsCovered.length < 1
      || leg.hubsCovered.length > 2
      || leg.hubsCovered.some((hub) => !safeId(hub))) {
      throw new Error(`${peer.label} returned a carrier quote with unsafe hubs.`);
    }
    if (!Array.isArray(leg.tempBandSupported)
      || leg.tempBandSupported.length < 1
      || leg.tempBandSupported.length > 2
      || leg.tempBandSupported.some((band) => !safeId(band))) {
      throw new Error(`${peer.label} returned a carrier quote with unsafe temperature bands.`);
    }
  }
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
 *
 * `deps` is a test seam: pass a fake ActionBridgeClient / fetchManifest to run the whole
 * flow in-process. Production callers omit it and get the page's runtime modules.
 */
export async function runZeroKeyFederation(
  engine: ConsentEngine,
  desk: DeskLike,
  buildSanitizedPeerRequest: BuildSanitizedPeerRequest,
  handlers: RunnerHandlers = {},
  deps: ZeroKeyDeps = {},
  options: { includeRoguePeer?: boolean } = {},
): Promise<ReturnType<DeskLike['solve']> | null> {
  const ActionBridgeClient = await resolveActionBridgeClient(deps);
  const fetchManifest = await resolveFetchManifest(deps);
  // Start every run from an empty coalition: a peer declined this time, or a new SKU,
  // must never solve over offers and legs packed by a previous run.
  desk.clearCoalition?.();
  const mandate = desk.mandate();
  let connected = 0;

  for (const peer of PEERS) {
    const requestText = buildSanitizedPeerRequest(mandate, peer.role);
    handlers.onPending?.(peer, requestText);
    const stopConsentScrollWatch = scrollConsentCardIntoView(peer);
    let decision: string;
    try {
      decision = await askConsent(engine, peer, requestText);
    } finally {
      stopConsentScrollWatch();
    }
    if (decision === 'decline') {
      handlers.onDeclined?.(peer);
      continue;
    }
    try {
      const { manifest, base } = await fetchManifest(peer.origin);
      if (!manifest || typeof manifest !== 'object') {
        throw new Error(`${peer.label} returned an invalid agent manifest.`);
      }
      const bridgeUrl = `${base}/bridge/action-bridge.html`;
      bridgeUrls.set(peer.origin, bridgeUrl);
      const client = new ActionBridgeClient(bridgeUrl, manifest.brand);
      let result: unknown;
      try {
        await client.connect();
        result = await client.request('execute', {
          name: peer.readAction,
          args: peer.buildArgs(mandate),
          requestId: crypto.randomUUID(),
        });
        if (peer.role === 'cryoroute') {
          // The lanes read carries the carrier's own version so the desk's dispatch
          // write can fail closed on a stale carrier. Same open connection.
          const lanes = await client.request('execute', {
            name: 'get_carrier_lanes',
            args: { tempBand: mandate.requiredTempBand },
            requestId: crypto.randomUUID(),
          });
          const version = lanes && typeof lanes === 'object' && !Array.isArray(lanes) && Number.isInteger((lanes as Record<string, unknown>).version)
            ? (lanes as { version: number }).version
            : undefined;
          if (version !== undefined && version >= 0 && typeof desk.ingestCarrierVersion === 'function') {
            desk.ingestCarrierVersion(version);
          }
        }
      } finally {
        client.dispose();
      }
      if (peer.readAction === 'get_sealed_offers') {
        validateSupplierBundle(result, peer);
        desk.ingestSupplierBundle(result);
      } else {
        validateCarrierQuotes(result, peer);
        desk.ingestCarrierQuotes(result);
      }
      connected += 1;
      handlers.onConnected?.(peer, result);
    } catch (error) {
      handlers.onError?.(peer, error as Error);
    }
  }

  if (connected > 0 && options.includeRoguePeer) {
    injectRoguePeer(desk);
  }
  return connected > 0 ? desk.solve() : null;
}

export interface ResetPeerResult {
  role: string;
  origin: string;
  ok: boolean;
  error?: string;
}

/**
 * Reset each peer origin's browser-local demo state through its desk-only bridge.
 * Collects per-peer failures so one unreachable peer does not block the other two.
 */
export async function resetPeerDemoStates(
  peers: Peer[] = PEERS,
  deps: ZeroKeyDeps = {},
): Promise<ResetPeerResult[]> {
  const ActionBridgeClient = await resolveActionBridgeClient(deps);
  const fetchManifest = await resolveFetchManifest(deps);
  const results: ResetPeerResult[] = [];
  for (const peer of peers) {
    try {
      const { manifest, base } = await fetchManifest(peer.origin);
      const bridgeUrl = `${String(base || peer.origin).replace(/\/$/, '')}/bridge/action-bridge.html`;
      const client = new ActionBridgeClient(bridgeUrl, manifest?.brand || peer.label);
      try {
        await client.connect();
        const result = await client.request('execute', {
          name: 'reset_demo_state',
          args: {},
          requestId: crypto.randomUUID(),
        });
        if (result && typeof result === 'object' && result.ok === true) {
          results.push({ role: peer.role, origin: peer.origin, ok: true });
        } else {
          results.push({ role: peer.role, origin: peer.origin, ok: false, error: 'Peer refused demo reset.' });
        }
      } finally {
        client.dispose();
      }
    } catch {
      results.push({
        role: peer.role,
        origin: peer.origin,
        ok: false,
        error: `${peer.label} did not reset; reload that peer and reset it there.`,
      });
    }
  }
  return results;
}

/**
 * Open one peer's real write window in an explicit user click, and capture its reference.
 * Must be called directly from a click handler so the popup is allowed.
 */
export async function openPeerConfirmationWindow(peer: { origin: string; label: string }, action: string, args: Record<string, unknown>): Promise<unknown> {
  const ActionBridgeClient = await resolveActionBridgeClient({});
  const bridgeUrl = bridgeUrls.get(peer.origin) ?? `${peer.origin.replace(/\/$/, '')}/bridge/action-bridge.html`;
  const client = new ActionBridgeClient(bridgeUrl, peer.label);
  try {
    await client.connect(true); // popup, inside the click's user activation
    return await client.request('execute', { name: action, args, requestId: crypto.randomUUID() });
  } finally {
    client.dispose();
  }
}

export type { PeerWrite };
