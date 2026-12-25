// Cloudflare Pages edge Worker for CryoRoute Carrier.
//
// Executed strictly on the Cloudflare edge (never served publicly). Routed via
// `_routes.json` for `/api/*` and `/mcp` only so all static assets keep `_headers`.
//
// 1. GET /api/sealed-routes: returns edge-sealed freight reserve floors strictly to
//    same-origin bridge requests (rejects cross-origin callers with 403, never sets CORS *).
// 2. POST /mcp: public read-only Streamable HTTP MCP (2025-06-18) exposing the public
//    lane metadata (`get_carrier_lanes`), never exposing `freightFloorUsd`.

const CARRIER_ID = 'cryoroute-carrier';
const PROTOCOL_VERSION = '2025-06-18';

export const PUBLIC_LEGS = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5, slotsAvailable: 5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0, slotsAvailable: 4 },
  { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2, slotsAvailable: 4 },
  { legId: 'CR-EXPRESS-UNSAFE', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 550, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0, slotsAvailable: 5 },
];

// Authoritative sealed freight reserve floors: edge-only in production, stripped from client JS.
export const SEALED_FLOORS = Object.freeze({
  'CR-NORDIC-28': 600,
  'CR-MERIDIAN-28': 650,
  'CR-MILKRUN-28': 640,
  'CR-MILKRUN-ECON28': 540,
  'CR-MILKRUN-M20': 980,
  'CR-NORDIC-M20': 880,
  'CR-EXPRESS-UNSAFE': 460,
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

function handleSealedRoutes(request, url) {
  if (request.method !== 'GET') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { ...SEALED_HEADERS, Allow: 'GET' });
  }
  if (!isSameOriginBridgeRequest(request, url)) {
    return json(
      { ok: false, reason: 'Sealed freight reserves are restricted to same-origin bridge execution.' },
      403,
      SEALED_HEADERS,
    );
  }
  const tempBand = url.searchParams.get('tempBand') || '';
  const floors = {};
  for (const leg of PUBLIC_LEGS) {
    if (!tempBand || leg.tempBandSupported.includes(tempBand)) floors[leg.legId] = SEALED_FLOORS[leg.legId];
  }
  return json(
    { carrierId: CARRIER_ID, sealedSource: 'cloudflare-edge-worker', floors },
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
        serverInfo: { name: CARRIER_ID, version: '1.0.0' },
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
            name: 'get_carrier_lanes',
            description: 'Read the static baseline CryoRoute Carrier lane data (transit hours, temperature bands, excursion ratings, list freight; not browser-local holds or sealed reserves).',
            inputSchema: {
              type: 'object',
              properties: { tempBand: { type: 'string', description: 'Optional temperature band filter (2-8C or -20C).' } },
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
    if (toolName !== 'get_carrier_lanes') {
      return json({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${toolName}` } }, 200, MCP_HEADERS);
    }
    if (!validToolArguments(args, 'tempBand')) {
      return json(
        { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid arguments: expected an optional plain object with only optional string tempBand.' } },
        200,
        MCP_HEADERS,
      );
    }
    const tempBand = args?.tempBand || '';
    const lanes = PUBLIC_LEGS.filter((leg) => (tempBand ? leg.tempBandSupported.includes(tempBand) : true));
    const payload = { carrierId: CARRIER_ID, lanes };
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
    { origin: url.origin, role: 'cryoroute', alg: 'Ed25519', keyId: key.keyId, publicKeyJwk: key.publicKeyJwk },
    200,
    SIGNING_KEY_HEADERS,
  );
}

const DISPATCH_ATTESTATION_KEYS = new Set(['kind', 'reference', 'legId', 'agreedFreightUsd', 'totalUsd', 'mandateHash', 'newVersion']);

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
  if (!isPlainObject(body) || body.kind !== 'dispatch') {
    return json({ ok: false, reason: 'Invalid attestation kind; expected "dispatch".' }, 400, SEALED_HEADERS);
  }
  if (Object.keys(body).some((k) => !DISPATCH_ATTESTATION_KEYS.has(k))) {
    return json({ ok: false, reason: 'Unexpected attestation field.' }, 400, SEALED_HEADERS);
  }
  if (
    typeof body.reference !== 'string' || !/^DISPATCH-CR-[A-F0-9]{8}$/.test(body.reference)
    || typeof body.legId !== 'string' || body.legId.length === 0 || body.legId.length > 64
    || typeof body.agreedFreightUsd !== 'number' || !Number.isFinite(body.agreedFreightUsd) || body.agreedFreightUsd < 0
    || (body.totalUsd !== undefined
      && (typeof body.totalUsd !== 'number' || !Number.isFinite(body.totalUsd) || body.totalUsd < 0))
    || typeof body.mandateHash !== 'string' || body.mandateHash.trim() === '' || body.mandateHash.length > 128
    || !Number.isSafeInteger(body.newVersion) || body.newVersion < 0
  ) {
    return json({ ok: false, reason: 'Invalid dispatch attestation fields.' }, 400, SEALED_HEADERS);
  }
  const leg = PUBLIC_LEGS.find((candidate) => candidate.legId === body.legId);
  const floor = leg ? SEALED_FLOORS[leg.legId] : undefined;
  if (!leg || !Number.isFinite(floor) || body.agreedFreightUsd < floor || body.agreedFreightUsd > leg.freightListUsd) {
    return json({ ok: false, reason: 'Dispatch freight is outside the authoritative leg bounds.' }, 400, SEALED_HEADERS);
  }
  const freightCents = wholeUsdCents(body.agreedFreightUsd);
  if (freightCents === null) {
    return json({ ok: false, reason: 'Dispatch freight must be a whole-cent USD amount.' }, 400, SEALED_HEADERS);
  }
  const totalUsd = body.totalUsd ?? body.agreedFreightUsd;
  const totalCents = wholeUsdCents(totalUsd);
  if (totalCents === null) {
    return json({ ok: false, reason: 'Dispatch total must be a whole-cent USD amount.' }, 400, SEALED_HEADERS);
  }
  if (totalCents !== freightCents) {
    return json({ ok: false, reason: 'Dispatch total does not match agreedFreightUsd.' }, 400, SEALED_HEADERS);
  }
  const now = Date.now();
  const payload = sortCanonical({
    kind: 'dispatch',
    origin: url.origin,
    role: 'cryoroute',
    carrierId: CARRIER_ID,
    reference: body.reference,
    legId: body.legId,
    hubsCovered: [...leg.hubsCovered],
    transitHours: leg.transitHours,
    agreedFreightUsd: body.agreedFreightUsd,
    totalUsd,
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
  if (url.pathname === '/api/sealed-routes') return handleSealedRoutes(request, url);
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
