// Live CMS Medicaid NADAC benchmark (data.medicaid.gov DKAN datastore API, CORS `*`).
//
// Grounds each ColdRelay cold-chain SKU against the weekly National Average Drug
// Acquisition Cost dataset (distribution `8c2b77ba-937e-57b2-bf28-9446e6ce793b`,
// NADAC 2026). The query map is a static SKU enum: no `sly_data`, mandate value, or
// user-entered text ever leaves the browser. Requests retry once on timeout/abort/
// network failure, then fall back to a Step-0 verified snapshot or return an honest
// `not-listed` note for SKUs that retail Medicaid NADAC does not price.

import { formatUsd } from './format.ts';

export type NadacSource = 'live' | 'snapshot' | 'not-listed';

export interface NadacBenchmark {
  sku: string;
  source: NadacSource;
  ndcDescription: string | null;
  ndc: string | null;
  nadacPerUnit: number | null;
  pricingUnit: string | null;
  effectiveDate: string | null;
  sourceUrl: string;
  label: string;
  note: string;
}

interface NadacQueryConfig {
  url: string;
  snapshot?: {
    ndcDescription: string;
    ndc: string;
    nadacPerUnit: number;
    pricingUnit: string;
    effectiveDate: string;
  };
  notListedNote?: string;
}

const DATASET_ID = '8c2b77ba-937e-57b2-bf28-9446e6ce793b';
const DATASET_URL = `https://data.medicaid.gov/api/1/datastore/query/${DATASET_ID}`;
const DESCRIPTION_PROPERTY = 'conditions%5B0%5D%5Bproperty%5D=ndc_description';
const DESCRIPTION_OPERATOR = 'conditions%5B0%5D%5Boperator%5D=like';
const LATEST_SORT = '&sorts%5B0%5D%5Bproperty%5D=effective_date&sorts%5B0%5D%5Border%5D=desc';

function likeQuery(value: string, sortLatest = false): string {
  return `${DATASET_URL}?limit=1&${DESCRIPTION_PROPERTY}&conditions%5B0%5D%5Bvalue%5D=${value}&${DESCRIPTION_OPERATOR}${sortLatest ? LATEST_SORT : ''}`;
}

const SKU_QUERIES: Record<string, NadacQueryConfig> = {
  'INS-GLAR-100': {
    url: likeQuery('%25INSULIN%20GLARGINE-YFGN%20U100%20VL%25', true),
    snapshot: {
      ndcDescription: 'INSULIN GLARGINE-YFGN U100 VL',
      ndc: '83257001411',
      nadacPerUnit: 6.08508,
      pricingUnit: 'ML',
      effectiveDate: '2026-12-23',
    },
  },
  'RAB-IG-150': {
    url: likeQuery('%25RABIES%25'),
    notListedNote: 'Hospital-administered biologic — not priced in retail Medicaid NADAC',
  },
  'MCV4-CONJ-10': {
    url: likeQuery('%25MENINGOCOCCAL%25'),
    notListedNote: 'Vaccine — not listed in retail Medicaid NADAC',
  },
  'MRNA-RESP-20': {
    url: likeQuery('%25MRNA%25'),
    notListedNote: 'mRNA respiratory vaccine — not listed in retail Medicaid NADAC',
  },
};

const cache = new Map<string, NadacBenchmark>();

/** Clear cached live/not-listed hits so tests or explicit retries can refetch. */
export function clearNadacCache(): void {
  cache.clear();
}

/** Normalize CMS dates (`YYYY-MM-DD`, `MM/DD/YYYY`, or `YYYYMMDD`) to `YYYY-MM-DD`. */
export function normalizeNadacDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const compact = trimmed.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const us = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return null;
}

function liveBenchmark(sku: string, cfg: NadacQueryConfig, row: Record<string, unknown>): NadacBenchmark | null {
  const rawPrice = typeof row.nadac_per_unit === 'number' || typeof row.nadac_per_unit === 'string'
    ? Number(row.nadac_per_unit)
    : Number.NaN;
  const pricingUnit = typeof row.pricing_unit === 'string' ? row.pricing_unit.trim().toUpperCase() : '';
  const effectiveDate = normalizeNadacDate(row.effective_date);
  const ndcDescription = typeof row.ndc_description === 'string' ? row.ndc_description.trim() : '';
  if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !pricingUnit || !effectiveDate || !ndcDescription) {
    return null;
  }
  const ndc = typeof row.ndc === 'string' && row.ndc.trim()
    ? row.ndc.trim()
    : typeof row.ndc === 'number'
      ? String(row.ndc)
      : null;
  return {
    sku,
    source: 'live',
    ndcDescription,
    ndc,
    nadacPerUnit: rawPrice,
    pricingUnit,
    effectiveDate,
    sourceUrl: cfg.url,
    label: `Live CMS NADAC · ${formatUsd(rawPrice)} / ${pricingUnit} (as of ${effectiveDate})`,
    note: 'Retail Medicaid acquisition reference — informational, not a supplier quote',
  };
}

