// Cloudflare Pages edge Worker for Nordic BioVault.
//
// Executed strictly on the Cloudflare edge (never served publicly). Routed via
// `_routes.json` for `/api/*` and `/mcp` only so all static assets keep `_headers`.
//
// 1. GET /api/sealed-offers: returns edge-sealed reserve floors strictly to same-origin
//    bridge requests (rejects cross-origin callers with 403, never sets CORS *).
// 2. POST /mcp: public read-only Streamable HTTP MCP (2025-06-18) exposing the public
//    lot catalog (`get_hub_catalog`), never exposing `floorUnitPrice`.

const HUB_ID = 'nordic-biovault';
const PICKUP_HUB = 'nordic';
const PROTOCOL_VERSION = '2025-06-18';

const PUBLIC_LOTS = [
  { lotId: 'NB-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 250, listUnitPrice: 10.5, remainingShelfLifeDays: 68, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 28.0, remainingShelfLifeDays: 48, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MCV-01', sku: 'MCV4-CONJ-10', unitsAvailable: 300, listUnitPrice: 14.0, remainingShelfLifeDays: 90, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 36.0, remainingShelfLifeDays: 62, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'NB-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 100, listUnitPrice: 44.0, remainingShelfLifeDays: 85, tempBand: '-20C', pickupHub: PICKUP_HUB },
];

// Authoritative sealed reserve floors: edge-only in production, stripped from client JS.
const SEALED_FLOORS = Object.freeze({
  'NB-INS-01': 6.2,
  'NB-INS-02': 19.5,
  'NB-MCV-01': 9.0,
  'NB-RAB-01': 24.0,
  'NB-MRNA-01': 31.0,
});

const MCP_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id',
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

function handleSealedOffers(request, url) {
  if (request.method !== 'GET') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { 'Cache-Control': 'no-store' });
  }
  if (!isSameOriginBridgeRequest(request, url)) {
    return json(
      { ok: false, reason: 'Sealed reserves are restricted to same-origin bridge execution.' },
      403,
      { 'Cache-Control': 'no-store' },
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
    { 'Cache-Control': 'no-store', Vary: 'Origin, Sec-Fetch-Site' },
  );
}

async function handleMcp(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: MCP_CORS });
  }
  if (request.method === 'GET') {
    return json(
      { ok: false, reason: 'SSE streaming is not supported on this read-only facade; use POST for JSON-RPC.' },
      405,
      { ...MCP_CORS, Allow: 'POST, OPTIONS' },
    );
  }
  if (request.method !== 'POST') {
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Use POST for JSON-RPC.' } },
      405,
      { ...MCP_CORS, Allow: 'POST, OPTIONS' },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } }, 400, MCP_CORS);
  }

  const id = body?.id ?? null;
  const method = body?.method;

  if (method === 'initialize') {
    return json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: HUB_ID, version: '1.0.0' },
      },
    }, 200, MCP_CORS);
  }

  if (method === 'notifications/initialized') {
    return new Response(null, { status: 202, headers: MCP_CORS });
  }

  if (method === 'tools/list') {
    return json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'get_hub_catalog',
            description: 'Read Nordic BioVault public biologics lot catalog (list prices, shelf life, temperature band; never sealed reserves).',
            inputSchema: {
              type: 'object',
              properties: { sku: { type: 'string', description: 'Optional SKU filter.' } },
              additionalProperties: false,
            },
          },
        ],
      },
    }, 200, MCP_CORS);
  }

  if (method === 'tools/call') {
    const toolName = body?.params?.name;
    const args = body?.params?.arguments;
    if (toolName !== 'get_hub_catalog') {
      return json({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${toolName}` } }, 200, MCP_CORS);
    }
    if (!validToolArguments(args, 'sku')) {
      return json(
        { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid arguments: expected an optional plain object with only optional string sku.' } },
        200,
        MCP_CORS,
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
    }, 200, MCP_CORS);
  }

  return json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, 200, MCP_CORS);
}

export async function handleRequest(request, env = null) {
  const url = new URL(request.url);
  if (url.pathname === '/api/sealed-offers') return handleSealedOffers(request, url);
  if (url.pathname === '/mcp') return handleMcp(request);
  if (env?.ASSETS) return env.ASSETS.fetch(request);
  return json({ ok: false, reason: 'Not found.' }, 404);
}

export default { fetch: handleRequest };
