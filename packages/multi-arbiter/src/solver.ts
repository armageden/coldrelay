import { COLDCHAIN_CATALOG } from './catalog.js';
import type {
  BuyerMandate,
  CarrierQuote,
  CatalogSku,
  CoalitionAllocation,
  CoalitionCandidate,
  RejectionReason,
  SkuId,
  SolveOptions,
  SolverPublicSummary,
  SolverResult,
  SupplierLot,
  SupplierOfferBundle,
  TempBand,
} from './types.js';

/** Buyer bargaining weight. Kept at 1 so buyer vs. active coalition is 1:1. */
export const NASH_ALPHA = 1;

/**
 * Bounded solver limits. A hostile peer payload must fail closed before it can
 * consume unbounded browser time or memory.
 */
export const SOLVER_LIMITS = Object.freeze({
  maxSupplierOffers: 32,
  maxCarrierQuotes: 16,
  maxSplitSizes: 128,
  maxRawCoalitions: 1200,
  maxCandidates: 600,
});

const WEIGHT_TOLERANCE = 1e-6;
const FORBIDDEN_ENTITY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Identifier fields are displayed in receipts and may be shown to an LLM. Keep them
// machine-readable so peer data cannot smuggle instruction text through an id.
const ENTITY_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,63}$/;

function validEntityId(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_ID_PATTERN.test(value) && !FORBIDDEN_ENTITY_KEYS.has(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function resolveCatalog(optionCatalog: unknown): Record<string, CatalogSku> | null {
  const catalog = optionCatalog === undefined ? COLDCHAIN_CATALOG : optionCatalog;
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return null;
  let proto: object | null;
  try {
    proto = Object.getPrototypeOf(catalog);
  } catch {
    return null;
  }
  if (proto !== Object.prototype && proto !== null) return null;
  for (const key of Object.keys(catalog)) {
    if (!validEntityId(key)) return null;
    const entry = (catalog as Record<string, unknown>)[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const spec = entry as Record<string, unknown>;
    if (typeof spec.tempBand !== 'string' || spec.tempBand.trim() === '') return null;
    if (
      typeof spec.maxExcursionHours !== 'number' ||
      !Number.isFinite(spec.maxExcursionHours) ||
      spec.maxExcursionHours <= 0
    ) {
      return null;
    }
    if (
      typeof spec.minRemainingShelfLifeDays !== 'number' ||
      !Number.isFinite(spec.minRemainingShelfLifeDays) ||
      spec.minRemainingShelfLifeDays < 0
    ) {
      return null;
    }
  }
  return catalog as Record<string, CatalogSku>;
}

function compareCandidates(a: CoalitionCandidate, b: CoalitionCandidate): number {
  if (a.nashProduct !== b.nashProduct) return a.nashProduct > b.nashProduct ? -1 : 1;
  if (a.buyerUtility !== b.buyerUtility) return a.buyerUtility > b.buyerUtility ? -1 : 1;
  if (a.totalCostUsd !== b.totalCostUsd) return a.totalCostUsd < b.totalCostUsd ? -1 : 1;
  if (a.effectiveShelfLifeDays !== b.effectiveShelfLifeDays) {
    return a.effectiveShelfLifeDays > b.effectiveShelfLifeDays ? -1 : 1;
  }
  if (a.transitHours !== b.transitHours) return a.transitHours < b.transitHours ? -1 : 1;
  return compareStrings(a.coalitionId, b.coalitionId);
}

/**
 * Deterministic djb2 correlation id for public, non-secret mandate fields.
 *
 * Private `sly_data` (`maxBudgetUsd`, `minRemainingShelfLifeDays`, and preference
 * weights) are intentionally excluded so peers cannot brute-force private limits
 * from the 32-bit hash. Pass an optional per-session `salt` for unlinkability.
 */
export function hashMandate(mandate: BuyerMandate, salt?: string): string {
  const fields: Record<string, unknown> = {
    sku: mandate.sku,
    requiredUnits: mandate.requiredUnits,
    requiredTempBand: mandate.requiredTempBand,
    maxTransitHours: mandate.maxTransitHours,
  };
  if (salt !== undefined) {
    fields.salt = salt;
  }
  const canonical = JSON.stringify(fields);
  let hash = 5381;
  for (let i = 0; i < canonical.length; i += 1) {
    hash = ((hash << 5) + hash + canonical.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function validNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validLotPrices(lot: SupplierLot): boolean {
  const floor = ceilCents(lot.floorUnitPrice);
  const list = floorCents(lot.listUnitPrice);
  return (
    validNonNegativeFinite(lot.floorUnitPrice) &&
    validNonNegativeFinite(lot.listUnitPrice) &&
    Number.isSafeInteger(floor) &&
    Number.isSafeInteger(list) &&
    list >= floor
  );
}

function validCarrierPrices(leg: CarrierQuote): boolean {
  const floor = ceilCents(leg.freightFloorUsd);
  const list = floorCents(leg.freightListUsd);
  return (
    validNonNegativeFinite(leg.freightFloorUsd) &&
    validNonNegativeFinite(leg.freightListUsd) &&
    Number.isSafeInteger(floor) &&
    Number.isSafeInteger(list) &&
    list >= floor
  );
}

function validCarrierHubs(leg: CarrierQuote): boolean {
  if (!Array.isArray(leg.hubsCovered)) return false;
  if (leg.hubsCovered.length !== 1 && leg.hubsCovered.length !== 2) return false;
  if (leg.hubsCovered.some((hub) => !validEntityId(hub))) return false;
  return new Set(leg.hubsCovered).size === leg.hubsCovered.length;
}

/** Ceiling-round a USD amount to integer cents without inflating exact cent literals. */
function ceilCents(usd: number): number {
  const scaled = usd * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) <= 1e-9 && rounded / 100 >= usd) {
    return rounded;
  }
  const ceiled = Math.ceil(scaled - 1e-9);
  return ceiled / 100 >= usd ? ceiled : ceiled + 1;
}

/** Floor-round a USD amount to integer cents without deflating exact cent literals. */
function floorCents(usd: number): number {
  const scaled = usd * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) <= 1e-9 && rounded / 100 <= usd) {
    return rounded;
  }
  const floored = Math.floor(scaled + 1e-9);
  return floored / 100 <= usd ? floored : floored - 1;
}

/** Weights must be finite, non-negative, and sum to 1 within tolerance. */
export function weightsValid(mandate: BuyerMandate): boolean {
  const weights = [mandate.wCost, mandate.wFreshness, mandate.wSpeed, mandate.wThermal];
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    return false;
  }
  const sum = weights.reduce((acc, w) => acc + w, 0);
  return Math.abs(sum - 1) <= WEIGHT_TOLERANCE;
}

interface LotPlan {
  allocations: { lot: SupplierLot; units: number }[];
  ok: boolean;
  /** Lots matching the mandate SKU (regardless of temperature band). */
  skuLots: number;
  /** Lots matching both the mandate SKU and the required temperature band. */
  skuBandLots: number;
  /** Lots matching SKU+band with valid reserve/list prices. */
  validPriceLots: number;
  /** Lots matching SKU+band that failed reserve/list price validation. */
  invalidPriceLots: number;
  /** Of valid-price SKU+band lots, those clearing the shelf-life gate for this leg. */
  eligibleLots: number;
}

type LotComparator = (a: SupplierLot, b: SupplierLot) => number;

const LOT_COMPARATORS: LotComparator[] = [
  (a, b) => a.floorUnitPrice - b.floorUnitPrice,
  (a, b) => (a.floorUnitPrice + a.listUnitPrice) - (b.floorUnitPrice + b.listUnitPrice),
  (a, b) => a.listUnitPrice - b.listUnitPrice,
  (a, b) => b.remainingShelfLifeDays - a.remainingShelfLifeDays,
];

function lotComparators(wCost: number): LotComparator[] {
  const settlementFraction = 1 / (1 + 2 * wCost);
  const settledPrice = (lot: SupplierLot): number =>
    lot.floorUnitPrice + (lot.listUnitPrice - lot.floorUnitPrice) * settlementFraction;
  return [
    ...LOT_COMPARATORS.slice(0, 3),
    (a, b) => settledPrice(a) - settledPrice(b),
    ...LOT_COMPARATORS.slice(3),
  ];
}

function compareLotIds(a: SupplierLot, b: SupplierLot): number {
  return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
}

function allocationKey(allocations: { lot: SupplierLot; units: number }[]): string {
  return allocations
    .map((a) => `${encodeURIComponent(a.lot.pickupHub)}/${encodeURIComponent(a.lot.lotId)}:${a.units}`)
    .sort(compareStrings)
    .join(',');
}

/**
 * Fill `units` from a hub's SKU+band lots using `compare`, drawing only from
 * valid-price, positive-integer-unit lots that clear the shelf-life gate.
 */
function planUnitsWithOrder(
  offers: SupplierLot[],
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  units: number,
  compare: LotComparator,
): LotPlan {
  const skuLots = offers.filter((lot) => lot.sku === sku);
  const skuBandLots = skuLots.filter((lot) => lot.tempBand === band);
  const validPriceLots = skuBandLots.filter(validLotPrices);
  const invalidPriceLots = skuBandLots.length - validPriceLots.length;
  const shelfEligible = validPriceLots.filter(
    (lot) => Number.isFinite(lot.remainingShelfLifeDays) && lot.remainingShelfLifeDays >= minLotShelfDays,
  );
  const allocatable = shelfEligible
    .filter((lot) => Number.isSafeInteger(lot.unitsAvailable) && lot.unitsAvailable > 0)
    .sort((a, b) => compare(a, b) || compareLotIds(a, b));
  const allocations: { lot: SupplierLot; units: number }[] = [];
  let remaining = units;
  for (const lot of allocatable) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.unitsAvailable);
    if (take > 0) {
      allocations.push({ lot, units: take });
      remaining -= take;
    }
  }
  return {
    allocations,
    ok: remaining <= 0,
    skuLots: skuLots.length,
    skuBandLots: skuBandLots.length,
    validPriceLots: validPriceLots.length,
    invalidPriceLots,
    eligibleLots: shelfEligible.length,
  };
}

