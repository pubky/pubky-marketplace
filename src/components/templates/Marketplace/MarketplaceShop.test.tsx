import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commerceConfig from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import { CommerceCatalogEntryModel } from '@/models/commerce/commerce.models';
import { CommerceHomeserverService } from '@/services/homeserver/commerce/commerce';
import { LocalCommerceService } from '@/services/local/commerce/commerce';
import { useAuthStore } from '@/stores/auth/auth.store';
import {
  COMMERCE_FIXTURE_BUYER,
  COMMERCE_FIXTURE_SELLER,
  createCommerceCatalogEntryFixture,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceShop } from './MarketplaceShop';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/' }));

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/hooks/useCommerceShopFollow/useCommerceShopFollow', () => ({
  useCommerceShopFollow: () => ({ isFollowing: false, isMutating: false, isLoading: false, toggle: vi.fn() }),
}));
vi.mock('@/hooks/useSellerPaymentBadges/useSellerPaymentBadges', () => ({ useSellerPaymentBadges: () => [] }));
vi.mock('@/hooks/useMarketplaceReviews/useMarketplaceReviews', () => ({
  useMarketplaceReviews: () => ({ filterSummary: null }),
}));
vi.mock('@/hooks/useLiveSellerShop/useLiveSellerShop', () => ({ useLiveSellerShop: () => true }));
vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', () => ({ useMarketplaceMediaUrl: () => undefined }));
vi.mock('@/hooks/useSellingAvailability/useSellingAvailability', () => ({
  useSellingAvailability: () => ({ held: false, sellingMessage: null }),
}));
vi.mock('@/organisms/Marketplace/MarketplaceReviewsSection', () => ({ MarketplaceReviewsSection: () => null }));
vi.mock('@/organisms/Marketplace/MarketplaceReputationHeader', () => ({ MarketplaceReputationHeader: () => null }));
vi.mock('@/organisms/Marketplace/MarketplaceCommunityTags', () => ({ MarketplaceCommunityTags: () => null }));
vi.mock('@/organisms/Marketplace/MarketplaceListingCard', () => ({
  MarketplaceListingCard: ({ listing }: { listing: { title: string } }) => (
    <article data-testid="shop-listing-card">{listing.title}</article>
  ),
}));

const asWire = (record: CommerceListingRecord): Record<string, unknown> => JSON.parse(JSON.stringify(record));

const active = createCommerceListingFixture({ listingId: 'boots_01', title: 'Vintage leather boots' });
const paused = createCommerceListingFixture({ listingId: 'watch_01', state: 'paused', title: 'Paused watch' });

function listingCount(): string | null {
  const label = screen.getByText('Listings');
  return label.previousElementSibling?.textContent ?? null;
}

