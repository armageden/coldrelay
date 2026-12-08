// CryoRoute Carrier page script: renders the live cold-chain lanes and dispatches list,
// and exposes the shared store to the assistant mount (site.js) and site-actions.js.

import { CARRIER_NAME, createStore } from './js/carrier-store.js';

export class App {
  /** The page's store, shared with site-actions.js through one module URL. */
  static store = createStore();

  /** Render the lane table and dispatches list. */
  static render() {
    const state = App.store.getState();
    App.renderLanes(state);
    App.renderDispatches(state);
    const version = document.querySelector('#lanes-version');
    if (version) {
      version.textContent = `version ${state.version}`;
    }
  }

  /** Render the public lane table (list freight only, never a reserve). */
  static renderLanes(state) {
    const body = document.querySelector('#lane-rows');
    if (!body) {
      return;
    }
    body.replaceChildren();
    for (const lane of state.legs) {
      const row = document.createElement('tr');
      const cells = [
        lane.legId,
        lane.hubsCovered.join(' + '),
        lane.kind,
        `$${lane.freightListUsd.toFixed(2)}`,
        `${lane.transitHours} h`,
        lane.tempBandSupported.join(', '),
        `${lane.predictedExcursionHours.toFixed(1)} h`,
        String(lane.slotsAvailable),
      ];
      for (const value of cells) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      body.append(row);
    }
  }

  /** Render the list of dispatches booked on this carrier. */
  static renderDispatches(state) {
    const list = document.querySelector('#dispatch-list');
    if (!list) {
      return;
    }
    list.replaceChildren();
    if (state.dispatches.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'No dispatches yet.';
      list.append(empty);
      return;
    }
    for (const dispatch of state.dispatches) {
      const item = document.createElement('li');
      item.textContent = `${dispatch.dispatchCode}: ${dispatch.legId} ($${dispatch.agreedFreightUsd.toFixed(2)})`;
      list.append(item);
    }
  }

  /** Restore the tuned legs and re-render. */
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

export { CARRIER_NAME };