/** Generate distinct lot plans across reserve, midpoint, settlement, list, and freshness orderings. */
function planUnitsVariants(
  offers: SupplierLot[],
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  units: number,
  wCost: number,
): LotPlan[] {
  const plans: LotPlan[] = [];
  const seen = new Set<string>();
  for (const compare of lotComparators(wCost)) {
    const plan = planUnitsWithOrder(offers, sku, band, minLotShelfDays, units, compare);
    const key = `${plan.ok ? 1 : 0}|${allocationKey(plan.allocations)}`;
    if (!seen.has(key)) {
      seen.add(key);
      plans.push(plan);
    }
  }
  return plans;
}

interface RawCoalition {
  hubs: string[];
  leg: CarrierQuote;
  allocations: { lot: SupplierLot; units: number }[];
  plans: LotPlan[];
}

function orderedAllocatableLots(
  offers: SupplierLot[],
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  compare: LotComparator,
): SupplierLot[] {
  return offers
    .filter(
      (lot) =>
        lot.sku === sku &&
        lot.tempBand === band &&
        validLotPrices(lot) &&
        Number.isFinite(lot.remainingShelfLifeDays) &&
        lot.remainingShelfLifeDays >= minLotShelfDays &&
        Number.isSafeInteger(lot.unitsAvailable) &&
        lot.unitsAvailable > 0,
    )
    .sort((a, b) => compare(a, b) || compareLotIds(a, b));
}

