// The window-confirmed cold dispatch this carrier shares with the ColdRelay desk.
//
// A dispatch runs in a window on this carrier's origin, where the visitor checks what
// will happen before confirming. The calling assistant gets back only the dispatch code
// and what was done, never anything the visitor typed (they type nothing here).
//
// bridge-actions.js registers definition(). The window shows the leg, agreed freight and
// mandate hash, and two buttons. It reuses the carrier's own store, so a dispatch commits
// the same state the read actions expose.

import { CARRIER_NAME, createStore } from '../js/carrier-store.js';

export class WriteWindow {
  /** The only site allowed to book this dispatch, as an exact origin with the port. Never "*". */
  static CALLERS = ['__ORIGIN_DESK__'];

  static SITE_NAME = CARRIER_NAME;

  static CONFIRM_LABEL = 'Book this dispatch';

  /**
   * Describe the shared, window-confirmed dispatch.
   *
   * :param store: The store to read and mutate (defaults to a localStorage-backed one).
   * :return: The action definition.
   */
  static definition(store = createStore()) {
    return {
      name: 'book_cold_dispatch',
      description: 'Book one cold-chain dispatch in one call. Call quote_cold_route for the legId and get_carrier_lanes for the current version. A window opens on this carrier, where the visitor checks the leg, agreed freight, expected total, transit time, temperature band, predicted excursion and mandate hash before confirming; it returns only once they confirm or cancel. Returns reference and newVersion, or ok false with the carrier reason (for example a stale expectedVersion and currentVersion, or a full leg).',
      effect: 'irreversible',
      availability: 'bridge',
      callerOrigins: WriteWindow.CALLERS,
      confirmsInWindow: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['legId', 'agreedFreightUsd', 'mandateHash', 'expectedVersion', 'expectedTotalUsd'],
        properties: {
          legId: { type: 'string', description: 'Route leg id from quote_cold_route.' },
          agreedFreightUsd: { type: 'number', minimum: 0, description: 'Agreed freight in USD.' },
          mandateHash: { type: 'string', minLength: 1, maxLength: 128, description: 'Deterministic mandate hash of the buyer mandate this dispatch settles.' },
          expectedVersion: { type: 'integer', minimum: 0, description: 'Carrier version from get_carrier_lanes.' },
          expectedTotalUsd: { type: 'number', minimum: 0, description: 'Total USD the desk quoted for this leg.' },
        },
      },
      execute: (args, context) => WriteWindow.start(args, context, store),
    };
  }

  /**
   * Resolve the authoritative reserve floor for `leg`: use the finite local store floor
   * in local dev, or hydrate it from same-origin `/api/sealed-routes` in production.
   */
  static async resolveFloor(leg) {
    const localFloor = Number.isFinite(leg.freightFloorUsd) && leg.freightFloorUsd >= 0 ? leg.freightFloorUsd : null;
    if (typeof fetch === 'function' && typeof location !== 'undefined' && /^https?:/.test(location.origin)) {
      try {
        const endpoint = new URL('/api/sealed-routes', location.origin);
        const band = Array.isArray(leg.tempBandSupported) ? leg.tempBandSupported[0] : '';
        if (band) endpoint.searchParams.set('tempBand', band);
        const response = await fetch(endpoint, {
          headers: { 'X-ColdRelay-Bridge': '1' },
        });
        if (response.status === 404) return localFloor;
        if (!response.ok) return null;
        const edge = await response.json();
        const floor = edge?.floors?.[leg.legId];
        return Number.isFinite(floor) && floor >= 0 ? floor : null;
      } catch {
        return null;
      }
    }
    return localFloor;
  }

  /**
   * Refuse a request the carrier's rules reject, otherwise open the confirmation window.
   *
   * :param args: The validated request.
   * :param context: The bridge call details, with the calling site's origin.
   * :param store: The carrier store.
   * :return: A refusal now, or a promise of the result or the visitor's cancel.
   */
  static async start(args, context, store) {
    const snapshot = store.getState();
    if (args?.expectedVersion !== snapshot.version) {
      const versionCheck = store.checkDispatch(args);
      return {
        ok: false,
        ...(versionCheck.currentVersion !== undefined ? { currentVersion: versionCheck.currentVersion } : {}),
        reason: versionCheck.reason,
      };
    }
    const leg = snapshot.legs.find((candidate) => candidate.legId === args?.legId);
    if (!leg) {
      const legCheck = store.checkDispatch(args);
      return { ok: false, reason: legCheck.reason };
    }
    const resolvedFloor = await WriteWindow.resolveFloor(leg);
    const check = store.checkDispatch({ ...args, resolvedFloor });
    if (!check.ok) {
      return {
        ok: false,
        ...(check.currentVersion !== undefined ? { currentVersion: check.currentVersion } : {}),
        reason: check.reason,
      };
    }
    const state = {
      store,
      leg,
      resolvedFloor,
      request: args,
      caller: WriteWindow.hostOf(context && context.callerOrigin),
      done: false,
    };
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
    document.title = `${WriteWindow.SITE_NAME} — confirm dispatch`;
    if (!document.head.querySelector('meta[name="viewport"]')) {
      const viewport = document.createElement('meta');
      viewport.name = 'viewport';
      viewport.content = 'width=device-width, initial-scale=1';
      document.head.append(viewport);
    }
    WriteWindow.addStyles();
    const box = WriteWindow.element('main', '');
    box.append(WriteWindow.intro(state), WriteWindow.summaryCard(state), WriteWindow.actions(state, box));
    document.body.replaceChildren(WriteWindow.header(), box);
    window.addEventListener('pagehide', () => {
      if (!state.done) WriteWindow.cancel(state, box);
    }, { once: true });
    box.querySelector('h1')?.focus?.();
  }

  /** Add the carrier stylesheet to the window. */
  static addStyles() {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL('../styles.css', import.meta.url).href;
    document.head.append(sheet);
  }

  /** The carrier's header, so the visitor sees whose window this is. */
  static header() {
    const header = document.createElement('header');
    header.className = 'topbar';
    header.append(WriteWindow.element('span', WriteWindow.SITE_NAME, 'brand'));
    return header;
  }

  /** Say which site asked for this and what will happen. */
  static intro(state) {
    const intro = WriteWindow.element('section', '', 'intro');
    const heading = WriteWindow.element('h1', 'Confirm this cold dispatch');
    heading.tabIndex = -1;
    intro.append(
      heading,
      WriteWindow.element('p', `The ColdRelay assistant on ${state.caller} asked us to book a cold-chain route for you. Check the details below, then confirm here — not in the chat.`),
    );
    return intro;
  }

  /** Show the leg, thermal/transit details, agreed freight, total, version and mandate hash the visitor is confirming. */
  static summaryCard(state) {
    const card = WriteWindow.element('section', '', 'panel');
    card.setAttribute('aria-label', 'What you are confirming');
    const request = state.request;
    const leg = state.leg || state.store?.getState?.().legs?.find((candidate) => candidate.legId === request.legId);
    const lines = [
      `Route leg: ${request.legId}`,
      ...(leg ? [
        `Temperature band: ${leg.tempBandSupported.join(', ')}`,
        `Transit hours: ${leg.transitHours} h`,
        `Predicted excursion hours: ${leg.predictedExcursionHours.toFixed(1)} h`,
      ] : []),
      `Agreed freight: $${Number(request.agreedFreightUsd).toFixed(2)}`,
      `Expected total: $${Number(request.expectedTotalUsd).toFixed(2)}`,
      `Expected version: ${request.expectedVersion}`,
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

  /** Re-check, commit the dispatch through the store, and show the code. */
  static confirm(state, box) {
    if (state.done) {
      return;
    }
    const result = state.store.bookColdDispatch({ ...state.request, resolvedFloor: state.resolvedFloor });
    state.done = true;
    if (!result.ok) {
      box.replaceChildren(WriteWindow.notice('Not booked', result.reason));
      state.resolve({
        ok: false,
        ...(result.currentVersion !== undefined ? { currentVersion: result.currentVersion } : {}),
        reason: result.reason,
      });
      return;
    }
    box.replaceChildren(
      WriteWindow.notice('Dispatch booked', `Your reference is ${result.dispatchCode}. This window can close now; the desk shows the same code.`),
    );
    state.resolve({ ok: true, reference: result.dispatchCode, newVersion: result.newVersion, note: 'The visitor confirmed this dispatch on the carrier, which has now closed the window.' });
  }

  /** End without a dispatch after the visitor clicks Cancel. */
  static cancel(state, box) {
    if (state.done) {
      return;
    }
    state.done = true;
    box.replaceChildren(WriteWindow.notice('Cancelled', 'Nothing was booked. This window can close now.'));
    state.resolve({ ok: false, reason: 'The visitor cancelled in the carrier window. Nothing was booked.' });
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
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.append(WriteWindow.element('h2', heading), WriteWindow.element('p', sentence));
    return box;
  }
}
