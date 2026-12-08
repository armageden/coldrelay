import type { CatalogSku, SkuId } from './types.js';

/**
 * WHO/CDC-grounded reference cold-chain parameters for the four demonstration
 * SKUs. Values reflect published storage bands and typical shelf-life profiles;
 * they are demonstration data, not clinical guidance.
 */
export const COLDCHAIN_CATALOG: Record<SkuId, CatalogSku> = {
  'INS-GLAR-100': {
    sku: 'INS-GLAR-100',
    name: 'Insulin Glargine 100U/mL pens',
    tempBand: '2-8C',
    maxExcursionHours: 4,
    minRemainingShelfLifeDays: 30,
  },
  'MCV4-CONJ-10': {
    sku: 'MCV4-CONJ-10',
    name: 'Meningococcal Conjugate MCV4 10-dose vials',
    tempBand: '2-8C',
    maxExcursionHours: 6,
    minRemainingShelfLifeDays: 30,
  },
  'RAB-IG-150': {
    sku: 'RAB-IG-150',
    name: 'Rabies Immune Globulin 150 IU/mL',
    tempBand: '2-8C',
    maxExcursionHours: 2,
    minRemainingShelfLifeDays: 30,
  },
  'MRNA-RESP-20': {
    sku: 'MRNA-RESP-20',
    name: 'Ultra-cold Frozen Biologic Stock',
    tempBand: '-20C',
    maxExcursionHours: 1.5,
    minRemainingShelfLifeDays: 60,
  },
};

/** All catalog SKUs in declaration order. */
export const CATALOG_SKUS: SkuId[] = Object.keys(COLDCHAIN_CATALOG) as SkuId[];

/** True when `id` is one of the known demonstration SKUs. */
export function isCatalogSku(id: string): id is SkuId {
  return Object.prototype.hasOwnProperty.call(COLDCHAIN_CATALOG, id);
}