function cumulativeCaps(lots: SupplierLot[]): number[] {
  const sums: number[] = [];
  let running = 0;
  for (const lot of lots) {
    running += lot.unitsAvailable;
    sums.push(running);
  }
  return sums;
}

function lotCostForUnits(lots: SupplierLot[], units: number, priceKey: 'floorUnitPrice' | 'listUnitPrice'): number {
  let remaining = units;
  let cost = 0;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.unitsAvailable);
    cost += take * lot[priceKey];
    remaining -= take;
  }
  return remaining > 0 ? Number.POSITIVE_INFINITY : cost;
}

/**
 * Candidate split sizes: 10% steps, cumulative lot-cap boundaries across
 * reserve/midpoint/settlement/list/freshness orderings, and exact budget boundaries.
 */
interface SplitBudget {
  exceeded: boolean;
}

interface CarrierValidation {
  ok: boolean;
  reason?: RejectionReason;
}

function validateCarrierQuote(leg: CarrierQuote): CarrierValidation {
  if (!leg || typeof leg !== 'object' || !validEntityId(leg.legId) || !validCarrierHubs(leg)) {
    return { ok: false };
  }
  if ((leg.hubsCovered.length === 1 && leg.kind !== 'single')
    || (leg.hubsCovered.length === 2 && leg.kind !== 'consolidated')) {
    return { ok: false, reason: 'INVALID_CARRIER_QUOTE' };
  }
  if (leg.slotsAvailable !== undefined) {
    if (!Number.isSafeInteger(leg.slotsAvailable) || leg.slotsAvailable < 0) {
      return { ok: false, reason: 'INVALID_CARRIER_QUOTE' };
    }
    if (leg.slotsAvailable === 0) {
      return { ok: false, reason: 'CAPACITY_INSUFFICIENT' };
    }
  }
  return { ok: true };
}

function splitSizes(
  offerA: SupplierLot[],
  offerB: SupplierLot[],
  leg: CarrierQuote,
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  total: number,
  maxBudgetUsd: number,
  wCost: number,
  budget: SplitBudget,
): number[] {
  const sizes = new Set<number>();
  for (let step = 1; step < 10; step += 1) {
    const n = Math.round((total * step) / 10);
    if (n > 0 && n < total) sizes.add(n);
  }
  // Small orders are cheap to enumerate exactly; this avoids false infeasibility
  // when the 10% rounding skips the only feasible split.
  if (total <= 32) {
    for (let n = 1; n < total; n += 1) sizes.add(n);
  }

  for (const compare of lotComparators(wCost)) {
    if (budget.exceeded) return [];
    const lotsA = orderedAllocatableLots(offerA, sku, band, minLotShelfDays, compare);
    const lotsB = orderedAllocatableLots(offerB, sku, band, minLotShelfDays, compare);
    const capsA = cumulativeCaps(lotsA);
    const capsB = cumulativeCaps(lotsB);

    const breakpoints = new Set<number>([0, total]);
    for (const cap of capsA) {
      if (cap > 0 && cap < total) {
        sizes.add(cap);
        breakpoints.add(cap);
      }
    }
    for (const cap of capsB) {
      const n = total - cap;
      if (n > 0 && n < total) {
        sizes.add(n);
        breakpoints.add(n);
      }
    }

    const sortedPoints = [...breakpoints].sort((a, b) => a - b);
    for (const [priceKey, freightKey] of [
      ['floorUnitPrice', 'freightFloorUsd'],
      ['listUnitPrice', 'freightListUsd'],
    ] as const) {
      const evalTotal = (unitsA: number): number => {
        const costA = lotCostForUnits(lotsA, unitsA, priceKey);
        const costB = lotCostForUnits(lotsB, total - unitsA, priceKey);
        return costA + costB + leg[freightKey];
      };
      for (let i = 0; i + 1 < sortedPoints.length; i += 1) {
        const uLo = sortedPoints[i];
        const uHi = sortedPoints[i + 1];
        const cLo = evalTotal(uLo);
        const cHi = evalTotal(uHi);
        if (!Number.isFinite(cLo) || !Number.isFinite(cHi) || cLo === cHi) continue;
        if ((cLo - maxBudgetUsd) * (cHi - maxBudgetUsd) <= 0) {
          const exact = uLo + ((maxBudgetUsd - cLo) * (uHi - uLo)) / (cHi - cLo);
          for (const candidate of [Math.floor(exact) - 1, Math.floor(exact), Math.ceil(exact)]) {
            if (candidate > 0 && candidate < total) sizes.add(candidate);
          }
        }
      }
    }
    if (sizes.size > SOLVER_LIMITS.maxSplitSizes) {
      budget.exceeded = true;
      return [];
    }
  }

  return [...sizes].sort((a, b) => a - b);
}

