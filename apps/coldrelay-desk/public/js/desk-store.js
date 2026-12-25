// ColdRelay Desk state: the Mandate Vault (`sly_data`), the CoalitionStore of ingested
// peer offers, and the ColdRelayDesk controller that settles and commits coalitions.
//
// One module, one instance. `public/site-actions.js`, `public/site.js`, and the bundled
// workbench (`src/main.ts` via `/js/desk-store.js`) all import this exact URL, so the
// assistant, the page, and the solver share one store and never a second copy.
//
// The buyer's mandate (`maxBudgetUsd`, `minRemainingShelfLifeDays`, weights,
// `patientCohortNote`) is `sly_data`: it stays here. Peer-facing helpers emit only a
// short, sanitized request string, and no public surface ever carries a sealed
// `floorUnitPrice` or `freightFloorUsd`.

import {
  solveCoalitions,
  sealCoalitionReceipt,
  verifyCoalitionReceipt,
  hashMandate,
} from '../vendor/multi-arbiter/index.js';

const STORAGE_KEY = 'coldrelay.desk.v1';
const MAX_PEER_ITEMS = 16;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$/;

function safeId(value) {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

/** The three clinical scenarios the workbench ships with. */
export const SCENARIO_PRESETS = {
  insulin400: {
    sku: 'INS-GLAR-100', requiredUnits: 400, requiredTempBand: '2-8C',
    maxBudgetUsd: 6000, minRemainingShelfLifeDays: 30, maxTransitHours: 72,
    wCost: 0.4, wFreshness: 0.3, wSpeed: 0.15, wThermal: 0.15,
  },
  rabiesIg250: {
    sku: 'RAB-IG-150', requiredUnits: 250, requiredTempBand: '2-8C',
    maxBudgetUsd: 9000, minRemainingShelfLifeDays: 30, maxTransitHours: 72,
    wCost: 0.35, wFreshness: 0.3, wSpeed: 0.2, wThermal: 0.15,
  },
  ultraCold180: {
    sku: 'MRNA-RESP-20', requiredUnits: 180, requiredTempBand: '-20C',
    maxBudgetUsd: 12000, minRemainingShelfLifeDays: 45, maxTransitHours: 96,
    wCost: 0.3, wFreshness: 0.25, wSpeed: 0.2, wThermal: 0.25,
  },
};

const WEIGHT_KEYS = ['wCost', 'wFreshness', 'wSpeed', 'wThermal'];

/**
 * Clinic context is kept in the vault for display, but `toMandate()` omits it,
 * so it cannot change the solver's input or invalidate a quoted solve.
 */
const DISPLAY_ONLY_MANDATE_KEYS = new Set(['patientCohortNote']);
const POSITIVE_INTEGER_KEYS = new Set(['requiredUnits', 'maxTransitHours']);
const POSITIVE_NUMBER_KEYS = new Set(['maxBudgetUsd']);
const NON_NEGATIVE_INTEGER_KEYS = new Set(['minRemainingShelfLifeDays']);
const NON_NEGATIVE_NUMBER_KEYS = new Set(WEIGHT_KEYS);
const NON_EMPTY_STRING_KEYS = new Set(['sku', 'requiredTempBand']);

function sanitizeMandatePatch(partial) {
  const valid = {};
  const invalidKeys = [];
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
    return { valid, invalidKeys };
  }
  for (const [key, value] of Object.entries(partial)) {
    if (POSITIVE_INTEGER_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) valid[key] = value;
      else invalidKeys.push(key);
    } else if (POSITIVE_NUMBER_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) valid[key] = value;
      else invalidKeys.push(key);
    } else if (NON_NEGATIVE_INTEGER_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0) valid[key] = value;
      else invalidKeys.push(key);
    } else if (NON_NEGATIVE_NUMBER_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) valid[key] = value;
      else invalidKeys.push(key);
    } else if (NON_EMPTY_STRING_KEYS.has(key)) {
      if (typeof value === 'string' && value.trim().length > 0) valid[key] = value;
      else invalidKeys.push(key);
    } else if (DISPLAY_ONLY_MANDATE_KEYS.has(key)) {
      if (typeof value === 'string') valid[key] = value;
      else invalidKeys.push(key);
    } else {
      invalidKeys.push(key);
    }
  }
  return { valid, invalidKeys };
}

