const encoder = new TextEncoder();
const RECEIPT_ALGORITHM = 'ECDSA-P256-SHA256';
const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENTITY_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$/;
/** Deterministic JSON: object keys sorted recursively so hashing is stable. */
export function canonicalJson(value) {
    return JSON.stringify(sortValue(value, new WeakSet()));
}
function sortValue(value, seen) {
    if (value === undefined) {
        throw new Error('undefined is not allowed in canonical JSON');
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new Error('non-finite number is not allowed in canonical JSON');
        }
        return value;
    }
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
        throw new Error(`unsupported type ${typeof value} in canonical JSON`);
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        throw new Error('circular reference in canonical JSON');
    }
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            if (Object.getPrototypeOf(value) !== Array.prototype) {
                throw new Error('non-plain array in canonical JSON');
            }
            const sorted = [];
            for (let i = 0; i < value.length; i += 1) {
                if (!(i in value)) {
                    throw new Error('sparse array is not allowed in canonical JSON');
                }
                sorted.push(sortValue(value[i], seen));
            }
            return sorted;
        }
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) {
            throw new Error('non-plain object in canonical JSON');
        }
        const source = value;
        const ownKeys = Reflect.ownKeys(source);
        if (ownKeys.some((key) => typeof key !== 'string' || Object.getOwnPropertyDescriptor(source, key)?.enumerable !== true)) {
            throw new Error('non-enumerable or symbol key in canonical JSON');
        }
        const sorted = Object.create(null);
        for (const key of Object.keys(source).sort()) {
            if (FORBIDDEN_KEYS.has(key)) {
                throw new Error(`forbidden key ${key} in canonical JSON`);
            }
            Object.defineProperty(sorted, key, {
                value: sortValue(source[key], seen),
                enumerable: true,
                configurable: true,
                writable: true,
            });
        }
        return sorted;
    }
    finally {
        seen.delete(value);
    }
}
function hasExactKeys(value, allowed) {
    const keys = Reflect.ownKeys(value);
    return keys.length === allowed.length
        && keys.every((key) => typeof key === 'string'
            && allowed.includes(key)
            && Object.getOwnPropertyDescriptor(value, key)?.enumerable === true);
}
function isSafeEntityId(value) {
    return typeof value === 'string' && ENTITY_ID_PATTERN.test(value) && !FORBIDDEN_KEYS.has(value);
}
function isValidIsoCalendarTimestamp(timestamp) {
    const match = ISO_TIMESTAMP_PATTERN.exec(timestamp);
    if (!match)
        return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
        return false;
    }
    if (match[7]) {
        const offsetHours = Number(match[8]);
        const offsetMinutes = Number(match[9]);
        if (offsetHours > 23 || offsetMinutes > 59)
            return false;
    }
    const check = new Date(Date.UTC(year, month - 1, day));
    return (check.getUTCFullYear() === year &&
        check.getUTCMonth() === month - 1 &&
        check.getUTCDate() === day);
}
function hasValidPayloadShape(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return false;
    if (!hasExactKeys(payload, ['mandateHash', 'coalitionPlan', 'exactPrices', 'expectedVersion', 'totalCostUsd', 'expiresAt']))
        return false;
    if (typeof payload.mandateHash !== 'string' || payload.mandateHash.length === 0)
        return false;
    if (!Number.isSafeInteger(payload.expectedVersion) || payload.expectedVersion < 0)
        return false;
    if (typeof payload.totalCostUsd !== 'number' ||
        !Number.isFinite(payload.totalCostUsd) ||
        payload.totalCostUsd < 0 ||
        !(Math.abs(payload.totalCostUsd * 100 - Math.round(payload.totalCostUsd * 100)) <= 1e-9) ||
        !Number.isSafeInteger(Math.round(payload.totalCostUsd * 100))) {
        return false;
    }
    const exactPrices = payload.exactPrices;
    if (!exactPrices || typeof exactPrices !== 'object' || Array.isArray(exactPrices))
        return false;
    if (!hasExactKeys(exactPrices, ['totalCostUsd', 'agreedFreightUsd']))
        return false;
    if (typeof exactPrices.totalCostUsd !== 'number' ||
        !Number.isFinite(exactPrices.totalCostUsd) ||
        exactPrices.totalCostUsd < 0) {
        return false;
    }
    if (typeof exactPrices.agreedFreightUsd !== 'number' ||
        !Number.isFinite(exactPrices.agreedFreightUsd) ||
        exactPrices.agreedFreightUsd < 0 ||
        !(Math.abs(exactPrices.agreedFreightUsd * 100 - Math.round(exactPrices.agreedFreightUsd * 100)) <= 1e-9) ||
        !Number.isSafeInteger(Math.round(exactPrices.agreedFreightUsd * 100))) {
        return false;
    }
    if (payload.totalCostUsd !== exactPrices.totalCostUsd)
        return false;
    const plan = payload.coalitionPlan;
    if (!plan || typeof plan !== 'object' || Array.isArray(plan))
        return false;
    if (!hasExactKeys(plan, ['coalitionId', 'hubs', 'legId', 'allocations']))
        return false;
    if (typeof plan.coalitionId !== 'string' || plan.coalitionId.length === 0)
        return false;
    if (!isSafeEntityId(plan.legId))
        return false;
    if (!Array.isArray(plan.hubs) || plan.hubs.length === 0)
        return false;
    if (plan.hubs.some((hub) => !isSafeEntityId(hub)))
        return false;
    const planHubs = new Set(plan.hubs);
    if (planHubs.size !== plan.hubs.length)
        return false;
    if (!Array.isArray(plan.allocations) || plan.allocations.length === 0)
        return false;
    const allocationHubs = new Set();
    const allocationIds = new Set();
    for (const allocation of plan.allocations) {
        if (!allocation || typeof allocation !== 'object' || Array.isArray(allocation))
            return false;
        if (!hasExactKeys(allocation, ['lotId', 'hubId', 'units', 'agreedUnitPrice']))
            return false;
        if (!isSafeEntityId(allocation.lotId))
            return false;
        if (!isSafeEntityId(allocation.hubId))
            return false;
        if (!Number.isSafeInteger(allocation.units) || allocation.units <= 0)
            return false;
        if (typeof allocation.agreedUnitPrice !== 'number' ||
            !Number.isFinite(allocation.agreedUnitPrice) ||
            allocation.agreedUnitPrice < 0 ||
            !(Math.abs(allocation.agreedUnitPrice * 100 - Math.round(allocation.agreedUnitPrice * 100)) <= 1e-9) ||
            !Number.isSafeInteger(Math.round(allocation.agreedUnitPrice * 100)) ||
            !Number.isSafeInteger(Math.round(allocation.agreedUnitPrice * 100) * allocation.units)) {
            return false;
        }
        const allocationId = JSON.stringify([allocation.hubId, allocation.lotId]);
        if (allocationIds.has(allocationId))
            return false;
        allocationIds.add(allocationId);
        allocationHubs.add(allocation.hubId);
    }
    if (planHubs.size !== allocationHubs.size || [...planHubs].some((hub) => !allocationHubs.has(hub)))
        return false;
    let computedCents = Math.round(exactPrices.agreedFreightUsd * 100);
    if (!Number.isSafeInteger(computedCents))
        return false;
    for (const allocation of plan.allocations) {
        computedCents += Math.round(allocation.agreedUnitPrice * 100) * allocation.units;
        if (!Number.isSafeInteger(computedCents))
            return false;
    }
    const totalCents = Math.round(payload.totalCostUsd * 100);
    if (!Number.isSafeInteger(totalCents) || totalCents !== computedCents)
        return false;
    return true;
}
function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}
function base64ToBytes(b64) {
    if (b64.length % 4 !== 0 || !BASE64_PATTERN.test(b64)) {
        throw new Error('invalid base64 encoding');
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}
function toHex(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}
/** SHA-256 of a UTF-8 string, as lowercase hex. Uses `globalThis.crypto.subtle`. */
export async function sha256Hex(text) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
    return toHex(new Uint8Array(digest));
}
/**
 * Seal a receipt: canonicalize the payload, hash it with SHA-256, and sign the
 * canonical bytes with a fresh per-receipt ephemeral ECDSA P-256 key. The
 * exported public JWK travels with the receipt so verification is self-contained.
 */
