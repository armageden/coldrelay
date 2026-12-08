import type { CatalogSku, SkuId } from './types.js';
/**
 * WHO/CDC-grounded reference cold-chain parameters for the four demonstration
 * SKUs. Values reflect published storage bands and typical shelf-life profiles;
 * they are demonstration data, not clinical guidance.
 */
export declare const COLDCHAIN_CATALOG: Record<SkuId, CatalogSku>;
/** All catalog SKUs in declaration order. */
export declare const CATALOG_SKUS: SkuId[];
/** True when `id` is one of the known demonstration SKUs. */
export declare function isCatalogSku(id: string): id is SkuId;