/** Round a USD amount to whole cents. */
export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** A fresh per-solve salt; WebCrypto UUID when available, otherwise entropy from time and Math.random. */
function solveSalt() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall through to the non-crypto salt.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** Deterministically normalize four non-negative weights to exact millionth shares summing to 1. */
export function normalizeWeights(data) {
  const raw = WEIGHT_KEYS.map((key) => {
    const value = Number(data[key]);
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  });
  const sum = raw.reduce((total, value) => total + value, 0);
  if (!(sum > 0)) {
    for (const key of WEIGHT_KEYS) data[key] = 0.25;
    return data;
  }
  const target = 1_000_000;
  const exact = raw.map((value) => (value / sum) * target);
  const units = exact.map((value) => Math.floor(value));
  let remaining = target - units.reduce((total, value) => total + value, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - units[index] }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let index = 0; remaining > 0; index += 1, remaining -= 1) {
    units[order[index % order.length].index] += 1;
  }
  WEIGHT_KEYS.forEach((key, index) => {
    data[key] = units[index] / target;
  });
  return data;
}

/** The Mandate Vault: buyer `sly_data` plus the display-only clinic context. */
export class MandateStore {
  constructor(preset = SCENARIO_PRESETS.insulin400) {
    this.data = normalizeWeights({
      patientCohortNote: '',
      ...JSON.parse(JSON.stringify(preset)),
    });
  }

  /** Merge a partial mandate, normalizing the weights when one of them changes. */
  set(partial) {
    const { valid } = sanitizeMandatePatch(partial);
    const merged = { ...this.data, ...valid };
    this.data = WEIGHT_KEYS.some((key) => Object.hasOwn(valid, key))
      ? normalizeWeights(merged)
      : merged;
    return this.data;
  }

  /** The floor-free `BuyerMandate` the solver consumes (no clinic strings). */
  toMandate() {
    const d = this.data;
    return {
      sku: d.sku,
      requiredUnits: d.requiredUnits,
      requiredTempBand: d.requiredTempBand,
      maxBudgetUsd: d.maxBudgetUsd,
      minRemainingShelfLifeDays: d.minRemainingShelfLifeDays,
      maxTransitHours: d.maxTransitHours,
      wCost: d.wCost,
      wFreshness: d.wFreshness,
      wSpeed: d.wSpeed,
      wThermal: d.wThermal,
    };
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }
}

/** The packed peer offers the desk has ingested this session. */
export class CoalitionStore {
  constructor() {
    this.suppliers = new Map();
    this.carriers = new Map();
    this._carrierVersion = 1;
  }

  /** Store one hub's sealed-offer bundle (kept whole; floors never leave the solver). */
  ingestSupplierBundle(bundle) {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return false;
    if (!safeId(bundle.hubId) || !safeId(bundle.pickupHub) || !Array.isArray(bundle.offers)) return false;
    if (bundle.offers.length > MAX_PEER_ITEMS) return false;
    if (!bundle.offers.every((offer) => offer && typeof offer === 'object' && !Array.isArray(offer)
      && safeId(offer.lotId) && safeId(offer.sku) && safeId(offer.tempBand)
      && offer.pickupHub === bundle.pickupHub)) return false;
    this.suppliers.set(bundle.hubId, {
      hubId: bundle.hubId,
      pickupHub: bundle.pickupHub,
      version: Number.isInteger(bundle.version) ? bundle.version : 1,
      offers: bundle.offers.map((offer) => ({ ...offer })),
    });
    return true;
  }

