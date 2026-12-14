// The action ColdRelay Desk shares with other agent sites, through its action bridge.
//
// It shares only get_desk_state: the sanitized, floor-free capability summary of the
// desk. The mandate secrets and the peer floors stay on this origin and never cross the
// bridge. Any site may read it, because it exposes only what the public page shows.

import { desk } from '../js/desk-store.js';

export class BridgeActions {
  /** The desk-state read exposes only public, secret-free summary data: open to every site. */
  static CALLERS = ['*'];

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
      description: 'Read the ColdRelay desk\'s public capability summary: the SKU, required units, temperature band, transit ceiling, version, how many peer hubs have answered, and whether a coalition is solved. Never returns the budget, shelf-life floor, weights, clinic, or any sealed peer floor. Changes nothing.',
      effect: 'read',
      availability: 'bridge',
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => {
        const state = store.getDeskState();
        return {
          sku: state.sku,
          requiredUnits: state.requiredUnits,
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