interface RawCoalitionBuild {
  raws: RawCoalition[];
  earlyRejections: RejectionReason[];
  exceeded: boolean;
}

function buildRawCoalitions(
  mandate: BuyerMandate,
  suppliers: SupplierOfferBundle[],
  carriers: CarrierQuote[],
  budget: SplitBudget,
): RawCoalitionBuild {
  const byHub = new Map<string, SupplierOfferBundle>();
  const offerVersionsByHub = new Map<string, Map<string, number>>();
  for (const supplier of suppliers) {
    if (!supplier || !validEntityId(supplier.hubId) || !validEntityId(supplier.pickupHub) || !Array.isArray(supplier.offers)) continue;
    const supplierVersion = Number.isInteger(supplier.version) && supplier.version! >= 0 ? supplier.version! : 0;
    const offersById = new Map<string, SupplierLot>();
    for (const offer of supplier.offers) {
      if (!offer || !validEntityId(offer.lotId) || !validEntityId(offer.pickupHub) || offer.pickupHub !== supplier.pickupHub) continue;
      const identity = `${offer.pickupHub}\u0000${offer.lotId}`;
      if (!offersById.has(identity)) offersById.set(identity, offer);
    }
    const offers = [...offersById.values()];
    const identityOf = (offer: SupplierLot): string => `${offer.pickupHub}\u0000${offer.lotId}`;
    const existing = byHub.get(supplier.pickupHub);
    if (!existing) {
      byHub.set(supplier.pickupHub, { ...supplier, offers });
      offerVersionsByHub.set(supplier.pickupHub, new Map(offers.map((offer) => [identityOf(offer), supplierVersion])));
      continue;
    }
    const existingVersion = Number.isInteger(existing.version) && existing.version! >= 0 ? existing.version! : 0;
    const mergedOffers = new Map(existing.offers.map((offer) => [identityOf(offer), offer]));
    const offerVersions = offerVersionsByHub.get(supplier.pickupHub)!;
    for (const offer of offers) {
      const previousVersion = offerVersions.get(identityOf(offer));
      if (previousVersion === undefined || supplierVersion > previousVersion) {
        mergedOffers.set(identityOf(offer), offer);
        offerVersions.set(identityOf(offer), supplierVersion);
      }
    }
    byHub.set(supplier.pickupHub, {
      ...(supplierVersion > existingVersion ? supplier : existing),
      version: Math.max(existingVersion, supplierVersion),
      offers: [...mergedOffers.values()],
    });
  }
  const raws: RawCoalition[] = [];
  const earlyRejections: RejectionReason[] = [];
  const addEarlyRejection = (reason: RejectionReason): void => {
    if (!earlyRejections.includes(reason)) earlyRejections.push(reason);
  };
  const seenCoalitions = new Set<string>();
  const pushRaw = (raw: RawCoalition, id: string): boolean => {
    if (seenCoalitions.has(id)) return true;
    if (raws.length >= SOLVER_LIMITS.maxRawCoalitions) {
      budget.exceeded = true;
      return false;
    }
    seenCoalitions.add(id);
    raws.push(raw);
    return true;
  };

  for (const leg of carriers) {
    if (budget.exceeded) break;
    const carrierCheck = validateCarrierQuote(leg);
    if (!carrierCheck.ok) {
      if (carrierCheck.reason) addEarlyRejection(carrierCheck.reason);
      continue;
    }
    if (!Array.isArray(leg.tempBandSupported) || !leg.tempBandSupported.includes(mandate.requiredTempBand)) {
      addEarlyRejection('THERMAL_BAND_MISMATCH');
      continue;
    }
    if (!validCarrierPrices(leg)) {
      addEarlyRejection('INVALID_RESERVE_FLOOR');
      continue;
    }
    if (!Number.isFinite(leg.transitHours) || leg.transitHours < 0 || leg.transitHours > mandate.maxTransitHours) {
      addEarlyRejection('TRANSIT_EXCEEDED');
      continue;
    }

    const minLotShelfDays = mandate.minRemainingShelfLifeDays + Math.ceil(leg.transitHours / 24);
    if (leg.hubsCovered.length === 1) {
      const hub = leg.hubsCovered[0];
      const supplier = byHub.get(hub);
      if (!supplier) continue;
      for (const plan of planUnitsVariants(
        supplier.offers,
        mandate.sku,
        mandate.requiredTempBand,
        minLotShelfDays,
        mandate.requiredUnits,
        mandate.wCost,
      )) {
        const raw: RawCoalition = { hubs: [hub], leg, allocations: plan.allocations, plans: [plan] };
        const id = `${plan.ok ? 1 : 0}|${coalitionId(raw)}`;
        if (!pushRaw(raw, id)) break;
      }
    } else if (leg.hubsCovered.length === 2) {
      const [hubA, hubB] = leg.hubsCovered;
      const supplierA = byHub.get(hubA);
      const supplierB = byHub.get(hubB);
      if (!supplierA || !supplierB) continue;
      for (const unitsA of splitSizes(
        supplierA.offers,
        supplierB.offers,
        leg,
        mandate.sku,
        mandate.requiredTempBand,
        minLotShelfDays,
        mandate.requiredUnits,
        mandate.maxBudgetUsd,
        mandate.wCost,
        budget,
      )) {
        if (budget.exceeded) break;
        const unitsB = mandate.requiredUnits - unitsA;
        const plansA = planUnitsVariants(
          supplierA.offers,
          mandate.sku,
          mandate.requiredTempBand,
          minLotShelfDays,
          unitsA,
          mandate.wCost,
        );
        const plansB = planUnitsVariants(
          supplierB.offers,
          mandate.sku,
          mandate.requiredTempBand,
          minLotShelfDays,
          unitsB,
          mandate.wCost,
        );
        for (const planA of plansA) {
          for (const planB of plansB) {
            const raw: RawCoalition = {
              hubs: [hubA, hubB],
              leg,
              allocations: [...planA.allocations, ...planB.allocations],
              plans: [planA, planB],
            };
            const id = `${planA.ok && planB.ok ? 1 : 0}|${coalitionId(raw)}`;
            if (!pushRaw(raw, id)) break;
          }
          if (budget.exceeded) break;
        }
        if (budget.exceeded) break;
      }
    }
  }
  return { raws, earlyRejections, exceeded: budget.exceeded };
}