  /** Store carrier quotes, keyed by leg so a re-quote replaces the old leg. */
  ingestCarrierQuotes(quotes) {
    if (!Array.isArray(quotes) || quotes.length === 0 || quotes.length > MAX_PEER_ITEMS) return false;
    if (!quotes.every((quote) => quote && typeof quote === 'object' && !Array.isArray(quote)
      && safeId(quote.legId)
      && Array.isArray(quote.hubsCovered) && quote.hubsCovered.every((hub) => safeId(hub))
      && Array.isArray(quote.tempBandSupported) && quote.tempBandSupported.every((band) => safeId(band)))) return false;
    for (const quote of quotes) {
      if (quote && typeof quote.legId === 'string') this.carriers.set(quote.legId, { ...quote });
    }
    return true;
  }

  supplierBundles() {
    return [...this.suppliers.values()];
  }

  carrierQuotes() {
    return [...this.carriers.values()].map((quote) => ({ ...quote }));
  }

  /**
   * Record the carrier's own version (from its `get_carrier_lanes` read). The
   * desk's book_cold_dispatch write must carry it so a stale write fails closed.
   */
  ingestCarrierVersion(version) {
    const parsed = Number(version);
    this._carrierVersion = Number.isInteger(parsed) && parsed >= 0 ? parsed : 1;
    return this._carrierVersion;
  }

  /** The carrier's last reported version; 1 before any carrier read lands. */
  carrierVersion() {
    return this._carrierVersion;
  }

  peerVersion(pickupHub) {
    for (const bundle of this.suppliers.values()) {
      if (bundle.pickupHub === pickupHub) return bundle.version;
    }
    return 1;
  }

  hasSuppliers() {
    return this.suppliers.size > 0;
  }

  clear() {
    this.suppliers.clear();
    this.carriers.clear();
    this._carrierVersion = 1;
  }
}

/**
 * Build the short, sanitized query the desk sends to one peer origin. It names only the
 * SKU, temperature band, and transit ceiling — never budget, shelf-life floor, weights,
 * clinic, or cohort. Always shorter than the 140-character consent-card window.
 */
export function buildSanitizedPeerRequest(mandate, peerRole) {
  if (peerRole === 'cryoroute') {
    return `Quote ${mandate.requiredTempBand} cold route under ${mandate.maxTransitHours}h`;
  }
  return `Sealed offer for ${mandate.sku} in ${mandate.requiredTempBand}`;
}

const PEER_NETWORK_ROLES = Object.freeze({
  nordic_biovault: 'nordic',
  meridian_pharmahub: 'meridian',
  cryoroute_carrier: 'cryoroute',
});

const PEER_LABEL_ROLES = Object.freeze({
  'nordic biovault': 'nordic',
  'meridian pharmahub': 'meridian',
  'cryoroute carrier': 'cryoroute',
});

// Exact origin allowlist. Build-time tokens are rendered per target; the
// production and local literals keep source-mode tests and cross-target local
// development working without substring matching.
const PEER_ORIGIN_ALIASES = Object.freeze({
  nordic: Object.freeze(['__ORIGIN_NORDIC__', 'https://nordic-biovault.pages.dev', 'http://localhost:8081']),
  meridian: Object.freeze(['__ORIGIN_MERIDIAN__', 'https://meridian-pharmahub.pages.dev', 'http://[::1]:8082']),
  cryoroute: Object.freeze(['__ORIGIN_CRYOROUTE__', 'https://cryoroute-carrier.pages.dev', 'http://127.0.0.1:8083']),
});

function normalizePeerOrigin(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const parse = (candidate) => {
    try {
      const url = new URL(candidate);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
    } catch {
      return null;
    }
  };
  const direct = parse(raw);
  if (direct) return direct;
  if (!raw.includes('://') && !raw.includes('/') && !raw.includes('?') && !raw.includes('#')) {
    return parse(`https://${raw}`) || parse(`http://${raw}`);
  }
  return null;
}

