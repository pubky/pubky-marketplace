'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { CommerceCatalogPageResult } from '@/application/commerce/commerce';
import { getCommerceAdapterMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useMarketplacePaymentMethodSellers } from '@/hooks/useMarketplacePaymentMethodSellers/useMarketplacePaymentMethodSellers';
import type { CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { filterBySellerSet } from '@/libs/commerce/payment-method-filter';
import { Logger } from '@/libs/logger/logger';
import { DatabaseContext } from '@/providers/DatabaseProvider/DatabaseProvider';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  applyMarketplaceAttributeFilters,
  buildMarketplaceCatalogItems,
  filterMarketplaceCatalog,
  type MarketplaceCatalogFilters,
  type MarketplaceCatalogItem,
} from './useMarketplaceCatalog.utils';

async function fetchCatalogPage(
  filters: {
    saleFormat: MarketplaceCatalogFilters['saleFormat'];
    conditions: MarketplaceCatalogFilters['conditions'];
    sort: MarketplaceCatalogFilters['sort'];
    countryCode: MarketplaceCatalogFilters['countryCode'];
  },
  skip: number,
): Promise<CommerceCatalogPageResult> {
  if (typeof CommerceController.fetchCatalogListingsPage === 'function') {
    return await CommerceController.fetchCatalogListingsPage(filters, skip > 0 ? { skip } : undefined);
  }
  await CommerceController.fetchCatalogListings(filters);
  return { fetchedCount: 0, hasMore: false, nextSkip: skip };
}

