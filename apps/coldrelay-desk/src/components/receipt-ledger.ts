// The WebCrypto Receipt Ledger. Shows each sealed settlement's SHA-256 digest and
// asynchronously verifies its ECDSA P-256 signature, and a "Confirm on Peer Site"
// button per peer write that opens the peer's real write window and captures its
// returned hold / dispatch code.
//
// No innerHTML: nodes are built with createElement/textContent.

import { buildProofBundle, verifyCoalitionReceipt, verifyPeerAttestation } from '/vendor/multi-arbiter/index.js';
import type { DeskLike, PeerAttestationLike, PeerWrite } from '../lib/types';
import { writeMatchesReceipt, writesMatchReceipt } from '../lib/receipt-write-binding';
import { PEERS } from '../lib/zero-key-runner';

const tamperedDigests = new Set<string>();
const peerKeyCache = new Map<string, Promise<JsonWebKey | null>>();

function shortDigest(hex: string): string {
  return hex.length > 20 ? `${hex.slice(0, 10)}…${hex.slice(-8)}` : hex;
}

function summarizeReceiptPlan(receipt: ReceiptLike): string {
  const plan = receipt?.payload?.coalitionPlan;
  const legId = typeof plan?.legId === 'string' && plan.legId ? plan.legId : 'unknown leg';
  const allocations = Array.isArray(plan?.allocations) ? plan.allocations : [];
  if (allocations.length > 0) {
    const parts = allocations
      .filter((a) => a && typeof a === 'object')
      .map((a) => `${(a as Record<string, unknown>).units}× ${(a as Record<string, unknown>).lotId}`);
    if (parts.length > 0) return `${parts.join(' + ')} · ${legId}`;
  }
  return text(plan?.coalitionId, 'unknown coalition');
}

function peerOrigin(role: string): string | null {
  return PEERS.find((peer) => peer.role === role)?.origin ?? null;
}

async function sha256HexText(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isPublicEd25519Jwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return false;
  const candidate = jwk as Record<string, unknown>;
  if (candidate.kty !== 'OKP' || candidate.crv !== 'Ed25519') return false;
  if (typeof candidate.x !== 'string' || candidate.x.length === 0) return false;
  return !('d' in candidate);
}

function fetchPeerSigningKey(origin: string): Promise<JsonWebKey | null> {
  const cached = peerKeyCache.get(origin);
  if (cached) return cached;
  const promise = (async () => {
    try {
      const expectedOrigin = new URL(origin).origin;
      const response = await fetch(`${expectedOrigin}/.well-known/coldrelay-signing-key.json`);
      if (!response.ok) return null;
      const body = await response.json();
      if (!body || typeof body !== 'object' || body.origin !== expectedOrigin) return null;
      const jwk = body.publicKeyJwk;
      if (!isPublicEd25519Jwk(jwk)) return null;
      if (typeof body.keyId !== 'string' || body.keyId.trim() === '') return null;
      const expectedKeyId = (await sha256HexText(jwk.x)).slice(0, 12);
      if (body.keyId !== expectedKeyId) return null;
      return jwk;
    } catch {
      return null;
    }
  })();
  const guarded = promise.then((key) => {
    if (!key) peerKeyCache.delete(origin);
    return key;
  });
  peerKeyCache.set(origin, guarded);
  return guarded;
}

function tamperClone(receipt: ReceiptLike): ReceiptLike {
  const cloned = JSON.parse(JSON.stringify(receipt)) as Record<string, unknown>;
  const payload = cloned.payload as Record<string, unknown> | undefined;
  if (payload && typeof payload.totalCostUsd === 'number') {
    payload.totalCostUsd = Math.round((payload.totalCostUsd + 0.01) * 100) / 100;
  }
  return cloned as ReceiptLike;
}

function downloadJsonFile(filename: string, data: unknown): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function reportProofExportError(message: string): void {
  if (typeof document === 'undefined') return;
  const status = document.getElementById('status');
  if (status) status.textContent = message;
}

