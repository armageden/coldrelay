// Mounts the assistant inside the hub page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from the template's assistant-section.html.
import { App } from './app.js';

/**
 * Boots the browser runtime in the hub's assistant section.
 *
 * It points the runtime at this folder, so the manifest, network and actions load from
 * the same place as the page. Before an irreversible action, it shows its own
 * confirmation dialog, written for the visitor.
 */
export class AssistantMount {
  /** The first chat message once the visitor has a key. */
  static GREETING = 'I can show which biologics lots this hub holds, with their list prices, remaining shelf life and storage temperature, and how a partner holds stock.';

  /** The confirmation dialog's words for each irreversible action. */
  static DIALOGS = {
    place_lot_hold: {
      title: 'Place this lot hold?',
      sentence: 'We will hold the lot stock below for the ColdRelay desk.',
      confirm: 'Place the hold',
      decline: 'Do not hold',
    },
  };

  /**
   * Boot the runtime and report the result in the status line.
   *
   * :return: The runtime engine, or null when boot failed.
   */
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
      const needsKey = !booted.engine.mockLLM
        && (!booted.engine.byokKey || booted.engine.byokKey === 'demo');
      status.textContent = needsKey
        ? 'Assistant needs your AI provider key. Add it in AI model settings below.'
        : 'Assistant connected to this page.';
      if (!needsKey) {
        AssistantMount.greet();
      }
      return booted.engine;
    } catch (error) {
      status.textContent = 'The assistant could not load. You can still use the page directly.';
      console.error('Assistant startup failed', error);
      return null;
    }
  }

  /** Replace the runtime's general first chat message with GREETING. */
  static greet() {
    const first = document.querySelector('#ns-msgs .ns-msg.bot');
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }

  /**
   * Ask the visitor to confirm actions before they run.
   *
   * :param items: The actions waiting for confirmation.
   * :return: True when the visitor confirms.
   */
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
   * Work out what the dialog says for one action. This is plain data, so tests can check it.
   *
   * :param item: An action waiting for confirmation.
   * :return: The title, sentence, buttons, details, exact call and the site's refusal.
   */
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
   * Give the readable details of an irreversible action from the hub's own read-only check.
   *
   * :param action: The action name.
   * :param args: The action's arguments.
   * :return: Details by label, {refusal: reason}, or {} when the action has none.
   */
  static reviewDetails(action, args) {
    if (action === 'place_lot_hold') {
      const check = App.store.checkLotHold(args);
      if (!check.ok) {
        return { refusal: check.reason };
      }
      return {
        Lot: args.lotId,
        Units: args.units,
        'Agreed unit price': `$${Number(args.agreedUnitPrice).toFixed(2)}`,
        Total: `$${Number(args.expectedTotalUsd).toFixed(2)}`,
        'Mandate hash': args.mandateHash,
      };
    }
    return {};
  }

  /**
   * Open the confirmation dialog with the question, sentence, details and two buttons.
   *
   * :param content: What the dialog says.
   * :param resolve: Receives true when the visitor confirms.
   */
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

  /**
   * Remove the closed dialog and report the visitor's choice.
   *
   * :param dialog: The dialog that just closed.
   * :param resolve: Receives true when the visitor pressed the confirm button.
   */
  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === 'confirm');
  }

  /** Put focus back in the chat input when a dialog left it on the page body. */
  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector('#ns-input')?.focus();
    }
  }
}

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== 'undefined') {
  await AssistantMount.start();
}
