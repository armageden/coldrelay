// Meridian PharmaHub page script: renders the live lot table and holds list, and exposes
// the shared store to the assistant mount (site.js). The lot table is the same data the
// assistant reads through website_get_hub_catalog.

import { HUB_NAME, createStore } from './js/hub-store.js';

export class App {
  /** The page's store, shared with site-actions.js through one module URL. */
  static store = createStore();

  /** Render the inventory table and holds list. */
  static render() {
    const state = App.store.getState();
    App.renderTable(state);
    App.renderHolds(state);
    const version = document.querySelector('#inventory-version');
    if (version) {
      version.textContent = `version ${state.version}`;
    }
  }

  /** Render the public lot table (list prices only, never a reserve). */
  static renderTable(state) {
    const body = document.querySelector('#inventory-rows');
    if (!body) {
      return;
    }
    body.replaceChildren();
    for (const lot of state.lots) {
      const row = document.createElement('tr');
      const cells = [
        lot.lotId,
        lot.sku,
        String(lot.unitsAvailable),
        `$${lot.listUnitPrice.toFixed(2)}`,
        `${lot.remainingShelfLifeDays} d`,
        lot.tempBand,
        lot.pickupHub,
      ];
      for (const value of cells) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      body.append(row);
    }
  }

  /** Render the list of holds placed on this hub. */
  static renderHolds(state) {
    const list = document.querySelector('#holds-list');
    if (!list) {
      return;
    }
    list.replaceChildren();
    if (state.holds.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'No holds yet.';
      list.append(empty);
      return;
    }
    for (const hold of state.holds) {
      const item = document.createElement('li');
      item.textContent = `${hold.holdCode}: ${hold.units} x ${hold.lotId} ($${hold.totalUsd.toFixed(2)})`;
      list.append(item);
    }
  }

  /** Restore the tuned inventory and re-render. */
  static reset() {
    App.store.resetDemoState();
    App.render();
  }
}

// Boot only in a browser.
if (typeof document !== 'undefined') {
  const resetButton = document.querySelector('#reset-demo');
  if (resetButton) {
    resetButton.addEventListener('click', () => App.reset());
  }
  App.render();
}

export { HUB_NAME };
