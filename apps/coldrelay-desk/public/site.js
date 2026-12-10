// Mounts the assistant inside the ColdRelay desk page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from the template's assistant-section.html.
//
// It also bridges the runtime to the shared desk store: every succeeded peer read is fed
// into the CoalitionStore, so the assistant's tools and the workbench see one coalition.

import { desk } from './js/desk-store.js';

/**
 * Boots the browser runtime in the desk's assistant section, and wraps its action runner
 * so peer reads populate the shared CoalitionStore.
 */
export class AssistantMount {
  /** The first chat message once the visitor has a key. */
  static GREETING = 'I can read the desk mandate, ask the supplier hubs and the carrier for sealed offers, solve the split-lot coalition, and place the confirmed holds.';

  /** The confirmation dialog's words for each irreversible action. */
  static DIALOGS = {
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

  /**
   * Wrap `engine.actions.execute` (without touching the runtime) so every succeeded peer
   * read lands in the shared CoalitionStore.
   */
  static wrapExecute(engine) {
    const original = engine.actions.execute.bind(engine.actions);
    engine.actions.execute = async (plan, confirm, invocationId) => {
      const receipts = await original(plan, confirm, invocationId);
      AssistantMount.ingestReceipts(plan, receipts);
      return receipts;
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
        changed = desk.ingestSupplierBundle(result) || changed;
      } else if (name === 'quote_cold_route' || (Array.isArray(result) && result[0] && result[0].legId)) {
        changed = desk.ingestCarrierQuotes(result) || changed;
      } else if (result && typeof result === 'object' && Number.isInteger(result.version)
        && (name === 'get_carrier_lanes' || result.carrierId)) {
        // The lanes read reports the carrier's own version, which the dispatch write pins.
        // A null or result-less lanes receipt carries no version, so it changes nothing.
        desk.ingestCarrierVersion(result.version);
        changed = true;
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
      return 'allow';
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