export function useMarketplaceCatalog(
  initialListings: MarketplaceCatalogItem[] = [],
  initialShops: CommerceShopRecord[] = [],
  filters?: MarketplaceCatalogFilters,
) {
  const { isReady: isDatabaseReady } = useContext(DatabaseContext);
  const storedQuery = useCommerceStore((state) => state.query);
  const query = filters ? filters.query : storedQuery;
  const storedCategoryId = useCommerceStore((state) => state.categoryId);
  const categoryId = filters ? filters.categoryId : storedCategoryId;
  const attributeFilters = useCommerceStore((state) => state.attributeFilters);
  const storedSaleFormat = useCommerceStore((state) => state.saleFormat);
  const saleFormat = filters ? filters.saleFormat : storedSaleFormat;
  const storedConditions = useCommerceStore((state) => state.conditions);
  const conditions = filters ? filters.conditions : storedConditions;
  const storedMinimumPriceMinor = useCommerceStore((state) => state.minimumPriceMinor);
  const minimumPriceMinor = filters ? filters.minimumPriceMinor : storedMinimumPriceMinor;
  const storedMaximumPriceMinor = useCommerceStore((state) => state.maximumPriceMinor);
  const maximumPriceMinor = filters ? filters.maximumPriceMinor : storedMaximumPriceMinor;
  const storedCountryCode = useCommerceStore((state) => state.countryCode);
  const countryCode = filters ? filters.countryCode : storedCountryCode;
  const storedSort = useCommerceStore((state) => state.sort);
  const sort = filters ? filters.sort : storedSort;
  const storedPaymentMethod = useCommerceStore((state) => state.paymentMethod);
  // Explicit filters (similar items) never carry the buyer's payment filter.
  const paymentMethod = filters ? null : storedPaymentMethod;
  const paymentFilter = useMarketplacePaymentMethodSellers(paymentMethod, {
    saleFormat,
    conditions,
    sort,
    countryCode,
  });
  const adapterMode = getCommerceAdapterMode();

  // Sandbox catalogs are seeded locally and never query Nexus (see
  // docs/ecommerce/RUNNING.md), so in that mode there is no refresh to wait for.
  const [isRefreshing, setIsRefreshing] = useState(adapterMode !== 'sandbox');
  const [hasMore, setHasMore] = useState(false);
  const [nextSkip, setNextSkip] = useState(0);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const filterEpochRef = useRef(0);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    filterEpochRef.current += 1;
    loadingMoreRef.current = false;
    setIsLoadingMore(false);
    setHasMore(false);
    setNextSkip(0);
    if (adapterMode === 'sandbox' || !isDatabaseReady) return;

    let active = true;
    setIsRefreshing(true);
    fetchCatalogPage({ saleFormat, conditions, sort, countryCode }, 0)
      .then((page) => {
        if (!active) return;
        setHasMore(page.hasMore);
        setNextSkip(page.nextSkip);
      })
      .catch((error) => {
        // The catalog keeps rendering from the local cache when the index is
        // unreachable; discovery just does not widen until it comes back.
        Logger.warn('[useMarketplaceCatalog] Nexus catalog refresh failed; rendering cached catalog', { error });
      })
      .finally(() => {
        if (active) setIsRefreshing(false);
      });

    return () => {
      active = false;
    };
  }, [adapterMode, isDatabaseReady, saleFormat, conditions, sort, countryCode]);

  const loadMore = async () => {
    if (adapterMode === 'sandbox' || !isDatabaseReady || !hasMore || loadingMoreRef.current) return;
    const epoch = filterEpochRef.current;
    loadingMoreRef.current = true;
    setIsLoadingMore(true);
    try {
      const page = await fetchCatalogPage({ saleFormat, conditions, sort, countryCode }, nextSkip);
      if (filterEpochRef.current !== epoch) return;
      const progressed = page.nextSkip > nextSkip && page.fetchedCount > 0;
      setHasMore(progressed && page.hasMore);
      if (progressed) setNextSkip(page.nextSkip);
    } catch (error) {
      Logger.warn('[useMarketplaceCatalog] Loading more catalog listings failed', { error });
    } finally {
      if (filterEpochRef.current === epoch) {
        loadingMoreRef.current = false;
        setIsLoadingMore(false);
      }
    }
  };

  // The grid renders from both catalog sources: index projections cached by
  // discovery (no homeserver round-trips) and canonical records that are
  // already local (opened listings, own listings, sandbox seeds).
  const localListings = useLiveQuery(
    () => (isDatabaseReady ? CommerceController.getAllListings() : undefined),
    [isDatabaseReady],
  );
  const catalogEntries = useLiveQuery(
    () => (isDatabaseReady ? CommerceController.getAllCatalogEntries() : undefined),
    [isDatabaseReady],
  );
  const localShops = useLiveQuery(
    () => (isDatabaseReady ? CommerceController.getAllShops() : undefined),
    [isDatabaseReady],
  );
  // While a refresh is in flight over an empty cache, stay in the loading
  // state so the skeleton shows instead of flashing "No listings match"
  // before the first discovery results land.
  const isCacheUnresolved = localListings === undefined || catalogEntries === undefined || localShops === undefined;
  const isCacheEmpty =
    localListings !== undefined && catalogEntries !== undefined && localListings.length + catalogEntries.length === 0;
  const isLoading = isCacheUnresolved || (isCacheEmpty && isRefreshing) || paymentFilter.status === 'loading';
  // SSR and the first client paint have no Dexie snapshot yet. Keep the
  // server-fetched catalog mounted so hydration does not replace it with a
  // skeleton.
  const catalogItems =
    isLoading && initialListings.length > 0
      ? initialListings
      : buildMarketplaceCatalogItems(localListings ?? [], catalogEntries ?? []);
  // An active payment filter keeps only sellers in its set; with no set yet
  // (loading or unreadable) nothing is claimed to match.
  const sourceItems =
    paymentFilter.status === 'off'
      ? catalogItems
      : paymentFilter.sellers
        ? filterBySellerSet(catalogItems, paymentFilter.sellers, (item) => item.sellerId)
        : [];
  // Filter and sort once with countryCode=null, then derive facetPool by
  // countryCode so we avoid running filterMarketplaceCatalog twice per render.
  const countryFacetPool = filterMarketplaceCatalog(sourceItems, {
    query,
    categoryId,
    saleFormat,
    conditions,
    minimumPriceMinor,
    maximumPriceMinor,
    countryCode: null,
    sort,
  });
  const facetPool =
    countryCode === null
      ? countryFacetPool
      : countryFacetPool.filter((item) => item.location.countryCode === countryCode);
  const listings = applyMarketplaceAttributeFilters(facetPool, filters ? {} : attributeFilters);
  const shopsBySeller = new Map<string, (typeof initialShops)[number]>(
    initialShops.map((shop) => [shop.ownerPubky, shop]),
  );
  for (const { owner_id, record } of localShops ?? []) {
    shopsBySeller.set(owner_id, record);
  }

  return {
    listings,
    facetPool,
    countryFacetPool,
    shopsBySeller,
    isLoading,
    hasMore,
    isLoadingMore,
    loadMore,
    adapterMode,
    paymentFilter: { method: paymentMethod, ...paymentFilter },
  };
}
