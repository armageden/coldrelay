import type { BuyerMandate, CarrierQuote, SolveOptions, SolverResult, SupplierOfferBundle } from './types.js';
/** Buyer bargaining weight. Kept at 1 so buyer vs. active coalition is 1:1. */
export declare const NASH_ALPHA = 1;
/**
 * Bounded solver limits. A hostile peer payload must fail closed before it can
 * consume unbounded browser time or memory.
 */
export declare const SOLVER_LIMITS: Readonly<{
    maxSupplierOffers: 32;
    maxCarrierQuotes: 16;
    maxSplitSizes: 128;
    maxRawCoalitions: 1200;
    maxCandidates: 600;
}>;
/**
 * Deterministic djb2 correlation id for public, non-secret mandate fields.
 *
 * Private `sly_data` (`maxBudgetUsd`, `minRemainingShelfLifeDays`, and preference
 * weights) are intentionally excluded so peers cannot brute-force private limits
 * from the 32-bit hash. Pass an optional per-session `salt` for unlinkability.
 */
export declare function hashMandate(mandate: BuyerMandate, salt?: string): string;
/** Weights must be finite, non-negative, and sum to 1 within tolerance. */
export declare function weightsValid(mandate: BuyerMandate): boolean;
/**
 * Solve the buyer mandate against supplier offers and carrier quotes.
 *
 * Enumerates solo and split coalitions, applies four fail-closed hard gates,
 * settles prices via a cost-weighted (2·wCost):1 bilateral split and ranks
 * coalitions via 1:1 equal-power Nash bargaining, extracts the 4D
 * non-dominated Pareto frontier, and returns the Nash-optimal winner.
 */
export declare function solveCoalitions(mandate: BuyerMandate, suppliers: SupplierOfferBundle[], carriers: CarrierQuote[], options?: SolveOptions): SolverResult;