function snapshotBenchmark(sku: string, cfg: NadacQueryConfig): NadacBenchmark {
  const snap = cfg.snapshot!;
  return {
    sku,
    source: 'snapshot',
    ndcDescription: snap.ndcDescription,
    ndc: snap.ndc,
    nadacPerUnit: snap.nadacPerUnit,
    pricingUnit: snap.pricingUnit,
    effectiveDate: snap.effectiveDate,
    sourceUrl: cfg.url,
    label: `CMS NADAC reference (snapshot ${snap.effectiveDate})`,
    note: 'Retail Medicaid acquisition reference — informational, not a supplier quote',
  };
}

function notListedBenchmark(sku: string, cfg: NadacQueryConfig): NadacBenchmark {
  return {
    sku,
    source: 'not-listed',
    ndcDescription: null,
    ndc: null,
    nadacPerUnit: null,
    pricingUnit: null,
    effectiveDate: null,
    sourceUrl: cfg.url,
    label: 'Not listed in retail Medicaid NADAC',
    note: cfg.notListedNote ?? 'Not listed in retail Medicaid NADAC',
  };
}

function fallbackBenchmark(sku: string, cfg: NadacQueryConfig): NadacBenchmark {
  return cfg.snapshot ? snapshotBenchmark(sku, cfg) : notListedBenchmark(sku, cfg);
}

/** Parse one CMS NADAC datastore JSON response into a compact display benchmark. */
export function parseNadacResponse(sku: string, payload: unknown): NadacBenchmark | null {
  const cfg = SKU_QUERIES[sku];
  if (!cfg || !payload || typeof payload !== 'object') return null;
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return null;
  if (results.length === 0) {
    return cfg.snapshot ? null : notListedBenchmark(sku, cfg);
  }
  const first = results[0];
  if (!first || typeof first !== 'object') return null;
  return liveBenchmark(sku, cfg, first as Record<string, unknown>);
}

/** Immediate cached or Step-0 baseline benchmark so the vault renders synchronously. */
export function getCachedNadacBenchmark(sku: string): NadacBenchmark | null {
  const hit = cache.get(sku);
  if (hit) return hit;
  const cfg = SKU_QUERIES[sku];
  if (!cfg) return null;
  return fallbackBenchmark(sku, cfg);
}

/**
 * Fetch the live CMS NADAC row for `sku` (cached per SKU; retries once on timeout/
 * abort/network failure, then the verified Step-0 snapshot or honest not-listed note).
 */
export async function fetchNadacBenchmark(
  sku: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NadacBenchmark | null> {
  const cfg = SKU_QUERIES[sku];
  if (!cfg) return null;
  const existing = cache.get(sku);
  if (existing) return existing;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(cfg.url, {
        referrerPolicy: 'no-referrer',
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(8000)
          : undefined,
      });
      if (!response.ok) return fallbackBenchmark(sku, cfg);
      const data = await response.json();
      const parsed = parseNadacResponse(sku, data);
      if (parsed) {
        if (parsed.source !== 'snapshot') cache.set(sku, parsed);
        return parsed;
      }
      return fallbackBenchmark(sku, cfg);
    } catch {
      // Timeout/abort/network failure: retry once, then keep the verified baseline.
    }
  }
  return fallbackBenchmark(sku, cfg);
}

/** Deduplicate in-flight refreshes and settled hits while allowing retries after a fallback. */
export function createNadacBenchmarkRefresher(
  fetchImpl: (sku: string) => Promise<NadacBenchmark | null> = (sku) => fetchNadacBenchmark(sku),
) {
  const inFlight = new Set<string>();
  const settled = new Set<string>();
  return {
    async refresh(sku: string, onBenchmark: (benchmark: NadacBenchmark) => void): Promise<void> {
      if (inFlight.has(sku) || settled.has(sku)) return;
      inFlight.add(sku);
      try {
        const benchmark = await fetchImpl(sku);
        if (!benchmark) return;
        if (benchmark.source !== 'snapshot') settled.add(sku);
        onBenchmark(benchmark);
      } catch {
        // A failed fallback remains eligible for a later retry.
      } finally {
        inFlight.delete(sku);
      }
    },
    isLive: (sku: string) => cache.get(sku)?.source === 'live',
    isSettled: (sku: string) => settled.has(sku),
    isInFlight: (sku: string) => inFlight.has(sku),
  };
}
