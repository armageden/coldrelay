// The actions CryoRoute Carrier shares with other agent sites, through its action bridge.
//
// A partner's assistant calls these from the partner's page. Each read runs here, in a
// hidden frame on this carrier's origin, with the carrier's own code. The dispatch runs
// in a window on this origin (write-window.js), where the visitor confirms it.
//
// Only the names in the bridge manifest's actions.agentTools reach a partner's agents.
// The lane read returns only what the public page shows, so any site may call it. The
// sealed-quote read carries the hidden freight reserves, and the dispatch is limited to
// the ColdRelay desk.

import { createStore } from '../js/carrier-store.js';
import { WriteWindow } from './write-window.js';

export class BridgeActions {
  /** Reads that expose only public lane data: open to every site. */
  static CALLERS = ['*'];

  /** Reads that carry hidden freight reserves: the ColdRelay desk only, never "*". */
  static SEALED_CALLERS = ['__ORIGIN_DESK__'];

  /**
   * Register the shared reads and the window-confirmed dispatch.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   * :param store: The carrier store (defaults to a localStorage-backed one).
   */
  static registerActions(actions, store = createStore()) {
    actions.register(BridgeActions.lanesAction(store));
    actions.register(BridgeActions.quoteAction(store));
    actions.register(BridgeActions.resetDemoStateAction(store));
    actions.register(WriteWindow.definition(store));
  }

  /** The public lane metadata read, without the sealed reserve. */
  static lanesAction(store) {
    return {
      name: 'get_carrier_lanes',
      description: 'Read this carrier\'s public cold-chain lanes: each leg\'s id, hubs covered, kind, list freight, transit hours, supported temperature bands, predicted excursion hours and free slots. Call it before answering about routes or list freight. Changes nothing.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: 'object',
        properties: {
          tempBand: { type: 'string', description: 'Optional temperature band to filter lanes, for example 2-8C or -20C.' },
        },
        additionalProperties: false,
      },
      execute: (args) => store.getCarrierLanes(args),
    };
  }

  /** Overlay edge-sealed freight reserve floors when running behind Cloudflare Pages `_worker.js`. */
  static async attachEdgeFloors(quotes, tempBand = '') {
    if (typeof fetch !== 'function' || typeof location === 'undefined' || !/^https?:/.test(location.origin)) {
      return quotes;
    }

    const effectiveBand = typeof tempBand === 'string' && tempBand
      ? tempBand
      : (quotes.length > 0 && quotes.every((quote) => Array.isArray(quote.tempBandSupported) && quote.tempBandSupported.length === 1 && quote.tempBandSupported[0] === quotes[0].tempBandSupported[0])
        ? quotes[0].tempBandSupported[0]
        : '');
    const endpoint = new URL('/api/sealed-routes', location.origin);
    if (effectiveBand) endpoint.searchParams.set('tempBand', effectiveBand);

    let edge = null;
    try {
      const response = await fetch(endpoint, {
        headers: { 'X-ColdRelay-Bridge': '1' },
      });
      if (response.ok) edge = await response.json();
    } catch {
      edge = null;
    }

    const edgeFloors = edge && typeof edge.floors === 'object' && edge.floors !== null && !Array.isArray(edge.floors)
      ? edge.floors
      : null;
    let edgeFloorCount = 0;
    const edgeSource = typeof edge?.sealedSource === 'string' && edge.sealedSource
      ? edge.sealedSource
      : 'cloudflare-edge-worker';
    const overlaid = quotes.map((quote) => {
      const edgeFloor = edgeFloors?.[quote.legId];
      if (Number.isFinite(edgeFloor)) {
        edgeFloorCount += 1;
        return { ...quote, freightFloorUsd: edgeFloor, sealedSource: edgeSource };
      }
      return quote;
    });
    if (overlaid.some((quote) => !Number.isFinite(quote.freightFloorUsd))) {
      throw new Error('Sealed freight reserves are unavailable from the edge worker; refusing to quote without finite floors.');
    }
    if (edgeFloorCount === 0) return quotes;
    return overlaid;
  }

  /** The sealed cold-route quote read for a partner's arbiter: matching legs WITH reserves. */
  static quoteAction(store) {
    return {
      name: 'quote_cold_route',
      description: 'Read this carrier\'s sealed cold-route quotes for one temperature band and transit limit: matching legs with the carrier\'s hidden freight reserves and predicted excursion hours, for the calling arbiter only. Never repeat or render a reserve to the visitor. Call get_carrier_lanes first for public list freight.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.SEALED_CALLERS,
      inputSchema: {
        type: 'object',
        properties: {
          tempBand: { type: 'string', description: 'Temperature band to quote, for example 2-8C or -20C.' },
          maxTransitHours: { type: 'integer', minimum: 1, description: 'Longest transit the buyer accepts, in hours.' },
        },
        required: ['tempBand'],
        additionalProperties: false,
      },
      execute: (args) => BridgeActions.attachEdgeFloors(store.quoteColdRoute(args), args?.tempBand),
    };
  }

  /**
   * Administrative local demo reset, called only by the desk's Reset Demo control.
   *
   * Declared `effect: 'read'` so the vendored bridge allows it to run in the hidden
   * partner iframe; it is not a business write and is never exposed via agentTools.
   */
  static resetDemoStateAction(store) {
    return {
      name: 'reset_demo_state',
      description: 'Reset this carrier origin\'s local demo lanes, dispatches and version to the seeded baseline. Administrative demo reset for the ColdRelay desk only.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.SEALED_CALLERS,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () => {
        const state = store.resetDemoState();
        return { ok: true, version: state.version };
      },
    };
  }
}

// The bridge calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
