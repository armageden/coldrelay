// Cloudflare Pages edge Worker for Meridian PharmaHub.
//
// Executed strictly on the Cloudflare edge (never served publicly). Routed via
// `_routes.json` for `/api/*` and `/mcp` only so all static assets keep `_headers`.
//
// 1. GET /api/sealed-offers: returns edge-sealed reserve floors strictly to same-origin
//    bridge requests (rejects cross-origin callers with 403, never sets CORS *).
// 2. POST /mcp: public read-only Streamable HTTP MCP (2025-06-18) exposing the public
//    lot catalog (`get_hub_catalog`), never exposing `floorUnitPrice`.

const HUB_ID = 'meridian-pharmahub';
const PICKUP_HUB = 'meridian';
const PROTOCOL_VERSION = '2025-06-18';

export const PUBLIC_LOTS = [
  { lotId: 'MP-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 220, listUnitPrice: 11.0, remainingShelfLifeDays: 72, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 27.5, remainingShelfLifeDays: 52, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-MCV-01', sku: 'MCV4-CONJ-10', unitsAvailable: 250, listUnitPrice: 13.5, remainingShelfLifeDays: 78, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 34.5, remainingShelfLifeDays: 65, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 120, listUnitPrice: 42.0, remainingShelfLifeDays: 92, tempBand: '-20C', pickupHub: PICKUP_HUB },
];

// Authoritative sealed reserve floors: edge-only in production, stripped from client JS.
export const SEALED_FLOORS = Object.freeze({
  'MP-INS-01': 6.6,
  'MP-INS-02': 19.0,
  'MP-MCV-01': 8.8,
  'MP-RAB-01': 23.0,
  'MP-MRNA-01': 29.5,
});

const MAX_MCP_BODY_BYTES = 32 * 1024;

const MCP_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
};

