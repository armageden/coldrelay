// Loose structural types for the workbench. The desk store and the arbiter are loaded at
// runtime from their own URLs, so the workbench only needs the shapes it reads.

export interface Mandate {
  sku: string;
  requiredUnits: number;
  requiredTempBand: string;
  maxBudgetUsd: number;
  minRemainingShelfLifeDays: number;
  maxTransitHours: number;
  wCost: number;
  wFreshness: number;
  wSpeed: number;
  wThermal: number;
}

export interface Allocation {
  lotId: string;
  hubId: string;
  units: number;
  agreedUnitPrice: number;
}

export interface Candidate {
  coalitionId: string;
  hubs: string[];
  legId: string;
  allocations: Allocation[];
  agreedFreightUsd: number;
  totalCostUsd: number;
  effectiveShelfLifeDays: number;
  transitHours: number;
  thermalSafetyMarginHours: number;
  dominated: boolean;
}

export interface SolverResult {
  mandateHash: string;
  feasible: boolean;
  rejections: string[];
  candidates: Candidate[];
  paretoFrontier: Candidate[];
  nashWinner: Candidate | null;
  publicSummary: unknown;
}

export interface PeerAttestationLike {
  algorithm: string;
  keyId: string;
  origin: string;
  payload: Record<string, unknown>;
  signatureBase64: string;
}

export interface PeerWrite {
  peerRole: string;
  action: string;
  request: string;
  args: Record<string, unknown>;
  /** Digest of the sealed receipt this write belongs to. */
  receiptDigest?: string;
  /** Latest captured peer-window outcome, persisted with the write. */
  status?: 'confirmed' | 'failed';
  reference?: string;
  error?: string;
  /** Peer edge Ed25519 attestation returned on confirmed hold/dispatch. */
  attestation?: PeerAttestationLike;
}

/** The subset of the shared desk the workbench calls. */
export interface DeskLike {
  mandate(): Mandate;
  getDeskState(): Record<string, unknown>;
  getLastResult(): SolverResult | null;
  setMandate(partial: Record<string, unknown>): { ok: boolean; version: number };
  ingestSupplierBundle(bundle: unknown): boolean;
  ingestCarrierQuotes(quotes: unknown): boolean;
  ingestCarrierVersion?(version: number): void;
  /** Drop the packed peer offers and the last solve, keeping the mandate and receipts. */
  clearCoalition?(): void;
  solve(): SolverResult;
  checkCommit(args: { coalitionId: string; expectedVersion: number; expectedTotalUsd: number }): {
    ok: boolean;
    reason?: string;
    candidate?: Candidate;
  };
  commitCoalitionHold(args: { coalitionId: string; expectedVersion: number; expectedTotalUsd: number }): Promise<{
    ok: boolean;
    reason?: string;
    receipt?: unknown;
    newVersion?: number;
    peerWrites?: PeerWrite[];
  }>;
  resetDemoState(): Record<string, unknown>;
  recordPeerWriteResult?(
    write: PeerWrite,
    result: {
      ok: boolean;
      reference?: string;
      reason?: string;
      newVersion?: number;
      currentVersion?: number;
      attestation?: PeerAttestationLike;
    },
  ): boolean;
  peerWrites?: PeerWrite[];
}

export type BuildSanitizedPeerRequest = (mandate: Mandate, peerRole: string) => string;
