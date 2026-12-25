import type { ColdRelayProofBundle, PeerAttestation, PeerAttestationOptions, ReceiptPayload, ReceiptVerification, ReceiptVerificationOptions, SignedReceipt } from './types.js';
/** Deterministic JSON: object keys sorted recursively so hashing is stable. */
export declare function canonicalJson(value: unknown): string;
/** SHA-256 of a UTF-8 string, as lowercase hex. Uses `globalThis.crypto.subtle`. */
export declare function sha256Hex(text: string): Promise<string>;
/**
 * Seal a receipt: canonicalize the payload, hash it with SHA-256, and sign the
 * canonical bytes with a fresh per-receipt ephemeral ECDSA P-256 key. The
 * exported public JWK travels with the receipt so verification is self-contained.
 */
export declare function sealCoalitionReceipt(payload: ReceiptPayload): Promise<SignedReceipt>;
/**
 * Verify a receipt. Fails closed on an unsupported algorithm, malformed or
 * expired `expiresAt`, any mutation of the payload, malformed base64/JWK input,
 * or a WebCrypto failure. Expiry is enforced by default because `expiresAt` is
 * part of the signed payload; pass `requireUnexpired: false` only for a purely
 * cryptographic audit of an expired artifact.
 */
export declare function verifyCoalitionReceipt(receipt: SignedReceipt, options?: ReceiptVerificationOptions): Promise<ReceiptVerification>;
/**
 * Verify a peer origin's Ed25519-signed attestation against its published public JWK.
 * Fails closed on wrong algorithm, private JWK material, keyId mismatch, origin mismatch,
 * sealed reserve keys, business-term mismatch, tampered payload, expired `expiresAt`, or
 * invalid WebCrypto signature.
 */
export declare function verifyPeerAttestation(attestation: PeerAttestation, publicKeyJwk: JsonWebKey, options?: PeerAttestationOptions): Promise<ReceiptVerification>;
/**
 * Assemble a portable, floor-free JSON proof bundle containing the desk receipt and
 * any peer-signed Ed25519 attestations captured on the peer origins.
 */
export declare function buildProofBundle(receipt: SignedReceipt, peerAttestations?: ColdRelayProofBundle['peerAttestations'], exportedAt?: string): ColdRelayProofBundle;
