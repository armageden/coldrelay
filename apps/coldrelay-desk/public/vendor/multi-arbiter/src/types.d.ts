/**
 * Public types for `@open-agentic/multi-arbiter`.
 *
 * Everything here is plain data so the solver and receipts stay 100% suitable
 * for the browser (no Node-only imports anywhere in `src/`).
 */
/** Built-in ColdRelay demonstration SKUs. */
export type ColdChainSkuId = 'INS-GLAR-100' | 'MCV4-CONJ-10' | 'RAB-IG-150' | 'MRNA-RESP-20';
/** Built-in ColdRelay temperature bands. */
export type ColdChainTempBand = '2-8C' | '-20C';
/** Generic SKU identifier; custom catalogs can define any non-empty string SKU. */
export type SkuId = string;
/** Generic temperature band; custom catalogs can define any non-empty string band. */
export type TempBand = string;
/** Static catalog entry describing a SKU's thermal + shelf-life limits. */
export interface CatalogSku {
    sku: SkuId;
    name: string;
    tempBand: TempBand;
    /** Maximum tolerated thermal excursion, in hours. */
    maxExcursionHours: number;
    /** Clinic-usable floor for remaining shelf-life, in days. */
    minRemainingShelfLifeDays: number;
}
/** A prototype-safe custom SKU catalog keyed by SKU id. */
export type SolveCatalog = Record<string, CatalogSku>;
/** Optional solver configuration; omitted fields use the built-in ColdRelay catalog. */
export interface SolveOptions {
    /** Custom catalog keyed by SKU id; defaults to `COLDCHAIN_CATALOG`. */
    catalog?: SolveCatalog;
}
/**
 * The buyer's private mandate. These fields are `sly_data` on `coldrelay-desk`
 * and must never leave the buyer origin.
 */
export interface BuyerMandate {
    sku: SkuId;
    requiredUnits: number;
    requiredTempBand: TempBand;
    maxBudgetUsd: number;
    minRemainingShelfLifeDays: number;
    maxTransitHours: number;
    /** Normalized preference weights; must sum to 1.0. */
    wCost: number;
    wFreshness: number;
    wSpeed: number;
    wThermal: number;
}
/**
 * A single supplier lot. `floorUnitPrice` is a sealed reserve: the arbiter needs it, and
 * it must not reach public `/mcp`, receipts, or rendered UI. In production it is stripped
 * from browser-served JS and served only to same-origin bridge reads (browser-enforced,
 * not cryptographic secrecy; see README.md).
 */
