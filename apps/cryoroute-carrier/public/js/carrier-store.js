// CryoRoute Carrier cold-chain logistics: the carrier's mutable route-leg state and
// dispatch rules.
//
// Pure ESM, no DOM: the page, the site's own actions, and the cross-origin action bridge
// all import this one module so they share a single mutable store. State persists to
// localStorage per origin, and falls back to an in-memory store where localStorage is
// absent (for example, when the Node unit tests import it).
//
// freightFloorUsd is the carrier's sealed reserve. It never leaves quoteColdRoute(): the
// public lane list omits it entirely.

export const CARRIER_ID = 'cryoroute-carrier';
export const CARRIER_NAME = 'CryoRoute Carrier';

export const STORAGE_KEY = 'coldrelay.cryoroute-carrier.v1';

// The tuned route legs. The split-lot milk-run proof and the fail-closed excursion gate
// depend on these exact hubs, kinds, prices, reserves, transit hours and excursion
// ratings. CR-MILKRUN-ECON28 trades a lower reserve for a slower, less thermally safe
// consolidated run so the insulin frontier has a genuine cost/speed/margin trade-off.
// CR-EXPRESS-UNSAFE is deliberately unsafe for INS-GLAR-100 (4h) and RAB-IG-150
// (2h) but valid for MCV4-CONJ-10 (6h).
export const INITIAL_LEGS = [
  { legId: 'CR-NORDIC-28', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 700, freightFloorUsd: 600, transitHours: 20, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.5, slotsAvailable: 5 },
  { legId: 'CR-MERIDIAN-28', hubsCovered: ['meridian'], kind: 'single', freightListUsd: 750, freightFloorUsd: 650, transitHours: 24, tempBandSupported: ['2-8C'], predictedExcursionHours: 3.0, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 740, freightFloorUsd: 640, transitHours: 18, tempBandSupported: ['2-8C'], predictedExcursionHours: 1.5, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-ECON28', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 640, freightFloorUsd: 540, transitHours: 30, tempBandSupported: ['2-8C'], predictedExcursionHours: 2.8, slotsAvailable: 5 },
  { legId: 'CR-MILKRUN-M20', hubsCovered: ['nordic', 'meridian'], kind: 'consolidated', freightListUsd: 1180, freightFloorUsd: 980, transitHours: 22, tempBandSupported: ['-20C'], predictedExcursionHours: 1.0, slotsAvailable: 4 },
  { legId: 'CR-NORDIC-M20', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 1050, freightFloorUsd: 880, transitHours: 26, tempBandSupported: ['-20C'], predictedExcursionHours: 1.2, slotsAvailable: 4 },
  { legId: 'CR-EXPRESS-UNSAFE', hubsCovered: ['nordic'], kind: 'single', freightListUsd: 550, freightFloorUsd: 460, transitHours: 10, tempBandSupported: ['2-8C'], predictedExcursionHours: 5.0, slotsAvailable: 5 },
];

const INITIAL_VERSION = 1;

function validLeg(leg) {
  return Boolean(leg && typeof leg === 'object' && !Array.isArray(leg)
    && typeof leg.legId === 'string'
    && Array.isArray(leg.hubsCovered) && leg.hubsCovered.length > 0 && leg.hubsCovered.every((hub) => typeof hub === 'string')
    && typeof leg.kind === 'string'
    && Number.isFinite(leg.freightListUsd) && leg.freightListUsd >= 0
    && (leg.freightFloorUsd === null || (Number.isFinite(leg.freightFloorUsd) && leg.freightFloorUsd >= 0))
    && Number.isFinite(leg.transitHours) && leg.transitHours >= 0
    && Array.isArray(leg.tempBandSupported) && leg.tempBandSupported.length > 0 && leg.tempBandSupported.every((band) => typeof band === 'string')
    && Number.isFinite(leg.predictedExcursionHours) && leg.predictedExcursionHours >= 0
    && Number.isInteger(leg.slotsAvailable) && leg.slotsAvailable >= 0);
}

/** A persisted dispatch is display/audit data only; malformed rows are dropped on load. */
export function validDispatch(dispatch) {
  return Boolean(dispatch && typeof dispatch === 'object' && !Array.isArray(dispatch)
    && typeof dispatch.dispatchCode === 'string'
    && typeof dispatch.legId === 'string'
    && Number.isFinite(dispatch.agreedFreightUsd) && dispatch.agreedFreightUsd >= 0
    && typeof dispatch.mandateHash === 'string'
    && Number.isInteger(dispatch.version) && dispatch.version >= 0);
}

/** Hydrate persisted legs with the local initial reserves; prod bundles keep them null. */
function hydrateLegs(legs) {
  return legs.map((leg) => {
    const initial = INITIAL_LEGS.find((candidate) => candidate.legId === leg.legId);
    const floor = Number.isFinite(leg.freightFloorUsd)
      ? leg.freightFloorUsd
      : (initial && Number.isFinite(initial.freightFloorUsd) ? initial.freightFloorUsd : null);
    return { ...leg, freightFloorUsd: floor };
  });
}

/** Round a USD amount to whole cents. */
export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** Convert a non-negative whole-cent USD amount to safe integer cents, else null. */
function usdCents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (!(Math.abs(scaled - rounded) < 1e-9)) return null;
  return Number.isSafeInteger(rounded) ? rounded : null;
}

