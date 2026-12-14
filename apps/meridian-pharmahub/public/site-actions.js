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

}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