interface Core {
  hubs: string[];
  leg: CarrierQuote;
  allocations: { lot: SupplierLot; units: number }[];
  coalitionId: string;
  floorTotal: number;
  listTotal: number;
  /** List ceiling minus reserve floor in exact integer cents; 0 means cent-zero spread. */
  centSpread: number;
  effectiveShelfLifeDays: number;
  transitHours: number;
  thermalSafetyMarginHours: number;
}

function coalitionId(raw: RawCoalition): string {
  const lots = raw.allocations
    .map((a) => `${encodeURIComponent(a.lot.pickupHub)}/${encodeURIComponent(a.lot.lotId)}:${a.units}`)
    .sort(compareStrings)
    .join(',');
  return `${raw.leg.legId}|${raw.hubs.slice().sort(compareStrings).join('+')}|${lots}`;
}

/** The cent-representable reserve total below which no settled price may go. */
function centFloorCents(raw: RawCoalition): number {
  let totalCents = ceilCents(raw.leg.freightFloorUsd);
  if (!Number.isSafeInteger(totalCents)) return Infinity;
  for (const allocation of raw.allocations) {
    const lineCents = ceilCents(allocation.lot.floorUnitPrice) * allocation.units;
    if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(totalCents + lineCents)) return Infinity;
    totalCents += lineCents;
  }
  return totalCents;
}

function centFloorTotal(raw: RawCoalition): number {
  return centFloorCents(raw) / 100;
}

/** The cent-representable list ceiling for the same coalition. */
function centListCents(raw: RawCoalition): number {
  let totalCents = floorCents(raw.leg.freightListUsd);
  if (!Number.isSafeInteger(totalCents)) return Infinity;
  for (const allocation of raw.allocations) {
    const lineCents = floorCents(allocation.lot.listUnitPrice) * allocation.units;
    if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(totalCents + lineCents)) return Infinity;
    totalCents += lineCents;
  }
  return totalCents;
}

/**
 * Solve the buyer mandate against supplier offers and carrier quotes.
 *
 * Enumerates solo and split coalitions, applies four fail-closed hard gates,
 * settles prices via a cost-weighted (2·wCost):1 bilateral split and ranks
 * coalitions via 1:1 equal-power Nash bargaining, extracts the 4D
 * non-dominated Pareto frontier, and returns the Nash-optimal winner.
 */