describe('MarketplaceShop storefront grid', () => {
  beforeEach(async () => {
    useAuthStore.setState({ currentUserPubky: COMMERCE_FIXTURE_BUYER });
    vi.spyOn(commerceConfig, 'getCommerceAdapterMode').mockReturnValue('transaction-service');
    // The index answers the seller's active listings only; nothing else comes from Nexus.
    vi.spyOn(CommerceController, 'fetchSellerCatalogListingsPage').mockResolvedValue({
      fetchedCount: 1,
      hasMore: false,
      nextSkip: 1,
    });
    vi.spyOn(CommerceHomeserverService, 'fetchJsonIfFound').mockImplementation(async (url: string) => ({
      found: true,
      json: asWire(url.endsWith('/watch_01') ? paused : active),
    }));
    await LocalCommerceService.upsertShop(createCommerceShopFixture(), 'synced');
    await LocalCommerceService.bulkUpsertCatalogEntries([createCommerceCatalogEntryFixture()]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves out a paused listing whose record a review summary fetched, and does not count it', async () => {
    // The reviews section reads a reviewed listing's record this way, so it shows
    // even when paused; the read caches the record for the seller.
    await expect(
      CommerceController.getOrFetchListingIfFound(COMMERCE_FIXTURE_SELLER, 'watch_01'),
    ).resolves.toMatchObject({ state: 'paused' });

    render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

    await waitFor(() => expect(screen.getAllByTestId('shop-listing-card')).toHaveLength(1));
    expect(screen.getByTestId('shop-listing-card')).toHaveTextContent('Vintage leather boots');
    expect(screen.queryByText('Paused watch')).not.toBeInTheDocument();
    expect(listingCount()).toBe('1');
  });

  it('shows the empty storefront when every cached listing is paused', async () => {
    await CommerceController.getOrFetchListingIfFound(COMMERCE_FIXTURE_SELLER, 'watch_01');
    const entry = createCommerceCatalogEntryFixture({ state: 'paused', revision: 2 });
    await LocalCommerceService.bulkUpsertCatalogEntries([entry]);

    render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

    await waitFor(() => expect(screen.getByText('No listings from this seller yet')).toBeInTheDocument());
    expect(screen.queryByTestId('shop-listing-card')).not.toBeInTheDocument();
    expect(listingCount()).toBe('0');
  });

  it('renders a solo shop storefront cleanly when sellerStatus and policies are absent', async () => {
    await LocalCommerceService.upsertShop(
      createCommerceShopFixture({
        name: 'Quiet Solo Shop',
        shippingPolicy: '',
        returnPolicy: '',
        sellerStatus: undefined,
        sellerStatusConfirmedAt: undefined,
      }),
      'synced',
    );

    render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

    expect(await screen.findByRole('heading', { name: 'Quiet Solo Shop' })).toBeInTheDocument();
    expect(screen.queryByTestId('seller-status-badge-private')).not.toBeInTheDocument();
    expect(screen.queryByTestId('seller-status-badge-trader')).not.toBeInTheDocument();
  });

  it('paginates storefronts past 30 listings with Load more and updates the listing count', async () => {
    const firstPage = Array.from({ length: 30 }, (_, index) =>
      createCommerceCatalogEntryFixture({
        id: `${COMMERCE_FIXTURE_SELLER}:item_${index}`,
        listing_id: `item_${index}`,
        title: `Store Item ${index}`,
      }),
    );
    const secondPage = Array.from({ length: 5 }, (_, index) =>
      createCommerceCatalogEntryFixture({
        id: `${COMMERCE_FIXTURE_SELLER}:item_${30 + index}`,
        listing_id: `item_${30 + index}`,
        title: `Store Item ${30 + index}`,
      }),
    );
    await LocalCommerceService.bulkUpsertCatalogEntries(firstPage);

    const fetchPage = vi
      .spyOn(CommerceController, 'fetchSellerCatalogListingsPage')
      .mockResolvedValueOnce({ fetchedCount: 30, hasMore: true, nextSkip: 30 })
      .mockImplementationOnce(async () => {
        await LocalCommerceService.bulkUpsertCatalogEntries(secondPage);
        return { fetchedCount: 5, hasMore: false, nextSkip: 35 };
      });

    render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

    await waitFor(() => expect(screen.getByTestId('shop-load-more')).toBeInTheDocument());
    // 1 fixture entry from beforeEach + 30 entries = 31+.
    expect(listingCount()).toBe('31+');

    fireEvent.click(screen.getByTestId('shop-load-more'));

    await waitFor(() => expect(screen.queryByTestId('shop-load-more')).not.toBeInTheDocument());
    expect(fetchPage).toHaveBeenNthCalledWith(2, COMMERCE_FIXTURE_SELLER, { skip: 30 });
    expect(screen.getAllByTestId('shop-listing-card')).toHaveLength(36);
    expect(listingCount()).toBe('36');
  });

  it('keeps Load more listings visible when page 0 filters down to zero open cards while hasMore is true', async () => {
    // Clear default active listing and seed 30 ended-but-indexed-active auctions on page 0.
    await CommerceCatalogEntryModel.table.clear();
    const pastIso = '2020-01-01T00:00:00.000Z';
    const endedAuctions = Array.from({ length: 30 }, (_, index) =>
      createCommerceCatalogEntryFixture({
        id: `${COMMERCE_FIXTURE_SELLER}:ended_${index}`,
        listing_id: `ended_${index}`,
        title: `Ended Auction ${index}`,
        sale_format: 'auction',
        auction: {
          startsAt: '2019-12-01T00:00:00.000Z',
          endsAt: pastIso,
          buyNowPrice: null,
          minimumIncrement: { amountMinor: 100, currency: 'USD', exponent: 2 },
        },
      }),
    );
    const activePageTwo = [
      createCommerceCatalogEntryFixture({
        id: `${COMMERCE_FIXTURE_SELLER}:open_item`,
        listing_id: 'open_item',
        title: 'Open Page Two Item',
      }),
    ];
    await LocalCommerceService.bulkUpsertCatalogEntries(endedAuctions);

    const fetchPage = vi
      .spyOn(CommerceController, 'fetchSellerCatalogListingsPage')
      .mockResolvedValueOnce({ fetchedCount: 30, hasMore: true, nextSkip: 30 })
      .mockImplementationOnce(async () => {
        await LocalCommerceService.bulkUpsertCatalogEntries(activePageTwo);
        return { fetchedCount: 1, hasMore: false, nextSkip: 31 };
      });

    render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

    const loadMore = await screen.findByTestId('shop-load-more');
    expect(loadMore).toBeInTheDocument();
    expect(screen.queryByTestId('shop-listing-card')).not.toBeInTheDocument();

    fireEvent.click(loadMore);

    await waitFor(() => expect(screen.getAllByTestId('shop-listing-card')).toHaveLength(1));
    expect(fetchPage).toHaveBeenNthCalledWith(2, COMMERCE_FIXTURE_SELLER, { skip: 30 });
    expect(screen.getByText('Open Page Two Item')).toBeInTheDocument();
  });

  describe('store mode', () => {
    afterEach(() => setStoreSeller(undefined));

    it('reaches the seller through Messages, with no profile link or Market back link', async () => {
      setStoreSeller(COMMERCE_FIXTURE_SELLER);
      render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

      await waitFor(() => expect(screen.getByTestId('store-message-seller')).toBeInTheDocument());
      expect(screen.queryByRole('link', { name: 'Market' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('link', { name: /Contact seller|View seller profile|profile/i }),
      ).not.toBeInTheDocument();
    });

    it('does not send a buyer of an empty store to browse a market', async () => {
      setStoreSeller(COMMERCE_FIXTURE_SELLER);
      await LocalCommerceService.bulkUpsertCatalogEntries([
        createCommerceCatalogEntryFixture({ state: 'paused', revision: 2 }),
      ]);
      render(<MarketplaceShop sellerPubky={COMMERCE_FIXTURE_SELLER} />);

      await waitFor(() => expect(screen.getByText('Check back later.')).toBeInTheDocument());
      expect(screen.queryByRole('link', { name: 'Browse the market' })).not.toBeInTheDocument();
    });
  });
});
