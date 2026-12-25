// Meridian PharmaHub surplus inventory: the hub's mutable lot state and hold rules.
//
// Pure ESM, no DOM: the page, the site's own actions, and the cross-origin action bridge
// all import this one module so they share a single mutable store. State persists to
// localStorage per origin, and falls back to an in-memory store where localStorage is
// absent (for example, when the Node unit tests import it).
//
// floorUnitPrice is the hub's sealed reserve. It never leaves getSealedOffers(): the
// public catalog omits it entirely.

export const HUB_ID = 'meridian-pharmahub';
export const PICKUP_HUB = 'meridian';
export const HUB_NAME = 'Meridian PharmaHub';

export const STORAGE_KEY = 'coldrelay.meridian-pharmahub.v1';

// The tuned starting inventory. The split-lot Pareto proof in the arbiter fixtures
// depends on these exact units, prices, reserves and shelf lives.
export const INITIAL_LOTS = [
  { lotId: 'MP-INS-01', sku: 'INS-GLAR-100', unitsAvailable: 220, listUnitPrice: 11.0, floorUnitPrice: 6.6, remainingShelfLifeDays: 72, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-INS-02', sku: 'INS-GLAR-100', unitsAvailable: 200, listUnitPrice: 27.5, floorUnitPrice: 19.0, remainingShelfLifeDays: 52, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-MCV-01', sku: 'MCV4-CONJ-10', unitsAvailable: 250, listUnitPrice: 13.5, floorUnitPrice: 8.8, remainingShelfLifeDays: 78, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-RAB-01', sku: 'RAB-IG-150', unitsAvailable: 150, listUnitPrice: 34.5, floorUnitPrice: 23.0, remainingShelfLifeDays: 65, tempBand: '2-8C', pickupHub: PICKUP_HUB },
  { lotId: 'MP-MRNA-01', sku: 'MRNA-RESP-20', unitsAvailable: 120, listUnitPrice: 42.0, floorUnitPrice: 29.5, remainingShelfLifeDays: 92, tempBand: '-20C', pickupHub: PICKUP_HUB },
];

const INITIAL_VERSION = 1;

function validLot(lot) {
  return Boolean(lot && typeof lot === 'object' && !Array.isArray(lot)
    && typeof lot.lotId === 'string'
    && typeof lot.sku === 'string'
    && Number.isInteger(lot.unitsAvailable) && lot.unitsAvailable >= 0
    && Number.isFinite(lot.listUnitPrice) && lot.listUnitPrice >= 0
    && (lot.floorUnitPrice === null || (Number.isFinite(lot.floorUnitPrice) && lot.floorUnitPrice >= 0))
    && Number.isFinite(lot.remainingShelfLifeDays) && lot.remainingShelfLifeDays >= 0
    && typeof lot.tempBand === 'string'
    && lot.pickupHub === PICKUP_HUB);
}

/** A persisted hold is display/audit data only; malformed rows are dropped on load. */
export function validHold(hold) {
  return Boolean(hold && typeof hold === 'object' && !Array.isArray(hold)
    && typeof hold.holdCode === 'string'
    && typeof hold.lotId === 'string'
    && Number.isInteger(hold.units) && hold.units > 0
    && Number.isFinite(hold.agreedUnitPrice) && hold.agreedUnitPrice >= 0
    && Number.isFinite(hold.totalUsd) && hold.totalUsd >= 0
    && typeof hold.mandateHash === 'string'
    && Number.isInteger(hold.version) && hold.version >= 0);
}

/** Hydrate persisted lots with the local initial reserves; prod bundles keep them null. */
function hydrateLots(lots) {
  return lots.map((lot) => {
    const initial = INITIAL_LOTS.find((candidate) => candidate.lotId === lot.lotId);
    const floor = Number.isFinite(lot.floorUnitPrice)
      ? lot.floorUnitPrice
      : (initial && Number.isFinite(initial.floorUnitPrice) ? initial.floorUnitPrice : null);
    return { ...lot, floorUnitPrice: floor };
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
 * The hub's mutable lot state, shared by the page and its action bridge.
 *
 * Pass a storage object with getItem/setItem (like localStorage) to persist between
 * reloads, or nothing to keep everything in memory.
 */
export class HubStore {
  constructor(storage = null) {
    this.storage = storage;
    this.memory = null;
  }

  /** Load the current state, seeding it from the tuned inventory on first use. */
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
          && Array.isArray(parsed.lots)
          && parsed.lots.length === INITIAL_LOTS.length
          && parsed.lots.every(validLot)
          && Array.isArray(parsed.holds)
        ) {
          return {
            ...parsed,
            lots: hydrateLots(parsed.lots),
            holds: parsed.holds.filter(validHold),
          };
        }
      } catch {
        // A corrupt or foreign value is replaced by a fresh demo state below.
      }
    }
    return this.resetDemoState();
  }

  /** Restore the tuned starting inventory, clear holds, and reset the version. */
  resetDemoState() {
    const state = {
      version: INITIAL_VERSION,
      lots: INITIAL_LOTS.map((lot) => ({ ...lot })),
      holds: [],
    };
    this.save(state);
    return state;
  }

  /** Persist a state object. Sealed reserve floors are never written to storage. */
  save(state) {
    const persisted = {
      ...state,
      lots: state.lots.map((lot) => ({ ...lot, floorUnitPrice: null })),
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

  /** Public lots for the catalog, filtered by SKU, WITHOUT the sealed reserve. */
  getCatalog({ sku } = {}) {
    const state = this.getState();
    const lots = state.lots
      .filter((lot) => (sku ? lot.sku === sku : true))
      .map((lot) => ({
        lotId: lot.lotId,
        sku: lot.sku,
        unitsAvailable: lot.unitsAvailable,
        listUnitPrice: lot.listUnitPrice,
        remainingShelfLifeDays: lot.remainingShelfLifeDays,
        tempBand: lot.tempBand,
        pickupHub: lot.pickupHub,
      }));
    return { hubId: HUB_ID, pickupHub: PICKUP_HUB, version: state.version, lots };
  }

  /** Sealed offers for the arbiter: matching lots, cheapest reserve first, WITH floors. */
  getSealedOffers({ sku, requiredUnits } = {}) {
    const state = this.getState();
    const offers = state.lots
      .filter((lot) => lot.unitsAvailable > 0)
      .filter((lot) => (sku ? lot.sku === sku : true))
      .map((lot) => ({ ...lot }))
      .sort((left, right) => left.floorUnitPrice - right.floorUnitPrice || left.lotId.localeCompare(right.lotId));
    return {
      hubId: HUB_ID,
      pickupHub: PICKUP_HUB,
      version: state.version,
      requiredUnits: Number.isFinite(requiredUnits) ? requiredUnits : null,
      offers,
    };
  }

  /** Read-only check of a hold request, with the same rules as placeLotHold. */
  checkLotHold({ lotId, units, agreedUnitPrice, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor } = {}) {
    const state = this.getState();
    if (expectedVersion !== state.version) {
      return {
        ok: false,
        currentVersion: state.version,
        reason: `This hold used version ${expectedVersion}, but the hub is now at version ${state.version}. Ask for a fresh quote.`,
      };
    }
    const lot = state.lots.find((candidate) => candidate.lotId === lotId);
    if (!lot) {
      return { ok: false, reason: `No lot ${lotId} on this hub.` };
    }
    if (typeof mandateHash !== 'string' || mandateHash.trim().length === 0 || mandateHash.length > 128) {
      return { ok: false, reason: 'The mandateHash must be a non-empty string up to 128 characters.' };
    }
    if (!Number.isInteger(units) || units <= 0) {
      return { ok: false, reason: 'Units must be a positive whole number.' };
    }
    if (units > lot.unitsAvailable) {
      return { ok: false, reason: `Only ${lot.unitsAvailable} units of ${lotId} remain; ${units} were requested.` };
    }
    if (!Number.isFinite(agreedUnitPrice) || agreedUnitPrice < 0) {
      return { ok: false, reason: 'The agreed unit price must be a finite, non-negative USD amount. Ask for a fresh quote.' };
    }
    if (agreedUnitPrice > lot.listUnitPrice) {
      return { ok: false, reason: `Agreed unit price $${round2(agreedUnitPrice).toFixed(2)} exceeds the list price for ${lotId}.` };
    }
    const floor = resolvedFloor !== undefined ? resolvedFloor : lot.floorUnitPrice;
    if (!Number.isFinite(floor) || floor < 0) {
      return { ok: false, reason: `Sealed reserve floor is unavailable for ${lotId}; refusing to hold without a verified floor.` };
    }
    if (agreedUnitPrice < floor) {
      return { ok: false, reason: `Agreed unit price $${round2(agreedUnitPrice).toFixed(2)} is below the reserve floor for ${lotId}. Ask for a fresh quote.` };
    }
    const totalUsd = round2(units * agreedUnitPrice);
    if (!Number.isFinite(expectedTotalUsd) || expectedTotalUsd < 0 || Math.abs(totalUsd - round2(expectedTotalUsd)) > 0.01) {
      return { ok: false, reason: `The agreed total changed: this hold expected ${expectedTotalUsd}, the current price gives ${totalUsd}. Ask for a fresh quote.` };
    }
    return { ok: true, lotId, units, totalUsd };
  }

  /**
   * Place a window-confirmed hold. Every check runs before any mutation, so a refusal
   * leaves the store exactly as it was.
   */
  placeLotHold({ lotId, units, agreedUnitPrice, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor } = {}) {
    // An identical retry is idempotent only after validating the retry itself.
    const currentState = this.getState();
    const existing = currentState.holds.find((hold) => hold.mandateHash === mandateHash);
    if (existing) {
      const lot = currentState.lots.find((candidate) => candidate.lotId === existing.lotId);
      const floor = resolvedFloor !== undefined ? resolvedFloor : (lot ? lot.floorUnitPrice : null);
      const requestedPriceCents = usdCents(agreedUnitPrice);
      const existingPriceCents = usdCents(existing.agreedUnitPrice);
      const requestedTotalCents = usdCents(expectedTotalUsd);
      const existingTotalCents = usdCents(existing.totalUsd);
      const preCommitVersion = Number.isInteger(existing.version) && existing.version > 0 ? existing.version - 1 : null;
      const versionMatches = expectedVersion === currentState.version
        || (preCommitVersion !== null && expectedVersion === preCommitVersion);
      const termsMatch = Boolean(lot)
        && typeof mandateHash === 'string' && mandateHash.trim().length > 0
        && typeof lotId === 'string' && lotId === existing.lotId
        && Number.isInteger(units) && units > 0 && units === existing.units
        && Number.isFinite(floor) && floor >= 0
        && Number.isFinite(agreedUnitPrice) && agreedUnitPrice >= floor && agreedUnitPrice <= lot.listUnitPrice
        && requestedPriceCents !== null && existingPriceCents !== null && requestedPriceCents === existingPriceCents
        && requestedTotalCents !== null && existingTotalCents !== null && requestedTotalCents === existingTotalCents
        && versionMatches;
      if (!termsMatch) {
        return {
          ok: false,
          reason: 'A hold with this mandateHash already exists with different terms, floor, or version. Ask for a fresh quote.',
        };
      }
      return {
        ok: true,
        holdCode: existing.holdCode,
        mandateHash: existing.mandateHash,
        newVersion: currentState.version,
        idempotent: true,
      };
    }
    const check = this.checkLotHold({ lotId, units, agreedUnitPrice, mandateHash, expectedVersion, expectedTotalUsd, resolvedFloor });
    if (!check.ok) {
      return check.currentVersion !== undefined
        ? { ok: false, currentVersion: check.currentVersion, reason: check.reason }
        : { ok: false, reason: check.reason };
    }
    const state = this.getState();
    const lot = state.lots.find((candidate) => candidate.lotId === lotId);
    lot.unitsAvailable -= units;
    state.version += 1;
    const holdCode = `HOLD-MP-${shortCode(`${mandateHash}:${lotId}:${state.version}`)}`;
    state.holds.push({
      holdCode,
      lotId,
      units,
      agreedUnitPrice,
      totalUsd: check.totalUsd,
      mandateHash,
      version: state.version,
    });
    this.save(state);
    return { ok: true, holdCode, mandateHash, newVersion: state.version };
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
  return new HubStore(storage);
}

export const store = createStore();