export function solveCoalitions(
  mandate: BuyerMandate,
  suppliers: SupplierOfferBundle[],
  carriers: CarrierQuote[],
  options?: SolveOptions,
): SolverResult {
  const mandateHash = hashMandate(mandate);

  if (!Number.isSafeInteger(mandate.requiredUnits) || mandate.requiredUnits <= 0) {
    return infeasibleResult(mandateHash, ['CAPACITY_INSUFFICIENT']);
  }
  if (!Number.isFinite(mandate.maxBudgetUsd) || mandate.maxBudgetUsd <= 0) {
    return infeasibleResult(mandateHash, ['BUDGET_INSUFFICIENT']);
  }
  if (!Number.isFinite(mandate.maxTransitHours) || mandate.maxTransitHours < 0) {
    return infeasibleResult(mandateHash, ['TRANSIT_EXCEEDED']);
  }
  if (!Number.isFinite(mandate.minRemainingShelfLifeDays) || mandate.minRemainingShelfLifeDays < 0) {
    return infeasibleResult(mandateHash, ['SHELF_LIFE_EXPIRED']);
  }
  if (!weightsValid(mandate)) {
    return infeasibleResult(mandateHash, ['INVALID_WEIGHTS']);
  }
  const opts = options && typeof options === 'object' ? options : {};
  const catalog = resolveCatalog(opts.catalog);
  if (!catalog) {
    return infeasibleResult(mandateHash, ['INPUT_LIMIT_EXCEEDED']);
  }
  if (!validEntityId(mandate.sku) || !Object.hasOwn(catalog, mandate.sku)) {
    return infeasibleResult(mandateHash, ['THERMAL_BAND_MISMATCH']);
  }
  const sku: CatalogSku = catalog[mandate.sku];
  if (typeof mandate.requiredTempBand !== 'string' || mandate.requiredTempBand.trim() === '' || mandate.requiredTempBand !== sku.tempBand) {
    return infeasibleResult(mandateHash, ['THERMAL_BAND_MISMATCH']);
  }

  if (!Array.isArray(suppliers) || !Array.isArray(carriers)) {
    return infeasibleResult(mandateHash, ['INPUT_LIMIT_EXCEEDED']);
  }
  const totalOfferCount = suppliers.reduce(
    (total, supplier) => total + (supplier && Array.isArray(supplier.offers) ? supplier.offers.length : 0),
    0,
  );
  if (totalOfferCount > SOLVER_LIMITS.maxSupplierOffers || carriers.length > SOLVER_LIMITS.maxCarrierQuotes) {
    return infeasibleResult(mandateHash, ['INPUT_LIMIT_EXCEEDED']);
  }

  const rejections: RejectionReason[] = [];
  const addRejection = (reason: RejectionReason): void => {
    if (!rejections.includes(reason)) rejections.push(reason);
  };

  const splitBudget: SplitBudget = { exceeded: false };
  const built = buildRawCoalitions(mandate, suppliers, carriers, splitBudget);
  if (built.exceeded) {
    return infeasibleResult(mandateHash, ['INPUT_LIMIT_EXCEEDED']);
  }
  for (const reason of built.earlyRejections) {
    addRejection(reason);
  }

  const cores: Core[] = [];
  for (const raw of built.raws) {
    if (!raw.plans.every((plan) => plan.ok)) {
      // Diagnose only the failing plans: a valid Hub A plan must not mask Hub B's
      // shelf-life or thermal-band rejection as a generic capacity shortfall.
      const failing = raw.plans.filter((plan) => !plan.ok);
      const anySku = failing.some((plan) => plan.skuLots > 0);
      const anySkuBand = failing.some((plan) => plan.skuBandLots > 0);
      const anyInvalidPrice = failing.some((plan) => plan.invalidPriceLots > 0);
      const anyValidPrice = failing.some((plan) => plan.validPriceLots > 0);
      const anyEligible = failing.some((plan) => plan.eligibleLots > 0);
      if (anyInvalidPrice && !anyValidPrice) {
        addRejection('INVALID_RESERVE_FLOOR');
      } else if (!anySku) {
        addRejection('CAPACITY_INSUFFICIENT');
      } else if (!anySkuBand) {
        addRejection('THERMAL_BAND_MISMATCH');
      } else if (anyInvalidPrice && !anyEligible) {
        addRejection('INVALID_RESERVE_FLOOR');
      } else if (!anyEligible) {
        addRejection('SHELF_LIFE_EXPIRED');
      } else {
        if (anyInvalidPrice) addRejection('INVALID_RESERVE_FLOOR');
        addRejection('CAPACITY_INSUFFICIENT');
      }
      continue;
    }
    if (!Number.isFinite(raw.leg.predictedExcursionHours) || raw.leg.predictedExcursionHours < 0 || raw.leg.predictedExcursionHours > sku.maxExcursionHours) {
      addRejection('EXCURSION_EXCEEDED');
      continue;
    }
    const transitHours = raw.leg.transitHours;
    const minLotShelf = Math.min(...raw.allocations.map((a) => a.lot.remainingShelfLifeDays));
    const effectiveShelfLifeDays = minLotShelf - Math.ceil(transitHours / 24);
    if (effectiveShelfLifeDays < mandate.minRemainingShelfLifeDays) {
      addRejection('SHELF_LIFE_EXPIRED');
      continue;
    }
    const floorTotal =
      raw.allocations.reduce((sum, a) => sum + a.lot.floorUnitPrice * a.units, 0) +
      raw.leg.freightFloorUsd;
    if (floorTotal > mandate.maxBudgetUsd || centFloorTotal(raw) > mandate.maxBudgetUsd) {
      addRejection('BUDGET_INSUFFICIENT');
      continue;
    }
    const listTotal =
      raw.allocations.reduce((sum, a) => sum + a.lot.listUnitPrice * a.units, 0) +
      raw.leg.freightListUsd;
    const centSpread = centListCents(raw) - centFloorCents(raw);
    if (!Number.isSafeInteger(centSpread) || centSpread < 0) {
      addRejection('INVALID_RESERVE_FLOOR');
      continue;
    }
    cores.push({
      hubs: raw.hubs,
      leg: raw.leg,
      allocations: raw.allocations,
      coalitionId: coalitionId(raw),
      floorTotal,
      listTotal,
      centSpread,
      effectiveShelfLifeDays,
      transitHours,
      thermalSafetyMarginHours: Math.round((sku.maxExcursionHours - raw.leg.predictedExcursionHours) * 100) / 100,
    });
  }

  if (cores.length > SOLVER_LIMITS.maxCandidates) {
    return infeasibleResult(mandateHash, ['INPUT_LIMIT_EXCEEDED']);
  }
  if (cores.length === 0) {
    if (rejections.length === 0) addRejection('CAPACITY_INSUFFICIENT');
    return infeasibleResult(mandateHash, rejections);
  }

  // maxShelf is unchanged by dominated candidates, but can change when non-winning
  // Pareto candidates are added; this is not full Nash IIA.
  const maxShelf = Math.max(...cores.map((c) => c.effectiveShelfLifeDays));
  const denom = Math.max(mandate.maxBudgetUsd, 1e-9);

  const candidates: CoalitionCandidate[] = [];
  for (const core of cores) {
    const candidate = settle(mandate, sku, core, maxShelf, denom);
    if (candidate) candidates.push(candidate);
    else addRejection('BUDGET_INSUFFICIENT');
  }
  candidates.sort((a, b) => compareStrings(a.coalitionId, b.coalitionId));

  if (candidates.length === 0) {
    return infeasibleResult(mandateHash, rejections);
  }

  const paretoFrontier = candidates.filter(
    (candidate) =>
      !candidates.some((other) => other !== candidate && dominates(other, candidate)),
  );
  for (const candidate of candidates) {
    candidate.dominated = !paretoFrontier.includes(candidate);
  }

  let nashWinner: CoalitionCandidate | null = null;
  for (const candidate of paretoFrontier) {
    if (nashWinner === null || compareCandidates(candidate, nashWinner) < 0) {
      nashWinner = candidate;
    }
  }

  return {
    mandateHash,
    feasible: candidates.length > 0,
    rejections,
    candidates,
    paretoFrontier,
    nashWinner,
    publicSummary: summarize(nashWinner, rejections),
  };
}