export async function sealCoalitionReceipt(payload) {
    if (!hasValidPayloadShape(payload)) {
        throw new Error('receipt payload failed consistency validation');
    }
    let expiresAt;
    try {
        expiresAt = payload.expiresAt;
    }
    catch {
        throw new Error('expiresAt is not a valid ISO timestamp');
    }
    if (typeof expiresAt !== 'string' || !isValidIsoCalendarTimestamp(expiresAt)) {
        throw new Error('expiresAt is not a valid ISO timestamp');
    }
    const canonical = canonicalJson(payload);
    const digestHex = await sha256Hex(canonical);
    const keyPair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const signature = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, encoder.encode(canonical));
    const publicKeyJwk = await globalThis.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    // Return a deep clone from the canonical bytes so a caller mutating its input
    // after sealing cannot corrupt the receipt it holds.
    const cloned = JSON.parse(canonical);
    return {
        payload: cloned,
        digestHex,
        signatureBase64: bytesToBase64(new Uint8Array(signature)),
        publicKeyJwk,
        algorithm: RECEIPT_ALGORITHM,
    };
}
function invalid(reason) {
    return { valid: false, reason };
}
function verificationClock(now) {
    if (now instanceof Date)
        return now.getTime();
    if (typeof now === 'number')
        return now;
    if (typeof now === 'string')
        return Date.parse(now);
    return Date.now();
}
/**
 * Verify a receipt. Fails closed on an unsupported algorithm, malformed or
 * expired `expiresAt`, any mutation of the payload, malformed base64/JWK input,
 * or a WebCrypto failure. Expiry is enforced by default because `expiresAt` is
 * part of the signed payload; pass `requireUnexpired: false` only for a purely
 * cryptographic audit of an expired artifact.
 */
