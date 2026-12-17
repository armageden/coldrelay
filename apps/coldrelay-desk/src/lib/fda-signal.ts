// Live U.S. FDA Drug Shortages & NDC grounding (openFDA public CORS API, zero API key).
//
// Grounds each ColdRelay cold-chain SKU against real U.S. FDA records in the browser:
// `INS-GLAR-100` queries `api.fda.gov/drug/shortages.json`; the other three SKUs query
// `api.fda.gov/drug/ndc.json`. Fails gracefully to a verified baseline record offline so
// local E2E runs and air-gapped demos never hang or throw console errors.

export interface FdaSignal {
  sku: string;
  source: 'openFDA live' | 'FDA baseline (offline)';
  endpointLabel: string;
  sourceUrl: string;
  productName: string;
  genericName?: string;
  detail: string;
  company: string;
  updated: string;
}

interface SkuQuery {
  endpointLabel: string;
  url: string;
  fallback: Omit<FdaSignal, 'sku' | 'source' | 'endpointLabel' | 'sourceUrl'>;
}

const SKU_QUERIES: Record<string, SkuQuery> = {
  'INS-GLAR-100': {
    endpointLabel: 'U.S. FDA Drug Shortages API',
    url: 'https://api.fda.gov/drug/shortages.json?search=generic_name:%22insulin+glargine%22&limit=1',
    fallback: {
      productName: 'Insulin Glargine-aglr Injection',
      genericName: 'Insulin Glargine-aglr Injection',
      detail: 'Status: To Be Discontinued',
      company: 'Manufacturer not specified',
      updated: '09/01/2026',
    },
  },
  'MCV4-CONJ-10': {
    endpointLabel: 'U.S. FDA NDC Directory API',
    url: 'https://api.fda.gov/drug/ndc.json?search=generic_name:%22Meningococcal+(Groups+A,+C,+Y+and+W-135)+Oligosaccharide+Diphtheria+CRM197+Conjugate+Vaccine%22&limit=1',
    fallback: {
      productName: 'Meningococcal conjugate vaccine (Groups A, C, Y, W-135)',
      genericName: 'Meningococcal (Groups A, C, Y, W-135)',
      detail: 'NDC 58160-827 · 2-8°C',
      company: 'Manufacturer not specified',
      updated: '2022-12-09',
    },
  },
  'RAB-IG-150': {
    endpointLabel: 'U.S. FDA NDC Directory API',
    url: 'https://api.fda.gov/drug/ndc.json?search=generic_name:%22rabies+immune+globulin%22&limit=1',
    fallback: {
      productName: 'Rabies Immune Globulin (Human)',
      genericName: 'Rabies Immune Globulin (Human)',
      detail: 'NDC 13533-318 · 2h max excursion',
      company: 'Manufacturer not specified',
      updated: 'offline fixture',
    },
  },
  'MRNA-RESP-20': {
    endpointLabel: 'U.S. FDA NDC Directory API',
    url: 'https://api.fda.gov/drug/ndc.json?search=generic_name:%22COVID-19+Vaccine,+mRNA%22&limit=1',
    fallback: {
      productName: 'COVID-19 Vaccine, mRNA',
      genericName: 'COVID-19 Vaccine, mRNA',
      detail: 'NDC 0069-2631 · -20°C frozen storage',
      company: 'Manufacturer not specified',
      updated: 'offline fixture',
    },
  },
};

const cache = new Map<string, FdaSignal>();

/** Parse one openFDA shortages or NDC JSON response into a compact display signal. */
export function parseFdaResponse(sku: string, payload: unknown): FdaSignal | null {
  const cfg = SKU_QUERIES[sku];
  if (!cfg || !payload || typeof payload !== 'object') return null;
  const results = (payload as { results?: unknown[] }).results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const first = results[0] as Record<string, unknown>;
  const generic = typeof first.generic_name === 'string' ? first.generic_name : '';
  const brand = typeof first.brand_name === 'string' ? first.brand_name : '';
  const status = typeof first.status === 'string' ? first.status : '';
  const ndc = typeof first.product_ndc === 'string' ? first.product_ndc : '';
  const company =
    (typeof first.company_name === 'string' && first.company_name)
    || (typeof first.labeler_name === 'string' && first.labeler_name)
    || cfg.fallback.company;
  const rawUpdated =
    (typeof first.update_date === 'string' && first.update_date)
    || (typeof first.marketing_start_date === 'string' && first.marketing_start_date)
    || cfg.fallback.updated;
  const updated = /^\d{8}$/.test(rawUpdated)
    ? `${rawUpdated.slice(0, 4)}-${rawUpdated.slice(4, 6)}-${rawUpdated.slice(6)}`
    : rawUpdated;

  const productName = brand && generic && !brand.toLowerCase().includes(generic.toLowerCase())
    ? `${brand} (${generic})`
    : brand || generic || cfg.fallback.productName;
  const detail = status
    ? `Status: ${status}`
    : ndc
      ? `NDC ${ndc}`
      : cfg.fallback.detail;

  return {
    sku,
    source: 'openFDA live',
    endpointLabel: cfg.endpointLabel,
    sourceUrl: cfg.url,
    productName,
    genericName: generic || cfg.fallback.genericName || productName,
    detail,
    company,
    updated,
  };
}

/** Immediate cached or baseline signal so the vault renders synchronously on first paint. */
export function getCachedFdaSignal(sku: string): FdaSignal | null {
  const hit = cache.get(sku);
  if (hit) return hit;
  const cfg = SKU_QUERIES[sku];
  if (!cfg) return null;
  return {
    sku,
    source: 'FDA baseline (offline)',
    endpointLabel: cfg.endpointLabel,
    sourceUrl: cfg.url,
    ...cfg.fallback,
  };
}

/** Fetch the live openFDA record for `sku` (cached per SKU; falls back quietly on error). */
export async function fetchFdaSignal(sku: string, fetchImpl: typeof fetch = fetch): Promise<FdaSignal | null> {
  const existing = cache.get(sku);
  if (existing && existing.source === 'openFDA live') return existing;
  const cfg = SKU_QUERIES[sku];
  if (!cfg) return null;
  try {
    const response = await fetchImpl(cfg.url, {
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(4000)
        : undefined,
    });
    if (!response.ok) return getCachedFdaSignal(sku);
    const data = await response.json();
    const parsed = parseFdaResponse(sku, data);
    if (parsed) {
      cache.set(sku, parsed);
      return parsed;
    }
  } catch {
    // Offline or blocked network: keep the verified baseline signal.
  }
  return getCachedFdaSignal(sku);
}
