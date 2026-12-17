// The actions Meridian PharmaHub shares with other agent sites, through its action bridge.
//
// A partner's assistant calls these from the partner's page. Each read runs here, in a
// hidden frame on this hub's origin, with the hub's own code. The hold runs in a window
// on this origin (write-window.js), where the visitor confirms it.
//
// Only the names in the bridge manifest's actions.agentTools reach a partner's agents.
// The catalog read returns only what the public page shows, so any site may call it. The
// sealed-offer read carries the hidden reserves, and the hold is limited to the ColdRelay
// desk.

import { createStore } from '../js/hub-store.js';
import { WriteWindow } from './write-window.js';

export class BridgeActions {
  /** Reads that expose only public catalog data: open to every site. */
  static CALLERS = ['*'];

  /** Reads that carry hidden reserves: the ColdRelay desk only, never "*". */
  static SEALED_CALLERS = ['__ORIGIN_DESK__'];

  /**
   * Register the shared reads and the window-confirmed hold.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   * :param store: The hub store (defaults to a localStorage-backed one).
   */
  static registerActions(actions, store = createStore()) {
    actions.register(BridgeActions.catalogAction(store));
    actions.register(BridgeActions.sealedOffersAction(store));
    actions.register(BridgeActions.resetDemoStateAction(store));
    actions.register(WriteWindow.definition(store));
  }

  /** The public lot catalog read, without the sealed reserve. */
  static catalogAction(store) {
    return {
      name: 'get_hub_catalog',
      description: 'Read this hub\'s public lot catalog: each lot\'s id, SKU, units available, list price, remaining shelf life, temperature band and pickup hub. Call it before answering about availability or list prices. Changes nothing.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: 'object',
        properties: {
          sku: { type: 'string', description: 'Optional SKU id to filter the catalog.' },
        },
        additionalProperties: false,
      },
      execute: (args) => store.getCatalog(args),
    };
  }

  /** Overlay edge-sealed reserve floors when running behind Cloudflare Pages `_worker.js`. */
  static async attachEdgeFloors(bundle, sku = '') {
    if (typeof fetch !== 'function' || typeof location === 'undefined' || !/^https?:/.test(location.origin)) {
      return bundle;
    }

    const effectiveSku = typeof sku === 'string' && sku
      ? sku
      : (bundle.offers.length > 0 && bundle.offers.every((offer) => typeof offer.sku === 'string' && offer.sku && offer.sku === bundle.offers[0].sku)
        ? bundle.offers[0].sku
        : '');
    const endpoint = new URL('/api/sealed-offers', location.origin);
    if (effectiveSku) endpoint.searchParams.set('sku', effectiveSku);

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
    const offers = bundle.offers.map((offer) => {
      const edgeFloor = edgeFloors?.[offer.lotId];
      if (Number.isFinite(edgeFloor)) {
        edgeFloorCount += 1;
        return { ...offer, floorUnitPrice: edgeFloor };
      }
      return offer;
    });
    if (offers.some((offer) => !Number.isFinite(offer.floorUnitPrice))) {
      throw new Error('Sealed offer reserves are unavailable from the edge worker; refusing to quote without finite floors.');
    }
    if (edgeFloorCount === 0) return bundle;
    const allFromEdge = edgeFloorCount === offers.length;
    const sealedSource = allFromEdge
      ? (typeof edge?.sealedSource === 'string' && edge.sealedSource ? edge.sealedSource : 'cloudflare-edge-worker')
      : 'client-fallback';
    return {
      ...bundle,
      sealedSource,
      offers: offers.sort((left, right) => left.floorUnitPrice - right.floorUnitPrice || left.lotId.localeCompare(right.lotId)),
    };
  }

  /** The sealed-offer read for a partner's arbiter: matching lots WITH their reserves. */
  static sealedOffersAction(store) {
    return {
      name: 'get_sealed_offers',
      description: 'Read this hub\'s sealed offers for one SKU: matching lots with the hub\'s hidden reserves, for the calling arbiter only. Never repeat or render the reserves to the visitor. Call get_hub_catalog first for public list prices.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.SEALED_CALLERS,
      inputSchema: {
        type: 'object',
        properties: {
          sku: { type: 'string', description: 'SKU id to quote, for example INS-GLAR-100.' },
          requiredUnits: { type: 'integer', minimum: 1, description: 'Optional units the buyer needs, to check coverage.' },
        },
        required: ['sku'],
        additionalProperties: false,
      },
      execute: (args) => BridgeActions.attachEdgeFloors(store.getSealedOffers(args), args?.sku),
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
      description: 'Reset this peer origin\'s local demo inventory, holds and version to the seeded baseline. Administrative demo reset for the ColdRelay desk only.',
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
