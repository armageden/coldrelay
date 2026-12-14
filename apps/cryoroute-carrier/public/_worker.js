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

const PUBLIC_LEGS = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5, slotsAvailable: 5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0, slotsAvailable: 4 },
  { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2, slotsAvailable: 4 },
  { legId: 'CR-EXPRESS-UNSAFE', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 550, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0, slotsAvailable: 5 },
];

// Authoritative sealed freight reserve floors: edge-only in production, stripped from client JS.
const SEALED_FLOORS = Object.freeze({
  'CR-NORDIC-28': 600,
  'CR-MERIDIAN-28': 650,
  'CR-MILKRUN-28': 640,
  'CR-MILKRUN-ECON28': 540,
  'CR-MILKRUN-M20': 980,
  'CR-NORDIC-M20': 880,
  'CR-EXPRESS-UNSAFE': 460,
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

function handleSealedRoutes(request, url) {
  if (request.method !== 'GET') {
    return json({ ok: false, reason: 'Method not allowed.' }, 405, { 'Cache-Control': 'no-store' });
  }
  if (!isSameOriginBridgeRequest(request, url)) {
    return json(
      { ok: false, reason: 'Sealed freight reserves are restricted to same-origin bridge execution.' },
      403,
      { 'Cache-Control': 'no-store' },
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
        serverInfo: { name: CARRIER_ID, version: '1.0.0' },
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
            name: 'get_carrier_lanes',
            description: 'Read CryoRoute Carrier public cold-chain route lanes (transit hours, temperature bands, excursion ratings, list freight; never sealed reserves).',
            inputSchema: {
              type: 'object',
              properties: { tempBand: { type: 'string', description: 'Optional temperature band filter (2-8C or -20C).' } },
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
    if (toolName !== 'get_carrier_lanes') {
      return json({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${toolName}` } }, 200, MCP_CORS);
    }
    if (!validToolArguments(args, 'tempBand')) {
      return json(
        { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid arguments: expected an optional plain object with only optional string tempBand.' } },
        200,
        MCP_CORS,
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
    }, 200, MCP_CORS);
  }

  return json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, 200, MCP_CORS);
}

export async function handleRequest(request, env = null) {
  const url = new URL(request.url);
  if (url.pathname === '/api/sealed-routes') return handleSealedRoutes(request, url);
  if (url.pathname === '/mcp') return handleMcp(request);
  if (env?.ASSETS) return env.ASSETS.fetch(request);
  return json({ ok: false, reason: 'Not found.' }, 404);
}

export default { fetch: handleRequest };
