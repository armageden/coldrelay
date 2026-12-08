import type { ReceiptPayload, ReceiptVerification, SignedReceipt } from './types.js';

const encoder = new TextEncoder();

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
    algorithm: 'ECDSA-P256-SHA256',
  };
}

/**
 * Verify a receipt. Fails closed: any mutation of the payload changes the
 * canonical digest and/or invalidates the signature.
 */
export async function verifyCoalitionReceipt(
  receipt: SignedReceipt,
): Promise<ReceiptVerification> {
  const canonical = canonicalJson(receipt.payload);
  const digestHex = await sha256Hex(canonical);
  if (digestHex !== receipt.digestHex) {
    return { valid: false, reason: 'digest mismatch' };
  }
  const publicKey = await globalThis.crypto.subtle.importKey(
    'jwk',
    receipt.publicKeyJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const ok = await globalThis.crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    base64ToBytes(receipt.signatureBase64),
    encoder.encode(canonical),
  );
  return ok ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}
