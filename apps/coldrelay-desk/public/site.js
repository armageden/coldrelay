// Mounts the assistant inside the ColdRelay desk page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from the template's assistant-section.html.
//
// It also bridges the runtime to the shared desk store: every succeeded peer read is fed
// into the CoalitionStore, so the assistant's tools and the workbench see one coalition.

import { desk } from './js/desk-store.js';

function normalizeOrigin(url) {
  try { return new URL(url).origin; } catch { return String(url || '').replace(/\/$/, ''); }
}

/** Allow only short machine-readable labels from peer results; never pass raw control or instruction text through. */
function safeLabel(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$/.test(value) ? value : null;
}

/** Strip control characters and cap any peer-provided error string. */
function sanitizeErrorText(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Copy only allowlisted short printable label strings. */
function copySafeLabels(target, source, keys) {
  for (const key of keys) {
    const label = safeLabel(source[key]);
    if (label !== null) target[key] = label;
  }
}

/** Copy a string array only when every entry is a short printable label. */
function copySafeLabelList(target, source, key) {
  if (!Array.isArray(source[key])) return;
  const labels = source[key].map(safeLabel);
  if (labels.every((label) => label !== null)) target[key] = labels;
}

/**
 * Boots the browser runtime in the desk's assistant section, and wraps its action runner
 * so peer reads populate the shared CoalitionStore.
 */
export class AssistantMount {
  /** The first chat message once the visitor has a key. */
  static GREETING = 'I can read the desk mandate, ask the supplier hubs and the carrier for sealed offers, solve the split-lot coalition, and place the confirmed holds.';

  /** The confirmation dialog's words for each irreversible action. */
  static DIALOGS = {
    set_mandate: {
      title: 'Update your private mandate?',
      sentence: 'This changes your Mandate Vault settings and invalidates any prior solve.',
      confirm: 'Update mandate',
      decline: 'Keep current mandate',
    },
    commit_coalition_hold: {
      title: 'Commit this coalition hold?',
      sentence: 'We will seal a receipt for the settled coalition and open a confirmation window on each peer site.',
      confirm: 'Commit the hold',
      decline: 'Do not commit',
    },
  };

  /** Boot the runtime and report the result in the status line. */
  static async start() {
    const status = document.querySelector('#assistant-status');
    const siteBase = new URL('./', import.meta.url).href;
    try {
      const { boot } = await import('./runtime/index.js');
      const booted = await boot('#agent-app', {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL('runtime/sandbox-worker.js', siteBase).href,
      });
      const settingsDetails = document.querySelector('#agent-app details.ns-settings');
      if (settingsDetails) {
        settingsDetails.open = false;
        settingsDetails.removeAttribute('open');
      }
      AssistantMount.engine = booted.engine;
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
      AssistantMount.wrapExecute(booted.engine);
      if (typeof globalThis !== 'undefined') {
        globalThis.__coldrelayEngine = booted.engine;
      }
      const needsKey = !booted.engine.mockLLM
        && (!booted.engine.byokKey || booted.engine.byokKey === 'demo');
      status.textContent = needsKey
        ? 'Zero-Key Federated Workbench is live above. Optional: connect Otari, OpenRouter, or any BYOK key below for chat orchestration.'
        : 'Assistant connected to this page.';
      if (!needsKey) {
        AssistantMount.greet();
      }
      AssistantMount.announceReady();
      return booted.engine;
    } catch (error) {
      status.textContent = 'The assistant could not load. You can still use the workbench directly.';
      console.error('Assistant startup failed', error);
      return null;
    }
  }

  /** Deep-clone a value while stripping sealed reserve fields. */
  static stripSealedReserves(value) {
    if (Array.isArray(value)) {
      return value.map((item) => AssistantMount.stripSealedReserves(item));
    }
    if (value && typeof value === 'object') {
      const copy = {};
      for (const [key, val] of Object.entries(value)) {
        if (key === 'floorUnitPrice' || key === 'freightFloorUsd') continue;
        copy[key] = AssistantMount.stripSealedReserves(val);
      }
      return copy;
    }
    return value;
  }

  /** Return an action entry's own origin, or null when it is absent/malformed. */
  static entryOrigin(entry) {
    try {
      return typeof entry?.base === 'string' && entry.base ? new URL(entry.base).origin : null;
    } catch {
      return null;
    }
  }

  /** True only for an action this desk registered on its own origin. */
  static isLocalEntry(entry) {
    const origin = AssistantMount.entryOrigin(entry);
    if (!origin) return false;
    try {
      return typeof location !== 'undefined' && origin === new URL(location.href).origin;
    } catch {
      return false;
    }
  }

  /** Allowlist the small result shape a peer may return for a confirmed write. */
  static sanitizePeerWriteResult(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    const clean = {};
    if (typeof result.ok === 'boolean') clean.ok = result.ok;
    for (const key of ['reference', 'holdCode', 'dispatchCode']) {
      const label = safeLabel(result[key]);
      if (label !== null) clean[key] = label;
    }
    for (const key of ['newVersion', 'currentVersion']) {
      if (Number.isInteger(result[key]) && result[key] >= 0) clean[key] = result[key];
    }
    if (typeof result.idempotent === 'boolean') clean.idempotent = result.idempotent;
    return Object.keys(clean).length > 0 ? clean : null;
  }

  /** Return allowlisted tool results so untrusted fields never reach runner/LLM/TraceBus. */
  static sanitizeReceipts(receipts, plan = []) {
    if (!Array.isArray(receipts)) return receipts;
    return receipts.map((receipt) => {
      if (!receipt || typeof receipt !== 'object') return receipt;
      const sanitized = AssistantMount.stripSealedReserves(receipt);
      if (Object.hasOwn(sanitized, 'error')) sanitized.error = sanitizeErrorText(sanitized.error);
      const entry = (plan || []).find((item) => item?.entry?.ref === receipt.action)?.entry;
      if (!entry) {
        sanitized.result = null;
        return sanitized;
      }
      if (entry.name === 'get_sealed_offers') {
        sanitized.result = AssistantMount.sanitizeSupplierBundle(receipt.result);
      } else if (entry.name === 'quote_cold_route') {
        sanitized.result = AssistantMount.sanitizeCarrierQuotes(receipt.result);
      } else if (entry.name === 'get_hub_catalog') {
        sanitized.result = AssistantMount.sanitizeHubCatalog(receipt.result);
      } else if (entry.name === 'get_carrier_lanes') {
        sanitized.result = AssistantMount.sanitizeCarrierLanes(receipt.result);
      } else if (entry.name === 'place_lot_hold' || entry.name === 'book_cold_dispatch') {
        sanitized.result = AssistantMount.sanitizePeerWriteResult(receipt.result);
      } else if (!AssistantMount.isLocalEntry(entry)) {
        sanitized.result = null;
      }
      return sanitized;
    });
  }

  static sanitizeSupplierBundle(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    const bundle = {};
    copySafeLabels(bundle, result, ['hubId', 'pickupHub']);
    if (Number.isInteger(result.version) && result.version >= 0) bundle.version = result.version;
    if (result.requiredUnits === null || (Number.isInteger(result.requiredUnits) && result.requiredUnits >= 0)) {
      bundle.requiredUnits = result.requiredUnits;
    }
    if (Array.isArray(result.offers)) {
      bundle.offers = result.offers.map((offer) => {
        if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return null;
        const clean = {};
        copySafeLabels(clean, offer, ['lotId', 'sku', 'tempBand', 'pickupHub']);
        for (const key of ['unitsAvailable', 'listUnitPrice', 'remainingShelfLifeDays']) {
          if (Number.isFinite(offer[key])) clean[key] = offer[key];
        }
        return clean;
      });
    }
    return bundle;
  }

  static sanitizeCarrierQuotes(result) {
    if (!Array.isArray(result)) return [];
    return result.map((quote) => {
      if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return null;
      const clean = {};
      copySafeLabels(clean, quote, ['legId', 'kind']);
      for (const key of ['freightListUsd', 'transitHours', 'predictedExcursionHours', 'slotsAvailable']) {
        if (Number.isFinite(quote[key])) clean[key] = quote[key];
      }
      copySafeLabelList(clean, quote, 'hubsCovered');
      copySafeLabelList(clean, quote, 'tempBandSupported');
      return clean;
    });
  }

  static sanitizeHubCatalog(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    const catalog = {};
    copySafeLabels(catalog, result, ['hubId', 'pickupHub']);
    if (Number.isInteger(result.version) && result.version >= 0) catalog.version = result.version;
    if (Array.isArray(result.lots)) {
      catalog.lots = result.lots.map((lot) => {
        if (!lot || typeof lot !== 'object' || Array.isArray(lot)) return null;
        const clean = {};
        copySafeLabels(clean, lot, ['lotId', 'sku', 'tempBand', 'pickupHub']);
        for (const key of ['unitsAvailable', 'listUnitPrice', 'remainingShelfLifeDays']) {
          if (Number.isFinite(lot[key])) clean[key] = lot[key];
        }
        return clean;
      });
    }
    return catalog;
  }

  static sanitizeCarrierLanes(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    const carrier = {};
    const carrierId = safeLabel(result.carrierId);
    if (carrierId !== null) carrier.carrierId = carrierId;
    if (Number.isInteger(result.version) && result.version >= 0) carrier.version = result.version;
    if (Array.isArray(result.lanes)) {
      carrier.lanes = result.lanes.map((lane) => {
        if (!lane || typeof lane !== 'object' || Array.isArray(lane)) return null;
        const clean = {};
        copySafeLabels(clean, lane, ['legId', 'kind']);
        for (const key of ['freightListUsd', 'transitHours', 'predictedExcursionHours', 'slotsAvailable']) {
          if (Number.isFinite(lane[key])) clean[key] = lane[key];
        }
        copySafeLabelList(clean, lane, 'hubsCovered');
        copySafeLabelList(clean, lane, 'tempBandSupported');
        return clean;
      });
    }
    return carrier;
  }

  /**
   * Wrap `engine.actions.execute` (without touching the runtime) so every succeeded peer
   * read lands in the shared CoalitionStore, and returned receipts are deep-sanitized.
   */
  static wrapExecute(engine) {
    const original = engine.actions.execute.bind(engine.actions);
    engine.actions.execute = async (plan, confirm, invocationId) => {
      const receipts = await original(plan, confirm, invocationId);
      AssistantMount.ingestReceipts(plan, receipts);
      return AssistantMount.sanitizeReceipts(receipts, plan);
    };
  }

  /** Feed succeeded sealed-offer and cold-route reads into the desk's CoalitionStore. */
  static ingestReceipts(plan, receipts) {
    if (!Array.isArray(receipts)) return;
    let changed = false;
    for (const receipt of receipts) {
      if (!receipt || receipt.status !== 'succeeded') continue;
      const entry = (plan || []).find((item) => item?.entry?.ref === receipt.action)?.entry;
      const name = entry?.name;
      const result = receipt.result;
      if (name === 'get_sealed_offers' || (result && typeof result === 'object' && result.hubId && Array.isArray(result.offers))) {
        const base = typeof entry?.base === 'string' ? entry.base : '';
        const normalizedBase = base ? normalizeOrigin(base) : '';
        const expectedPickupHub = normalizedBase === normalizeOrigin('__ORIGIN_NORDIC__')
          ? 'nordic'
          : normalizedBase === normalizeOrigin('__ORIGIN_MERIDIAN__')
            ? 'meridian'
            : null;
        if (base && !expectedPickupHub) {
          throw new Error(`Unexpected supplier bundle origin "${entry.base}".`);
        }
        if (expectedPickupHub && result && typeof result === 'object' && !Array.isArray(result)) {
          if (result.pickupHub !== expectedPickupHub) {
            throw new Error('Supplier pickupHub mismatch.');
          }
          if (!Array.isArray(result.offers)) {
            throw new Error(`Supplier ${expectedPickupHub} returned a bundle without an offers array.`);
          }
          for (const offer of result.offers) {
            if (!offer || typeof offer !== 'object' || Array.isArray(offer) || offer.pickupHub !== expectedPickupHub) {
              throw new Error('Supplier offer pickupHub mismatch.');
            }
          }
        }
        changed = desk.ingestSupplierBundle(result) || changed;
      } else if (name === 'quote_cold_route') {
        if (normalizeOrigin(entry?.base) !== normalizeOrigin('__ORIGIN_CRYOROUTE__')) {
          throw new Error(`Unexpected carrier quote origin "${entry?.base ?? ''}".`);
        }
        changed = desk.ingestCarrierQuotes(result) || changed;
      } else if (name === 'get_carrier_lanes') {
        if (normalizeOrigin(entry?.base) !== normalizeOrigin('__ORIGIN_CRYOROUTE__')) {
          throw new Error(`Unexpected carrier lanes origin "${entry?.base ?? ''}".`);
        }
        // The lanes read reports the carrier's own version, which the dispatch write pins.
        // A null or result-less lanes receipt carries no version, so it changes nothing.
        if (result && typeof result === 'object' && Number.isInteger(result.version)) {
          desk.ingestCarrierVersion(result.version);
          changed = true;
        }
      }
    }
    if (changed) AssistantMount.announceUpdate();
  }

  /** Tell the workbench (and anyone listening) that the desk store changed. */
  static announceUpdate() {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
      globalThis.dispatchEvent(new Event('coldrelay:update'));
    }
  }

  /** Tell the workbench the runtime is booted and its engine is available. */
  static announceReady() {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
      globalThis.dispatchEvent(new Event('coldrelay:ready'));
    }
  }

  /** Replace the runtime's general first chat message with GREETING. */
  static greet() {
    const first = document.querySelector('#ns-msgs .ns-msg.bot');
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }

  /** Ask the visitor to confirm actions before they run. */
  static async review(items) {
    let confirmed = false;
    const pageOrigin = new URL(document.URL).origin;
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, item.action)) {
          throw new Error(`Nothing ran. "${AssistantMount.DIALOGS[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`);
        }
      }
    }
    const own = items.length === 1 && items[0].origin === pageOrigin;
    if (own && Object.hasOwn(AssistantMount.DIALOGS, items[0].action)) {
      const content = AssistantMount.dialogContent(items[0]);
      if (content.refusal) {
        throw new Error(content.refusal);
      }
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    AssistantMount.keepFocusInChat();
    return confirmed;
  }

  /**
   * Show the runtime's consent card before contacting a peer, and return its answer.
   *
   * :param info: The card's details, with the peer origin, label and sanitized request.
   * :return: "allow", "always", or "decline".
   */
  static async consent(info) {
    if (typeof AssistantMount.defaultConsent !== 'function') {
      return 'decline';
    }
    const answer = AssistantMount.defaultConsent(info);
    AssistantMount.focusConsentCard();
    return answer;
  }

  /** Work out what the dialog says for one action. Plain data, so tests can check it. */
  static dialogContent(item) {
    let details = {};
    try {
      details = AssistantMount.reviewDetails(item.action, item.arguments) || {};
    } catch (error) {
      console.error('Could not add details to the confirmation dialog', error);
    }
    return {
      ...AssistantMount.DIALOGS[item.action],
      details,
      refusal: details.refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  /**
   * Give the readable details of an irreversible action from the desk's own commit guard.
   *
   * :param action: The action name.
   * :param args: The action's arguments.
   * :return: Details by label, {refusal: reason}, or {} when the action has none.
   */
  static reviewDetails(action, args) {
    if (action === 'set_mandate') {
      const a = args && typeof args === 'object' ? args : {};
      const details = {};
      if (a.sku !== undefined) details.SKU = a.sku;
      if (a.requiredUnits !== undefined) details.Units = a.requiredUnits;
      if (a.requiredTempBand !== undefined) details['Temp band'] = a.requiredTempBand;
      if (a.maxBudgetUsd !== undefined) {
        details['Max budget'] = Number.isFinite(Number(a.maxBudgetUsd))
          ? `$${Number(a.maxBudgetUsd).toFixed(2)}`
          : String(a.maxBudgetUsd);
      }
      if (a.minRemainingShelfLifeDays !== undefined) details['Min shelf-life'] = `${a.minRemainingShelfLifeDays} d`;
      if (a.maxTransitHours !== undefined) details['Max transit'] = `${a.maxTransitHours} h`;
      const weightLabels = [
        ['wCost', 'cost'],
        ['wFreshness', 'freshness'],
        ['wSpeed', 'speed'],
        ['wThermal', 'thermal'],
      ];
      const weights = weightLabels
        .filter(([key]) => a[key] !== undefined)
        .map(([key, label]) => `${label} ${a[key]}`);
      if (weights.length) details.Weights = weights.join(', ');
      if (Object.keys(details).length === 0) details.Changes = 'No fields specified';
      return details;
    }
    if (action === 'commit_coalition_hold') {
      const check = desk.checkCommit(args);
      if (!check.ok) {
        return { refusal: check.reason };
      }
      const candidate = check.candidate;
      return {
        Coalition: candidate.coalitionId,
        Hubs: candidate.hubs.join(' + '),
        'Route leg': candidate.legId,
        Lots: candidate.allocations.map((a) => `${a.units}x ${a.lotId}`).join(', '),
        'Delivered shelf-life': `${candidate.effectiveShelfLifeDays} d`,
        Total: `$${candidate.totalCostUsd.toFixed(2)}`,
      };
    }
    return {};
  }

  /** Open the confirmation dialog with the question, sentence, details and two buttons. */
  static openDialog(content, resolve) {
    const dialog = document.createElement('dialog');
    dialog.className = 'assistant-review';
    dialog.setAttribute('aria-labelledby', 'assistant-review-title');
    const heading = document.createElement('h2');
    heading.id = 'assistant-review-title';
    heading.textContent = content.title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement('p');
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const entries = Object.entries(content.details);
    if (entries.length) {
      const list = document.createElement('dl');
      for (const [label, value] of entries) {
        const term = document.createElement('dt');
        term.textContent = label;
        const description = document.createElement('dd');
        description.textContent = String(value);
        list.append(term, description);
      }
      dialog.append(list);
    }
    const confirmButton = document.createElement('button');
    confirmButton.textContent = content.confirm;
    confirmButton.addEventListener('click', dialog.close.bind(dialog, 'confirm'));
    const declineButton = document.createElement('button');
    declineButton.className = 'assistant-decline';
    declineButton.textContent = content.decline;
    declineButton.addEventListener('click', dialog.close.bind(dialog, 'decline'));
    dialog.addEventListener('close', AssistantMount.finishDialog.bind(null, dialog, resolve));
    dialog.append(confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
  }

  /** Remove the closed dialog and report the visitor's choice. */
  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === 'confirm');
  }

  /** Name the newest consent card after its title, for screen readers. */
  static focusConsentCard() {
    const cards = document.querySelectorAll('#ns-msgs .ns-consent');
    const card = cards[cards.length - 1];
    const title = card ? card.querySelector('.ns-consent-title') : null;
    if (!title) return;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', title.textContent);
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('#agent-app')) return;
    title.tabIndex = -1;
    title.focus();
  }

  /** Put focus back in the chat input when a dialog left it on the page body. */
  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector('#ns-input')?.focus();
    }
  }
}

// Expose the shared desk so the bundled workbench uses the exact same instance.
if (typeof globalThis !== 'undefined') {
  globalThis.coldrelayDesk = desk;
}

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== 'undefined') {
  await AssistantMount.start();
}