export async function verifyCoalitionReceipt(receipt, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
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
    let expiresAt;
    try {
        expiresAt = payload.expiresAt;
    }
    catch {
        return invalid('expiresAt could not be read');
    }
    if (typeof expiresAt !== 'string' || !isValidIsoCalendarTimestamp(expiresAt)) {
        return invalid('expiresAt is not a valid ISO timestamp');
    }
    const expiresAtMs = Date.parse(expiresAt);
    if (!Number.isFinite(expiresAtMs)) {
        return invalid('expiresAt is not a valid ISO timestamp');
    }
    const nowMs = verificationClock(opts.now);
    if (!Number.isFinite(nowMs)) {
        return invalid('invalid verification clock');
    }
    // Authenticity is checked before expiry: a tampered expiresAt must surface as a
    // digest/signature mismatch, not as a benign "receipt expired".
    let canonical;
    let digestHex;
    try {
        canonical = canonicalJson(payload);
        digestHex = await sha256Hex(canonical);
    }
    catch {
        return invalid('receipt payload could not be canonicalized and hashed');
    }
    if (digestHex !== receipt.digestHex) {
        return invalid('digest mismatch');
    }
    if (typeof receipt.signatureBase64 !== 'string' || receipt.signatureBase64.length === 0) {
        return invalid('missing receipt signature');
    }
    let signature;
    try {
        signature = base64ToBytes(receipt.signatureBase64);
    }
    catch {
        return invalid('receipt signature is not valid base64');
    }
    let publicKey;
    try {
        publicKey = await globalThis.crypto.subtle.importKey('jwk', receipt.publicKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    }
    catch {
        return invalid('receipt public key JWK could not be imported');
    }
    let ok;
    try {
        ok = await globalThis.crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, signature, encoder.encode(canonical));
    }
    catch {
        return invalid('receipt signature verification failed');
    }
    if (!ok) {
        return invalid('signature mismatch');
    }
    try {
        if (!hasValidPayloadShape(payload)) {
            return invalid('receipt payload failed consistency validation');
        }
    }
    catch {
        return invalid('receipt payload failed consistency validation');
    }
    if (opts.requireUnexpired !== false && expiresAtMs <= nowMs) {
        return invalid('receipt expired');
    }
    return { valid: true };
}
const RESERVED_FLOOR_KEYS = new Set(['floorUnitPrice', 'freightFloorUsd']);
function containsSealedFloorKey(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object')
        return false;
    if (seen.has(value))
        return false;
    seen.add(value);
    if (Array.isArray(value))
        return value.some((item) => containsSealedFloorKey(item, seen));
    const record = value;
    for (const key of Object.keys(record)) {
        if (RESERVED_FLOOR_KEYS.has(key))
            return true;
        if (containsSealedFloorKey(record[key], seen))
            return true;
    }
    return false;
}
function isValidEd25519PublicJwk(jwk) {
    if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk))
        return false;
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519')
        return false;
    if (typeof jwk.x !== 'string' || jwk.x.length === 0)
        return false;
    if ('d' in jwk && jwk.d !== undefined)
        return false;
    return true;
}
function normalizeExactOrigin(value) {
    if (typeof value !== 'string' || value.trim() === '')
        return null;
    try {
        return new URL(value).origin;
    }
    catch {
        return null;
    }
}
function wholeUsdCents(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
        return null;
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    if (!(Math.abs(scaled - rounded) < 1e-9))
        return null;
    return Number.isSafeInteger(rounded) ? rounded : null;
}
/**
 * Verify a peer origin's Ed25519-signed attestation against its published public JWK.
 * Fails closed on wrong algorithm, private JWK material, keyId mismatch, origin mismatch,
 * sealed reserve keys, business-term mismatch, tampered payload, expired `expiresAt`, or
 * invalid WebCrypto signature.
 */