function peerRoleForExactOrigin(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const candidates = new Set();
  const direct = normalizePeerOrigin(raw);
  if (direct) candidates.add(direct);
  if (!raw.includes('://') && !raw.includes('/') && !raw.includes('?') && !raw.includes('#')) {
    for (const scheme of ['https://', 'http://']) {
      try {
        const url = new URL(`${scheme}${raw}`);
        if (url.protocol === 'http:' || url.protocol === 'https:') candidates.add(url.origin);
      } catch {
        // Ignore malformed bare hosts.
      }
    }
  }
  for (const [role, aliases] of Object.entries(PEER_ORIGIN_ALIASES)) {
    for (const alias of aliases) {
      if (raw === alias) return role;
      const aliasOrigin = normalizePeerOrigin(alias);
      if (aliasOrigin && candidates.has(aliasOrigin)) return role;
    }
  }
  return null;
}

function isPeerRole(role) {
  return role === 'nordic' || role === 'meridian' || role === 'cryoroute';
}

function writeKnownPeerVersion(versions, role, version) {
  if (!isPeerRole(role) || !Number.isInteger(version) || version < 0) return false;
  Object.defineProperty(versions, role, {
    value: version,
    configurable: true,
    enumerable: true,
    writable: true,
  });
  return true;
}

/** Map a peer origin, host:port, or display label to its ColdRelay role. */
export function peerRoleForOrigin(originOrHost) {
  const raw = String(originOrHost || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (Object.hasOwn(PEER_LABEL_ROLES, lower)) return PEER_LABEL_ROLES[lower];
  return peerRoleForExactOrigin(raw);
}

/** Map a remote network ref like `<origin>/nordic_biovault` (or an origin) to its role. */
export function peerRoleForNetworkRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  if (Object.hasOwn(PEER_NETWORK_ROLES, raw)) return PEER_NETWORK_ROLES[raw];
  if (!raw.includes('://')) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const segment = segments[segments.length - 1]?.toLowerCase();
  if (!segment || !Object.hasOwn(PEER_NETWORK_ROLES, segment)) return null;
  const pathRole = PEER_NETWORK_ROLES[segment];
  const originRole = peerRoleForExactOrigin(url.origin);
  return originRole === pathRole ? pathRole : null;
}

/** Build the fixed sanitized request for a peer origin/ref, or null for an unknown target. */
export function sanitizePeerRequestFor(mandate, target) {
  const role = peerRoleForNetworkRef(target) || peerRoleForOrigin(target);
  return role ? buildSanitizedPeerRequest(mandate, role) : null;
}

/** hostname -> desk role, for the peer write buttons. */
export const PEER_ROLES = ['nordic', 'meridian', 'cryoroute'];

/**
 * The desk controller: mandate vault, packed coalition, solver, and commit guard.
 *
 * Pass a storage object with getItem/setItem (like localStorage) to persist the mandate,
 * receipts, and peer writes; otherwise everything stays in memory.
 */
export class ColdRelayDesk {
  constructor(storage = null) {
    this.storage = storage;
    this.mandateStore = new MandateStore();
    this.coalitionStore = new CoalitionStore();
    this.version = 1;
    this.lastResult = null;
    // The desk version the last solve was quoted at, or null before any solve. A mandate
    // edit or a commit bumps the version, which leaves the solve stale until the next run.
    this.solvedVersion = null;
    this.receipts = [];
    this.peerWrites = [];
    this.knownPeerVersions = {};
    this._commitInFlight = false;
    this._load();
  }

  // --- reads -----------------------------------------------------------------

  mandate() {
    return this.mandateStore.toMandate();
  }

  /** The floor-free, secret-free desk state the assistant may read. */
  getDeskState() {
    const mandate = this.mandate();
    return {
      sku: mandate.sku,
      requiredUnits: mandate.requiredUnits,
      requiredTempBand: mandate.requiredTempBand,
      maxTransitHours: mandate.maxTransitHours,
      version: this.version,
      solvedVersion: this.solvedVersion,
      peersConnected: this.coalitionStore.suppliers.size,
      hasLastResult: this.lastResult !== null,
      receiptCount: this.receipts.length,
      lastSummary: this.lastResult ? this.lastResult.publicSummary : null,
    };
  }

