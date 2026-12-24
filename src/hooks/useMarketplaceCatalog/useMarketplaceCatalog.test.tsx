import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { DatabaseContext } from '@/providers/DatabaseProvider/DatabaseProvider';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  createCommerceCatalogEntryFixture,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { toCommerceListingModel } from '@/test/fixtures/commerce/listing-models';
import { setStoreSeller } from '@/test-utils/store-mode';
import { useMarketplaceCatalog } from './useMarketplaceCatalog';
import {
  catalogItemFromCatalogEntry,
  catalogItemFromListingModel,
  type MarketplaceCatalogFilters,
} from './useMarketplaceCatalog.utils';

const mockGetAllListings = vi.fn();
const mockGetAllCatalogEntries = vi.fn();
const mockGetAllShops = vi.fn();
const mockFetchCatalogListingsPage = vi.fn();
const mockFetchPaymentMethodCatalog = vi.fn();
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getAllListings: () => mockGetAllListings(),
    getAllCatalogEntries: () => mockGetAllCatalogEntries(),
    getAllShops: () => mockGetAllShops(),
    fetchCatalogListingsPage: (filters: unknown, options?: unknown) => mockFetchCatalogListingsPage(filters, options),
    fetchPaymentMethodCatalog: (method: unknown, filters: unknown) => mockFetchPaymentMethodCatalog(method, filters),
  },
}));

const mockGetCommerceAdapterMode = vi.fn();
vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return {
    ...actual,
    getCommerceAdapterMode: () => mockGetCommerceAdapterMode(),
  };
});

// The mocked controller reads return plain values, so the live query can hand
// them straight back; `undefined` models a cache read that has not resolved.
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (queryFn: () => unknown) => queryFn(),
}));

function toShopModel(record: CommerceShopRecord) {
  return { id: record.ownerPubky, owner_id: record.ownerPubky, record };
}

const readyWrapper = ({ children }: { children: ReactNode }) => (
  <DatabaseContext.Provider value={{ isReady: true, error: null, retry: async () => {} }}>
    {children}
  </DatabaseContext.Provider>
);

