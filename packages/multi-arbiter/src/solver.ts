import { COLDCHAIN_CATALOG } from './catalog.js';
import type {
  BuyerMandate,
  CarrierQuote,
  CatalogSku,
  CoalitionAllocation,
  CoalitionCandidate,
  RejectionReason,
  SkuId,
  SolverPublicSummary,
  SolverResult,
  SupplierLot,
  SupplierOfferBundle,
  TempBand,
} from './types.js';

/** Buyer bargaining weight. Kept at 1 so buyer vs. active coalition is 1:1. */
export const NASH_ALPHA = 1;

const WEIGHT_TOLERANCE = 1e-6;

/** Deterministic djb2 hash of the (private) mandate, used as a stable id. */
export function hashMandate(mandate: BuyerMandate): string {
  const canonical = JSON.stringify({
    sku: mandate.sku,
    requiredUnits: mandate.requiredUnits,
    requiredTempBand: mandate.requiredTempBand,
    maxBudgetUsd: mandate.maxBudgetUsd,
    minRemainingShelfLifeDays: mandate.minRemainingShelfLifeDays,
    maxTransitHours: mandate.maxTransitHours,
    wCost: mandate.wCost,
    wFreshness: mandate.wFreshness,
    wSpeed: mandate.wSpeed,
    wThermal: mandate.wThermal,
  });
  let hash = 5381;
  for (let i = 0; i < canonical.length; i += 1) {
    hash = ((hash << 5) + hash + canonical.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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
  /** Lots matching both the mandate SKU and the required temperature band. */
  skuBandLots: number;
  /** Of those, lots that already clear the shelf-life threshold for this leg. */
  eligibleLots: number;
}

/**
 * Fill `units` from a hub's SKU+band lots, cheapest reserve-floor first, using
 * only lots that already clear the shelf-life gate for this leg's transit time.
 */
function planUnits(
  offers: SupplierLot[],
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  units: number,
): LotPlan {
  const skuBandLots = offers.filter((lot) => lot.sku === sku && lot.tempBand === band);
  const eligible = skuBandLots
    .filter((lot) => lot.remainingShelfLifeDays >= minLotShelfDays)
    .sort((a, b) => a.floorUnitPrice - b.floorUnitPrice || (a.lotId < b.lotId ? -1 : 1));
  const allocations: { lot: SupplierLot; units: number }[] = [];
  let remaining = units;
  for (const lot of eligible) {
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
    skuBandLots: skuBandLots.length,
    eligibleLots: eligible.length,
  };
}

interface RawCoalition {
  hubs: string[];
  leg: CarrierQuote;
  allocations: { lot: SupplierLot; units: number }[];
  plans: LotPlan[];
}

/** Candidate split sizes: 10% steps plus exact cumulative lot-cap boundaries. */
function splitSizes(
  offerA: SupplierLot[],
  offerB: SupplierLot[],
  sku: SkuId,
  band: TempBand,
  minLotShelfDays: number,
  total: number,
): number[] {
  const sizes = new Set<number>();
  for (let step = 1; step < 10; step += 1) {
    const n = Math.round((total * step) / 10);
    if (n > 0 && n < total) sizes.add(n);
  }
  const cumulative = (offers: SupplierLot[]): number[] => {
    const usable = offers
      .filter(
        (lot) =>
          lot.sku === sku &&
          lot.tempBand === band &&
          lot.remainingShelfLifeDays >= minLotShelfDays,
      )
      .sort((a, b) => a.floorUnitPrice - b.floorUnitPrice || (a.lotId < b.lotId ? -1 : 1));
    const sums: number[] = [];
    let running = 0;
    for (const lot of usable) {
      running += lot.unitsAvailable;
      sums.push(running);
    }
    return sums;
  };
  for (const cap of cumulative(offerA)) {
    if (cap > 0 && cap < total) sizes.add(cap);
  }
  for (const cap of cumulative(offerB)) {
    const n = total - cap;
    if (n > 0 && n < total) sizes.add(n);
  }
  return [...sizes].sort((a, b) => a - b);
}

function buildRawCoalitions(
  mandate: BuyerMandate,
  suppliers: SupplierOfferBundle[],
  carriers: CarrierQuote[],
): RawCoalition[] {
  const byHub = new Map<string, SupplierOfferBundle>();
  for (const supplier of suppliers) {
    byHub.set(supplier.pickupHub, supplier);
  }
  const raws: RawCoalition[] = [];
  for (const leg of carriers) {
    if (leg.transitHours > mandate.maxTransitHours) continue;
    const minLotShelfDays = mandate.minRemainingShelfLifeDays + Math.ceil(leg.transitHours / 24);
    if (leg.hubsCovered.length === 1) {
      const hub = leg.hubsCovered[0];
      const supplier = byHub.get(hub);
      if (!supplier) continue;
      const plan = planUnits(
        supplier.offers,
        mandate.sku,
        mandate.requiredTempBand,
        minLotShelfDays,
        mandate.requiredUnits,
      );
      raws.push({ hubs: [hub], leg, allocations: plan.allocations, plans: [plan] });
    } else if (leg.hubsCovered.length === 2) {
      const [hubA, hubB] = leg.hubsCovered;
      const supplierA = byHub.get(hubA);
      const supplierB = byHub.get(hubB);
      if (!supplierA || !supplierB) continue;
      for (const unitsA of splitSizes(
        supplierA.offers,
        supplierB.offers,
        mandate.sku,
        mandate.requiredTempBand,
        minLotShelfDays,
        mandate.requiredUnits,
      )) {
        const unitsB = mandate.requiredUnits - unitsA;
        const planA = planUnits(
          supplierA.offers,
          mandate.sku,
          mandate.requiredTempBand,
          minLotShelfDays,
          unitsA,
        );
        const planB = planUnits(
          supplierB.offers,
          mandate.sku,
          mandate.requiredTempBand,
          minLotShelfDays,
          unitsB,
        );
        raws.push({
          hubs: [hubA, hubB],
          leg,
          allocations: [...planA.allocations, ...planB.allocations],
          plans: [planA, planB],
        });
      }
    }
  }
  return raws;
}

interface Core {
  hubs: string[];
  leg: CarrierQuote;
  allocations: { lot: SupplierLot; units: number }[];
  coalitionId: string;
  floorTotal: number;
  listTotal: number;
  effectiveShelfLifeDays: number;
  transitHours: number;
  thermalSafetyMarginHours: number;
}

function coalitionId(raw: RawCoalition): string {
  const lots = raw.allocations
    .map((a) => `${a.lot.lotId}:${a.units}`)
    .sort()
    .join(',');
  return `${raw.leg.legId}|${raw.hubs.slice().sort().join('+')}|${lots}`;
}

/**
 * Solve the buyer mandate against supplier offers and carrier quotes.
 *
 * Enumerates solo and split coalitions, applies four fail-closed hard gates,
 * settles each feasible coalition via 1:1 Nash bargaining, extracts the 4D
 * non-dominated Pareto frontier, and returns the Nash-optimal winner.
 */
export function solveCoalitions(
  mandate: BuyerMandate,
  suppliers: SupplierOfferBundle[],
  carriers: CarrierQuote[],
): SolverResult {
  const mandateHash = hashMandate(mandate);
  const sku: CatalogSku | undefined = COLDCHAIN_CATALOG[mandate.sku];

  if (!Number.isInteger(mandate.requiredUnits) || mandate.requiredUnits <= 0) {
    return infeasibleResult(mandateHash, ['CAPACITY_INSUFFICIENT']);
  }
  if (!Number.isFinite(mandate.maxBudgetUsd) || mandate.maxBudgetUsd <= 0) {
    return infeasibleResult(mandateHash, ['BUDGET_INSUFFICIENT']);
  }
  if (!weightsValid(mandate)) {
    return infeasibleResult(mandateHash, ['INVALID_WEIGHTS']);
  }
  if (!sku) {
    return infeasibleResult(mandateHash, ['THERMAL_BAND_MISMATCH']);
  }

  const rejections: RejectionReason[] = [];
  const addRejection = (reason: RejectionReason): void => {
    if (!rejections.includes(reason)) rejections.push(reason);
  };

  const cores: Core[] = [];
  for (const raw of buildRawCoalitions(mandate, suppliers, carriers)) {
    if (!raw.leg.tempBandSupported.includes(mandate.requiredTempBand)) {
      addRejection('THERMAL_BAND_MISMATCH');
      continue;
    }
    if (!raw.plans.every((plan) => plan.ok)) {
      const anySkuBand = raw.plans.some((plan) => plan.skuBandLots > 0);
      const anyEligible = raw.plans.some((plan) => plan.eligibleLots > 0);
      if (!anySkuBand) {
        addRejection('THERMAL_BAND_MISMATCH');
      } else if (!anyEligible) {
        addRejection('SHELF_LIFE_EXPIRED');
      } else {
        addRejection('CAPACITY_INSUFFICIENT');
      }
      continue;
    }
    if (raw.leg.predictedExcursionHours > sku.maxExcursionHours) {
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
    if (floorTotal > mandate.maxBudgetUsd) {
      addRejection('BUDGET_INSUFFICIENT');
      continue;
    }
    const listTotal =
      raw.allocations.reduce((sum, a) => sum + a.lot.listUnitPrice * a.units, 0) +
      raw.leg.freightListUsd;
    cores.push({
      hubs: raw.hubs,
      leg: raw.leg,
      allocations: raw.allocations,
      coalitionId: coalitionId(raw),
      floorTotal,
      listTotal,
      effectiveShelfLifeDays,
      transitHours,
      thermalSafetyMarginHours: sku.maxExcursionHours - raw.leg.predictedExcursionHours,
    });
  }

  if (cores.length === 0) {
    return infeasibleResult(mandateHash, rejections);
  }

  const minFloor = Math.min(...cores.map((c) => c.floorTotal));
  const maxShelf = Math.max(...cores.map((c) => c.effectiveShelfLifeDays));
  const denom = Math.max(mandate.maxBudgetUsd - minFloor, 1e-9);

  const candidates = cores
    .map((core) => settle(mandate, sku, core, minFloor, maxShelf, denom))
    .sort((a, b) => (a.coalitionId < b.coalitionId ? -1 : 1));

  const paretoFrontier = candidates.filter(
    (candidate) =>
      !candidates.some((other) => other !== candidate && dominates(other, candidate)),
  );
  for (const candidate of candidates) {
    candidate.dominated = !paretoFrontier.includes(candidate);
  }

  let nashWinner: CoalitionCandidate | null = null;
  for (const candidate of paretoFrontier) {
    if (
      nashWinner === null ||
      candidate.nashProduct > nashWinner.nashProduct ||
      (candidate.nashProduct === nashWinner.nashProduct &&
        candidate.coalitionId < nashWinner.coalitionId)
    ) {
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

function settle(
  mandate: BuyerMandate,
  sku: CatalogSku,
  core: Core,
  minFloor: number,
  maxShelf: number,
  denom: number,
): CoalitionCandidate {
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

  let maxSurplus = 1;
  if (spread > 0 && core.listTotal > mandate.maxBudgetUsd) {
    maxSurplus = clamp((mandate.maxBudgetUsd - core.floorTotal) / spread, 0, 1);
  }
  let surplus: number;
  if (spread === 0) {
    // Exact list/floor match: settle at list (within budget) — surplus is full.
    surplus = 1;
  } else if (mandate.wCost === 0) {
    // Buyer ignores price, so the coalition captures the maximum surplus the
    // budget cap allows.
    surplus = clamp(maxSurplus, 0, 1);
  } else {
    // Nash(t) = t * (fixedUtility + wCost * (maxBudget - floor - spread*t)/denom).
    const a = fixedUtility + (mandate.wCost * (mandate.maxBudgetUsd - core.floorTotal)) / denom;
    const b = (mandate.wCost * spread) / denom;
    surplus = clamp(a / (2 * b), 0, maxSurplus);
  }

  const allocations: CoalitionAllocation[] = core.allocations.map((a2) => ({
    lotId: a2.lot.lotId,
    hubId: a2.lot.pickupHub,
    units: a2.units,
    listUnitPrice: a2.lot.listUnitPrice,
    floorUnitPrice: a2.lot.floorUnitPrice,
    agreedUnitPrice: round2(
      a2.lot.floorUnitPrice + (a2.lot.listUnitPrice - a2.lot.floorUnitPrice) * surplus,
    ),
  }));
  const agreedFreightUsd = round2(
    core.leg.freightFloorUsd + (core.leg.freightListUsd - core.leg.freightFloorUsd) * surplus,
  );
  let totalCostUsd = round2(
    allocations.reduce((sum, a2) => sum + a2.agreedUnitPrice * a2.units, 0) + agreedFreightUsd,
  );
  if (totalCostUsd > mandate.maxBudgetUsd) {
    // Two-decimal rounding can nudge the settled total a cent over the cap;
    // floor it back and clamp so `totalCostUsd <= maxBudgetUsd` always holds.
    const floored = Math.floor(totalCostUsd * 100) / 100;
    totalCostUsd = clamp(
      Math.min(floored, mandate.maxBudgetUsd),
      core.floorTotal,
      mandate.maxBudgetUsd,
    );
  }

  const activeCoalitionParties = core.hubs.length + 1;
  const betaK = 1 / activeCoalitionParties;
  const uCost = clamp((mandate.maxBudgetUsd - totalCostUsd) / denom, 0, 1);
  const buyerUtility = fixedUtility + mandate.wCost * uCost;
  const partyUtilities = new Array<number>(activeCoalitionParties).fill(surplus);
  let partyProduct = 1;
  for (const utility of partyUtilities) {
    partyProduct *= Math.pow(utility, betaK);
  }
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
      unitsByHub[allocation.hubId] = (unitsByHub[allocation.hubId] ?? 0) + allocation.units;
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