interface PriceLines {
  allocations: CoalitionAllocation[];
  agreedFreightUsd: number;
  totalCostUsd: number;
}

/** Round each price line independently with ceiling-rounded reserve floors, then sum exact integer cents. */
function centPriceLines(core: Core, surplus: number): PriceLines | null {
  const allocationLines = [];
  const minFreightCents = ceilCents(core.leg.freightFloorUsd);
  const rawFreightCents = Math.round(
    (core.leg.freightFloorUsd + (core.leg.freightListUsd - core.leg.freightFloorUsd) * surplus) * 100,
  );
  const maxFreightCents = floorCents(core.leg.freightListUsd);
  const freightCents = Math.min(maxFreightCents, Math.max(minFreightCents, rawFreightCents));
  if (![minFreightCents, rawFreightCents, maxFreightCents, freightCents].every(Number.isSafeInteger)) return null;
  let totalCents = freightCents;

  for (const allocation of core.allocations) {
    const minUnitCents = ceilCents(allocation.lot.floorUnitPrice);
    const rawUnitCents = Math.round(
      (allocation.lot.floorUnitPrice
        + (allocation.lot.listUnitPrice - allocation.lot.floorUnitPrice) * surplus) * 100,
    );
    const maxUnitCents = floorCents(allocation.lot.listUnitPrice);
    const unitPriceCents = Math.min(maxUnitCents, Math.max(minUnitCents, rawUnitCents));
    const lineCents = unitPriceCents * allocation.units;
    if (![minUnitCents, rawUnitCents, maxUnitCents, unitPriceCents, lineCents, totalCents + lineCents].every(Number.isSafeInteger)) return null;
    totalCents += lineCents;
    allocationLines.push({
      units: allocation.units,
      unitPriceCents,
      allocation: {
        lotId: allocation.lot.lotId,
        hubId: allocation.lot.pickupHub,
        units: allocation.units,
        listUnitPrice: allocation.lot.listUnitPrice,
        floorUnitPrice: allocation.lot.floorUnitPrice,
        agreedUnitPrice: unitPriceCents / 100,
      },
    });
  }
  return {
    allocations: allocationLines.map((line) => line.allocation),
    agreedFreightUsd: freightCents / 100,
    totalCostUsd: totalCents / 100,
  };
}

/**
 * Independent cent rounding can push the ideal continuous settlement a few
 * cents over budget. In that case lower the common surplus fraction instead of
 * clamping only the displayed total, so line items and `totalCostUsd` agree.
 */
function pricesWithinBudget(core: Core, surplus: number, maxBudgetUsd: number): { lines: PriceLines | null } {
  const initial = centPriceLines(core, surplus);
  if (initial && initial.totalCostUsd <= maxBudgetUsd) return { lines: initial };

  let low = 0;
  let high = surplus;
  const bestAtFloor = centPriceLines(core, 0);
  if (!bestAtFloor || bestAtFloor.totalCostUsd > maxBudgetUsd) return { lines: null };
  let best = bestAtFloor;
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const mid = (low + high) / 2;
    const lines = centPriceLines(core, mid);
    if (lines && lines.totalCostUsd <= maxBudgetUsd) {
      low = mid;
      best = lines;
    } else {
      high = mid;
    }
  }
  return { lines: best };
}