export async function verifyPeerAttestation(attestation, publicKeyJwk, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!attestation || typeof attestation !== 'object') {
        return invalid('missing attestation');
    }
    if (attestation.algorithm !== 'Ed25519') {
        return invalid('unsupported attestation algorithm');
    }
    if (typeof attestation.keyId !== 'string' || attestation.keyId.trim() === '') {
        return invalid('missing attestation keyId');
    }
    const attOrigin = normalizeExactOrigin(attestation.origin);
    if (!attOrigin) {
        return invalid('invalid attestation origin');
    }
    if (opts.expectedOrigin !== undefined) {
        const expected = normalizeExactOrigin(opts.expectedOrigin);
        if (!expected || attOrigin !== expected) {
            return invalid('attestation origin mismatch');
        }
    }
    const payload = attestation.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return invalid('missing attestation payload');
    }
    const payloadOrigin = normalizeExactOrigin(payload.origin);
    if (payloadOrigin !== attOrigin) {
        return invalid('attestation payload origin mismatch');
    }
    if (containsSealedFloorKey(payload)) {
        return invalid('attestation payload must not contain sealed reserves');
    }
    if (!isValidEd25519PublicJwk(publicKeyJwk)) {
        return invalid('invalid Ed25519 public key JWK');
    }
    let expectedKeyId;
    try {
        expectedKeyId = (await sha256Hex(publicKeyJwk.x)).slice(0, 12);
    }
    catch {
        return invalid('attestation keyId could not be computed');
    }
    if (attestation.keyId !== expectedKeyId) {
        return invalid('attestation keyId mismatch');
    }
    if (opts.expectedKind !== undefined && payload.kind !== opts.expectedKind) {
        return invalid('attestation kind mismatch');
    }
    if (opts.expectedReference !== undefined && payload.reference !== opts.expectedReference) {
        return invalid('attestation reference mismatch');
    }
    if (opts.expectedMandateHash !== undefined && payload.mandateHash !== opts.expectedMandateHash) {
        return invalid('attestation mandateHash mismatch');
    }
    if (opts.expectedLotId !== undefined && payload.lotId !== opts.expectedLotId) {
        return invalid('attestation lotId mismatch');
    }
    if (opts.expectedLegId !== undefined && payload.legId !== opts.expectedLegId) {
        return invalid('attestation legId mismatch');
    }
    if (opts.expectedUnits !== undefined) {
        if (!Number.isSafeInteger(opts.expectedUnits) || opts.expectedUnits <= 0) {
            return invalid('invalid expected units');
        }
        if (payload.units !== opts.expectedUnits) {
            return invalid('attestation units mismatch');
        }
    }
    if (opts.expectedPriceUsd !== undefined) {
        const expectedPriceCents = wholeUsdCents(opts.expectedPriceUsd);
        if (expectedPriceCents === null)
            return invalid('invalid expected price');
        const priceKey = payload.kind === 'dispatch' ? 'agreedFreightUsd' : 'agreedUnitPrice';
        const actualPriceCents = wholeUsdCents(payload[priceKey]);
        if (actualPriceCents === null || actualPriceCents !== expectedPriceCents) {
            return invalid('attestation price mismatch');
        }
    }
    if (opts.expectedTotalUsd !== undefined) {
        const expectedTotalCents = wholeUsdCents(opts.expectedTotalUsd);
        if (expectedTotalCents === null)
            return invalid('invalid expected total');
        const actualTotalCents = wholeUsdCents(payload.totalUsd);
        if (actualTotalCents === null || actualTotalCents !== expectedTotalCents) {
            return invalid('attestation total mismatch');
        }
    }
    if (typeof attestation.signatureBase64 !== 'string' || attestation.signatureBase64.length === 0) {
        return invalid('missing attestation signature');
    }
    let expiresAtMs = null;
    if (Object.hasOwn(payload, 'expiresAt')) {
        if (typeof payload.expiresAt !== 'string' || !isValidIsoCalendarTimestamp(payload.expiresAt)) {
            return invalid('expiresAt is not a valid ISO timestamp');
        }
        expiresAtMs = Date.parse(payload.expiresAt);
        if (!Number.isFinite(expiresAtMs)) {
            return invalid('expiresAt is not a valid ISO timestamp');
        }
    }
    const nowMs = verificationClock(opts.now);
    if (!Number.isFinite(nowMs)) {
        return invalid('invalid verification clock');
    }
    let canonical;
    try {
        canonical = canonicalJson(payload);
    }
    catch {
        return invalid('attestation payload could not be canonicalized');
    }
    let signature;
    try {
        signature = base64ToBytes(attestation.signatureBase64);
    }
    catch {
        return invalid('attestation signature is not valid base64');
    }
    let publicKey;
    try {
        publicKey = await globalThis.crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: publicKeyJwk.x }, { name: 'Ed25519' }, false, ['verify']);
    }
    catch {
        return invalid('Ed25519 public key JWK could not be imported');
    }
    let ok;
    try {
        ok = await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, publicKey, signature, encoder.encode(canonical));
    }
    catch {
        return invalid('Ed25519 signature verification failed');
    }
    if (!ok) {
        return invalid('signature mismatch');
    }
    if (expiresAtMs !== null && opts.requireUnexpired !== false && expiresAtMs <= nowMs) {
        return invalid('attestation expired');
    }
    return { valid: true };
}
function validateProofBundleEntry(entry, payload) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('cannot export proof bundle: invalid peer attestation entry');
    }
    if (!isSafeEntityId(entry.peerRole)) {
        throw new Error('cannot export proof bundle: invalid peerRole');
    }
    if (typeof entry.reference !== 'string' || entry.reference.length === 0) {
        throw new Error('cannot export proof bundle: missing reference');
    }
    if (typeof entry.signingKeyUrl !== 'string' || entry.signingKeyUrl.trim() === '') {
        throw new Error('cannot export proof bundle: missing signingKeyUrl');
    }
    if (!isValidEd25519PublicJwk(entry.publicKeyJwk)) {
        throw new Error('cannot export proof bundle: invalid peer publicKeyJwk');
    }
    const attestation = entry.attestation;
    if (!attestation || typeof attestation !== 'object' || attestation.algorithm !== 'Ed25519') {
        throw new Error('cannot export proof bundle: invalid peer attestation');
    }
    if (typeof attestation.keyId !== 'string' || attestation.keyId.trim() === '') {
        throw new Error('cannot export proof bundle: missing attestation keyId');
    }
    const attOrigin = normalizeExactOrigin(attestation.origin);
    if (!attOrigin) {
        throw new Error('cannot export proof bundle: invalid attestation origin');
    }
    const attPayload = attestation.payload;
    if (!attPayload || typeof attPayload !== 'object' || Array.isArray(attPayload)) {
        throw new Error('cannot export proof bundle: missing attestation payload');
    }
    if (normalizeExactOrigin(attPayload.origin) !== attOrigin) {
        throw new Error('cannot export proof bundle: attestation payload origin mismatch');
    }
    if (attPayload.reference !== entry.reference) {
        throw new Error('cannot export proof bundle: attestation reference does not match write record');
    }
    if (attPayload.mandateHash !== payload.mandateHash) {
        throw new Error('cannot export proof bundle: attestation mandateHash mismatch');
    }
    if (attPayload.kind === 'hold') {
        const allocation = payload.coalitionPlan.allocations.find((candidate) => candidate.hubId === entry.peerRole && candidate.lotId === attPayload.lotId);
        if (!allocation) {
            throw new Error('cannot export proof bundle: attestation has no matching receipt allocation');
        }
        const allocationPriceCents = wholeUsdCents(allocation.agreedUnitPrice);
        const attestationPriceCents = wholeUsdCents(attPayload.agreedUnitPrice);
        const attestationTotalCents = wholeUsdCents(attPayload.totalUsd);
        const expectedTotalCents = allocationPriceCents === null ? null : allocationPriceCents * allocation.units;
        if (attPayload.units !== allocation.units
            || allocationPriceCents === null
            || attestationPriceCents === null
            || attestationPriceCents !== allocationPriceCents
            || expectedTotalCents === null
            || !Number.isSafeInteger(expectedTotalCents)
            || attestationTotalCents === null
            || attestationTotalCents !== expectedTotalCents) {
            throw new Error('cannot export proof bundle: attestation write terms do not match receipt allocation');
        }
        return;
    }
    if (attPayload.kind === 'dispatch') {
        if (entry.peerRole !== 'cryoroute') {
            throw new Error('cannot export proof bundle: dispatch peerRole must be cryoroute');
        }
        const receiptFreightCents = wholeUsdCents(payload.exactPrices.agreedFreightUsd);
        const attestationFreightCents = wholeUsdCents(attPayload.agreedFreightUsd);
        if (attPayload.legId !== payload.coalitionPlan.legId
            || receiptFreightCents === null
            || attestationFreightCents === null
            || attestationFreightCents !== receiptFreightCents) {
            throw new Error('cannot export proof bundle: dispatch attestation write terms do not match receipt');
        }
        if (attPayload.totalUsd !== undefined) {
            const totalCents = wholeUsdCents(attPayload.totalUsd);
            if (totalCents === null || totalCents !== attestationFreightCents) {
                throw new Error('cannot export proof bundle: dispatch attestation total mismatch');
            }
        }
        return;
    }
    throw new Error('cannot export proof bundle: unsupported attestation kind');
}
/**
 * Assemble a portable, floor-free JSON proof bundle containing the desk receipt and
 * any peer-signed Ed25519 attestations captured on the peer origins.
 */
export function buildProofBundle(receipt, peerAttestations = [], exportedAt = new Date().toISOString()) {
    if (!hasValidPayloadShape(receipt?.payload)) {
        throw new Error('cannot export proof bundle: invalid receipt payload');
    }
    for (const entry of peerAttestations) {
        validateProofBundleEntry(entry, receipt.payload);
    }
    const bundle = {
        format: 'coldrelay-proof-bundle/v1',
        exportedAt,
        receipt: JSON.parse(canonicalJson(receipt)),
        peerAttestations: JSON.parse(canonicalJson(peerAttestations)),
    };
    if (containsSealedFloorKey(bundle)) {
        throw new Error('cannot export proof bundle: sealed reserve key detected');
    }
    return bundle;
}