describe('useMarketplaceCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCommerceStore.getState().reset();
    mockGetCommerceAdapterMode.mockReturnValue('unavailable');
    mockGetAllListings.mockReturnValue([]);
    mockGetAllCatalogEntries.mockReturnValue([]);
    mockGetAllShops.mockReturnValue([]);
    mockFetchCatalogListingsPage.mockResolvedValue({ fetchedCount: 0, hasMore: false, nextSkip: 0 });
    mockFetchPaymentMethodCatalog.mockResolvedValue([]);
  });

  it('uses independent category filters without changing the browse filters', () => {
    const cached = toCommerceListingModel(createCommerceListingFixture());
    mockGetAllListings.mockReturnValue([cached]);
    useCommerceStore.getState().setQuery('unrelated search');
    useCommerceStore.getState().setCategoryId('unrelated-category');
    useCommerceStore.getState().setAttributeFilter('color', 'unrelated');
    const filters: MarketplaceCatalogFilters = {
      query: '',
      categoryId: cached.record.categoryId,
      saleFormat: 'all',
      conditions: [],
      minimumPriceMinor: null,
      maximumPriceMinor: null,
      countryCode: null,
      sort: 'newest',
    };
    const { result } = renderHook(() => useMarketplaceCatalog([], [], filters), { wrapper: readyWrapper });
    expect(result.current.listings).toEqual([catalogItemFromListingModel(cached)]);
    expect(useCommerceStore.getState().query).toBe('unrelated search');
    expect(useCommerceStore.getState().categoryId).toBe('unrelated-category');
  });

  it('seeds the grid from server listings while the Dexie cache is unresolved', () => {
    mockGetAllListings.mockReturnValue(undefined);
    mockGetAllCatalogEntries.mockReturnValue(undefined);
    mockGetAllShops.mockReturnValue(undefined);
    const seed = catalogItemFromListingModel(toCommerceListingModel(createCommerceListingFixture()));

    const { result } = renderHook(() => useMarketplaceCatalog([seed]), { wrapper: readyWrapper });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.listings).toEqual([seed]);
  });

  it('does not refresh or replace SSR listings before the database is ready', () => {
    const seed = catalogItemFromListingModel(toCommerceListingModel(createCommerceListingFixture()));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <DatabaseContext.Provider value={{ isReady: false, error: null, retry: async () => {} }}>
        {children}
      </DatabaseContext.Provider>
    );

    const { result } = renderHook(() => useMarketplaceCatalog([seed]), { wrapper });

    expect(mockFetchCatalogListingsPage).not.toHaveBeenCalled();
    expect(result.current.listings).toEqual([seed]);
  });

  it('renders cached listings immediately while the Nexus refresh is still in flight', async () => {
    const cached = toCommerceListingModel(createCommerceListingFixture());
    mockGetAllListings.mockReturnValue([cached]);
    mockGetAllShops.mockReturnValue([toShopModel(createCommerceShopFixture())]);
    mockFetchCatalogListingsPage.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.listings).toEqual([catalogItemFromListingModel(cached)]);
    expect(result.current.shopsBySeller.get(cached.seller_id)?.name).toBe('Satoshi Vintage');
    await waitFor(() =>
      expect(mockFetchCatalogListingsPage).toHaveBeenCalledWith(
        {
          saleFormat: 'all',
          conditions: [],
          sort: 'newest',
          countryCode: null,
        },
        undefined,
      ),
    );
  });

  it('seeds shopsBySeller from SSR shop records before Dexie hydrates', () => {
    mockGetAllShops.mockReturnValue(undefined);
    const shop = createCommerceShopFixture({ name: 'Satoshi Vintage' });

    const { result } = renderHook(() => useMarketplaceCatalog([], [shop]), { wrapper: readyWrapper });

    expect(result.current.shopsBySeller.get(shop.ownerPubky)?.name).toBe('Satoshi Vintage');
  });

  it('renders index-discovered entries without any cached record', () => {
    const entry = createCommerceCatalogEntryFixture();
    mockGetAllCatalogEntries.mockReturnValue([entry]);

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.listings).toEqual([catalogItemFromCatalogEntry(entry)]);
  });

  it('stays in the loading state over an empty cache until the first refresh settles', async () => {
    let rejectRefresh: ((reason: Error) => void) | undefined;
    mockFetchCatalogListingsPage.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectRefresh = reject;
      }),
    );

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.isLoading).toBe(true);

    act(() => rejectRefresh?.(new Error('nexus unreachable')));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.listings).toEqual([]);
  });

  it('keeps rendering the cached catalog when the Nexus refresh fails', async () => {
    const cached = toCommerceListingModel(createCommerceListingFixture());
    mockGetAllListings.mockReturnValue([cached]);
    mockFetchCatalogListingsPage.mockRejectedValue(new Error('nexus unreachable'));

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    await waitFor(() => expect(mockFetchCatalogListingsPage).toHaveBeenCalled());
    expect(result.current.isLoading).toBe(false);
    expect(result.current.listings).toEqual([catalogItemFromListingModel(cached)]);
  });

  it('never queries Nexus in sandbox mode and reads only the seeded cache', () => {
    mockGetCommerceAdapterMode.mockReturnValue('sandbox');
    const cached = toCommerceListingModel(createCommerceListingFixture());
    mockGetAllListings.mockReturnValue([cached]);

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(mockFetchCatalogListingsPage).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.listings).toEqual([catalogItemFromListingModel(cached)]);
    expect(result.current.adapterMode).toBe('sandbox');
  });

  it('refetches from Nexus when server-side filters change', async () => {
    renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    await waitFor(() =>
      expect(mockFetchCatalogListingsPage).toHaveBeenCalledWith(
        {
          saleFormat: 'all',
          conditions: [],
          sort: 'newest',
          countryCode: null,
        },
        undefined,
      ),
    );

    act(() => useCommerceStore.getState().setSaleFormat('auction'));

    await waitFor(() =>
      expect(mockFetchCatalogListingsPage).toHaveBeenLastCalledWith(
        {
          saleFormat: 'auction',
          conditions: [],
          sort: 'newest',
          countryCode: null,
        },
        undefined,
      ),
    );
    expect(mockFetchCatalogListingsPage).toHaveBeenCalledTimes(2);
  });

  it('refetches from Nexus when the sort switches to ending soon', async () => {
    renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    await waitFor(() => expect(mockFetchCatalogListingsPage).toHaveBeenCalledTimes(1));

    act(() => useCommerceStore.getState().setSort('ending_soon'));

    await waitFor(() =>
      expect(mockFetchCatalogListingsPage).toHaveBeenLastCalledWith(
        {
          saleFormat: 'all',
          conditions: [],
          sort: 'ending_soon',
          countryCode: null,
        },
        undefined,
      ),
    );
  });

  it('loads subsequent pages via loadMore and resets pagination when filters change', async () => {
    mockFetchCatalogListingsPage
      .mockResolvedValueOnce({ fetchedCount: 30, hasMore: true, nextSkip: 30 })
      .mockResolvedValueOnce({ fetchedCount: 12, hasMore: false, nextSkip: 42 })
      .mockResolvedValueOnce({ fetchedCount: 5, hasMore: false, nextSkip: 5 });

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    await waitFor(() => expect(result.current.hasMore).toBe(true));
    expect(mockFetchCatalogListingsPage).toHaveBeenCalledWith(
      { saleFormat: 'all', conditions: [], sort: 'newest', countryCode: null },
      undefined,
    );

    await act(async () => {
      await result.current.loadMore();
    });

    expect(mockFetchCatalogListingsPage).toHaveBeenLastCalledWith(
      { saleFormat: 'all', conditions: [], sort: 'newest', countryCode: null },
      { skip: 30 },
    );
    expect(result.current.hasMore).toBe(false);

    act(() => useCommerceStore.getState().setSaleFormat('auction'));
    await waitFor(() => expect(mockFetchCatalogListingsPage).toHaveBeenCalledTimes(3));
    expect(mockFetchCatalogListingsPage).toHaveBeenLastCalledWith(
      { saleFormat: 'auction', conditions: [], sort: 'newest', countryCode: null },
      undefined,
    );
  });

  it('derives facetPool from countryFacetPool without calling filterMarketplaceCatalog twice per render', async () => {
    const utils = await import('./useMarketplaceCatalog.utils');
    const filterSpy = vi.spyOn(utils, 'filterMarketplaceCatalog');
    const usEntry = createCommerceCatalogEntryFixture({ id: 'a:us', listing_id: 'us', country_code: 'US' });
    const ptEntry = createCommerceCatalogEntryFixture({ id: 'a:pt', listing_id: 'pt', country_code: 'PT' });
    mockGetAllCatalogEntries.mockReturnValue([usEntry, ptEntry]);
    useCommerceStore.getState().setCountryCode('PT');
    filterSpy.mockClear();

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.countryFacetPool).toHaveLength(2);
    expect(result.current.facetPool.map((item) => item.listingId)).toEqual(['pt']);
    expect(filterSpy).toHaveBeenCalledTimes(1);
    filterSpy.mockRestore();
  });
});

