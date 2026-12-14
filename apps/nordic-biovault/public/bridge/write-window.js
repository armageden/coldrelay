// The window-confirmed hold this hub shares with the ColdRelay desk.
//
// A hold runs in a window on this hub's origin, where the visitor checks what will
// happen before confirming. The calling assistant gets back only the hold code and
// what was done, never anything the visitor typed (they type nothing here).
//
// bridge-actions.js registers definition(). The window shows the lot, units, total,
// and mandate hash, and two buttons. It reuses the hub's own store, so a hold commits
// the same state the read actions expose.

import { HUB_NAME, createStore } from '../js/hub-store.js';

export class WriteWindow {
  /** The only site allowed to place this hold, as an exact origin with the port. Never "*". */
  static CALLERS = ['__ORIGIN_DESK__'];

  static SITE_NAME = HUB_NAME;

  static CONFIRM_LABEL = 'Place this hold';

  /**
   * Describe the shared, window-confirmed hold.
   *
   * :param store: The store to read and mutate (defaults to a localStorage-backed one).
   * :return: The action definition.
   */
  static definition(store = createStore()) {
    return {
      name: 'place_lot_hold',
      description: 'Place a hold on a lot in one call. Call get_sealed_offers first and use its lotId and current version. A window opens on this hub, where the visitor checks the lot, units, total and mandate hash before confirming; it returns only once they confirm or cancel. Returns the holdCode and newVersion, or ok false with the hub reason (for example a stale expectedVersion).',
      effect: 'irreversible',
      availability: 'bridge',
      callerOrigins: WriteWindow.CALLERS,
      confirmsInWindow: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['lotId', 'units', 'agreedUnitPrice', 'mandateHash', 'expectedVersion', 'expectedTotalUsd'],
        properties: {
          lotId: { type: 'string', description: 'Lot id from get_sealed_offers.' },
          units: { type: 'integer', minimum: 1, description: 'Whole units to hold.' },
          agreedUnitPrice: { type: 'number', minimum: 0, description: 'Agreed price per unit in USD.' },
          mandateHash: { type: 'string', description: 'Deterministic mandate hash of the buyer mandate this hold settles.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'Hub version from the read that produced this quote.' },
          expectedTotalUsd: { type: 'number', minimum: 0, description: 'Total USD the desk quoted for these units.' },
        },
      },
      execute: (args, context) => WriteWindow.start(args, context, store),
    };
  }

  /**
   * Refuse a request the hub's rules reject, otherwise open the confirmation window.
   *
   * :param args: The validated request.
   * :param context: The bridge call details, with the calling site's origin.
   * :param store: The hub store.
   * :return: A refusal now, or a promise of the result or the visitor's cancel.
   */
  static start(args, context, store) {
    const check = store.checkLotHold(args);
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }
    const state = { store, request: args, caller: WriteWindow.hostOf(context && context.callerOrigin), done: false };
    return new Promise(WriteWindow.showForm.bind(null, state));
  }

  /**
   * Show what will happen, and wait for the visitor to confirm or cancel.
   *
   * :param state: The store, the request, the caller and whether the form is done.
   * :param resolve: Resolves the action with its result.
   */
  static showForm(state, resolve) {
    state.resolve = resolve;
    document.title = `${WriteWindow.SITE_NAME} — confirm hold`;
    WriteWindow.addStyles();
    const box = WriteWindow.element('main', '');
    box.append(WriteWindow.intro(state), WriteWindow.summaryCard(state), WriteWindow.actions(state, box));
    document.body.append(WriteWindow.header(), box);
  }

  /** Add the hub stylesheet to the window. */
  static addStyles() {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL('../styles.css', import.meta.url).href;
    document.head.append(sheet);
  }

  /** The hub's header, so the visitor sees whose window this is. */
  static header() {
    const header = document.createElement('header');
    header.append(WriteWindow.element('span', WriteWindow.SITE_NAME, 'brand'));
    return header;
  }

  /** Say which site asked for this and what will happen. */
  static intro(state) {
    const intro = WriteWindow.element('section', '', 'intro');
    intro.append(
      WriteWindow.element('h1', 'Confirm this lot hold'),
      WriteWindow.element('p', `The ColdRelay assistant on ${state.caller} asked us to hold lot stock for you. Check the details below, then confirm here — not in the chat.`),
    );
    return intro;
  }

  /** Show the lot, units, total and mandate hash the visitor is confirming. */
  static summaryCard(state) {
    const card = WriteWindow.element('section', '', 'panel');
    card.setAttribute('aria-label', 'What you are confirming');
    const request = state.request;
    const lines = [
      `Lot: ${request.lotId}`,
      `Units: ${request.units}`,
      `Agreed unit price: $${Number(request.agreedUnitPrice).toFixed(2)}`,
      `Total: $${Number(request.expectedTotalUsd).toFixed(2)}`,
      `Mandate hash: ${request.mandateHash}`,
    ];
    for (const line of lines) {
      card.append(WriteWindow.element('p', line));
    }
    return card;
  }

  /** The confirm and cancel buttons. */
  static actions(state, box) {
    const wrap = WriteWindow.element('div', '', 'actions');
    const confirmButton = WriteWindow.element('button', WriteWindow.CONFIRM_LABEL);
    confirmButton.type = 'button';
    const cancelButton = WriteWindow.element('button', 'Cancel', 'secondary');
    cancelButton.type = 'button';
    confirmButton.addEventListener('click', WriteWindow.confirm.bind(null, state, box));
    cancelButton.addEventListener('click', WriteWindow.cancel.bind(null, state, box));
    wrap.append(confirmButton, cancelButton);
    return wrap;
  }

  /** Re-check, commit the hold through the store, and show the code. */
  static confirm(state, box) {
    if (state.done) {
      return;
    }
    const result = state.store.placeLotHold(state.request);
    state.done = true;
    if (!result.ok) {
      box.replaceChildren(WriteWindow.notice('Not held', result.reason));
      state.resolve({ ok: false, reason: result.reason });
      return;
    }
    box.replaceChildren(
      WriteWindow.notice('Hold placed', `Your reference is ${result.holdCode}. This window can close now; the desk shows the same code.`),
    );
    state.resolve({ ok: true, reference: result.holdCode, newVersion: result.newVersion, note: 'The visitor confirmed this hold on the hub, which has now closed the window.' });
  }

  /** End without a hold after the visitor clicks Cancel. */
  static cancel(state, box) {
    if (state.done) {
      return;
    }
    state.done = true;
    box.replaceChildren(WriteWindow.notice('Cancelled', 'Nothing was held. This window can close now.'));
    state.resolve({ ok: false, reason: 'The visitor cancelled in the hub window. Nothing was held.' });
  }

  /**
   * Give the host of the calling site, for the window's text.
   *
   * :param origin: The caller's origin from the bridge, if any.
   * :return: The host, or "another site" when the origin is missing or not a URL.
   */
  static hostOf(origin) {
    try {
      return new URL(origin).host;
    } catch {
      return 'another site';
    }
  }

  /** Make an element with text and an optional class. */
  static element(tag, text, className = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) {
      element.className = className;
    }
    return element;
  }

  /** Make a result section with a heading and a sentence. */
  static notice(heading, sentence) {
    const box = WriteWindow.element('section', '', 'confirmation');
    box.append(WriteWindow.element('h2', heading), WriteWindow.element('p', sentence));
    return box;
  }
}
