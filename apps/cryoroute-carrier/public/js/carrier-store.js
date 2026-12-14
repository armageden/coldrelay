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

const STORAGE_KEY = 'coldrelay.cryoroute-carrier.v1';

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

/** Round a USD amount to whole cents. */
export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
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
    const raw = this.storage ? this.storage.getItem(STORAGE_KEY) : this.memory;
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.legs) && Array.isArray(parsed.dispatches)) {
          return parsed;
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

  /** Persist a state object. */
  save(state) {
    const raw = JSON.stringify(state);
    if (this.storage) {
      this.storage.setItem(STORAGE_KEY, raw);
    } else {
      this.memory = raw;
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
  checkDispatch({ legId, agreedFreightUsd, expectedVersion, expectedTotalUsd } = {}) {
    const state = this.getState();
    if (expectedVersion !== state.version) {
      return { ok: false, reason: `This dispatch used version ${expectedVersion}, but the carrier is now at version ${state.version}. Ask for a fresh quote.` };
    }
    const leg = state.legs.find((candidate) => candidate.legId === legId);
    if (!leg) {
      return { ok: false, reason: `No route leg ${legId} on this carrier.` };
    }
    if (!(leg.slotsAvailable > 0)) {
      return { ok: false, reason: `No slots remain on ${legId}.` };
    }
    if (!Number.isFinite(agreedFreightUsd) || agreedFreightUsd < 0) {
      return { ok: false, reason: 'The agreed freight must be a finite, non-negative USD amount. Ask for a fresh quote.' };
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
  bookColdDispatch({ legId, agreedFreightUsd, mandateHash, expectedVersion, expectedTotalUsd } = {}) {
    const check = this.checkDispatch({ legId, agreedFreightUsd, expectedVersion, expectedTotalUsd });
    if (!check.ok) {
      return { ok: false, reason: check.reason };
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
  const storage = typeof globalThis !== 'undefined' && globalThis.localStorage
    && typeof globalThis.localStorage.getItem === 'function'
    ? globalThis.localStorage
    : null;
  return new CarrierStore(storage);
}
