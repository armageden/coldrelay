// Registers CryoRoute Carrier's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// The page script and this module import the same store module URL, so the assistant and
// the visible page share one set of rules and one mutable lane state.

import { createStore } from './js/carrier-store.js';
import { App } from './app.js';

const store = createStore();

/**
 * Describes the carrier's operations as actions the agents can call.
 */
export class SiteActions {
  /**
   * Register every carrier action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.lanesAction());
    actions.register(SiteActions.quoteAction());
    actions.register(SiteActions.dispatchAction());
  }

  /** Read the public lane metadata, without the sealed reserve. */
  static lanesAction() {
    return {
      name: 'get_carrier_lanes',
      description: 'Read the live cold-chain lane list: each leg\'s id, hubs covered, kind, list freight, transit hours, supported temperature bands, predicted excursion hours and free slots. Call it before answering about routes or list freight. Changes nothing.',
      effect: 'read',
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

  /** Read the sealed cold-route quotes, for a calling arbiter only. */
  static quoteAction() {
    return {
      name: 'quote_cold_route',
      description: 'Read this carrier\'s sealed cold-route quotes for one temperature band and transit limit: matching legs with the carrier\'s hidden freight reserves and predicted excursion hours, for a calling arbiter only. Never repeat or render a reserve to the visitor.',
      effect: 'read',
      inputSchema: {
        type: 'object',
        properties: {
          tempBand: { type: 'string', description: 'Temperature band to quote, for example 2-8C or -20C.' },
          maxTransitHours: { type: 'integer', minimum: 1, description: 'Longest transit the buyer accepts, in hours.' },
        },
        required: ['tempBand'],
        additionalProperties: false,
      },
      execute: (args) => store.quoteColdRoute(args),
    };
  }

  /** Book a window-confirmed dispatch. The runtime asks the visitor to confirm first. */
  static dispatchAction() {
    return {
      name: 'book_cold_dispatch',
      description: 'Book a cold-chain dispatch. First call website_get_carrier_lanes and wait for its result: this needs the current version and the leg id. The browser asks the visitor to confirm. The carrier refuses a stale expectedVersion or a freight that no longer matches. Returns the dispatch code.',
      effect: 'irreversible',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['legId', 'agreedFreightUsd', 'mandateHash', 'expectedVersion', 'expectedTotalUsd'],
        properties: {
          legId: { type: 'string', description: 'Route leg id from website_get_carrier_lanes.' },
          agreedFreightUsd: { type: 'number', minimum: 0, description: 'Agreed freight in USD.' },
          mandateHash: { type: 'string', description: 'Hash of the buyer mandate this dispatch settles.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'Carrier version from the read in this turn.' },
          expectedTotalUsd: { type: 'number', minimum: 0, description: 'Total USD quoted for this leg.' },
        },
      },
      execute: (args) => {
        const result = store.bookColdDispatch(args);
        // Keep the visible page in step with the assistant's change.
        if (result.ok && typeof App?.render === 'function') {
          App.render();
        }
        return result;
      },
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