interface ReceiptLike {
  digestHex?: unknown;
  algorithm?: unknown;
  signatureBase64?: unknown;
  payload?: {
    expiresAt?: unknown;
    mandateHash?: unknown;
    exactPrices?: { agreedFreightUsd?: unknown } | null;
    coalitionPlan?: {
      coalitionId?: unknown;
      hubs?: unknown;
      legId?: unknown;
      allocations?: unknown;
    } | null;
  } | null;
}

interface ReceiptVerificationLike {
  valid: boolean;
  reason?: string;
}

const inFlightWrites = new Set<string>();

export function hasInFlightWrites(): boolean {
  return inFlightWrites.size > 0;
}

function dispatchInFlightChange(previous: boolean): void {
  if (previous === hasInFlightWrites()) return;
  if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
    globalThis.dispatchEvent(new Event('coldrelay:inflight'));
  }
}

export function clearInFlightWrites(): void {
  const previous = hasInFlightWrites();
  inFlightWrites.clear();
  dispatchInFlightChange(previous);
}

function writeKey(write: PeerWrite): string {
  return `${write.receiptDigest ?? ''}|${write.peerRole}|${write.action}|${write.request}`;
}

function isReceiptExpired(receipt: ReceiptLike): boolean {
  const expiresAt = receipt?.payload?.expiresAt;
  if (typeof expiresAt !== 'string' || !expiresAt) return false;
  const ms = Date.parse(expiresAt);
  return Number.isFinite(ms) && ms <= Date.now();
}

function scrollActionWindowIntoView(): () => void {
  if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
    return () => {};
  }
  const existing = new Set(document.querySelectorAll('.ns-action-window'));
  let observer: MutationObserver | null = null;
  const checkNode = (node: Node): boolean => {
    if (node.nodeType !== 1) return false;
    const el = node as Element;
    const match = el.classList.contains('ns-action-window') ? el : el.querySelector('.ns-action-window');
    if (match && !existing.has(match)) {
      match.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      observer?.disconnect();
      return true;
    }
    return false;
  };
  observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (checkNode(node)) return;
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer?.disconnect();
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

function paintVerificationBadge(
  badge: HTMLElement,
  verification: ReceiptVerificationLike,
  card?: HTMLElement,
  writeMismatch = false,
): void {
  if (writeMismatch) {
    paintWriteMismatch(badge, card);
    return;
  }
  badge.classList.remove('pending', 'verified', 'invalid', 'expired');
  if (verification.valid) {
    badge.classList.add('verified');
    badge.textContent = 'Local ECDSA P-256 verified (self-signed)';
    card?.querySelectorAll<HTMLButtonElement>('.peer-button').forEach((btn) => {
      const key = btn.dataset.writeKey ?? '';
      if (btn.dataset.confirmed !== 'true' && !inFlightWrites.has(key)) {
        btn.disabled = false;
        if (btn.title === 'Verifying receipt…') btn.removeAttribute('title');
      }
    });
  } else if (verification.reason === 'receipt expired') {
    badge.classList.add('expired');
    badge.textContent = 'Receipt expired (30m TTL)';
    card?.querySelectorAll<HTMLButtonElement>('.peer-button').forEach((btn) => {
      btn.disabled = true;
      btn.title = 'Receipt expired (30m TTL)';
    });
  } else if (
    verification.reason === 'digest mismatch'
    || verification.reason === 'signature mismatch'
    || verification.reason === 'receipt signature verification failed'
  ) {
    badge.classList.add('invalid');
    badge.textContent = `Receipt tampered: ${verification.reason}`;
  } else {
    badge.classList.add('invalid');
    badge.textContent = `Receipt invalid: ${verification.reason ?? 'verification failed'}`;
  }
  if (!verification.valid && verification.reason !== 'receipt expired') {
    card?.querySelectorAll<HTMLButtonElement>('.peer-button').forEach((btn) => {
      btn.disabled = true;
      btn.title = 'Receipt invalid — confirmation disabled';
    });
  }
}