  getLastResult() {
    return this.lastResult;
  }

  // --- writes ----------------------------------------------------------------

  /**
   * Update the Mandate Vault. Solver-affecting keys bump the version so stale
   * commits fail closed; display-only clinic context persists without doing so.
   */
  setMandate(partial) {
    const { valid, invalidKeys } = sanitizeMandatePatch(partial);
    if (invalidKeys.length > 0) {
      const mandate = this.mandate();
      return {
        ok: false,
        reason: `Invalid mandate value for ${invalidKeys.join(', ')}.`,
        version: this.version,
        sku: mandate.sku,
        requiredUnits: mandate.requiredUnits,
      };
    }
    const before = this.mandate();
    this.mandateStore.set(valid);
    const identityChanged =
      (Object.hasOwn(valid, 'sku') && valid.sku !== before.sku)
      || (Object.hasOwn(valid, 'requiredTempBand') && valid.requiredTempBand !== before.requiredTempBand);
    const solverAffecting = Object.keys(valid)
      .some((key) => !DISPLAY_ONLY_MANDATE_KEYS.has(key));
    if (solverAffecting) this.version += 1;
    // A new SKU or storage band invalidates every packed peer offer, including a
    // simulated rogue bundle, so no stale CoalitionStore entry can be solved again.
    if (identityChanged) this.clearCoalition();
    this._persist();
    const mandate = this.mandate();
    return { ok: true, version: this.version, sku: mandate.sku, requiredUnits: mandate.requiredUnits };
  }

  ingestSupplierBundle(bundle) {
    const added = this.coalitionStore.ingestSupplierBundle(bundle);
    if (added) this.version += 1;
    return added;
  }

  ingestCarrierQuotes(quotes) {
    const added = this.coalitionStore.ingestCarrierQuotes(quotes);
    if (added) this.version += 1;
    return added;
  }

  /**
   * Record the carrier's own version from its `get_carrier_lanes` read. Unlike the
   * quote ingest, this does not bump the desk version: it records where the peer
   * stands, it does not change what the arbiter would solve.
   */
  ingestCarrierVersion(version) {
    return this.coalitionStore.ingestCarrierVersion(version);
  }

  /** Run the arbiter over the mandate and the packed peer data. */
  solve() {
    const mandate = this.mandate();
    const result = solveCoalitions(
      mandate,
      this.coalitionStore.supplierBundles(),
      this.coalitionStore.carrierQuotes(),
    );
    // A per-solve salt keeps the 32-bit correlation hash from leaking the public
    // mandate fields to peers by brute force and makes every solve's hash fresh.
    result.mandateHash = hashMandate(mandate, solveSalt());
    this.lastResult = result;
    this.solvedVersion = this.version;
    return this.lastResult;
  }

  /**
   * Drop the packed peer offers and the last solve, keeping the mandate and the receipts.
   * The Zero-Key runner calls this before each run so a declined peer or a new SKU never
   * leaks a previous run's offers or legs into the next solve.
   */
  clearCoalition() {
    this.coalitionStore.clear();
    this.lastResult = null;
    this.solvedVersion = null;
    return this.getDeskState();
  }

  candidate(coalitionId) {
    if (!this.lastResult) return null;
    return this.lastResult.candidates.find((c) => c.coalitionId === coalitionId) ?? null;
  }

