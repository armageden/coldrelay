// Registers ColdRelay Desk's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Every action wraps the one shared desk store (`../js/desk-store.js`), so the assistant
// and the workbench share one mandate vault, one packed coalition, and one version. No
// action ever returns `sly_data` (the mandate budget, shelf-life floor, weights, or the
// clinic note) or a sealed peer floor.

import { desk as defaultDesk } from './js/desk-store.js';

/** Tell the workbench to re-render after an action changed the shared store. */
function notifyUpdate() {
  if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
    globalThis.dispatchEvent(new Event('coldrelay:update'));
  }
}

/**
 * Describes the desk's operations as actions the agents can call.
 */
export class SiteActions {
  /**
   * Register every desk action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   * :param store: The desk store (defaults to the shared singleton).
   */
  static registerActions(actions, store = defaultDesk) {
    actions.register(SiteActions.deskStateAction(store));
    actions.register(SiteActions.setMandateAction(store));
    actions.register(SiteActions.solveAction(store));
    actions.register(SiteActions.commitAction(store));
  }

  /** Read the sanitized desk state. Never returns mandate secrets or peer floors. */
  static deskStateAction(store) {
    return {
      name: 'get_desk_state',
      description: 'Read the desk\'s current SKU, required units, temperature band, transit ceiling, version, how many peer hubs have answered, and whether a coalition has been solved. Call it before reporting the desk state or quoting a plan. Changes nothing.',
      effect: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => store.getDeskState(),
    };
  }

  /** Update the Mandate Vault (`sly_data`) and bump the version. */
  static setMandateAction(store) {
    return {
      name: 'set_mandate',
      description: 'Update the buyer mandate: SKU, required units, temperature band, budget, minimum remaining shelf life, transit ceiling, and the four preference weights (which are normalized to sum to 1). This edits the private mandate vault and bumps the version. Returns the new version and the SKU and units.',
      effect: 'irreversible',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sku: { type: 'string', enum: ['INS-GLAR-100', 'MCV4-CONJ-10', 'RAB-IG-150', 'MRNA-RESP-20'] },
          requiredUnits: { type: 'integer', minimum: 1 },
          requiredTempBand: { type: 'string', enum: ['2-8C', '-20C'] },
          maxBudgetUsd: { type: 'number', minimum: 1 },
          minRemainingShelfLifeDays: { type: 'integer', minimum: 0 },
          maxTransitHours: { type: 'integer', minimum: 1 },
          wCost: { type: 'number', minimum: 0 },
          wFreshness: { type: 'number', minimum: 0 },
          wSpeed: { type: 'number', minimum: 0 },
          wThermal: { type: 'number', minimum: 0 },
        },
      },
      execute: (args) => {
        const result = store.setMandate(args);
        if (result.ok) notifyUpdate();
        return result;
      },
    };
  }

  /**
   * Solve the coalition from the mandate and the packed peer data. Takes no arguments:
   * the peer offers live in the CoalitionStore, never in a fragile JSON array argument.
   */
  static solveAction(store) {
    return {
      name: 'solve_coalition',
      description: 'Run the coalition arbiter over the current mandate and the peer offers already collected from the hub bridges. Call it only after the hub networks have answered. Takes no arguments. Returns whether a plan is feasible, the Pareto count, the contacts and cost of the Nash winner, and the rejection reasons. Changes nothing.',
      effect: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => {
        if (!store.coalitionStore.hasSuppliers()) {
          return {
            ok: false,
            reason: 'Peer quotes not collected yet. Call the nordic_biovault, meridian_pharmahub, and cryoroute_carrier bridge reads first.',
          };
        }
        const result = store.solve();
        notifyUpdate();
        const winner = result.nashWinner;
        return {
          ok: true,
          feasible: result.feasible,
          paretoCount: result.paretoFrontier.length,
          rejections: result.rejections,
          winner: winner
            ? {
              coalitionId: winner.coalitionId,
              hubs: winner.hubs,
              legId: winner.legId,
              totalCostUsd: winner.totalCostUsd,
              effectiveShelfLifeDays: winner.effectiveShelfLifeDays,
              transitHours: winner.transitHours,
            }
            : null,
          winnerSplits: winner
            ? winner.allocations.map((a) => ({ hubId: a.hubId, lotId: a.lotId, units: a.units }))
            : [],
          publicSummary: result.publicSummary,
        };
      },
    };
  }

  /** Seal the settlement for one coalition, after the visitor confirms. */
  static commitAction(store) {
    return {
      name: 'commit_coalition_hold',
      description: 'Commit the settled coalition: seal a browser-local SHA-256 + ephemeral P-256 receipt and expose a per-peer confirmation button. First call website_solve_coalition in the same turn and wait: this needs its current version and the winner total. The browser asks the visitor to confirm. The desk refuses a stale solve, stale expectedVersion, or a total that no longer matches. Returns the sealed receipt, the new version, and the peer write buttons.',
      effect: 'irreversible',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['coalitionId', 'expectedVersion', 'expectedTotalUsd'],
        properties: {
          coalitionId: { type: 'string', description: 'Winner coalition id from website_solve_coalition.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'Desk version from this turn\'s website_get_desk_state.' },
          expectedTotalUsd: { type: 'number', minimum: 0, description: 'Winner total USD from this turn\'s website_solve_coalition.' },
        },
      },
      execute: async (args) => {
        const result = await store.commitCoalitionHold(args);
        notifyUpdate();
        if (!result.ok) return result;
        return {
          ok: true,
          receipt: result.receipt,
          newVersion: result.newVersion,
          peerWrites: result.peerWrites,
        };
      },
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = (actions) => SiteActions.registerActions(actions, defaultDesk);