function paintWriteMismatch(badge: HTMLElement | null | undefined, card?: HTMLElement | null): void {
  if (badge) {
    badge.classList.remove('pending', 'verified', 'expired');
    badge.classList.add('invalid');
    badge.textContent = 'Receipt tampered: peer write does not match signed receipt';
  }
  card?.querySelectorAll<HTMLButtonElement>('.peer-button').forEach((button) => {
    button.disabled = true;
    button.title = 'Receipt/write mismatch — confirmation disabled';
  });
}

function setWriteStatusKind(status: HTMLElement, kind: 'confirmed' | 'failed' | null): void {
  status.classList.remove('confirmed', 'failed');
  if (kind) status.classList.add(kind);
}

function paintWriteStatus(
  status: HTMLElement,
  write: PeerWrite,
  fallbackResult?: { ok: boolean; reference?: string; reason?: string },
): void {
  if (write.status === 'confirmed' && write.reference) {
    setWriteStatusKind(status, 'confirmed');
    status.textContent = `Confirmed: ${write.reference}`;
  } else if (write.status === 'failed') {
    setWriteStatusKind(status, 'failed');
    const base = `Failed: ${write.error ?? 'No confirmation'}`;
    status.textContent = write.reference ? `${base} (confirmed ref: ${write.reference})` : base;
  } else if (fallbackResult) {
    if (fallbackResult.ok && fallbackResult.reference) {
      setWriteStatusKind(status, 'confirmed');
      status.textContent = `Confirmed: ${fallbackResult.reference}`;
    } else {
      setWriteStatusKind(status, 'failed');
      status.textContent = `Failed: ${fallbackResult.reason ?? 'No confirmation'}`;
    }
  } else {
    setWriteStatusKind(status, null);
  }
}

