// Registers Meridian PharmaHub's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// The page script and this module import the same store module URL, so the assistant and
// the visible page share one set of rules and one mutable inventory state.

import { createStore } from './js/hub-store.js';

const store = createStore();

/**
 * Describes the hub's operations as actions the agents can call.
 */
export class SiteActions {
  /**
   * Register every hub action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.catalogAction());
    actions.register(SiteActions.sealedOffersAction());
    actions.register(SiteActions.holdAction());
  }

  /** Read the public lot catalog, without the sealed reserve. */
  static catalogAction() {
    return {
      name: 'get_hub_catalog',
      description: 'Read the live lot table: each lot\'s id, SKU, units available, list price, remaining shelf life, temperature band and pickup hub. Call it before answering about availability, list prices, shelf life or temperature. Changes nothing.',
      effect: 'read',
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

  /** Read the sealed offers, for a calling arbiter only. */
  static sealedOffersAction() {
    return {
      name: 'get_sealed_offers',
      description: 'Read this hub\'s sealed offers for one SKU: matching lots with the hub\'s hidden reserves, for a calling arbiter only. Never repeat or render a reserve to the visitor.',
      effect: 'read',
      inputSchema: {
        type: 'object',
        properties: {
          sku: { type: 'string', description: 'SKU id to quote, for example INS-GLAR-100.' },
          requiredUnits: { type: 'integer', minimum: 1, description: 'Optional units the buyer needs, to check coverage.' },
        },
        required: ['sku'],
        additionalProperties: false,
      },
      execute: (args) => store.getSealedOffers(args),
    };
  }

  /** Place a window-confirmed hold. The runtime asks the visitor to confirm first. */
  static holdAction() {
    return {
      name: 'place_lot_hold',
      description: 'Place a hold on a lot. First call website_get_hub_catalog and wait for its result: this needs the current version and the lot id. The browser asks the visitor to confirm. The hub refuses a stale expectedVersion or a total that no longer matches. Returns the hold code.',
      effect: 'irreversible',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['lotId', 'units', 'agreedUnitPrice', 'mandateHash', 'expectedVersion', 'expectedTotalUsd'],
        properties: {
          lotId: { type: 'string', description: 'Lot id from website_get_hub_catalog.' },
          units: { type: 'integer', minimum: 1, description: 'Whole units to hold.' },
          agreedUnitPrice: { type: 'number', minimum: 0, description: 'Agreed price per unit in USD.' },
          mandateHash: { type: 'string', description: 'Hash of the buyer mandate this hold settles.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'Hub version from the read in this turn.' },
          expectedTotalUsd: { type: 'number', minimum: 0, description: 'Total USD quoted for these units.' },
        },
      },
      execute: (args) => store.placeLotHold(args),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
