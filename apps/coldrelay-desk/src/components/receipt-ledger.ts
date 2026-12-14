// The WebCrypto Receipt Ledger. Shows each sealed settlement's SHA-256 digest and
// asynchronously verifies its ECDSA P-256 signature, and a "Confirm on Peer Site"
// button per peer write that opens the peer's real write window and captures its
// returned hold / dispatch code.
//
// No innerHTML: nodes are built with createElement/textContent.

import { verifyCoalitionReceipt } from '/vendor/multi-arbiter/index.js';
import type { DeskLike, PeerWrite } from '../lib/types';
import { PEERS } from '../lib/zero-key-runner';

interface ReceiptLike {
  digestHex?: unknown;
  algorithm?: unknown;
  signatureBase64?: unknown;
  payload?: {
    coalitionPlan?: {
      coalitionId?: unknown;
      hubs?: unknown;
      legId?: unknown;
    } | null;
  } | null;
}

interface ReceiptVerificationLike {
  valid: boolean;
  reason?: string;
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

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function paintVerificationBadge(badge: HTMLElement, verification: ReceiptVerificationLike): void {
  badge.classList.remove('pending', 'verified', 'invalid');
  if (verification.valid) {
    badge.classList.add('verified');
    badge.textContent = '✓ ECDSA P-256 verified';
  } else {
    badge.classList.add('invalid');
    badge.textContent = `✕ Receipt invalid: ${verification.reason ?? 'verification failed'}`;
  }
}

function paintWriteStatus(status: HTMLElement, write: PeerWrite): void {
  if (write.status === 'confirmed' && write.reference) {
    status.textContent = `✓ ${write.reference}`;
  } else if (write.status === 'failed') {
    status.textContent = `✕ ${write.error ?? 'No confirmation'}`;
  }
}

function writeResult(result: { ok: boolean; reference?: string; reason?: string } | undefined): string {
  if (result && result.ok && result.reference) return `✓ ${result.reference}`;
  return result?.reason ? `✕ ${result.reason}` : '✕ No confirmation';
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
    badge.className = 'badge pending';
    badge.textContent = '… verifying receipt';

    const plan = receipt?.payload?.coalitionPlan;
    const hubs = Array.isArray(plan?.hubs)
      ? plan.hubs.filter((hub): hub is string => typeof hub === 'string').join(' + ')
      : '';
    card.append(
      badge,
      line(`Coalition: ${text(plan?.coalitionId, 'unknown coalition')}`),
      line(`Hubs: ${hubs || 'unknown hubs'} · leg ${text(plan?.legId, 'unknown leg')}`),
      line(`SHA-256: ${text(receipt?.digestHex, 'missing digest')}`, 'digest'),
      line(`Algorithm: ${text(receipt?.algorithm, 'missing algorithm')}`),
    );
    root.append(card);

    void verifyCoalitionReceipt(receipt).then((verification: ReceiptVerificationLike) => {
      if (badge.isConnected) paintVerificationBadge(badge, verification);
    }).catch((error: unknown) => {
      if (!badge.isConnected) return;
      paintVerificationBadge(badge, {
        valid: false,
        reason: error instanceof Error ? error.message : 'verification failed',
      });
    });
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
      paintWriteStatus(status, write);
      button.addEventListener('click', async () => {
        status.textContent = 'Waiting for confirmation…';
        let result: { ok: boolean; reference?: string; reason?: string } | undefined;
        try {
          result = await openWindow?.(write);
        } catch (error) {
          result = {
            ok: false,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        desk.recordPeerWriteResult?.(write, result ?? { ok: false, reason: 'No confirmation' });
        status.textContent = writeResult(result);
      });
      const row = document.createElement('div');
      row.className = 'peer-row';
      row.append(button, status);
      actions.append(row);
    }
    root.append(actions);
  }
}
