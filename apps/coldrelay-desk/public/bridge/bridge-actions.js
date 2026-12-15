// The desk state is available only to the same-origin agent, never through the action bridge.
//
// The desk is a caller to peer sites, not a cross-origin source of visitor mandate state.

import { desk } from '../js/desk-store.js';

export class BridgeActions {
  /** No foreign origin may read visitor mandate state from the desk. */
  static CALLERS = [];

  /**
   * Register the shared desk-state read.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   * :param store: The desk store (defaults to the shared singleton).
   */
  static registerActions(actions, store = desk) {
    actions.register(BridgeActions.deskStateAction(store));
  }

  /** The sanitized desk-state read. Never returns mandate secrets or peer floors. */
  static deskStateAction(store) {
    return {
      name: 'get_desk_state',
      description: 'Read the ColdRelay desk\'s public capability summary: the SKU, temperature band, transit ceiling, version, how many peer hubs have answered, and whether a coalition is solved. Never returns unit counts, the budget, shelf-life floor, weights, clinic, or any sealed peer floor. Changes nothing.',
      effect: 'read',
      availability: 'local-only',
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => {
        const state = store.getDeskState();
        return {
          sku: state.sku,
          requiredTempBand: state.requiredTempBand,
          maxTransitHours: state.maxTransitHours,
          version: state.version,
          peersConnected: state.peersConnected,
          solved: Boolean(state.lastSummary),
        };
      },
    };
  }
}

// The bridge calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
