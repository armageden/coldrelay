// ColdRelay origin resolution + Cloudflare `_headers` generation.
//
// Four roles always live on four *distinct* origins (never one shared host),
// because same-host deployments share cookies/localStorage and break the
// cross-origin demonstration the Open Agentic Web profile requires.

/** Canonical role order; also the set of required keys. */
export const ORIGIN_ROLES = Object.freeze(['desk', 'nordic', 'meridian', 'cryoroute']);

// Local dev cluster: four distinct loopback hostnames on Linux `lo`. The desk (the
// calling buyer) takes `127.0.0.2`, and the cryoroute peer takes `127.0.0.1`, so every
// origin the desk lists as a partner tool host is one the vendored build_network check
// accepts over http (its loopback allowlist is localhost, 127.0.0.1 and [::1]).
const LOCAL_ORIGINS = Object.freeze({
  desk: 'http://127.0.0.2:8080',
  nordic: 'http://localhost:8081',
  meridian: 'http://[::1]:8082',
  cryoroute: 'http://127.0.0.1:8083',
});

/** Production defaults: four separate Cloudflare Pages project origins. */
const PROD_ORIGINS = Object.freeze({
  desk: 'https://coldrelay-desk.pages.dev',
  nordic: 'https://nordic-biovault.pages.dev',
  meridian: 'https://meridian-pharmahub.pages.dev',
  cryoroute: 'https://cryoroute-carrier.pages.dev',
});

const TARGETS = Object.freeze({ local: LOCAL_ORIGINS, prod: PROD_ORIGINS });

/**
 * Fail-closed validation: every role needs an http(s) URL and no two roles may
 * resolve to the same origin (host + port + scheme).
 */
function assertDistinctHttpOrigins(origins, target) {
  const seen = new Map();
  for (const role of ORIGIN_ROLES) {
    const value = origins[role];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`resolveOrigins: missing origin for role "${role}"`);
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`resolveOrigins: origin for role "${role}" is not a valid URL: "${value}"`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(
        `resolveOrigins: origin for role "${role}" must use http: or https: (got "${value}")`,
      );
    }
    if (target === 'prod' && url.protocol !== 'https:') {
      throw new Error(
        `resolveOrigins: production origin for role "${role}" must use https: (got "${value}")`,
      );
    }
    const previous = seen.get(url.origin);
    if (previous) {
      throw new Error(
        `resolveOrigins: roles "${previous}" and "${role}" share the same origin "${url.origin}"; origins must be distinct`,
      );
    }
    seen.set(url.origin, role);
  }
}

/**
 * Resolve the four role origins for a deployment target.
 *
 * @param {'local' | 'prod'} target
 * @param {string} [envOverride] JSON map of role -> origin. Defaults to
 *   `process.env.COLDRELAY_ORIGINS`; when set it overrides the target defaults
 *   per key and is validated the same way.
 * @returns {{ desk: string; nordic: string; meridian: string; cryoroute: string }}
 */
export function resolveOrigins(target, envOverride = process.env.COLDRELAY_ORIGINS) {
  const base = TARGETS[target];
  if (!base) {
    throw new Error(`resolveOrigins: unknown target "${target}" (expected "local" or "prod")`);
  }

  let merged = { ...base };
  if (envOverride !== undefined && envOverride !== null && envOverride !== '') {
    let parsed;
    try {
      parsed = JSON.parse(envOverride);
    } catch (err) {
      throw new Error(`resolveOrigins: COLDRELAY_ORIGINS is not valid JSON: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('resolveOrigins: COLDRELAY_ORIGINS must be a JSON object of role -> origin');
    }
    merged = { ...merged, ...parsed };
  }

  const result = {};
  for (const role of ORIGIN_ROLES) {
    result[role] = merged[role];
  }
  assertDistinctHttpOrigins(result, target);
  for (const role of ORIGIN_ROLES) {
    result[role] = new URL(result[role]).origin;
  }
  return result;
}

/** Public agent JSON artifacts that peer origins must be able to fetch. */
const PUBLIC_CORS_PATHS = Object.freeze(['/agent-manifest.json', '/links.json', '/agent-mcp.json']);

/**
 * Build a Cloudflare Pages `_headers` file body.
 *
 * - Public agent JSON artifacts are readable cross-origin (`Access-Control-Allow-Origin: *`).
 * - Every response is anti-framed by default, except `/bridge/*`, which explicitly
 *   detaches those headers so read-only bridges stay framable by external callers.
 * - `/runtime/sandbox-worker.js` is locked down to a blob-only worker CSP.
 *
 * @param {string[]} [allowedPeers] Exact peer origins allowed as frame sources in the page CSP.
 * @param {string} [protocolName] Well-known protocol slug (default `nsdeploy`).
 * @param {string} [networkJsonPath] Extra public JSON path (e.g. `/<network>.network.json`).
 * @param {boolean} [framableBridge] Keep `/bridge/*` framable for cross-origin callers (default true).
 * @returns {string}
 */
export function buildHeadersFile(allowedPeers = [], protocolName = 'nsdeploy', networkJsonPath = '', framableBridge = true) {
  const frameSources = ["'self'"];
  for (const peer of Array.isArray(allowedPeers) ? allowedPeers : []) {
    try {
      const origin = new URL(peer).origin;
      if (!frameSources.includes(origin)) frameSources.push(origin);
    } catch {
      // Invalid peer hints are ignored; resolveOrigins validates configured origins.
    }
  }
  const lines = [];

  lines.push('/*');
  lines.push('  X-Content-Type-Options: nosniff');
  lines.push('  Referrer-Policy: no-referrer');
  lines.push('  X-Frame-Options: DENY');
  lines.push('  Strict-Transport-Security: max-age=31536000; includeSubDomains');
  lines.push('  Permissions-Policy: camera=(), microphone=(), geolocation=()');
  lines.push(
    "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    + "img-src 'self' data:; font-src 'self'; connect-src 'self' https: http:; "
    + `frame-src ${frameSources.join(' ')}; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
  );
  lines.push('');

  const corsPaths = [
    ...PUBLIC_CORS_PATHS,
    `/.well-known/${protocolName}.json`,
    `/.well-known/${protocolName}-agent.json`,
    '/.well-known/coldrelay-signing-key.json',
  ];
  if (networkJsonPath) {
    corsPaths.push(networkJsonPath);
  }
  for (const path of corsPaths) {
    lines.push(path);
    lines.push('  Access-Control-Allow-Origin: *');
    lines.push('');
  }

  // Peers accept bridge reads from external callers (`callerOrigins: ["*"]`), so their
  // `/bridge/*` block must stay framable. Cloudflare Pages combines every matching
  // `_headers` rule in file order, so the broad anti-framing headers above are detached
  // here before re-emitting a non-framing CSP. A desk with no cross-origin bridge
  // actions passes `framableBridge: false` and stays anti-framed on every path.
  if (framableBridge) {
    lines.push('/bridge/*');
    lines.push('  ! X-Frame-Options');
    lines.push('  ! Content-Security-Policy');
    lines.push(
      "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
      + "connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'",
    );
    lines.push('  Access-Control-Allow-Origin: *');
    lines.push('');
  }

  lines.push('/runtime/sandbox-worker.js');
  lines.push('  ! Content-Security-Policy');
  lines.push(
    "  Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'",
  );
  lines.push('');

  return lines.join('\n');
}