/** A short, deterministic, non-cryptographic code from a seed string. */
function shortCode(seed) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').toUpperCase();
}

/**
 * The carrier's mutable route-leg state, shared by the page and its action bridge.
 *
 * Pass a storage object with getItem/setItem (like localStorage) to persist between
 * reloads, or nothing to keep everything in memory.
 */
export class CarrierStore {
  constructor(storage = null) {
    this.storage = storage;
    this.memory = null;
  }

  /** Load the current state, seeding it from the tuned legs on first use. */
  getState() {
    let raw = this.memory;
    if (this.storage) {
      try {
        raw = this.storage.getItem(STORAGE_KEY);
      } catch {
        this.storage = null;
        raw = this.memory;
      }
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (
          parsed
          && Number.isInteger(parsed.version)
          && parsed.version >= 0
          && Array.isArray(parsed.legs)
          && parsed.legs.length === INITIAL_LEGS.length
          && parsed.legs.every(validLeg)
          && Array.isArray(parsed.dispatches)
        ) {
          return {
            ...parsed,
            legs: hydrateLegs(parsed.legs),
            dispatches: parsed.dispatches.filter(validDispatch),
          };
        }
      } catch {
        // A corrupt or foreign value is replaced by a fresh demo state below.
      }
    }
    return this.resetDemoState();
  }

  /** Restore the tuned legs, clear dispatches, and reset the version. */
  resetDemoState() {
    const state = {
      version: INITIAL_VERSION,
      legs: INITIAL_LEGS.map((leg) => ({ ...leg, hubsCovered: [...leg.hubsCovered], tempBandSupported: [...leg.tempBandSupported] })),
      dispatches: [],
    };
    this.save(state);
    return state;
  }

  /** Persist a state object. Sealed reserve floors are never written to storage. */
  save(state) {
    const persisted = {
      ...state,
      legs: state.legs.map((leg) => ({ ...leg, freightFloorUsd: null })),
    };
    const raw = JSON.stringify(persisted);
    this.memory = raw;
    if (this.storage) {
      try {
        this.storage.setItem(STORAGE_KEY, raw);
      } catch {
        this.storage = null;
      }
    }
  }

  /** Public lane metadata, filtered by temperature band, WITHOUT the sealed reserve. */
  getCarrierLanes({ tempBand } = {}) {
    const state = this.getState();
    const lanes = state.legs
      .filter((leg) => (tempBand ? leg.tempBandSupported.includes(tempBand) : true))
      .map((leg) => ({
        legId: leg.legId,
        hubsCovered: [...leg.hubsCovered],
        kind: leg.kind,
        freightListUsd: leg.freightListUsd,
        transitHours: leg.transitHours,
        tempBandSupported: [...leg.tempBandSupported],
        predictedExcursionHours: leg.predictedExcursionHours,
        slotsAvailable: leg.slotsAvailable,
      }));
    return { carrierId: CARRIER_ID, version: state.version, lanes };
  }

  /** Sealed cold-route quotes for the arbiter: matching legs WITH their reserves. */
  quoteColdRoute({ tempBand, maxTransitHours } = {}) {
    const state = this.getState();
    const quotes = state.legs
      .filter((leg) => (tempBand ? leg.tempBandSupported.includes(tempBand) : true))
      .filter((leg) => (Number.isFinite(maxTransitHours) ? leg.transitHours <= maxTransitHours : true))
      .filter((leg) => leg.slotsAvailable > 0)
      .map((leg) => ({
        legId: leg.legId,
        hubsCovered: [...leg.hubsCovered],
        kind: leg.kind,
        freightListUsd: leg.freightListUsd,
        freightFloorUsd: leg.freightFloorUsd,
        transitHours: leg.transitHours,
        tempBandSupported: [...leg.tempBandSupported],
        predictedExcursionHours: leg.predictedExcursionHours,
        slotsAvailable: leg.slotsAvailable,
      }))
      .sort((left, right) => left.transitHours - right.transitHours || left.legId.localeCompare(right.legId));
    return quotes;
  }

  /** Read-only check of a dispatch request, with the same rules as bookColdDispatch. */
  checkDispatch({ legId, agreedFreightUsd, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor } = {}) {
    const state = this.getState();
    if (expectedVersion !== state.version) {
      return {
        ok: false,
        currentVersion: state.version,
        reason: `This dispatch used version ${expectedVersion}, but the carrier is now at version ${state.version}. Ask for a fresh quote.`,
      };
    }
    const leg = state.legs.find((candidate) => candidate.legId === legId);
    if (!leg) {
      return { ok: false, reason: `No route leg ${legId} on this carrier.` };
    }
    if (typeof mandateHash !== 'string' || mandateHash.trim().length === 0 || mandateHash.length > 128) {
      return { ok: false, reason: 'The mandateHash must be a non-empty string up to 128 characters.' };
    }
    if (!(leg.slotsAvailable > 0)) {
      return { ok: false, reason: `No slots remain on ${legId}.` };
    }
    if (!Number.isFinite(agreedFreightUsd) || agreedFreightUsd < 0) {
      return { ok: false, reason: 'The agreed freight must be a finite, non-negative USD amount. Ask for a fresh quote.' };
    }
    if (agreedFreightUsd > leg.freightListUsd) {
      return { ok: false, reason: `Agreed freight $${round2(agreedFreightUsd).toFixed(2)} exceeds the list freight for ${legId}.` };
    }
    const floor = resolvedFloor !== undefined ? resolvedFloor : leg.freightFloorUsd;
    if (!Number.isFinite(floor) || floor < 0) {
      return { ok: false, reason: `Sealed freight reserve is unavailable for ${legId}; refusing to dispatch without a verified floor.` };
    }
    if (agreedFreightUsd < floor) {
      return { ok: false, reason: `Agreed freight $${round2(agreedFreightUsd).toFixed(2)} is below the reserve floor for ${legId}. Ask for a fresh quote.` };
    }
    if (!Number.isFinite(expectedTotalUsd) || expectedTotalUsd < 0 || Math.abs(round2(agreedFreightUsd) - round2(expectedTotalUsd)) > 0.01) {
      return { ok: false, reason: `The agreed freight changed: this dispatch expected ${expectedTotalUsd}, the agreed price is ${agreedFreightUsd}. Ask for a fresh quote.` };
    }
    return { ok: true, legId, agreedFreightUsd: round2(agreedFreightUsd) };
  }

  /**
   * Book a window-confirmed dispatch. Every check runs before any mutation, so a refusal
   * leaves the store exactly as it was.
   */
  bookColdDispatch({ legId, agreedFreightUsd, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor } = {}) {
    // An identical retry is idempotent only after validating the retry itself.
    const currentState = this.getState();
    const existing = currentState.dispatches.find((dispatch) => dispatch.mandateHash === mandateHash);
    if (existing) {
      const leg = currentState.legs.find((candidate) => candidate.legId === existing.legId);
      const floor = resolvedFloor !== undefined ? resolvedFloor : (leg ? leg.freightFloorUsd : null);
      const requestedFreightCents = usdCents(agreedFreightUsd);
      const existingFreightCents = usdCents(existing.agreedFreightUsd);
      const requestedTotalCents = usdCents(expectedTotalUsd);
      const preCommitVersion = Number.isInteger(existing.version) && existing.version > 0 ? existing.version - 1 : null;
      const versionMatches = expectedVersion === currentState.version
        || (preCommitVersion !== null && expectedVersion === preCommitVersion);
      const termsMatch = Boolean(leg)
        && typeof mandateHash === 'string' && mandateHash.trim().length > 0
        && typeof legId === 'string' && legId === existing.legId
        && Number.isFinite(floor) && floor >= 0
        && Number.isFinite(agreedFreightUsd) && agreedFreightUsd >= floor && agreedFreightUsd <= leg.freightListUsd
        && requestedFreightCents !== null && existingFreightCents !== null && requestedFreightCents === existingFreightCents
        && requestedTotalCents !== null && existingFreightCents !== null && requestedTotalCents === existingFreightCents
        && versionMatches;
      if (!termsMatch) {
        return {
          ok: false,
          reason: 'A dispatch with this mandateHash already exists with different terms, floor, or version. Ask for a fresh quote.',
        };
      }
      return {
        ok: true,
        dispatchCode: existing.dispatchCode,
        mandateHash: existing.mandateHash,
        newVersion: currentState.version,
        idempotent: true,
      };
    }
    const check = this.checkDispatch({ legId, agreedFreightUsd, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor });
    if (!check.ok) {
      return check.currentVersion !== undefined
        ? { ok: false, currentVersion: check.currentVersion, reason: check.reason }
        : { ok: false, reason: check.reason };
    }
    const state = this.getState();
    const leg = state.legs.find((candidate) => candidate.legId === legId);
    leg.slotsAvailable -= 1;
    state.version += 1;
    const dispatchCode = `DISPATCH-CR-${shortCode(`${mandateHash}:${legId}:${state.version}`)}`;
    state.dispatches.push({
      dispatchCode,
      legId,
      agreedFreightUsd: check.agreedFreightUsd,
      mandateHash,
      version: state.version,
    });
    this.save(state);
    return { ok: true, dispatchCode, mandateHash, newVersion: state.version };
  }
}

/** Build a store backed by localStorage when available, else memory. */
export function createStore() {
  let storage = null;
  try {
    const candidate = typeof globalThis !== 'undefined' ? globalThis.localStorage : null;
    if (candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function') {
      candidate.getItem(STORAGE_KEY);
      storage = candidate;
    }
  } catch {
    storage = null;
  }
  return new CarrierStore(storage);
}

export const store = createStore();
