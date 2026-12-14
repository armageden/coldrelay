import type {
  ReceiptPayload,
  ReceiptVerification,
  ReceiptVerificationOptions,
  SignedReceipt,
} from './types.js';

const encoder = new TextEncoder();
const RECEIPT_ALGORITHM: SignedReceipt['algorithm'] = 'ECDSA-P256-SHA256';
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Deterministic JSON: object keys sorted recursively so hashing is stable. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortValue(source[key]);
    }
    return sorted;
  }
  return value;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/** SHA-256 of a UTF-8 string, as lowercase hex. Uses `globalThis.crypto.subtle`. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toHex(new Uint8Array(digest));
}

/**
 * Seal a receipt: canonicalize the payload, hash it with SHA-256, and sign the
 * canonical bytes with a fresh session-scoped ephemeral ECDSA P-256 key. The
 * exported public JWK travels with the receipt so verification is self-contained.
 */
export async function sealCoalitionReceipt(payload: ReceiptPayload): Promise<SignedReceipt> {
  const canonical = canonicalJson(payload);
  const digestHex = await sha256Hex(canonical);
  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    encoder.encode(canonical),
  );
  const publicKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return {
    payload,
    digestHex,
    signatureBase64: bytesToBase64(new Uint8Array(signature)),
    publicKeyJwk,
    algorithm: RECEIPT_ALGORITHM,
  };
}

function invalid(reason: string): ReceiptVerification {
  return { valid: false, reason };
}

function verificationClock(now: ReceiptVerificationOptions['now']): number {
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number') return now;
  if (typeof now === 'string') return Date.parse(now);
  return Date.now();
}

/**
 * Verify a receipt. Fails closed on an unsupported algorithm, malformed or
 * expired `expiresAt`, any mutation of the payload, malformed base64/JWK input,
 * or a WebCrypto failure. Expiry is enforced by default because `expiresAt` is
 * part of the signed payload; pass `requireUnexpired: false` only for a purely
 * cryptographic audit of an expired artifact.
 */
export async function verifyCoalitionReceipt(
  receipt: SignedReceipt,
  options: ReceiptVerificationOptions = {},
): Promise<ReceiptVerification> {
  if (!receipt || typeof receipt !== 'object') {
    return invalid('missing receipt');
  }
  if (receipt.algorithm !== RECEIPT_ALGORITHM) {
    return invalid('unsupported receipt algorithm');
  }
  const payload = receipt.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return invalid('missing receipt payload');
  }
  if (typeof payload.expiresAt !== 'string' || !ISO_TIMESTAMP_PATTERN.test(payload.expiresAt)) {
    return invalid('expiresAt is not a valid ISO timestamp');
  }
  const expiresAtMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expiresAtMs)) {
    return invalid('expiresAt is not a valid ISO timestamp');
  }
  const nowMs = verificationClock(options.now);
  if (!Number.isFinite(nowMs)) {
    return invalid('invalid verification clock');
  }
  if (options.requireUnexpired !== false && expiresAtMs <= nowMs) {
    return invalid('receipt expired');
  }

  let canonical: string;
  let digestHex: string;
  try {
    canonical = canonicalJson(payload);
    digestHex = await sha256Hex(canonical);
  } catch {
    return invalid('receipt payload could not be canonicalized and hashed');
  }
  if (digestHex !== receipt.digestHex) {
    return invalid('digest mismatch');
  }

  if (typeof receipt.signatureBase64 !== 'string' || receipt.signatureBase64.length === 0) {
    return invalid('missing receipt signature');
  }
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = base64ToBytes(receipt.signatureBase64);
  } catch {
    return invalid('receipt signature is not valid base64');
  }

  let publicKey: CryptoKey;
  try {
    publicKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      receipt.publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
  } catch {
    return invalid('receipt public key JWK could not be imported');
  }

  let ok: boolean;
  try {
    ok = await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      signature,
      encoder.encode(canonical),
    );
  } catch {
    return invalid('receipt signature verification failed');
  }
  return ok ? { valid: true } : invalid('signature mismatch');
}
