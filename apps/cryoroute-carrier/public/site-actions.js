// Registers CryoRoute Carrier's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// The page script and this module import the same store module URL, so the assistant and
// the visible page share one set of rules and one mutable lane state.

import { createStore } from './js/carrier-store.js';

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

}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
