import { NEXUS_LISTINGS_PER_PAGE } from '@/config/nexus';
import {
  catalogItemFromCatalogEntry,
  type MarketplaceCatalogItem,
} from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import type { CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { NEXUS_STREAM_LISTINGS_ROUTE } from '@/libs/commerce/nexus-routes';
import { Logger } from '@/libs/logger/logger';
import { getCommerceAdapterMode, getMarketplaceNexusUrl } from '@/libs/runtime-config/runtime-config';
import { CommerceRecordNormalizer } from '@/pipes/commerce/commerce.normalizer';
import { fetchShopForMetadata, OG_COMMERCE_REVALIDATE } from './ogCommerceData';

export interface MarketplaceCatalogSsrPayload {
  listings: MarketplaceCatalogItem[];
  shops: CommerceShopRecord[];
}

/**
 * Server-only first page of the public Nexus marketplace listing stream for
 * the `/marketplace` catalog HTML, plus shop records for the distinct sellers
 * on that page so SSR cards render the shop name (not the pubky fallback).
 * Same constraints as `ogCommerceData`: no Dexie/controller writes — a read of
 * public index projections and public `shop.json` records, cached with the
 * listing/shop OG revalidate window.
 *
 * Sandbox deployments never query Nexus (seeded local catalogs only).
 */
export async function fetchMarketplaceCatalogForSsr(): Promise<MarketplaceCatalogSsrPayload> {
  if (getCommerceAdapterMode() === 'sandbox') return { listings: [], shops: [] };

  const query = new URLSearchParams({
    state: 'active',
    limit: String(NEXUS_LISTINGS_PER_PAGE),
  });
  const url = `${getMarketplaceNexusUrl()}/${NEXUS_STREAM_LISTINGS_ROUTE}?${query.toString()}`;

  try {
    const res = await fetch(url, { next: { revalidate: OG_COMMERCE_REVALIDATE } });
    if (!res.ok) {
      Logger.warn('[ogCatalogData] Listing stream failed', { url, status: res.status });
      return { listings: [], shops: [] };
    }

    const json: unknown = await res.json();
    const listings = CommerceRecordNormalizer.nexusListingStream(json).map(catalogItemFromCatalogEntry);
    const shops = await fetchShopsForCatalogSellers(listings);
    return { listings, shops };
  } catch (error) {
    Logger.warn('[ogCatalogData] Failed to fetch marketplace listing stream', { error });
    return { listings: [], shops: [] };
  }
}

/**
 * Per-seller budget for catalog shop names. A seller whose record misses it
 * renders with the pubky fallback instead of holding up the catalog HTML.
 * One page caps the fan-out at `NEXUS_LISTINGS_PER_PAGE` sellers.
 *
 * A cold read resolves PKARR, reads the homeserver's /info and then shop.json.
 * Three seconds lets that sequence finish without holding up the page indefinitely.
 */
export const CATALOG_SHOP_FETCH_TIMEOUT_MS = 3_000;

const UNAVAILABLE_SHOP_RETRY_SECONDS = 15;

// Only the first catalog page uses this cache. Keep at most one page of sellers per process.
const sellerShops = new Map<string, { read: ReturnType<typeof fetchShopForMetadata>; expiresAt: number }>();

async function readCatalogShop(seller: string) {
  const now = Date.now();
  const cached = sellerShops.get(seller);
  if (cached && cached.expiresAt > now) return cached.read;

  sellerShops.delete(seller);
  if (sellerShops.size >= NEXUS_LISTINGS_PER_PAGE) {
    const oldest = sellerShops.keys().next().value;
    if (oldest !== undefined) sellerShops.delete(oldest);
  }
  const entry = {
    read: fetchShopForMetadata(seller, { timeoutMs: CATALOG_SHOP_FETCH_TIMEOUT_MS }),
    expiresAt: Infinity,
  };
  sellerShops.set(seller, entry);
  let ttlSeconds = UNAVAILABLE_SHOP_RETRY_SECONDS;
  try {
    const result = await entry.read;
    if (result.kind === 'found') ttlSeconds = OG_COMMERCE_REVALIDATE;
    return result;
  } finally {
    entry.expiresAt = Date.now() + ttlSeconds * 1000;
  }
}

async function fetchShopsForCatalogSellers(listings: MarketplaceCatalogItem[]): Promise<CommerceShopRecord[]> {
  const sellers = [...new Set(listings.map((listing) => listing.sellerId))];
  const settled = await Promise.allSettled(sellers.map(readCatalogShop));
  return settled.flatMap((result) => {
    if (result.status !== 'fulfilled' || result.value.kind !== 'found') return [];
    return [result.value.record];
  });
}
