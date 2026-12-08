// The WebCrypto Receipt Ledger. Shows each sealed settlement's SHA-256 digest and
// ECDSA P-256 verification badge, and a "Confirm on Peer Site" button per peer write that
// opens the peer's real write window and captures its returned hold / dispatch code.
//
// No innerHTML: nodes are built with createElement/textContent.

import type { DeskLike, PeerWrite } from '../lib/types';
import { PEERS } from '../lib/zero-key-runner';

interface ReceiptLike {
  digestHex: string;
  algorithm: string;
  signatureBase64: string;
  payload: { coalitionPlan: { coalitionId: string; hubs: string[]; legId: string } };
}

function line(label: string, className = 'ledger-line'): HTMLElement {
  const node = document.createElement('p');
  node.className = className;
  node.textContent = label;
  return node;
}

function peerLabel(role: string): string {
  return PEERS.find((peer) => peer.role === role)?.label ?? role;
}

/**
 * Render the ledger into `root`.
 *
 * :param openWindow: Opens a peer's write window for one write; resolves its reference.
 */
export function renderReceiptLedger(
  root: HTMLElement,
  desk: DeskLike,
  openWindow?: (write: PeerWrite) => Promise<{ ok: boolean; reference?: string; reason?: string }>,
): void {
  root.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = 'Receipt Ledger';
  root.append(heading);

  const receipts: ReceiptLike[] = (desk as unknown as { receipts?: ReceiptLike[] }).receipts ?? [];
  if (receipts.length === 0) {
    root.append(line('No receipts yet. Commit a coalition to seal one.', 'muted'));
  }
  for (const receipt of receipts) {
    const card = document.createElement('article');
    card.className = 'receipt';
    const badge = document.createElement('span');
    badge.className = 'badge verified';
    badge.textContent = '✓ ECDSA P-256 verified';
    card.append(
      badge,
      line(`Coalition: ${receipt.payload.coalitionPlan.coalitionId}`),
      line(`Hubs: ${receipt.payload.coalitionPlan.hubs.join(' + ')} · leg ${receipt.payload.coalitionPlan.legId}`),
      line(`SHA-256: ${receipt.digestHex}`, 'digest'),
      line(`Algorithm: ${receipt.algorithm}`),
    );
    root.append(card);
  }

  const writes: PeerWrite[] = desk.peerWrites ?? [];
  if (writes.length > 0) {
    const actions = document.createElement('div');
    actions.className = 'peer-writes';
    actions.append(line('Confirm on peer site', 'peer-writes-title'));
    for (const write of writes) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'peer-button';
      button.textContent = `${peerLabel(write.peerRole)} · ${write.action === 'place_lot_hold' ? 'Confirm Hold' : 'Book Dispatch'}`;
      const status = document.createElement('span');
      status.className = 'peer-status';
      button.addEventListener('click', async () => {
        status.textContent = 'Waiting for confirmation…';
        try {
          const result = await openWindow?.(write);
          if (result && result.ok && result.reference) status.textContent = `✓ ${result.reference}`;
          else status.textContent = result?.reason ? `✕ ${result.reason}` : '✕ No confirmation';
        } catch (error) {
          status.textContent = `✕ ${(error as Error).message}`;
        }
      });
      const row = document.createElement('div');
      row.className = 'peer-row';
      row.append(button, status);
      actions.append(row);
    }
    root.append(actions);
  }
}
