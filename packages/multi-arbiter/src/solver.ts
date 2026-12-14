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

interface RawCoalitionBuild {
  raws: RawCoalition[];
  transitRejected: boolean;
}

function buildRawCoalitions(
  mandate: BuyerMandate,
  suppliers: SupplierOfferBundle[],
  carriers: CarrierQuote[],
): RawCoalitionBuild {
  const byHub = new Map<string, SupplierOfferBundle>();
  for (const supplier of suppliers) {
    byHub.set(supplier.pickupHub, supplier);
  }
  const raws: RawCoalition[] = [];
  let transitRejected = false;
  for (const leg of carriers) {
    if (leg.transitHours > mandate.maxTransitHours) {
      transitRejected = true;
      continue;
    }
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
  return { raws, transitRejected };
}

function validReserveFloor(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function hasInvalidReserveFloors(suppliers: SupplierOfferBundle[], carriers: CarrierQuote[]): boolean {
  return suppliers.some((supplier) => supplier.offers.some((lot) => !validReserveFloor(lot.floorUnitPrice)))
    || carriers.some((leg) => !validReserveFloor(leg.freightFloorUsd));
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

/** The cent-representable reserve total below which no settled price may go. */
function centFloorTotal(raw: RawCoalition): number {
  const cents = raw.allocations.reduce(
    (sum, allocation) => sum + Math.round(allocation.lot.floorUnitPrice * 100) * allocation.units,
    Math.round(raw.leg.freightFloorUsd * 100),
  );
  return cents / 100;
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
  if (hasInvalidReserveFloors(suppliers, carriers)) {
    return infeasibleResult(mandateHash, ['INVALID_RESERVE_FLOOR']);
  }

  const rejections: RejectionReason[] = [];
  const addRejection = (reason: RejectionReason): void => {
    if (!rejections.includes(reason)) rejections.push(reason);
  };

  const built = buildRawCoalitions(mandate, suppliers, carriers);
  if (built.transitRejected) addRejection('TRANSIT_EXCEEDED');

  const cores: Core[] = [];
  for (const raw of built.raws) {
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
    if (floorTotal > mandate.maxBudgetUsd || centFloorTotal(raw) > mandate.maxBudgetUsd) {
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
    .map((core) => settle(mandate, sku, core, maxShelf, denom))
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

interface PriceLines {
  allocations: CoalitionAllocation[];
  agreedFreightUsd: number;
  totalCostUsd: number;
}

/** Round each price line independently, then total exact integer cents. */
function centPriceLines(core: Core, surplus: number): PriceLines {
  const allocationLines = core.allocations.map((allocation) => {
    const unitPriceCents = Math.round(
      (allocation.lot.floorUnitPrice
        + (allocation.lot.listUnitPrice - allocation.lot.floorUnitPrice) * surplus) * 100,
    );
    return {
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
    };
  });
  const freightCents = Math.round(
    (core.leg.freightFloorUsd + (core.leg.freightListUsd - core.leg.freightFloorUsd) * surplus) * 100,
  );
  const totalCents = allocationLines.reduce(
    (sum, line) => sum + line.unitPriceCents * line.units,
    freightCents,
  );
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
function pricesWithinBudget(core: Core, surplus: number, maxBudgetUsd: number): { surplus: number; lines: PriceLines } {
  const initial = centPriceLines(core, surplus);
  if (initial.totalCostUsd <= maxBudgetUsd) return { surplus, lines: initial };

  let low = 0;
  let high = surplus;
  let best = centPriceLines(core, 0);
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const mid = (low + high) / 2;
    const lines = centPriceLines(core, mid);
    if (lines.totalCostUsd <= maxBudgetUsd) {
      low = mid;
      best = lines;
    } else {
      high = mid;
    }
  }
  return { surplus: low, lines: best };
}

function settle(
  mandate: BuyerMandate,
  sku: CatalogSku,
  core: Core,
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
    // Price bargaining is bilateral over the buyer's reservation total: the
    // lesser of the hard budget and the list total. Freshness, speed, and
    // thermal utility still rank candidates below, but must not push the price
    // settlement itself to full list when the budget has headroom.
    const reservationTotal = Math.min(mandate.maxBudgetUsd, core.listTotal);
    const reservationGain = reservationTotal - core.floorTotal;
    surplus = clamp(reservationGain / (2 * spread), 0, maxSurplus);
  }

  const pricing = pricesWithinBudget(core, surplus, mandate.maxBudgetUsd);
  surplus = pricing.surplus;
  const { allocations, agreedFreightUsd, totalCostUsd } = pricing.lines;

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