export interface SupplierLot {
    lotId: string;
    sku: SkuId;
    unitsAvailable: number;
    listUnitPrice: number;
    /** SEALED reserve; see the interface comment. */
    floorUnitPrice: number;
    remainingShelfLifeDays: number;
    tempBand: TempBand;
    pickupHub: string;
}
/** All lots a single hub can offer. */
export interface SupplierOfferBundle {
    hubId: string;
    pickupHub: string;
    /** Peer-local version associated with this offer snapshot. */
    version?: number;
    offers: SupplierLot[];
}
/** A carrier route leg. `freightFloorUsd` is a sealed reserve; see `SupplierLot`. */
export interface CarrierQuote {
    legId: string;
    hubsCovered: string[];
    kind: 'single' | 'consolidated';
    freightListUsd: number;
    /** SEALED reserve; see `SupplierLot`. */
    freightFloorUsd: number;
    transitHours: number;
    tempBandSupported: TempBand[];
    predictedExcursionHours: number;
    /** Free slots on this leg; when present, 0 or invalid fails closed. */
    slotsAvailable?: number;
}
/** One settled lot allocation inside a coalition. */
export interface CoalitionAllocation {
    lotId: string;
    hubId: string;
    units: number;
    listUnitPrice: number;
    /** SEALED reserve; see `SupplierLot`. */
    floorUnitPrice: number;
    agreedUnitPrice: number;
}
/** Fail-closed rejection codes for infeasible coalitions. */
export type RejectionReason = 'INVALID_WEIGHTS' | 'INVALID_RESERVE_FLOOR' | 'INVALID_CARRIER_QUOTE' | 'INPUT_LIMIT_EXCEEDED' | 'TRANSIT_EXCEEDED' | 'THERMAL_BAND_MISMATCH' | 'EXCURSION_EXCEEDED' | 'SHELF_LIFE_EXPIRED' | 'BUDGET_INSUFFICIENT' | 'CAPACITY_INSUFFICIENT';
/** A settled coalition candidate with its 4 objectives and Nash utilities. */
export interface CoalitionCandidate {
    coalitionId: string;
    hubs: string[];
    legId: string;
    allocations: CoalitionAllocation[];
    agreedFreightUsd: number;
    totalCostUsd: number;
    effectiveShelfLifeDays: number;
    transitHours: number;
    thermalSafetyMarginHours: number;
    nashProduct: number;
    buyerUtility: number;
    partyUtilities: number[];
    /** Common surplus fraction (t) each party captured above its reserve floor. */
    surplus: number;
    /** Buyer bargaining weight; always 1 (equal 1:1 aggregate power). */
    alpha: number;
    /** Per-party bargaining weight; 1 / activeCoalitionParties. */
    betaK: number;
    /** Distinct suppliers in the deal + 1 carrier. */
    activeCoalitionParties: number;
    dominated: boolean;
}
/** Floor-free projection safe to render or serialize. */
export interface SolverPublicSummary {
    coalitionId: string;
    hubs: string[];
    legId: string;
    unitsByHub: Record<string, number>;
    totalUnits: number;
    totalCostUsd: number;
    effectiveShelfLifeDays: number;
    transitHours: number;
    thermalSafetyMarginHours: number;
    nashProduct: number;
    rejections: RejectionReason[];
}
/** The full solver output. */
export interface SolverResult {
    mandateHash: string;
    feasible: boolean;
    rejections: RejectionReason[];
    candidates: CoalitionCandidate[];
    /** 4D non-dominated set over (cost↓, shelf↑, transit↓, thermal margin↑). */
    paretoFrontier: CoalitionCandidate[];
    nashWinner: CoalitionCandidate | null;
    publicSummary: SolverPublicSummary;
}
/** Floor-free allocation used inside a signed receipt. */
export interface ReceiptAllocation {
    lotId: string;
    hubId: string;
    units: number;
    agreedUnitPrice: number;
}
/** The canonical, hashable content of a settlement receipt. */
export interface ReceiptPayload {
    mandateHash: string;
    coalitionPlan: {
        coalitionId: string;
        hubs: string[];
        legId: string;
        allocations: ReceiptAllocation[];
    };
    exactPrices: {
        totalCostUsd: number;
        agreedFreightUsd: number;
    };
    expectedVersion: number;
    totalCostUsd: number;
    expiresAt: string;
}
/** A self-signed local integrity receipt: canonical digest plus an ephemeral P-256 signature. */
export interface SignedReceipt {
    payload: ReceiptPayload;
    digestHex: string;
    signatureBase64: string;
    publicKeyJwk: JsonWebKey;
    algorithm: 'ECDSA-P256-SHA256';
}
/** Options for receipt verification. */
export interface ReceiptVerificationOptions {
    /** Verification clock override; useful for deterministic tests. */
    now?: number | string | Date;
    /** Whether an expired receipt is invalid. Defaults to true. */
    requireUnexpired?: boolean;
}
/** Result of verifying a receipt. */
export interface ReceiptVerification {
    valid: boolean;
    reason?: string;
}
/** A server-issued Ed25519 attestation signed by a peer origin's edge worker key. */
export interface PeerAttestation {
    algorithm: 'Ed25519';
    keyId: string;
    origin: string;
    payload: Record<string, unknown>;
    signatureBase64: string;
}
/** Options for verifying a peer-signed Ed25519 attestation. */
export interface PeerAttestationOptions {
    /** Exact expected origin (`https://<peer>.pages.dev`); fails closed on mismatch. */
    expectedOrigin?: string;
    /** Expected attestation kind (`hold` or `dispatch`). */
    expectedKind?: 'hold' | 'dispatch';
    /** Expected peer reference code (`HOLD-*` / `DISPATCH-*`). */
    expectedReference?: string;
    /** Expected receipt mandateHash. */
    expectedMandateHash?: string;
    /** Expected lot id for a hub hold attestation. */
    expectedLotId?: string;
    /** Expected carrier leg id for a dispatch attestation. */
    expectedLegId?: string;
    /** Expected whole positive unit count for a hub hold attestation. */
    expectedUnits?: number;
    /** Expected agreed unit price (hold) or agreed freight (dispatch), in USD. */
    expectedPriceUsd?: number;
    /** Expected total USD (whole-cent compared). */
    expectedTotalUsd?: number;
    /** Verification clock override; useful for deterministic tests. */
    now?: number | string | Date;
    /** Whether an expired attestation is invalid. Defaults to true. */
    requireUnexpired?: boolean;
}
/** Portable, floor-free proof bundle containing the desk receipt and peer attestations. */
export interface ColdRelayProofBundle {
    format: 'coldrelay-proof-bundle/v1';
    exportedAt: string;
    receipt: SignedReceipt;
    peerAttestations: Array<{
        peerRole: string;
        reference: string;
        signingKeyUrl: string;
        publicKeyJwk: JsonWebKey;
        attestation: PeerAttestation;
    }>;
}