  /** Read-only commit guard: the checks `commitCoalitionHold` runs before any mutation. */
  checkCommit({ coalitionId, expectedVersion, expectedTotalUsd } = {}) {
    if (!this.lastResult) {
      return { ok: false, reason: 'No coalition has been solved yet. Run the arbiter first.' };
    }
    if (this.solvedVersion == null || this.solvedVersion !== this.version) {
      return { ok: false, reason: 'The latest solve is stale for the current desk version. Re-run the arbiter before committing.' };
    }
    if (expectedVersion !== this.version) {
      return { ok: false, reason: `This plan was quoted at version ${expectedVersion}, but the desk is now at version ${this.version}. Re-run the arbiter.` };
    }
    const candidate = this.candidate(coalitionId);
    if (!candidate) {
      return { ok: false, reason: `Coalition ${coalitionId} is not in the latest solve.` };
    }
    if (candidate.dominated) {
      return { ok: false, reason: 'Dominated coalitions cannot be committed. Select a Pareto-frontier coalition.' };
    }
    if (!this.lastResult.feasible) {
      return { ok: false, reason: `The latest solve is not feasible (${this.lastResult.rejections.join(', ') || 'no feasible coalition'}).` };
    }
    if (!Number.isFinite(expectedTotalUsd) || expectedTotalUsd < 0 || Math.abs(candidate.totalCostUsd - round2(expectedTotalUsd)) > 0.01) {
      return { ok: false, reason: `The quoted total changed: this hold expected ${expectedTotalUsd}, the plan now costs ${candidate.totalCostUsd}. Re-run the arbiter.` };
    }
    return { ok: true, candidate };
  }

  knownPeerVersion(role) {
    if (!isPeerRole(role) || !Object.hasOwn(this.knownPeerVersions, role)) return 0;
    const version = this.knownPeerVersions[role];
    return Number.isInteger(version) && version >= 0 ? version : 0;
  }

  /**
   * Per-allocation window-write requests a committed plan exposes as confirmation buttons.
   * One `place_lot_hold` per allocation row — the peer schema accepts a single lot per
   * hold — plus one `book_cold_dispatch` for the carrier, pinned to the highest known
   * peer/carrier version so storage-partitioned reads never produce stale repeat-hold writes.
   */
  peerWritesFor(candidate, mandateHash) {
    const writes = [];
    for (const allocation of candidate.allocations) {
      const expectedVersion = Math.max(
        this.coalitionStore.peerVersion(allocation.hubId),
        this.knownPeerVersion(allocation.hubId),
      );
      writes.push({
        peerRole: allocation.hubId,
        action: 'place_lot_hold',
        request: `${allocation.units}x ${allocation.lotId}`,
        args: {
          lotId: allocation.lotId,
          units: allocation.units,
          agreedUnitPrice: allocation.agreedUnitPrice,
          mandateHash,
          expectedVersion,
          expectedTotalUsd: round2(allocation.units * allocation.agreedUnitPrice),
        },
      });
    }
    const carrierExpectedVersion = Math.max(
      this.coalitionStore.carrierVersion(),
      this.knownPeerVersion('cryoroute'),
    );
    writes.push({
      peerRole: 'cryoroute',
      action: 'book_cold_dispatch',
      request: `dispatch ${candidate.legId}`,
      args: {
        legId: candidate.legId,
        agreedFreightUsd: candidate.agreedFreightUsd,
        mandateHash,
        expectedVersion: carrierExpectedVersion,
        expectedTotalUsd: candidate.agreedFreightUsd,
      },
    });
    return writes;
  }