describe('useMarketplaceCatalog payment-method filter', () => {
  const ACCEPTING = 'a'.repeat(52);
  const OTHER = 'b'.repeat(52);
  const accepting = createCommerceCatalogEntryFixture({ id: `${ACCEPTING}:boots_01`, seller_id: ACCEPTING });
  const other = createCommerceCatalogEntryFixture({
    id: `${OTHER}:boots_02`,
    seller_id: OTHER,
    listing_id: 'boots_02',
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useCommerceStore.getState().reset();
    mockGetCommerceAdapterMode.mockReturnValue('transaction-service');
    mockGetAllListings.mockReturnValue([]);
    mockGetAllCatalogEntries.mockReturnValue([accepting, other]);
    mockGetAllShops.mockReturnValue([]);
    mockFetchCatalogListingsPage.mockResolvedValue({ fetchedCount: 0, hasMore: false, nextSkip: 0 });
  });

  it('is off and filters nothing while no payment method is chosen', () => {
    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.paymentFilter).toEqual({ method: null, status: 'off', sellers: null });
    expect(result.current.listings).toHaveLength(2);
    expect(mockFetchPaymentMethodCatalog).not.toHaveBeenCalled();
  });

  it('shows only listings from sellers who accept the method once the set is read', async () => {
    let land: (() => void) | undefined;
    mockFetchPaymentMethodCatalog.mockImplementation(
      (method: 'paypal') =>
        new Promise<string[]>((resolve) => {
          land = () => {
            useCommerceStore.getState().setPaymentMethodSellers(method, [ACCEPTING]);
            resolve([ACCEPTING]);
          };
        }),
    );
    useCommerceStore.getState().setPaymentMethod('paypal');

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.listings).toEqual([]);
    act(() => land?.());
    await waitFor(() => expect(result.current.paymentFilter.status).toBe('ready'));
    expect(result.current.listings).toEqual([catalogItemFromCatalogEntry(accepting)]);
    expect(result.current.facetPool).toEqual([catalogItemFromCatalogEntry(accepting)]);
    expect(mockFetchPaymentMethodCatalog).toHaveBeenCalledWith('paypal', {
      saleFormat: 'all',
      conditions: [],
      sort: 'newest',
      countryCode: null,
    });
  });

  it('uses the set remembered this session while a fresh read is in flight', () => {
    useCommerceStore.getState().setPaymentMethodSellers('bitcoin', [OTHER]);
    mockFetchPaymentMethodCatalog.mockReturnValue(new Promise(() => {}));
    useCommerceStore.getState().setPaymentMethod('bitcoin');

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.paymentFilter.status).toBe('ready');
    expect(result.current.listings).toEqual([catalogItemFromCatalogEntry(other)]);
  });

  it('claims no matches and reports unavailable when the set cannot be read', async () => {
    mockFetchPaymentMethodCatalog.mockRejectedValue(new TypeError('offline'));
    useCommerceStore.getState().setPaymentMethod('usdt');

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    await waitFor(() => expect(result.current.paymentFilter.status).toBe('unavailable'));
    expect(result.current.listings).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('re-reads the set when a server-side filter changes', async () => {
    useCommerceStore.getState().setPaymentMethod('paypal');
    renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });
    await waitFor(() => expect(mockFetchPaymentMethodCatalog).toHaveBeenCalledTimes(1));

    act(() => useCommerceStore.getState().setSaleFormat('auction'));

    await waitFor(() => expect(mockFetchPaymentMethodCatalog).toHaveBeenCalledTimes(2));
    expect(mockFetchPaymentMethodCatalog).toHaveBeenLastCalledWith(
      'paypal',
      expect.objectContaining({ saleFormat: 'auction' }),
    );
  });

  it('never applies the payment filter to explicit filters (similar items)', () => {
    useCommerceStore.getState().setPaymentMethod('paypal');
    const filters: MarketplaceCatalogFilters = {
      query: '',
      categoryId: null,
      saleFormat: 'all',
      conditions: [],
      minimumPriceMinor: null,
      maximumPriceMinor: null,
      countryCode: null,
      sort: 'newest',
    };

    const { result } = renderHook(() => useMarketplaceCatalog([], [], filters), { wrapper: readyWrapper });

    expect(result.current.paymentFilter.status).toBe('off');
    expect(result.current.listings).toHaveLength(2);
    expect(mockFetchPaymentMethodCatalog).not.toHaveBeenCalled();
  });

  it('is off outside the durable service', () => {
    mockGetCommerceAdapterMode.mockReturnValue('sandbox');
    useCommerceStore.getState().setPaymentMethod('paypal');

    const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

    expect(result.current.paymentFilter.status).toBe('off');
    expect(mockFetchPaymentMethodCatalog).not.toHaveBeenCalled();
  });

  describe('store mode', () => {
    const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';
    const OTHER_SELLER = 'o1gg96ewuojmopcjbz8895478wdtxtzzuxnfjjz8o8e77csa1ngo';

    afterEach(() => {
      setStoreSeller(undefined);
    });

    it('refreshes the catalog even when the adapter is sandbox and filters out foreign sellers', async () => {
      setStoreSeller(STORE_SELLER);
      mockGetCommerceAdapterMode.mockReturnValue('sandbox');
      const own = createCommerceCatalogEntryFixture({
        id: `${STORE_SELLER}:own_01`,
        seller_id: STORE_SELLER,
        listing_id: 'own_01',
      });
      const foreign = createCommerceCatalogEntryFixture({
        id: `${OTHER_SELLER}:foreign_01`,
        seller_id: OTHER_SELLER,
        listing_id: 'foreign_01',
      });
      mockGetAllCatalogEntries.mockReturnValue([own, foreign]);

      const { result } = renderHook(() => useMarketplaceCatalog(), { wrapper: readyWrapper });

      await waitFor(() => expect(mockFetchCatalogListingsPage).toHaveBeenCalledTimes(1));
      expect(result.current.listings.map((item) => item.id)).toEqual([own.id]);
    });
  });
});
