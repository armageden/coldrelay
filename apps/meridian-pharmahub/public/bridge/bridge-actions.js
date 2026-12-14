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
  static async attachEdgeFloors(bundle) {
    if (typeof fetch !== 'function' || typeof location === 'undefined' || !/^https?:/.test(location.origin)) {
      return bundle;
    }

    let edge = null;
    try {
      const response = await fetch(new URL('/api/sealed-offers', location.origin), {
        headers: { 'X-ColdRelay-Bridge': '1' },
      });
      if (response.ok) edge = await response.json();
    } catch {
      edge = null;
    }

    const edgeFloors = edge && typeof edge.floors === 'object' && edge.floors !== null && !Array.isArray(edge.floors)
      ? edge.floors
      : null;
    const offers = bundle.offers.map((offer) => {
      const edgeFloor = edgeFloors?.[offer.lotId];
      return Number.isFinite(edgeFloor) ? { ...offer, floorUnitPrice: edgeFloor } : offer;
    });
    if (offers.some((offer) => !Number.isFinite(offer.floorUnitPrice))) {
      throw new Error('Sealed offer reserves are unavailable from the edge worker; refusing to quote without finite floors.');
    }
    if (!edgeFloors) return bundle;
    return {
      ...bundle,
      sealedSource: edge.sealedSource || 'cloudflare-edge-worker',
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
      execute: (args) => BridgeActions.attachEdgeFloors(store.getSealedOffers(args)),
    };
  }
}

// The bridge calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