  /**
   * Capture the latest peer-window outcome on its write, update `knownPeerVersions`,
   * advance unconfirmed sibling writes on the same commit & hub, and persist.
   */
  recordPeerWriteResult(write, result) {
    const target = this.peerWrites.find((candidate) => candidate === write);
    const hasNewVersion = Number.isInteger(result?.newVersion) && result.newVersion >= 0;
    const hasCurrentVersion = Number.isInteger(result?.currentVersion) && result.currentVersion >= 0;
    // An ambiguous disconnect means the peer may already have committed the write;
    // retrying with a rewritten version could silently double-hold. Keep it as-is.
    const outcomeUnknown = typeof result?.reason === 'string' && /outcome unknown/i.test(result.reason);
    if (!target) {
      const version = hasNewVersion ? result.newVersion : hasCurrentVersion ? result.currentVersion : undefined;
      if (isPeerRole(write?.peerRole) && version !== undefined) {
        writeKnownPeerVersion(this.knownPeerVersions, write.peerRole, version);
        this._persist();
      }
      return false;
    }
    if (target.status === 'confirmed') return false;
    if (result && result.ok && typeof result.reference === 'string' && result.reference) {
      target.status = 'confirmed';
      target.reference = result.reference;
      delete target.error;
      const att = result.attestation;
      if (
        att && typeof att === 'object' && !Array.isArray(att)
        && att.algorithm === 'Ed25519'
        && typeof att.keyId === 'string' && att.keyId.length > 0
        && typeof att.origin === 'string' && att.origin.length > 0
        && typeof att.signatureBase64 === 'string' && att.signatureBase64.length > 0
        && att.payload && typeof att.payload === 'object' && !Array.isArray(att.payload)
      ) {
        target.attestation = att;
      }
      if (hasNewVersion && !outcomeUnknown && isPeerRole(target.peerRole)) {
        writeKnownPeerVersion(this.knownPeerVersions, target.peerRole, result.newVersion);
        for (const sibling of this.peerWrites) {
          if (
            sibling !== target
            && sibling.peerRole === target.peerRole
            && sibling.status !== 'confirmed'
            && target.receiptDigest
            && sibling.receiptDigest === target.receiptDigest
            && sibling.args
          ) {
            sibling.args.expectedVersion = result.newVersion;
          }
        }
      }
    } else {
      target.status = 'failed';
      target.error = result && typeof result.reason === 'string' && result.reason
        ? result.reason
        : 'No confirmation';
      if (hasCurrentVersion && isPeerRole(target.peerRole)) {
        writeKnownPeerVersion(this.knownPeerVersions, target.peerRole, result.currentVersion);
        if (!outcomeUnknown && target.args) target.args.expectedVersion = result.currentVersion;
        for (const sibling of this.peerWrites) {
          if (outcomeUnknown) break;
          if (
            sibling !== target
            && sibling.peerRole === target.peerRole
            && sibling.status !== 'confirmed'
            && (target.receiptDigest
              ? sibling.receiptDigest === target.receiptDigest
              : sibling.args?.mandateHash === target.args?.mandateHash)
            && sibling.args
          ) {
            sibling.args.expectedVersion = result.currentVersion;
          }
        }
      }
    }
    this._persist();
    return true;
  }

  /**
   * Seal and record the settlement for one coalition. Fails closed on any guard, then
   * seals a WebCrypto receipt, verifies it, persists it, and exposes peer write buttons.
   */
  async commitCoalitionHold({ coalitionId, expectedVersion, expectedTotalUsd } = {}) {
    if (this._commitInFlight) {
      return { ok: false, reason: 'A commit is already in progress. Wait for it to finish.' };
    }
    this._commitInFlight = true;
    try {
      const check = this.checkCommit({ coalitionId, expectedVersion, expectedTotalUsd });
      if (!check.ok) return { ok: false, reason: check.reason };
      const candidate = check.candidate;
      const resultSnapshot = this.lastResult;
      const mandateHash = resultSnapshot.mandateHash;
      const payload = {
        mandateHash,
        coalitionPlan: {
          coalitionId: candidate.coalitionId,
          hubs: [...candidate.hubs],
          legId: candidate.legId,
          allocations: candidate.allocations.map((a) => ({
            lotId: a.lotId,
            hubId: a.hubId,
            units: a.units,
            agreedUnitPrice: a.agreedUnitPrice,
          })),
        },
        exactPrices: { totalCostUsd: candidate.totalCostUsd, agreedFreightUsd: candidate.agreedFreightUsd },
        expectedVersion,
        totalCostUsd: candidate.totalCostUsd,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      };

      let receipt;
      try {
        receipt = await sealCoalitionReceipt(payload);
        const verification = await verifyCoalitionReceipt(receipt);
        if (!verification.valid) {
          return { ok: false, reason: `Receipt failed verification: ${verification.reason ?? 'unknown'}` };
        }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }

      // Re-check after the async seal/verify: a new solve, mandate edit, reset, or peer
      // read may have moved the desk without going through the commit path.
      const finalCheck = this.checkCommit({ coalitionId, expectedVersion, expectedTotalUsd });
      if (!finalCheck.ok || this.lastResult !== resultSnapshot) {
        return {
          ok: false,
          reason: finalCheck.ok
            ? 'The latest solve changed while sealing the receipt. Re-run the arbiter before committing.'
            : finalCheck.reason,
        };
      }

      this.version += 1;
      this.receipts.push(receipt);
      const newWrites = this.peerWritesFor(candidate, mandateHash).map((write) => ({
        ...write,
        receiptDigest: receipt.digestHex,
      }));
      this.peerWrites = [...this.peerWrites, ...newWrites];
      this._persist();
      return { ok: true, receipt, newVersion: this.version, peerWrites: newWrites };
    } finally {
      this._commitInFlight = false;
    }
  }