const MCP_HEADERS = {
  ...MCP_CORS,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

const SEALED_HEADERS = {
  'Cache-Control': 'no-store',
  Vary: 'Origin, Sec-Fetch-Site, X-ColdRelay-Bridge, Referer',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function isSameOriginBridgeRequest(request, url) {
  if (request.headers.get('X-ColdRelay-Bridge') !== '1') return false;
  if (request.headers.get('Sec-Fetch-Site') !== 'same-origin') return false;
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) return false;
  const referer = request.headers.get('Referer');
  if (referer !== null) {
    try {
      if (new URL(referer).origin !== url.origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validToolArguments(args, filterKey) {
  if (args === undefined) return true;
  if (!isPlainObject(args)) return false;
  return Object.keys(args).every((key) => key === filterKey && typeof args[key] === 'string');
}

async function readCappedBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_MCP_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function handleSealedOffers(request, url) {
  if (request.method !== 'GET') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { ...SEALED_HEADERS, Allow: 'GET' });
  }
  if (!isSameOriginBridgeRequest(request, url)) {
    return json(
      { ok: false, reason: 'Sealed reserves are restricted to same-origin bridge execution.' },
      403,
      SEALED_HEADERS,
    );
  }
  const sku = url.searchParams.get('sku') || '';
  const floors = {};
  for (const lot of PUBLIC_LOTS) {
    if (!sku || lot.sku === sku) floors[lot.lotId] = SEALED_FLOORS[lot.lotId];
  }
  return json(
    { hubId: HUB_ID, pickupHub: PICKUP_HUB, sealedSource: 'cloudflare-edge-worker', floors },
    200,
    SEALED_HEADERS,
  );
}

async function handleMcp(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: MCP_HEADERS });
  }
  if (request.method === 'GET') {
    return json(
      { ok: false, reason: 'SSE streaming is not supported on this read-only facade; use POST for JSON-RPC.' },
      405,
      { ...MCP_HEADERS, Allow: 'POST, OPTIONS' },
    );
  }
  if (request.method !== 'POST') {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Use POST for JSON-RPC.' } },
      405,
      { ...MCP_HEADERS, Allow: 'POST, OPTIONS' },
    );
  }

  const contentType = request.headers.get('Content-Type');
  if (contentType === null || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Content-Type must be application/json.' } },
      415,
      MCP_HEADERS,
    );
  }
  const protocolVersion = request.headers.get('MCP-Protocol-Version');
  if (protocolVersion !== null && protocolVersion !== PROTOCOL_VERSION && protocolVersion !== '2025-03-26') {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Unsupported MCP-Protocol-Version.' } },
      400,
      MCP_HEADERS,
    );
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_MCP_BODY_BYTES) {
      return json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body exceeds 32 KB limit.' } },
        413,
        MCP_HEADERS,
      );
    }
  }

  let rawBuffer;
  try {
    rawBuffer = await readCappedBody(request);
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } }, 400, MCP_HEADERS);
  }
  if (rawBuffer === null) {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body exceeds 32 KB limit.' } },
      413,
      MCP_HEADERS,
    );
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBuffer));
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } }, 400, MCP_HEADERS);
  }

  if (!isPlainObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || body.method.length === 0) {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      400,
      MCP_HEADERS,
    );
  }

  if (!Object.hasOwn(body, 'id')) {
    if (body.method !== 'notifications/initialized' && body.method !== 'notifications/cancelled') {
      return json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
        400,
        MCP_HEADERS,
      );
    }
    if (body.params !== undefined && !isPlainObject(body.params)) {
      return json(
        { jsonrpc: '2.0', id: null, error: { code: -32602, message: 'Invalid params' } },
        400,
        MCP_HEADERS,
      );
    }
    return new Response(null, { status: 202, headers: MCP_HEADERS });
  }

  const id = body.id;
  if (id === null || id === '' || (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id)))) {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      400,
      MCP_HEADERS,
    );
  }

  if (body.params !== undefined && !isPlainObject(body.params)) {
    return json(
      { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } },
      200,
      MCP_HEADERS,
    );
  }
  const method = body.method;

  if (method === 'initialize') {
    const requestedProtocol = isPlainObject(body.params)
      && (body.params.protocolVersion === '2025-06-18' || body.params.protocolVersion === '2025-03-26')
      ? body.params.protocolVersion
      : PROTOCOL_VERSION;
    return json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedProtocol,
        capabilities: { tools: {} },
        serverInfo: { name: HUB_ID, version: '1.0.0' },
      },
    }, 200, MCP_HEADERS);
  }

  if (method === 'ping') {
    return json({ jsonrpc: '2.0', id, result: {} }, 200, MCP_HEADERS);
  }

  if (method === 'tools/list') {
    return json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'get_hub_catalog',
            description: 'Read the static baseline Meridian PharmaHub lot catalog (list prices, shelf life, temperature band; not browser-local holds or sealed reserves).',
            inputSchema: {
              type: 'object',
              properties: { sku: { type: 'string', description: 'Optional SKU filter.' } },
              additionalProperties: false,
            },
          },
        ],
      },
    }, 200, MCP_HEADERS);
  }

  if (method === 'tools/call') {
    const toolName = body?.params?.name;
    const args = body?.params?.arguments;
    if (toolName !== 'get_hub_catalog') {
      return json({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${toolName}` } }, 200, MCP_HEADERS);
    }
    if (!validToolArguments(args, 'sku')) {
      return json(
        { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid arguments: expected an optional plain object with only optional string sku.' } },
        200,
        MCP_HEADERS,
      );
    }
    const sku = args?.sku || '';
    const lots = PUBLIC_LOTS.filter((lot) => (sku ? lot.sku === sku : true));
    const payload = { hubId: HUB_ID, pickupHub: PICKUP_HUB, lots };
    return json({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      },
    }, 200, MCP_HEADERS);
  }

  return json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, 200, MCP_HEADERS);
}

const MAX_SIGN_BODY_BYTES = 8 * 1024;
const ATTESTATION_TTL_MS = 24 * 60 * 60 * 1000;
const SIGNING_KEY_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'public, max-age=300',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

function sortCanonical(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sortCanonical);
  const sorted = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortCanonical(value[key]);
  return sorted;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function loadSigningKey(env) {
  const raw = env?.SIGNING_KEY_JWK;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let jwk;
  try {
    jwk = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!jwk || typeof jwk !== 'object' || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || typeof jwk.d !== 'string') {
    return null;
  }
  try {
    const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);
    const publicKeyJwk = { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jwk.x));
    const keyId = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
    return { privateKey, publicKeyJwk, keyId };
  } catch {
    return null;
  }
}

async function handleSigningKey(request, url, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: SIGNING_KEY_HEADERS });
  if (request.method !== 'GET') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { ...SIGNING_KEY_HEADERS, Allow: 'GET, OPTIONS' });
  }
  const key = await loadSigningKey(env);
  if (!key) {
    return json({ ok: false, reason: 'Edge signing key is not configured.' }, 503, { ...SIGNING_KEY_HEADERS, 'Cache-Control': 'no-store' });
  }
  return json(
    { origin: url.origin, role: PICKUP_HUB, alg: 'Ed25519', keyId: key.keyId, publicKeyJwk: key.publicKeyJwk },
    200,
    SIGNING_KEY_HEADERS,
  );
}

const HOLD_ATTESTATION_KEYS = new Set(['kind', 'reference', 'lotId', 'units', 'agreedUnitPrice', 'totalUsd', 'mandateHash', 'newVersion']);

function wholeUsdCents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (!(Math.abs(scaled - rounded) < 1e-9)) return null;
  return Number.isSafeInteger(rounded) ? rounded : null;
}

async function handleSignAttestation(request, url, env) {
  if (request.method !== 'POST') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { ...SEALED_HEADERS, Allow: 'POST' });
  }
  if (!isSameOriginBridgeRequest(request, url)) {
    return json(
      { ok: false, reason: 'Attestation signing is restricted to same-origin bridge execution.' },
      403,
      SEALED_HEADERS,
    );
  }
  const contentType = request.headers.get('Content-Type');
  if (contentType === null || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return json({ ok: false, reason: 'Content-Type must be application/json.' }, 415, SEALED_HEADERS);
  }
  const key = await loadSigningKey(env);
  if (!key) {
    return json({ ok: false, reason: 'Edge signing key is not configured.' }, 503, SEALED_HEADERS);
  }
  const rawBuffer = await readCappedBody(request);
  if (rawBuffer === null || rawBuffer.byteLength > MAX_SIGN_BODY_BYTES) {
    return json({ ok: false, reason: 'Request body exceeds 8 KB limit.' }, 413, SEALED_HEADERS);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBuffer));
  } catch {
    return json({ ok: false, reason: 'Invalid JSON.' }, 400, SEALED_HEADERS);
  }
  if (!isPlainObject(body) || body.kind !== 'hold') {
    return json({ ok: false, reason: 'Invalid attestation kind; expected "hold".' }, 400, SEALED_HEADERS);
  }
  if (Object.keys(body).some((k) => !HOLD_ATTESTATION_KEYS.has(k))) {
    return json({ ok: false, reason: 'Unexpected attestation field.' }, 400, SEALED_HEADERS);
  }
  if (
    typeof body.reference !== 'string' || !/^HOLD-MP-[A-F0-9]{8}$/.test(body.reference)
    || typeof body.lotId !== 'string' || body.lotId.length === 0 || body.lotId.length > 64
    || !Number.isSafeInteger(body.units) || body.units <= 0
    || typeof body.agreedUnitPrice !== 'number' || !Number.isFinite(body.agreedUnitPrice) || body.agreedUnitPrice < 0
    || typeof body.totalUsd !== 'number' || !Number.isFinite(body.totalUsd) || body.totalUsd < 0
    || typeof body.mandateHash !== 'string' || body.mandateHash.trim() === '' || body.mandateHash.length > 128
    || !Number.isSafeInteger(body.newVersion) || body.newVersion < 0
  ) {
    return json({ ok: false, reason: 'Invalid hold attestation fields.' }, 400, SEALED_HEADERS);
  }
  const lot = PUBLIC_LOTS.find((candidate) => candidate.lotId === body.lotId);
  const floor = lot ? SEALED_FLOORS[lot.lotId] : undefined;
  if (!lot || !Number.isFinite(floor) || body.agreedUnitPrice < floor || body.agreedUnitPrice > lot.listUnitPrice) {
    return json({ ok: false, reason: 'Hold price is outside the authoritative lot bounds.' }, 400, SEALED_HEADERS);
  }
  if (body.units > lot.unitsAvailable) {
    return json({ ok: false, reason: 'Hold units exceed available lot stock.' }, 400, SEALED_HEADERS);
  }
  const priceCents = wholeUsdCents(body.agreedUnitPrice);
  if (priceCents === null) {
    return json({ ok: false, reason: 'Hold price must be a whole-cent USD amount.' }, 400, SEALED_HEADERS);
  }
  if (body.units > Math.floor(Number.MAX_SAFE_INTEGER / Math.max(1, priceCents))) {
    return json({ ok: false, reason: 'Hold total exceeds safe integer range.' }, 400, SEALED_HEADERS);
  }
  const expectedTotalCents = body.units * priceCents;
  const totalCents = wholeUsdCents(body.totalUsd);
  if (!Number.isSafeInteger(expectedTotalCents) || totalCents === null || totalCents !== expectedTotalCents) {
    return json({ ok: false, reason: 'Hold total does not match units × agreedUnitPrice.' }, 400, SEALED_HEADERS);
  }
  const now = Date.now();
  const payload = sortCanonical({
    kind: 'hold',
    origin: url.origin,
    role: PICKUP_HUB,
    hubId: HUB_ID,
    reference: body.reference,
    lotId: body.lotId,
    sku: lot.sku,
    units: body.units,
    agreedUnitPrice: body.agreedUnitPrice,
    totalUsd: body.totalUsd,
    mandateHash: body.mandateHash,
    newVersion: body.newVersion,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ATTESTATION_TTL_MS).toISOString(),
  });
  const canonical = JSON.stringify(payload);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, new TextEncoder().encode(canonical));
  return json(
    {
      ok: true,
      attestation: {
        algorithm: 'Ed25519',
        keyId: key.keyId,
        origin: url.origin,
        payload,
        signatureBase64: bytesToBase64(new Uint8Array(sig)),
      },
    },
    200,
    SEALED_HEADERS,
  );
}

export async function handleRequest(request, env = null) {
  const url = new URL(request.url);
  if (url.pathname === '/api/sealed-offers') return handleSealedOffers(request, url);
  if (url.pathname === '/api/sign-attestation') return handleSignAttestation(request, url, env);
  if (url.pathname === '/.well-known/coldrelay-signing-key.json') return handleSigningKey(request, url, env);
  if (url.pathname === '/mcp') return handleMcp(request);
  if (url.pathname.startsWith('/api/')) return json({ ok: false, reason: 'Not found.' }, 404, SEALED_HEADERS);
  if (url.pathname.startsWith('/mcp')) return json({ ok: false, reason: 'Not found.' }, 404, MCP_HEADERS);
  if (url.pathname === '/_worker.js') return json({ ok: false, reason: 'Not found.' }, 404, SEALED_HEADERS);
  if (env?.ASSETS) return env.ASSETS.fetch(request);
  return json({ ok: false, reason: 'Not found.' }, 404);
}

export default { fetch: handleRequest };