function renderPeerWritesBlock(
  writes: PeerWrite[],
  desk: DeskLike,
  openWindow?: (write: PeerWrite) => Promise<{ ok: boolean; reference?: string; reason?: string }>,
  expired = false,
  blocked = false,
  blockReason = '',
  receipt?: ReceiptLike,
  receiptWrites: PeerWrite[] = writes,
): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'peer-writes';
  actions.append(line('Confirm on peer site', 'peer-writes-title'));
  for (const write of writes) {
    const key = writeKey(write);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'peer-button';
    button.dataset.writeKey = key;
    button.dataset.confirmed = String(write.status === 'confirmed');
    button.disabled = expired || write.status === 'confirmed' || inFlightWrites.has(key) || blocked;
    if (write.status === 'confirmed') {
      button.title = 'Already confirmed on peer site';
    } else if (expired) {
      button.title = 'Receipt expired (30m TTL)';
    } else if (blocked) {
      button.title = blockReason || 'Verifying receipt…';
    }
    button.textContent = write.action === 'place_lot_hold'
      ? `Confirm hold on ${peerLabel(write.peerRole)}`
      : `Book dispatch with ${peerLabel(write.peerRole)}`;
    const req = document.createElement('span');
    req.className = 'peer-request muted';
    req.textContent = write.request;
    const status = document.createElement('span');
    status.className = 'peer-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    paintWriteStatus(status, write);
    const sigBadge = document.createElement('span');
    sigBadge.className = 'peer-sig-badge';
    sigBadge.hidden = true;
    const attachAttestationCheck = (att?: PeerAttestationLike) => {
      const origin = peerOrigin(write.peerRole);
      if (!origin) return;
      if (!att) {
        if (write.status === 'confirmed' && write.reference) {
          sigBadge.hidden = false;
          sigBadge.className = 'peer-sig-badge muted';
          sigBadge.textContent = write.action === 'place_lot_hold'
            ? 'Local hold only (no edge Ed25519 signature)'
            : 'Local dispatch only (no edge Ed25519 signature)';
        }
        return;
      }
      sigBadge.hidden = false;
      sigBadge.className = 'peer-sig-badge pending';
      sigBadge.textContent = 'Verifying Ed25519…';
      void fetchPeerSigningKey(origin).then(async (pubJwk) => {
        if (!sigBadge.isConnected) return;
        if (!pubJwk) {
          sigBadge.className = 'peer-sig-badge muted';
          sigBadge.textContent = `Edge key unavailable (${att.keyId})`;
          return;
        }
        const isDispatch = write.action === 'book_cold_dispatch';
        const args = write.args as Record<string, unknown>;
        const expectedPriceUsd = isDispatch ? args.agreedFreightUsd : args.agreedUnitPrice;
        const options: Record<string, unknown> = {
          expectedOrigin: origin,
          expectedKind: isDispatch ? 'dispatch' : 'hold',
          expectedReference: write.reference ?? '',
          expectedMandateHash: typeof receipt?.payload?.mandateHash === 'string'
            ? receipt.payload.mandateHash
            : '',
          expectedPriceUsd: typeof expectedPriceUsd === 'number' ? expectedPriceUsd : Number.NaN,
          expectedTotalUsd: typeof args.expectedTotalUsd === 'number' ? args.expectedTotalUsd : Number.NaN,
        };
        if (isDispatch) {
          options.expectedLegId = typeof args.legId === 'string' ? args.legId : '';
        } else {
          options.expectedLotId = typeof args.lotId === 'string' ? args.lotId : '';
          options.expectedUnits = typeof args.units === 'number' ? args.units : Number.NaN;
        }
        const check = await verifyPeerAttestation(att, pubJwk, options as never);
        if (!sigBadge.isConnected) return;
        if (check.valid) {
          sigBadge.className = 'peer-sig-badge verified';
          let host = origin;
          try { host = new URL(origin).host; } catch { /* keep origin */ }
          sigBadge.textContent = `Ed25519 signed · ${host} (${att.keyId})`;
        } else {
          sigBadge.className = 'peer-sig-badge invalid';
          sigBadge.textContent = `Ed25519 invalid: ${check.reason ?? 'failed'}`;
        }
      });
    };
    attachAttestationCheck(write.attestation);
    if (inFlightWrites.has(key)) {
      setWriteStatusKind(status, null);
      status.textContent = 'Waiting for confirmation…';
    } else if (blockReason) {
      setWriteStatusKind(status, null);
      status.textContent = blockReason;
    }
    button.addEventListener('click', async () => {
      if (inFlightWrites.has(key) || button.disabled || write.status === 'confirmed') return;
      const card = button.closest('.receipt');
      if (!receipt || !writeMatchesReceipt(write, receipt) || !writesMatchReceipt(receiptWrites, receipt)) {
        paintWriteMismatch(card?.querySelector<HTMLElement>('.badge'), card);
        return;
      }
      // A long-open page can outlive the 30m TTL or a later mutation: re-verify now.
      const badgeEl = card?.querySelector<HTMLElement>('.badge');
      if (isReceiptExpired(receipt)) {
        paintVerificationBadge(badgeEl as HTMLElement, { valid: false, reason: 'receipt expired' }, card ?? undefined);
        return;
      }
      const wasInFlight = hasInFlightWrites();
      inFlightWrites.add(key);
      button.disabled = true;
      dispatchInFlightChange(wasInFlight);
      // The peer confirmation window renders inside the assistant disclosure; open it
      // before the write so the visitor can see and confirm the popup.
      const assistantDetails = typeof document !== 'undefined'
        ? document.getElementById('assistant-details') as HTMLDetailsElement | null
        : null;
      if (assistantDetails) assistantDetails.open = true;
      let stopScrollWatch = () => {};
      let attemptedOpen = false;
      let result: { ok: boolean; reference?: string; reason?: string } | undefined;
      try {
        try {
          const liveVerification = await verifyCoalitionReceipt(receipt);
          if (!liveVerification.valid) {
            paintVerificationBadge(badgeEl as HTMLElement, liveVerification, card ?? undefined);
            return;
          }
        } catch (error) {
          paintVerificationBadge(badgeEl as HTMLElement, {
            valid: false,
            reason: error instanceof Error ? error.message : 'verification failed',
          }, card ?? undefined);
          return;
        }
        status.textContent = 'Waiting for confirmation…';
        stopScrollWatch = scrollActionWindowIntoView();
        attemptedOpen = true;
        try {
          result = await openWindow?.(write);
        } catch (error) {
          result = {
            ok: false,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
      } finally {
        stopScrollWatch();
        if (attemptedOpen) {
          desk.recordPeerWriteResult?.(write, result ?? { ok: false, reason: 'No confirmation' });
        }
        const hadInFlightWrites = hasInFlightWrites();
        inFlightWrites.delete(key);
        dispatchInFlightChange(hadInFlightWrites);
        const cardBlocked = Boolean(button.closest('.receipt')?.querySelector('.badge.expired, .badge.invalid'));
        if (write.status !== 'confirmed' && !cardBlocked) {
          button.disabled = false;
        }
        if (write.status === 'confirmed') button.title = 'Already confirmed on peer site';
        if (attemptedOpen) {
          paintWriteStatus(status, write, result);
          if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
            globalThis.dispatchEvent(new Event('coldrelay:update'));
          }
        }
      }
    });
    const row = document.createElement('div');
    row.className = 'peer-row';
    row.append(button, req, status, sigBadge);
    actions.append(row);
  }
  return actions;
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
  const writes: PeerWrite[] = desk.peerWrites ?? [];
  const matchedWrites = new Set<PeerWrite>();

  if (receipts.length === 0) {
    root.append(line('No receipts yet — commit a coalition to seal one', 'muted'));
  }
  for (const receipt of receipts) {
    const card = document.createElement('article');
    card.className = 'receipt';
    const badge = document.createElement('span');
    badge.className = 'badge pending';
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-live', 'polite');
    badge.textContent = '… verifying receipt';

    const plan = receipt?.payload?.coalitionPlan;
    const hubs = Array.isArray(plan?.hubs)
      ? plan.hubs.filter((hub): hub is string => typeof hub === 'string').join(' + ')
      : '';
    const receiptDigest = typeof receipt?.digestHex === 'string' && receipt.digestHex ? receipt.digestHex : null;
    const isTampered = Boolean(receiptDigest && tamperedDigests.has(receiptDigest));
    const displayReceipt = isTampered ? tamperClone(receipt) : receipt;

    const planLine = line(summarizeReceiptPlan(receipt), 'ledger-line ledger-plan');
    if (typeof plan?.coalitionId === 'string') planLine.title = plan.coalitionId;

    const digestRow = document.createElement('div');
    digestRow.className = 'digest-row';
    const digestText = document.createElement('span');
    digestText.className = 'digest';
    digestText.textContent = receiptDigest ? `SHA-256: ${shortDigest(receiptDigest)}` : 'SHA-256: missing digest';
    if (receiptDigest) digestText.title = receiptDigest;
    digestRow.append(digestText);
    if (receiptDigest) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ledger-mini-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(receiptDigest).then(() => {
          copyBtn.textContent = 'Copied';
          setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy'; }, 1500);
        }).catch(() => {});
      });
      digestRow.append(copyBtn);
    }

    card.append(
      badge,
      planLine,
      line(`Hubs: ${hubs || 'unknown hubs'}, leg ${text(plan?.legId, 'unknown leg')}`),
      digestRow,
      line(`Algorithm: ${text(receipt?.algorithm, 'missing algorithm')}`),
    );

    const expired = isReceiptExpired(receipt);
    const receiptWrites = receiptDigest ? writes.filter((w) => w.receiptDigest === receiptDigest) : [];
    // Only a receipt with a bindable signed plan can accuse its writes of tampering;
    // a malformed receipt keeps its own "missing receipt payload" verdict.
    const bindablePlan = Array.isArray(receipt?.payload?.coalitionPlan?.allocations);
    const writeMismatch = bindablePlan && !writesMatchReceipt(receiptWrites, receipt);

    if (receiptDigest && bindablePlan) {
      const tools = document.createElement('div');
      tools.className = 'ledger-tools';
      const tamperBtn = document.createElement('button');
      tamperBtn.type = 'button';
      tamperBtn.className = `ledger-mini-btn${isTampered ? ' is-active' : ''}`;
      tamperBtn.dataset.action = isTampered ? 'restore-receipt' : 'tamper-receipt';
      tamperBtn.textContent = isTampered ? 'Restore receipt' : 'Test Tamper (+1¢)';
      tamperBtn.addEventListener('click', () => {
        if (tamperedDigests.has(receiptDigest)) tamperedDigests.delete(receiptDigest);
        else tamperedDigests.add(receiptDigest);
        renderReceiptLedger(root, desk, openWindow);
      });
      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'ledger-mini-btn';
      exportBtn.dataset.action = 'download-proof';
      exportBtn.textContent = 'Download Proof JSON';
      exportBtn.disabled = isTampered;
      if (isTampered) exportBtn.title = 'Restore the receipt before exporting proof JSON';
      exportBtn.addEventListener('click', async () => {
        if (isTampered) {
          reportProofExportError('Proof export blocked: restore the tampered receipt first.');
          return;
        }
        try {
          const confirmedWrites = receiptWrites
            .filter((w) => w.status === 'confirmed' && w.reference && w.attestation);
          const peerAttestations = [];
          for (const write of confirmedWrites) {
            const origin = peerOrigin(write.peerRole) ?? write.attestation!.origin;
            const publicKeyJwk = await fetchPeerSigningKey(origin);
            if (!publicKeyJwk) {
              throw new Error(`peer signing key unavailable for ${write.peerRole}`);
            }
            peerAttestations.push({
              peerRole: write.peerRole,
              reference: write.reference as string,
              signingKeyUrl: `${origin.replace(/\/$/, '')}/.well-known/coldrelay-signing-key.json`,
              publicKeyJwk,
              attestation: write.attestation!,
            });
          }
          const bundle = buildProofBundle(receipt, peerAttestations);
          downloadJsonFile(`coldrelay-proof-${receiptDigest.slice(0, 8)}.json`, bundle);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          reportProofExportError(`Proof export failed: ${message}`);
        }
      });
      tools.append(tamperBtn, exportBtn);
      card.append(tools);
    }

    if (receiptDigest) {
      if (receiptWrites.length > 0) {
        for (const w of receiptWrites) matchedWrites.add(w);
        card.append(renderPeerWritesBlock(
          receiptWrites,
          desk,
          openWindow,
          expired || isTampered,
          true,
          writeMismatch
            ? 'Receipt/write mismatch — confirmation disabled'
            : isTampered
              ? 'Tamper test active — restore receipt to confirm'
              : '',
          displayReceipt,
          receiptWrites,
        ));
      }
    }

    root.append(card);

    void verifyCoalitionReceipt(displayReceipt).then((verification: ReceiptVerificationLike) => {
      if (badge.isConnected) paintVerificationBadge(badge, verification, card, writeMismatch);
    }).catch((error: unknown) => {
      if (!badge.isConnected) return;
      paintVerificationBadge(badge, {
        valid: false,
        reason: error instanceof Error ? error.message : 'verification failed',
      }, card, writeMismatch);
    });
  }

  const orphanedWrites = writes.filter((w) => !matchedWrites.has(w));
  if (orphanedWrites.length > 0) {
    root.append(renderPeerWritesBlock(
      orphanedWrites,
      desk,
      undefined,
      false,
      true,
      'Unverified / orphaned write — confirmation disabled',
    ));
  }
}