  /** Restore the default mandate, drop packed peer data and receipts, reset the version. */
  resetDemoState() {
    this.mandateStore = new MandateStore();
    this.coalitionStore.clear();
    this.version = 1;
    this.lastResult = null;
    this.solvedVersion = null;
    this.receipts = [];
    this.peerWrites = [];
    this.knownPeerVersions = {};
    this._persist();
    return this.getDeskState();
  }

  /** A stable id for the mandate, for display and receipts. */
  mandateHash() {
    return hashMandate(this.mandate());
  }

  // --- persistence -----------------------------------------------------------

  _load() {
    let raw = null;
    try {
      raw = this.storage ? this.storage.getItem(STORAGE_KEY) : null;
    } catch {
      // Strict privacy contexts can throw SecurityError on storage access.
      return;
    }
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.mandate) {
        this.mandateStore.set(parsed.mandate);
        this.version = Number.isInteger(parsed.version) && parsed.version >= 0 ? parsed.version : 1;
        this.receipts = Array.isArray(parsed.receipts) ? parsed.receipts : [];
        this.peerWrites = Array.isArray(parsed.peerWrites)
          ? parsed.peerWrites.filter((write) => write && typeof write === 'object'
            && typeof write.peerRole === 'string'
            && typeof write.action === 'string'
            && typeof write.request === 'string'
            && write.args && typeof write.args === 'object' && !Array.isArray(write.args))
          : [];
        if (parsed.knownPeerVersions && typeof parsed.knownPeerVersions === 'object' && !Array.isArray(parsed.knownPeerVersions)) {
          const versions = {};
          for (const [role, ver] of Object.entries(parsed.knownPeerVersions)) {
            if (isPeerRole(role)) writeKnownPeerVersion(versions, role, ver);
          }
          this.knownPeerVersions = versions;
        } else {
          this.knownPeerVersions = {};
        }
      }
    } catch {
      // A corrupt value is ignored; the demo state stands.
    }
  }

  _persist() {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify({
        version: this.version,
        mandate: this.mandateStore.snapshot(),
        receipts: this.receipts,
        peerWrites: this.peerWrites,
        knownPeerVersions: this.knownPeerVersions,
      }));
    } catch {
      // Storage may be full or blocked; the in-memory state still stands.
    }
  }
}

/** Build a desk backed by localStorage when available, else memory. */
export function createDesk() {
  let storage = null;
  try {
    const candidate = typeof globalThis !== 'undefined' ? globalThis.localStorage : null;
    if (candidate && typeof candidate.getItem === 'function') storage = candidate;
  } catch {
    // Accessing localStorage itself can throw in strict privacy contexts.
    storage = null;
  }
  return new ColdRelayDesk(storage);
}

/** The single shared desk instance the page, the assistant, and the actions all use. */
export const desk = createDesk();