function settle(
  mandate: BuyerMandate,
  sku: CatalogSku,
  core: Core,
  maxShelf: number,
  denom: number,
): CoalitionCandidate | null {
  const spread = core.listTotal - core.floorTotal;
  const uFresh =
    maxShelf > mandate.minRemainingShelfLifeDays
      ? clamp(
          (core.effectiveShelfLifeDays - mandate.minRemainingShelfLifeDays) /
            (maxShelf - mandate.minRemainingShelfLifeDays),
          0,
          1,
        )
      : 1;
  const uSpeed =
    mandate.maxTransitHours > 0
      ? clamp((mandate.maxTransitHours - core.transitHours) / mandate.maxTransitHours, 0, 1)
      : 1;
  const uThermal =
    sku.maxExcursionHours > 0
      ? clamp(core.thermalSafetyMarginHours / sku.maxExcursionHours, 0, 1)
      : 1;
  const fixedUtility =
    mandate.wFreshness * uFresh + mandate.wSpeed * uSpeed + mandate.wThermal * uThermal;

  let targetSurplus = 0;
  if (core.centSpread > 0) {
    const maxSurplus =
      core.listTotal > mandate.maxBudgetUsd
        ? clamp((mandate.maxBudgetUsd - core.floorTotal) / spread, 0, 1)
        : 1;
    targetSurplus = maxSurplus > 0 ? maxSurplus / (1 + 2 * mandate.wCost) : 0;
  } else if (core.floorTotal < mandate.maxBudgetUsd) {
    targetSurplus = 1 / (1 + 2 * mandate.wCost);
  }

  const pricing = pricesWithinBudget(core, targetSurplus, mandate.maxBudgetUsd);
  if (!pricing.lines) return null;
  const { allocations, agreedFreightUsd, totalCostUsd } = pricing.lines;

  const activeCoalitionParties = core.hubs.length + 1;
  const betaK = 1 / activeCoalitionParties;
  const uCost = clamp((mandate.maxBudgetUsd - totalCostUsd) / denom, 0, 1);
  const buyerUtility = fixedUtility + mandate.wCost * uCost;
  // Zero-spread offers receive their firm ask: use the full split surplus when
  // there is budget headroom, and zero at the exact budget boundary.
  const surplus = core.centSpread > 0
    ? Math.min(targetSurplus, clamp((totalCostUsd - core.floorTotal) / spread, 0, 1))
    : (core.floorTotal < mandate.maxBudgetUsd ? targetSurplus : 0);
  const partyUtilities = new Array<number>(activeCoalitionParties).fill(surplus);
  const partyProduct = surplus;
  const nashProduct = Math.pow(buyerUtility, NASH_ALPHA) * partyProduct;

  return {
    coalitionId: core.coalitionId,
    hubs: core.hubs,
    legId: core.leg.legId,
    allocations,
    agreedFreightUsd,
    totalCostUsd,
    effectiveShelfLifeDays: core.effectiveShelfLifeDays,
    transitHours: core.transitHours,
    thermalSafetyMarginHours: core.thermalSafetyMarginHours,
    nashProduct,
    buyerUtility,
    partyUtilities,
    surplus,
    alpha: NASH_ALPHA,
    betaK,
    activeCoalitionParties,
    dominated: false,
  };
}

/** Pareto dominance over (cost↓, shelf↑, transit↓, thermal margin↑). */
function dominates(a: CoalitionCandidate, b: CoalitionCandidate): boolean {
  const noWorse =
    a.totalCostUsd <= b.totalCostUsd &&
    a.effectiveShelfLifeDays >= b.effectiveShelfLifeDays &&
    a.transitHours <= b.transitHours &&
    a.thermalSafetyMarginHours >= b.thermalSafetyMarginHours;
  const strictlyBetter =
    a.totalCostUsd < b.totalCostUsd ||
    a.effectiveShelfLifeDays > b.effectiveShelfLifeDays ||
    a.transitHours < b.transitHours ||
    a.thermalSafetyMarginHours > b.thermalSafetyMarginHours;
  return noWorse && strictlyBetter;
}

function summarize(
  winner: CoalitionCandidate | null,
  rejections: RejectionReason[],
): SolverPublicSummary {
  const unitsByHub: Record<string, number> = {};
  if (winner) {
    for (const allocation of winner.allocations) {
      const currentUnits = Object.hasOwn(unitsByHub, allocation.hubId) ? unitsByHub[allocation.hubId] : 0;
      unitsByHub[allocation.hubId] = currentUnits + allocation.units;
    }
  }
  const totalUnits = Object.values(unitsByHub).reduce((sum, units) => sum + units, 0);
  return {
    coalitionId: winner ? winner.coalitionId : '',
    hubs: winner ? winner.hubs : [],
    legId: winner ? winner.legId : '',
    unitsByHub,
    totalUnits,
    totalCostUsd: winner ? winner.totalCostUsd : 0,
    effectiveShelfLifeDays: winner ? winner.effectiveShelfLifeDays : 0,
    transitHours: winner ? winner.transitHours : 0,
    thermalSafetyMarginHours: winner ? winner.thermalSafetyMarginHours : 0,
    nashProduct: winner ? winner.nashProduct : 0,
    rejections,
  };
}

function infeasibleResult(mandateHash: string, rejections: RejectionReason[]): SolverResult {
  return {
    mandateHash,
    feasible: false,
    rejections,
    candidates: [],
    paretoFrontier: [],
    nashWinner: null,
    publicSummary: summarize(null, rejections),
  };
}
