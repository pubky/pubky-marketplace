import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAPABILITIES } from '@/config/app';
import { COMMERCE_LISTING_MAX_QUANTITY } from '@/config/commerce';
import { CHECKOUT_HOLD_COPY } from '@/libs/commerce/checkout-hold';
import { getMarketplaceOfferCheckoutRoute } from '@/libs/commerce/checkout-phase';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import type { CommerceListingRecord } from '@/libs/commerce/marketplace-records';
import { resetRuntimeConfigForTests } from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import type { CommerceReputationSnippet } from '@/models/commerce/commerce.schema';
import type { MarketplaceOffer } from '@/services/marketplace/marketplace';
import type { GrantSigner } from '@/stores/auth/auth.types';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  COMMERCE_FIXTURE_SELLER,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { toCommerceListingModel, toCommerceShopModel } from '@/test/fixtures/commerce/listing-models';
import { parseContractFaithfulOffer } from '@/test/fixtures/commerce/offer-award';
import { createOrderFixture } from '@/test/fixtures/commerce/orders';
import { createListingProjectionFixture } from '@/test/fixtures/commerce/projections';
import { setEmbedded } from '@/test-utils/embedded';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceListing } from './MarketplaceListing';

const LOCKS_POLICY_URL = `pubky://${COMMERCE_FIXTURE_SELLER}/pub/locks.app/boots_01.json`;
const cartAdd = vi.hoisted(() => vi.fn());
const toastSpy = vi.hoisted(() => vi.fn());
const hostRequest = vi.hoisted(() => vi.fn(() => false));
const publicAvailabilityRead = vi.hoisted(() => vi.fn());
const paymentBadgesRead = vi.hoisted(() => vi.fn());
const projectionRefresh = vi.hoisted(() => vi.fn());
const refreshListingCalls = vi.hoisted(() => vi.fn<() => Promise<CommerceListingRecord | null>>(async () => null));
const confirmRemovedCalls = vi.hoisted(() => vi.fn());
const listingRating = vi.hoisted((): { value: CommerceReputationSnippet | null | 'unavailable' | undefined } => ({
  value: null,
}));
const authState = vi.hoisted(() => ({
  currentUserPubky: 'b'.repeat(52) as string | null,
  session: { grant: {} } as { grant: object } | null,
  hasProfile: true as boolean | null,
  hasHydrated: true,
  isRestoringSession: false,
  isLoggingOut: false,
  sessionExport: null as string | null,
  grantSessionRecordId: null as string | null,
  sessionRestoreDeferred: false,
  grantSigner: 'ring' as GrantSigner,
  setShowSignInDialog: vi.fn(),
}));
const sessionState = vi.hoisted(() => ({
  pubky: null as string | null,
}));

const view = vi.hoisted(() => ({
  adapterMode: 'transaction-service' as 'transaction-service' | 'sandbox' | 'locks-paykit',
  listing: null as ReturnType<typeof toCommerceListingModel> | null,
  shop: null as ReturnType<typeof toCommerceShopModel> | null,
  projection: null as ReturnType<typeof createListingProjectionFixture> | null,
  projectionLoading: false,
  projectionError: null as string | null,
  listingRemoved: false,
  fetchFailure: null as unknown,
  confirmedRemoved: false as boolean | Error,
  needsSession: false,
  publicStock: null as 'available' | 'reserved' | 'sold' | null,
  publicStockFailure: false,
  publicStockVariants: undefined as { variantId: string; soldOut: boolean }[] | undefined,
  hasFullHomeserverGrant: true,
  orders: [] as Array<{ order: ReturnType<typeof createOrderFixture> }>,
  ordersLoading: false,
  ordersError: null as string | null,
  offers: [] as MarketplaceOffer[],
  offersLoading: false,
  offersError: null as string | null,
  addressCountry: '',
  shippingProfile: null as unknown,
}));

vi.mock('@/libs/shop-session/bridge', () => ({
  requestShopHostAction: hostRequest,
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: toastSpy,
}));

vi.mock('@/hooks/useDefaultAddressCountry/useDefaultAddressCountry', () => ({
  useDefaultAddressCountry: () => view.addressCountry,
}));

vi.mock('@/hooks/useMarketplaceCartCount/useMarketplaceCartCount', () => ({ useMarketplaceCartCount: () => 0 }));
vi.mock('@/hooks/useMarketplaceActivityUnread/useMarketplaceActivityUnread', () => ({
  useMarketplaceActivityUnread: () => 0,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/marketplace/listing/seller/item',
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return { ...actual, getCommerceAdapterMode: () => view.adapterMode };
});

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>()),
  getMarketplaceGrantFlowEnabled: () => true,
}));

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier: () => unknown) => querier(),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getListing: () => view.listing,
    getShop: () => view.shop,
    refreshShopOrGetCached: () => Promise.resolve(null),
    refreshListing: refreshListingCalls,
    getOrFetchListing: () => (view.fetchFailure === null ? Promise.resolve(null) : Promise.reject(view.fetchFailure)),
    isListingConfirmedRemoved: (_seller: string, _listing: string, fetchError: unknown) => {
      confirmRemovedCalls(fetchError);
      return view.confirmedRemoved instanceof Error
        ? Promise.reject(view.confirmedRemoved)
        : Promise.resolve(view.confirmedRemoved);
    },
    getPublicListingAvailability: publicAvailabilityRead,
    fetchSellerPaymentBadges: paymentBadgesRead,
    fetchShippingProfile: () => Promise.resolve(view.shippingProfile),
    hasFullHomeserverGrant: () => view.hasFullHomeserverGrant,
    canRegisterListings: () => false,
    ensureListingRegistered: vi.fn(async () => {}),
    getMarketplaceMediaOwnerHomeserver: () => Promise.resolve('8um71us3fyw6h8wbcxb5ar3rwusy1a6u49956ikzojg3gcwd1dty'),
  },
}));

const sessionConnect = vi.hoisted(() => ({ onConnected: undefined as (() => void) | undefined }));

vi.mock('@/hooks/useMarketplaceSessionConnect/useMarketplaceSessionConnect', () => ({
  useMarketplaceSessionConnect: (options: { onConnected?: () => void }) => {
    sessionConnect.onConnected = options.onConnected;
    return {
      status: 'awaiting',
      authorizationUrl: 'pubkyauth://signin_grant?caps=%2Fpub%2Fpubky.app%2Fmarketplace-service%2Fv1%2F%3Arw',
      errorMessage: null,
      requestsFullGrant: false,
      requestsGrantReconnect: false,
      requestsGrantBootstrap: true,
      requestsPassport: false,
      approvalSigner: authState.grantSigner === 'ring' ? 'Pubky Ring' : 'your signer',
      start: vi.fn(),
      cancel: vi.fn(),
      copyAuthUrl: vi.fn(async () => {}),
      openInRing: vi.fn(),
      isOpeningRing: false,
    };
  },
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign((selector: (state: typeof authState) => unknown) => selector(authState), {
    getState: () => authState,
  }),
}));

vi.mock('@/hooks/useCommerceFavorite/useCommerceFavorite', () => ({
  useCommerceFavorite: () => ({ isFavorite: false, isMutating: false, toggle: vi.fn() }),
}));

vi.mock('@/hooks/useMarketplaceCart/useMarketplaceCart', () => ({
  useMarketplaceCart: () => ({
    items: [],
    itemCount: 0,
    subtotals: [],
    isLoading: false,
    add: cartAdd,
    update: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn(),
  }),
}));

vi.mock('@/services/marketplace/marketplace-session', () => ({
  MarketplaceSessionService: {
    getActiveSession: () => (sessionState.pubky ? { pubky: sessionState.pubky } : null),
  },
}));

vi.mock('@/hooks/useMarketplaceOffers/useMarketplaceOffers', () => ({
  useMarketplaceOffers: () => ({
    offers: view.offers,
    isLoading: view.offersLoading,
    error: view.offersError,
    needsSession: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('@/hooks/useMarketplaceOrders/useMarketplaceOrders', () => ({
  useMarketplaceOrders: () => ({
    orders: view.orders,
    isLoading: view.ordersLoading,
    error: view.ordersError,
    needsSession: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('@/hooks/useMarketplaceProjection/useMarketplaceProjection', () => ({
  useMarketplaceProjection: () => ({
    projection: view.projection,
    isLoading: view.projectionLoading,
    error: view.projectionError,
    listingRemoved: view.listingRemoved,
    needsSession: view.needsSession,
    refresh: projectionRefresh,
  }),
}));

vi.mock('@/hooks/useMarketplaceReviews/useMarketplaceReviews', () => ({
  useListingRating: () => listingRating.value,
  useMarketplaceReviews: () => ({ filterSummary: null }),
}));

vi.mock('@/hooks/useMeasurementSystem/useMeasurementSystem', () => ({
  useMeasurementSystem: () => 'metric',
}));

vi.mock('@/hooks/useIndicativeBtcRate/useIndicativeBtcRate', () => ({
  useIndicativeBtcRate: () => null,
}));

vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', async () => {
  return await import('@/test/mocks/marketplace-media-hooks');
});

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceCommunityTags', () => ({
  MarketplaceCommunityTags: () => null,
}));

vi.mock('@/organisms/Marketplace/MarketplaceMessageDialog', () => ({
  MarketplaceMessageDialog: () => <button type="button">Message seller</button>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceReviewsSection', () => ({
  MarketplaceReviewsSection: () => <section aria-label="Reviews" />,
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
});

describe('MarketplaceListing', () => {
  beforeEach(() => {
    view.adapterMode = 'transaction-service';
    view.listing = toCommerceListingModel(createCommerceListingFixture());
    view.shop = toCommerceShopModel(createCommerceShopFixture());
    view.projection = createListingProjectionFixture();
    view.projectionLoading = false;
    view.projectionError = null;
    view.addressCountry = '';
    view.shippingProfile = null;
    view.listingRemoved = false;
    view.fetchFailure = null;
    view.confirmedRemoved = false;
    confirmRemovedCalls.mockClear();
    refreshListingCalls.mockReset();
    refreshListingCalls.mockResolvedValue(null);
    view.needsSession = false;
    view.publicStock = null;
    view.publicStockFailure = false;
    view.publicStockVariants = undefined;
    publicAvailabilityRead.mockReset();
    publicAvailabilityRead.mockImplementation(async () =>
      view.publicStockFailure
        ? Promise.reject(new Error('offline'))
        : view.publicStock
          ? {
              aggregateId: 'listing:x',
              state: view.publicStock,
              serverTime: '2026-10-13T07:45:00.000Z',
              ...(view.publicStockVariants ? { variants: view.publicStockVariants } : {}),
            }
          : null,
    );
    paymentBadgesRead.mockReset();
    paymentBadgesRead.mockResolvedValue([]);
    view.hasFullHomeserverGrant = true;
    view.orders = [];
    view.ordersLoading = false;
    view.ordersError = null;
    view.offers = [];
    view.offersLoading = false;
    view.offersError = null;
    sessionState.pubky = null;
    listingRating.value = null;
    cartAdd.mockClear();
    toastSpy.mockClear();
    hostRequest.mockReset();
    hostRequest.mockReturnValue(false);
    projectionRefresh.mockReset();
    useCommerceStore.setState({ isRestoringMarketplaceSession: false });
    authState.currentUserPubky = 'b'.repeat(52);
    authState.session = { grant: {} };
    authState.hasProfile = true;
    authState.hasHydrated = true;
    authState.isRestoringSession = false;
    authState.isLoggingOut = false;
    authState.sessionExport = null;
    authState.grantSessionRecordId = null;
    authState.sessionRestoreDeferred = false;
    authState.grantSigner = 'ring';
    authState.setShowSignInDialog.mockClear();
  });

  const renderListing = (shareOrigin?: string) => {
    const listing = view.listing;
    if (!listing) throw new Error('Expected listing fixture');
    render(
      <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} shareOrigin={shareOrigin} />,
    );
    return listing;
  };

  it('uses the configured public alias and Shop wrapper path when sharing from another origin', () => {
    vi.stubEnv('PUBKY_RUNTIME_SHOP_PUBLIC_PATH', '/shop');
    resetRuntimeConfigForTests();
    try {
      const listing = renderListing('https://pubky.app');
      const share = screen.getByRole('link', { name: 'Share listing on Pubky' });
      const payload = new URL(share.getAttribute('href')!).searchParams.get('url');
      expect(payload).toBe(`https://pubky.app/shop/marketplace/listing/${listing.seller_id}/${listing.listing_id}`);
    } finally {
      vi.unstubAllEnvs();
      resetRuntimeConfigForTests();
    }
  });

  it('shares the public listing URL in Pubky while keeping the watchlist local', () => {
    const listing = renderListing();
    const link = screen.getByRole('link', { name: 'Share listing on Pubky' });
    const composer = new URL(link.getAttribute('href')!);
    expect(composer.origin + composer.pathname).toBe('https://pubky.app/share');
    const listingUrl = new URL(composer.searchParams.get('url')!);
    expect(listingUrl.origin).toBe(window.location.origin);
    expect(listingUrl.pathname).toBe(`/marketplace/listing/${listing.seller_id}/${listing.listing_id}`);
    expect(link).toHaveAttribute('target', '_top');
    expect(screen.getByRole('button', { name: /watchlist/i })).toBeInTheDocument();
  });

  describe('a listing that is not in the local catalog', () => {
    const notFoundOnHomeserver = new Error('homeserver 404');

    beforeEach(() => {
      view.listing = null;
      view.projection = null;
    });

    it('says the listing was removed when the homeserver and Nexus both answer 404', async () => {
      view.fetchFailure = notFoundOnHomeserver;
      view.confirmedRemoved = true;

      render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

      expect(await screen.findByText('This listing was removed.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Listing unavailable' })).toBeInTheDocument();
      expect(screen.queryByText('This listing could not be loaded.')).not.toBeInTheDocument();
      expect(confirmRemovedCalls).toHaveBeenCalledWith(notFoundOnHomeserver);
    });

    it('says the listing was removed when the transaction service reports the tombstone', async () => {
      view.fetchFailure = new Error('homeserver unreachable');
      view.listingRemoved = true;

      render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

      expect(await screen.findByText('This listing was removed.')).toBeInTheDocument();
      expect(screen.queryByText('This listing could not be loaded.')).not.toBeInTheDocument();
    });

    it('keeps the generic copy when the confirmation itself fails', async () => {
      view.fetchFailure = notFoundOnHomeserver;
      view.confirmedRemoved = new Error('confirmation failed');

      render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

      expect(await screen.findByText('This listing could not be loaded.')).toBeInTheDocument();
    });

    it('reads only the seeded catalog in sandbox mode', async () => {
      view.adapterMode = 'sandbox';
      view.fetchFailure = new Error('homeserver unreachable');

      render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

      expect(
        await screen.findByText('This listing is no longer in the local marketplace catalog.'),
      ).toBeInTheDocument();
    });

    it("reads the listing from the seller's homeserver in a sandbox store", async () => {
      view.adapterMode = 'sandbox';
      view.fetchFailure = new Error('homeserver unreachable');
      setStoreSeller(COMMERCE_FIXTURE_SELLER);

      try {
        render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

        expect(await screen.findByText('This listing could not be loaded.')).toBeInTheDocument();
      } finally {
        setStoreSeller(undefined);
      }
    });

    it('keeps the generic copy when the failure is transient or unconfirmed', async () => {
      view.fetchFailure = new Error('homeserver unreachable');

      render(<MarketplaceListing sellerPubky={COMMERCE_FIXTURE_SELLER} listingId="boots_01" />);

      expect(await screen.findByText('This listing could not be loaded.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Listing unavailable' })).toBeInTheDocument();
      expect(screen.queryByText('This listing was removed.')).not.toBeInTheDocument();
    });
  });

  it('does not show the approval card just for viewing a listing without a marketplace session', () => {
    view.projection = null;
    view.projectionError = 'A marketplace session is required.';
    view.needsSession = true;

    renderListing();

    expect(screen.getByRole('heading', { name: 'Vintage leather boots' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Message seller' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Reviews' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Authorize with Pubky Ring' })).not.toBeInTheDocument();
  });

  it('renders the seller block with shop identity, actions, and shipping copy', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['physical'],
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground shipping',
            price: { amountMinor: 899, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 5,
          },
        ],
      }),
    );

    renderListing();

    expect(screen.queryByText('Sold by')).not.toBeInTheDocument();
    expect(screen.getByText('Satoshi Vintage')).toBeInTheDocument();
    expect(screen.getByText('No rating yet')).toBeInTheDocument();
    expect(screen.queryByText(/Shop opened/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View storefront' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Message seller' })).toBeInTheDocument();
    expect(screen.getByText('Shipping: $8.99')).toHaveAttribute('data-slot', 'badge');
    expect(screen.queryByText('Shipping: Ground shipping $8.99')).not.toBeInTheDocument();
  });

  it.each(['flat', 'free'] as const)('labels %s zero-cost shipping as free', (pricing) => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['physical'],
        shippingOptions: [
          {
            id: 'shipping',
            label: 'Seller shipping',
            ...(pricing === 'flat'
              ? { pricing: 'flat' as const, price: { amountMinor: 0, currency: 'USD', exponent: 2 } }
              : { pricing: 'free' as const }),
            estimatedMinDays: 3,
            estimatedMaxDays: 5,
          },
        ],
      }),
    );
    renderListing();
    expect(screen.getByText('Shipping: Free')).toHaveAttribute('data-slot', 'badge');
    expect(screen.queryByText('Shipping: $0.00')).not.toBeInTheDocument();
  });

  it('describes pickup without promising shipping and keeps purchase ahead of details', () => {
    view.listing = toCommerceListingModel(createCommerceListingFixture({ fulfillmentMethods: ['pickup'] }));
    renderListing();
    expect(screen.getByText('Local pickup only')).toBeInTheDocument();
    expect(screen.getByText('Pickup location')).toBeInTheDocument();
    expect(screen.queryByText('Ships from')).not.toBeInTheDocument();
    expect(screen.queryByText(/Shipping: calculated/)).not.toBeInTheDocument();
    const purchase = screen.getByRole('button', { name: /Buy/ });
    expect(
      purchase.compareDocumentPosition(screen.getByRole('heading', { name: 'Item specifics' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows where a shipped listing ships to when the seller limits destinations', () => {
    view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['CH', 'LI'] }));
    renderListing();
    expect(screen.getByTestId('marketplace-listing-ships-to')).toHaveTextContent(
      'Ships to: Switzerland and Liechtenstein',
    );
  });

  describe('zone-priced shipping', () => {
    const zones = [
      {
        zoneId: 'eu',
        name: 'Europe',
        countries: ['DE', 'FR', 'PT'],
        rates: [
          {
            pricing: 'per_item' as const,
            rateId: 'std',
            label: 'Standard',
            estimatedMinDays: 6,
            estimatedMaxDays: 12,
            firstMinor: 899,
            additionalMinor: 450,
          },
        ],
      },
    ];
    const zoned = (overrides: Record<string, unknown> = {}) =>
      toCommerceListingModel(createCommerceListingFixture({ shippingZones: zones, ...overrides }));

    it('shows the rate to the buyer’s country with its delivery estimate', () => {
      view.listing = zoned();
      view.addressCountry = 'DE';
      renderListing();
      expect(
        screen.getByText('One item to Germany: Standard $8.99, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Shipping: calculated/)).not.toBeInTheDocument();
    });

    it('lists where it ships when the buyer’s country is unknown, and says so when the country is not served', () => {
      view.listing = zoned();
      view.addressCountry = '';
      renderListing();
      expect(screen.getByText('Ships to: Germany, France, and Portugal')).toBeInTheDocument();
      cleanup();

      view.addressCountry = 'BR';
      renderListing();
      expect(screen.getByText('Does not ship to Brazil. Ships to: Germany, France, and Portugal')).toBeInTheDocument();
    });

    it('does not quote a country the shop itself does not ship to', () => {
      view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['DE'] }));
      view.listing = zoned();
      view.addressCountry = 'FR';
      renderListing();
      expect(screen.getByText('Does not ship to France. Ships to: Germany')).toBeInTheDocument();
      expect(screen.queryByText(/One item to France/)).not.toBeInTheDocument();
    });

    it('says it ships nowhere when every country is excluded or outside the shop list', () => {
      view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['BR'] }));
      view.listing = zoned();
      view.addressCountry = '';
      renderListing();
      expect(screen.getByText('Does not ship to any country')).toBeInTheDocument();
    });

    it('reads a shared profile for the price', async () => {
      view.listing = toCommerceListingModel(createCommerceListingFixture({ shippingProfileId: 'worldwide' }));
      view.shippingProfile = {
        sha256: 'a'.repeat(64),
        record: {
          profileId: 'worldwide',
          name: 'Worldwide',
          currency: 'USD',
          exponent: 2,
          excludedCountries: [],
          zones,
        },
      };
      view.addressCountry = 'FR';
      renderListing();
      expect(
        await screen.findByText('One item to France: Standard $8.99, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
    });

    it('prices a buyer whose address says UK against a GB zone', () => {
      view.listing = zoned({
        shippingZones: [{ ...zones[0]!, countries: ['GB'] }],
      });
      view.addressCountry = 'uk';
      renderListing();
      expect(
        screen.getByText('One item to United Kingdom: Standard $8.99, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
    });

    it('prices no rate from a profile whose currency differs from the item', async () => {
      view.listing = toCommerceListingModel(createCommerceListingFixture({ shippingProfileId: 'worldwide' }));
      view.shippingProfile = {
        sha256: 'a'.repeat(64),
        record: {
          profileId: 'worldwide',
          name: 'Worldwide',
          currency: 'EUR',
          exponent: 2,
          excludedCountries: [],
          zones,
        },
      };
      view.addressCountry = 'FR';
      renderListing();
      expect(await screen.findByText(/rates use a different currency than the item/)).toBeInTheDocument();
      expect(screen.queryByText(/to France/)).not.toBeInTheDocument();
    });

    it('evaluates threshold shipping preview against the selected variant priceOverride', async () => {
      const thresholdZones = [
        {
          zoneId: 'eu',
          name: 'Europe',
          countries: ['DE'],
          rates: [
            {
              pricing: 'flat_free_over' as const,
              rateId: 'std',
              label: 'Standard',
              amountMinor: 899,
              freeOverMinor: 5_000,
              estimatedMinDays: 6,
              estimatedMaxDays: 12,
            },
          ],
        },
      ];
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          sale: {
            format: 'fixed_price',
            unitPrice: { amountMinor: 2_500, currency: 'USD', exponent: 2 },
            acceptsOffers: false,
          },
          shippingZones: thresholdZones,
          variants: [
            { id: 'basic', options: { edition: 'Basic' }, quantity: 3, mediaIds: [], enabled: true },
            {
              id: 'deluxe',
              options: { edition: 'Deluxe' },
              quantity: 2,
              mediaIds: [],
              enabled: true,
              priceOverride: { amountMinor: 6_000, currency: 'USD', exponent: 2 },
            },
          ],
        }),
      );
      view.projection = createListingProjectionFixture({
        availableQuantity: 5,
        variants: [
          { variantId: 'basic', availableQuantity: 3, soldOut: false },
          { variantId: 'deluxe', availableQuantity: 2, soldOut: false },
        ],
      });
      view.addressCountry = 'DE';
      const user = userEvent.setup();

      renderListing();
      expect(
        screen.getByText('One item to Germany: Standard $8.99, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();

      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'Deluxe · 2 left' }));

      expect(
        await screen.findByText('One item to Germany: Standard free, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
    });

    it('evaluates threshold shipping preview against live auction currentPrice', () => {
      const thresholdZones = [
        {
          zoneId: 'eu',
          name: 'Europe',
          countries: ['DE'],
          rates: [
            {
              pricing: 'flat_free_over' as const,
              rateId: 'std',
              label: 'Standard',
              amountMinor: 899,
              freeOverMinor: 5_000,
              estimatedMinDays: 6,
              estimatedMaxDays: 12,
            },
          ],
        },
      ];
      const startsAt = new Date(Date.now() - 60_000).toISOString();
      const endsAt = new Date(Date.now() + 60 * 60_000).toISOString();
      const auction = {
        format: 'auction' as const,
        startingPrice: { amountMinor: 2_500, currency: 'USD', exponent: 2 },
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        startsAt,
        endsAt,
        antiSnipingWindowSeconds: 300,
        antiSnipingExtensionSeconds: 300,
      };
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({ sale: auction, shippingZones: thresholdZones }),
      );
      view.addressCountry = 'DE';
      view.projection = createListingProjectionFixture({
        saleFormat: 'auction',
        auction: {
          status: 'active',
          startsAt,
          endsAt,
          minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
          currentPrice: { amountMinor: 4_000, currency: 'USD', exponent: 2 },
          bidCount: 2,
          leaderPubky: null,
          antiSnipingWindowSeconds: 300,
          antiSnipingExtensionSeconds: 300,
        },
      });

      renderListing();
      expect(
        screen.getByText('One item to Germany: Standard $8.99, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
      cleanup();

      view.projection = createListingProjectionFixture({
        saleFormat: 'auction',
        auction: {
          status: 'active',
          startsAt,
          endsAt,
          minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
          currentPrice: { amountMinor: 5_500, currency: 'USD', exponent: 2 },
          bidCount: 4,
          leaderPubky: null,
          antiSnipingWindowSeconds: 300,
          antiSnipingExtensionSeconds: 300,
        },
      });
      renderListing();
      expect(
        screen.getByText('One item to Germany: Standard free, 6-12 days. Final shipping is set at checkout.'),
      ).toBeInTheDocument();
    });

    it('offers no bidding on an auction priced by zones', () => {
      const auction = {
        format: 'auction' as const,
        startingPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        antiSnipingWindowSeconds: 300,
        antiSnipingExtensionSeconds: 300,
      };
      view.listing = toCommerceListingModel(createCommerceListingFixture({ sale: auction }));
      renderListing();
      expect(screen.getByRole('button', { name: 'Place a bid' })).toBeInTheDocument();
      cleanup();

      view.listing = zoned({ sale: auction });
      renderListing();
      expect(screen.getByTestId('zone-priced-auction-notice')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Place a bid' })).not.toBeInTheDocument();
    });

    it('shows only the listing’s own destinations, not the shop’s wider list', () => {
      view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['DE', 'IT'] }));
      view.listing = zoned();
      view.addressCountry = '';
      renderListing();
      expect(screen.getByText('Ships to: Germany')).toBeInTheDocument();
      expect(screen.queryByTestId('marketplace-listing-ships-to')).not.toBeInTheDocument();
    });

    it('quotes nothing under a shop restriction that names no usable country', () => {
      view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['CHE'] }));
      view.listing = zoned();
      view.addressCountry = 'DE';
      renderListing();
      expect(screen.queryByText(/One item to Germany/)).not.toBeInTheDocument();
      expect(screen.getByText(/Does not ship to/)).toBeInTheDocument();
    });

    it('does not say offers buy the shipped version on a zone-priced listing that delivers digitally', () => {
      const sale = {
        format: 'fixed_price' as const,
        unitPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
        acceptsOffers: true,
      };
      view.listing = zoned({ sale, fulfillmentMethods: ['physical', 'shipping', 'digital'] });
      view.projection = createListingProjectionFixture({
        fulfillmentMethods: ['shipping', 'digital'],
        digitalDelivery: { kind: 'email' },
      });
      renderListing();
      expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
      expect(screen.queryByTestId('marketplace-listing-digital-offer-note')).not.toBeInTheDocument();
    });

    it('offers no Make offer on a zone-priced listing that accepts offers', () => {
      const sale = {
        format: 'fixed_price' as const,
        unitPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
        acceptsOffers: true,
      };
      view.listing = toCommerceListingModel(createCommerceListingFixture({ sale }));
      renderListing();
      expect(screen.getByRole('button', { name: /Make offer/ })).toBeInTheDocument();
      cleanup();

      view.listing = zoned({ sale });
      renderListing();
      expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
    });
  });

  it("badges the seller's accepted payment methods", async () => {
    paymentBadgesRead.mockResolvedValue(['bitcoin', 'paypal']);
    const listing = renderListing();

    const list = await screen.findByRole('list', { name: 'Accepted payment methods' });
    expect(list).toHaveTextContent('Bitcoin');
    expect(list).toHaveTextContent('PayPal');
    expect(list).not.toHaveTextContent('USDT');
    expect(paymentBadgesRead).toHaveBeenCalledWith(listing.seller_id);
  });

  it('shows no payment row for a seller with no rails, or when the read fails', async () => {
    renderListing();
    await waitFor(() => expect(paymentBadgesRead).toHaveBeenCalledOnce());
    expect(screen.queryByTestId('marketplace-listing-payment-methods')).not.toBeInTheDocument();
    cleanup();

    paymentBadgesRead.mockResolvedValue(null);
    renderListing();
    await waitFor(() => expect(paymentBadgesRead).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('marketplace-listing-payment-methods')).not.toBeInTheDocument();
  });

  it('says nothing about destinations for a seller who ships anywhere, or for pickup only', () => {
    renderListing();
    expect(screen.queryByTestId('marketplace-listing-ships-to')).not.toBeInTheDocument();
    cleanup();

    view.shop = toCommerceShopModel(createCommerceShopFixture({ shipsToCountries: ['CH'] }));
    view.listing = toCommerceListingModel(createCommerceListingFixture({ fulfillmentMethods: ['pickup'] }));
    renderListing();
    expect(screen.queryByTestId('marketplace-listing-ships-to')).not.toBeInTheDocument();
  });

  // Digital delivery design §3 and §6 B7, B8.
  const digitalOnly = () =>
    toCommerceListingModel(
      createCommerceListingFixture({ fulfillmentMethods: ['digital'], package: undefined, shippingOptions: [] }),
    );

  it('badges a digital-only listing by its delivery kind and takes no offers', () => {
    view.listing = digitalOnly();
    view.projection = createListingProjectionFixture({
      fulfillmentMethods: ['digital'],
      digitalDelivery: { kind: 'file', contentType: 'application/pdf', sizeBytes: 12_582_912 },
    });
    renderListing();

    expect(screen.getByTestId('marketplace-listing-digital-badge')).toHaveTextContent('Instant download · PDF · 12 MB');
    expect(screen.queryByText('Ships from')).not.toBeInTheDocument();
    expect(screen.queryByText('Pickup location')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('marketplace-listing-digital-offer-note')).toHaveTextContent(
      "Offers aren't available on digital items yet.",
    );
  });

  it('shows the plain digital badge until the seller sets delivery', () => {
    view.listing = digitalOnly();
    view.projection = createListingProjectionFixture({ fulfillmentMethods: ['digital'], digitalDelivery: null });
    renderListing();

    expect(screen.getByTestId('marketplace-listing-digital-badge')).toHaveTextContent(/^Digital delivery$/);
  });

  it('keeps shipping facts and offers on a listing that ships and delivers digitally', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({ fulfillmentMethods: ['physical', 'shipping', 'digital'] }),
    );
    view.projection = createListingProjectionFixture({
      fulfillmentMethods: ['shipping', 'digital'],
      digitalDelivery: { kind: 'email' },
    });
    renderListing();

    expect(screen.getByText('Shipping: $12.00')).toHaveAttribute('data-slot', 'badge');
    expect(screen.getByTestId('marketplace-listing-digital-badge')).toHaveTextContent(
      'Emailed by the seller after payment',
    );
    expect(screen.getByText('Ships from')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Make offer/ })).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-listing-digital-offer-note')).toHaveTextContent(
      'Offers buy the shipped version.',
    );
  });

  it('takes offers on a listing that offers pickup and delivers digitally, for the pickup version', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['pickup', 'digital'],
        package: undefined,
        shippingOptions: [],
      }),
    );
    view.projection = createListingProjectionFixture({
      fulfillmentMethods: ['pickup', 'digital'],
      digitalDelivery: { kind: 'file', contentType: 'application/pdf', sizeBytes: 12_582_912 },
    });
    renderListing();

    expect(screen.getByRole('button', { name: /Make offer/ })).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-listing-digital-offer-note')).toHaveTextContent(
      'Offers buy the pickup version.',
    );
  });

  it('presents a Locks listing as digital delivery with no shipping or ship-from', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['digital'],
        package: undefined,
        shippingOptions: [],
        digitalLock: {
          policyUri: LOCKS_POLICY_URL,
          criterionId: 'criterion-1',
          contentPath: 'premium.txt',
          resourceHash: 'b'.repeat(64),
          minimumConfirmations: 6,
        },
      }),
    );
    renderListing();

    expect(screen.getByTestId('marketplace-listing-digital-badge')).toHaveTextContent('Digital');
    expect(screen.queryByText(/Shipping/)).not.toBeInTheDocument();
    expect(screen.queryByText('Ships from')).not.toBeInTheDocument();
    expect(screen.queryByText('Pickup location')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
  });

  it('offers Make offer on a pickup-only Buy-now listing that accepts offers', () => {
    view.listing = toCommerceListingModel(createCommerceListingFixture({ fulfillmentMethods: ['pickup'] }));
    renderListing();
    expect(screen.getByRole('button', { name: /Buy/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make offer' })).toBeEnabled();
  });

  it('shows no Make offer on a digital-only listing, which the service refuses offers on', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['digital'],
        digitalLock: {
          policyUri: `pubky://${'s'.repeat(52)}/pub/locks.app/policies/boots_01.json`,
          criterionId: 'criterion-1',
          contentPath: 'boots_01/archive.zip',
          resourceHash: 'a'.repeat(64),
          minimumConfirmations: 3,
        },
      }),
    );
    renderListing();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
  });

  it('shows no Make offer when the listing does not accept offers', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['pickup'],
        sale: {
          format: 'fixed_price',
          unitPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
          acceptsOffers: false,
        },
      }),
    );
    renderListing();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
  });

  it('keeps Make offer on a listing that ships as well as offering pickup', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({ fulfillmentMethods: ['physical', 'shipping', 'pickup'] }),
    );
    renderListing();
    expect(screen.getByRole('button', { name: 'Make offer' })).toBeEnabled();
  });

  describe.each(['paused', 'ended', 'removed'] as const)('a %s listing', (state) => {
    it('offers neither Make offer nor Buy', () => {
      view.listing = toCommerceListingModel(createCommerceListingFixture({ fulfillmentMethods: ['pickup'], state }));
      renderListing();
      expect(screen.queryByRole('button', { name: 'Make offer' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Buy/ })).toBeDisabled();
    });

    it('keeps Buy disabled and offers no Make offer before the marketplace session is known', () => {
      view.listing = toCommerceListingModel(createCommerceListingFixture({ fulfillmentMethods: ['pickup'], state }));
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      renderListing();
      expect(screen.queryByRole('button', { name: 'Make offer' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Buy/ })).toBeDisabled();
    });
  });

  it('offers Make offer on an active listing', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({ fulfillmentMethods: ['pickup'], state: 'active' }),
    );
    renderListing();
    expect(screen.getByRole('button', { name: 'Make offer' })).toBeEnabled();
  });

  describe('per-variant prices', () => {
    const pricedSizes = () =>
      toCommerceListingModel(
        createCommerceListingFixture({
          variants: [
            { id: 'size_s', options: { size: 'S' }, quantity: 3, mediaIds: [], enabled: true },
            {
              id: 'size_l',
              options: { size: 'L' },
              quantity: 2,
              mediaIds: [],
              enabled: true,
              priceOverride: { amountMinor: 15_000, currency: 'USD', exponent: 2 },
            },
          ],
        }),
      );

    it("shows a size's own price, not the listing price, when that size is selected", async () => {
      view.listing = pricedSizes();
      view.projection = createListingProjectionFixture({
        availableQuantity: 5,
        variants: [
          { variantId: 'size_s', availableQuantity: 0, soldOut: true },
          { variantId: 'size_l', availableQuantity: 2, soldOut: false },
        ],
      });

      renderListing();

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('L'),
      );
      expect(screen.getByText('$150.00')).toBeInTheDocument();
      expect(screen.queryByText('$125.00')).not.toBeInTheDocument();
    });

    it('follows the size the buyer picks', async () => {
      view.listing = pricedSizes();
      view.projection = createListingProjectionFixture({
        availableQuantity: 5,
        variants: [
          { variantId: 'size_s', availableQuantity: 3, soldOut: false },
          { variantId: 'size_l', availableQuantity: 2, soldOut: false },
        ],
      });
      const user = userEvent.setup();

      renderListing();
      await waitFor(() => expect(screen.getByText('$125.00')).toBeInTheDocument());
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'L · 2 left' }));

      expect(await screen.findByText('$150.00')).toBeInTheDocument();
      expect(screen.queryByText('$125.00')).not.toBeInTheDocument();
    });

    it('shows the listing price for a size with no price of its own', async () => {
      view.listing = pricedSizes();
      view.projection = createListingProjectionFixture({
        availableQuantity: 5,
        variants: [
          { variantId: 'size_s', availableQuantity: 3, soldOut: false },
          { variantId: 'size_l', availableQuantity: 2, soldOut: false },
        ],
      });

      renderListing();

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S'),
      );
      expect(screen.getByText('$125.00')).toBeInTheDocument();
    });
  });

  it('falls back to the seller pubky when no shop record exists', () => {
    view.shop = null;
    const listing = renderListing();

    expect(screen.getByText(`${listing.seller_id.slice(0, 10)}…`)).toBeInTheDocument();
    expect(screen.getByText('No rating yet')).toBeInTheDocument();
    expect(screen.queryByText('Shop opened Aug 2026')).not.toBeInTheDocument();
  });

  it("shows no stars for this product's rating from an index without trust buckets", () => {
    listingRating.value = { avg: 4.7, count: 12, verifiedCount: 9 };

    renderListing();

    expect(screen.getByText('No rating yet')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Rated/ })).not.toBeInTheDocument();
    expect(screen.queryByText('4.7')).not.toBeInTheDocument();
  });

  it("counts this product's rating from the index's exact scoped figure", () => {
    listingRating.value = {
      avg: 3.1,
      count: 12,
      verifiedCount: 9,
      scoped: {
        orders: 4,
        buyers: 3,
        sumBuyerMeans: 13.8,
        weightedSum: 18,
        weightTotal: 4,
        histogram: [0, 0, 0, 2, 2],
        firstIat: Date.parse('2026-08-01T00:00:00Z') / 1000,
        lastIat: Date.parse('2026-08-10T00:00:00Z') / 1000,
        sellerBuyers: null,
        sumSellerBuyerMeans: null,
      },
    };

    renderListing();

    expect(screen.getByRole('img', { name: 'Rated 4.6 out of 5 from 3 buyers, 4 orders' })).toBeInTheDocument();
    expect(screen.queryByTitle('12 reviews')).not.toBeInTheDocument();
  });

  it('shows no rating while the product rating is loading', () => {
    listingRating.value = undefined;

    renderListing();

    expect(screen.queryByTestId('marketplace-listing-rating')).not.toBeInTheDocument();
  });

  it('makes no rating claim when the index did not answer', () => {
    listingRating.value = 'unavailable';

    renderListing();

    expect(screen.queryByTestId('marketplace-listing-rating')).not.toBeInTheDocument();
    expect(screen.queryByText('No rating yet')).not.toBeInTheDocument();
  });

  it('requires a marketplace session before showing availability', async () => {
    view.projection = null;
    view.projectionError = 'A marketplace session is required.';
    view.needsSession = true;

    renderListing();

    const purchase = screen.getByRole('button', { name: 'Buy' });
    await waitFor(() => expect(purchase).toBeEnabled());
    expect(
      screen.queryByText('Connect to see availability before adding this item to your cart.'),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Buy' })).toHaveLength(1);
    expect(cartAdd).not.toHaveBeenCalled();
  });

  it('opens the Ring approval card from the single purchase button, without a duplicate callout', async () => {
    view.projection = null;
    view.projectionError = 'A marketplace session is required.';
    view.needsSession = true;
    const user = userEvent.setup();

    renderListing();

    await user.click(screen.getByRole('button', { name: 'Buy' }));

    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authorize with Pubky Ring' })).toBeInTheDocument();
    expect(
      screen.queryByText('Connect to see availability before adding this item to your cart.'),
    ).not.toBeInTheDocument();
  });

  describe('Buy clicked before the marketplace session is known', () => {
    const renderNeedingSession = (projection: typeof view.projection = null) => {
      view.projection = projection;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      const listing = view.listing;
      if (!listing) throw new Error('Expected listing fixture');
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const utils = render(element());
      const rerender = () => utils.rerender(element());
      const sessionRestores = () => {
        view.needsSession = false;
        view.projection = createListingProjectionFixture();
        view.projectionError = null;
        rerender();
      };
      return { listing, sessionRestores, rerender };
    };

    it('adds to the cart when the session restores in the background after the click', async () => {
      const user = userEvent.setup();
      const { listing, sessionRestores } = renderNeedingSession();

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();

      sessionRestores();

      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });

    const clickBuyWithActiveSession = async (projection: typeof view.projection = null) => {
      const user = userEvent.setup();
      sessionState.pubky = authState.currentUserPubky;
      const { listing, rerender } = renderNeedingSession(projection);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));

      expect(projectionRefresh).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();
      return { listing, rerender };
    };

    it('waits for the active session to refresh availability before adding once', async () => {
      const { listing, rerender } = await clickBuyWithActiveSession();

      view.needsSession = false;
      view.projectionError = null;
      view.projection = createListingProjectionFixture({ state: 'available', availableQuantity: 1 });
      rerender();

      await waitFor(() => expect(cartAdd).toHaveBeenCalledTimes(1));
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });

    it('blocks a reserved listing after the active session refreshes', async () => {
      const { rerender } = await clickBuyWithActiveSession();

      view.needsSession = false;
      view.projectionError = null;
      view.projection = createListingProjectionFixture({
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      rerender();

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining('Another buyer is currently paying'),
        }),
      );
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('blocks a sold-out listing after the active session refreshes', async () => {
      const { rerender } = await clickBuyWithActiveSession();

      view.needsSession = false;
      view.projectionError = null;
      view.projection = createListingProjectionFixture({ state: 'sold', availableQuantity: 0, reservedQuantity: 0 });
      rerender();

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: 'The selected option is sold out.',
        }),
      );
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('ignores stale availability when the active session refresh fails', async () => {
      const { rerender } = await clickBuyWithActiveSession(
        createListingProjectionFixture({ state: 'available', availableQuantity: 1 }),
      );

      view.needsSession = false;
      view.projectionError = 'Transaction service is unavailable.';
      rerender();

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining('unavailable'),
        }),
      );
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('discards the purchase after a rejected refresh even if availability returns', async () => {
      projectionRefresh.mockRejectedValueOnce(new Error('network_down'));
      const { rerender } = await clickBuyWithActiveSession();

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining("isn't available for checkout"),
        }),
      );
      view.needsSession = false;
      view.projectionError = null;
      view.projection = createListingProjectionFixture({ state: 'available', availableQuantity: 1 });
      rerender();
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('opens the approval dialog when the server rejects the active session', async () => {
      const { rerender } = await clickBuyWithActiveSession();

      view.projectionLoading = true;
      view.needsSession = false;
      rerender();
      view.projectionLoading = false;
      view.needsSession = true;
      rerender();

      await waitFor(() => expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument());
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('adds to the cart once when the buyer approves in the dialog, without a second Buy tap', async () => {
      const user = userEvent.setup();
      const { listing, sessionRestores } = renderNeedingSession();

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      sessionState.pubky = 'b'.repeat(52);
      act(() => sessionConnect.onConnected?.());
      sessionRestores();

      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });

    it('does not add to the cart after a cancel, even when a session arrived from another tab meanwhile', async () => {
      const user = userEvent.setup();
      const { sessionRestores } = renderNeedingSession();

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      sessionState.pubky = 'b'.repeat(52);
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      sessionRestores();

      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('does not add to the cart after the buyer cancelled the approval', async () => {
      const user = userEvent.setup();
      const { sessionRestores } = renderNeedingSession();

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      sessionRestores();

      expect(cartAdd).not.toHaveBeenCalled();
    });
  });

  it('uses one Sign in to buy path when the viewer has no identity', async () => {
    authState.currentUserPubky = null;
    view.projection = null;
    view.projectionError = 'A marketplace session is required.';
    view.needsSession = true;
    const user = userEvent.setup();

    renderListing();

    const purchase = screen.getByRole('button', { name: 'Buy' });
    await waitFor(() => expect(purchase).toBeEnabled());
    expect(screen.getAllByRole('button', { name: 'Buy' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Make offer' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add to watchlist' })).toBeEnabled();
    expect(
      screen.queryByText('Connect to see availability before adding this item to your cart.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(purchase);
    expect(authState.setShowSignInDialog).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Make offer' }));
    expect(authState.setShowSignInDialog).toHaveBeenCalledTimes(2);
  });

  describe('Report listing', () => {
    afterEach(() => setEmbedded(false));

    it('stays on the listing and opens the dialog when the Shop is embedded in pubky.app', async () => {
      setEmbedded(true);
      const user = userEvent.setup();
      renderListing();

      await user.click(screen.getByRole('button', { name: 'Report listing' }));

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText('What sort of issue are you reporting?')).toBeInTheDocument();
      for (const label of ['Illegal Sales or Criminal', 'Copyright Infringement', 'Personal Info Leak']) {
        expect(screen.getByRole('option', { name: label })).toBeInTheDocument();
      }
    });

    it('opens the report dialog with the pubky.app reasons for a signed-in viewer', async () => {
      const user = userEvent.setup();
      renderListing();

      await user.click(screen.getByRole('button', { name: 'Report listing' }));

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText('What sort of issue are you reporting?')).toBeInTheDocument();
      for (const label of ['Illegal Sales or Criminal', 'Copyright Infringement', 'Personal Info Leak']) {
        expect(screen.getByRole('option', { name: label })).toBeInTheDocument();
      }
      expect(authState.setShowSignInDialog).not.toHaveBeenCalled();
    });

    it('asks a signed-out viewer to sign in instead of opening the dialog', async () => {
      authState.currentUserPubky = null;
      const user = userEvent.setup();
      renderListing();

      await user.click(screen.getByRole('button', { name: 'Report listing' }));

      expect(authState.setShowSignInDialog).toHaveBeenCalledWith(true);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('does not offer the seller a report on their own listing', () => {
      const listing = renderListing();
      expect(screen.getByTestId('marketplace-listing-report')).toBeInTheDocument();
      cleanup();
      authState.currentUserPubky = listing.seller_id;

      render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

      expect(screen.queryByRole('button', { name: 'Report listing' })).not.toBeInTheDocument();
    });

    it('reports to the seller in a store, and to Synonym when it hosts them, and leads back to the shop', async () => {
      const listing = renderListing();
      cleanup();
      setStoreSeller(listing.seller_id);
      authState.currentUserPubky = null;
      try {
        const user = userEvent.setup();
        render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

        expect(screen.getByRole('link', { name: 'Back to shop' })).toHaveAttribute(
          'href',
          `/marketplace/shop/${listing.seller_id}`,
        );
        expect(screen.queryByRole('link', { name: 'Share listing on Pubky' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Report listing' }));

        const dialog = await screen.findByTestId('store-report-listing-dialog');
        expect(dialog).toHaveTextContent('This store is run by its seller.');
        expect(screen.getByTestId('store-report-message-seller')).toHaveTextContent('Message the seller');
        expect(await screen.findByRole('link', { name: 'Email Synonym a notice' })).toHaveAttribute(
          'href',
          expect.stringMatching(/^mailto:report@synonym\.to\?subject=Complaint/),
        );
        expect(screen.queryByText('What sort of issue are you reporting?')).not.toBeInTheDocument();
        expect(authState.setShowSignInDialog).not.toHaveBeenCalled();
      } finally {
        setStoreSeller(undefined);
      }
    });
  });

  describe('a Locks listing in a store', () => {
    const LOCKS_URL_ENV = PUBKY_RUNTIME_ENV_NAMES.locksUrl;

    beforeEach(() => {
      view.adapterMode = 'locks-paykit';
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          fulfillmentMethods: ['digital'],
          package: undefined,
          shippingOptions: [],
          digitalLock: {
            policyUri: LOCKS_POLICY_URL,
            criterionId: 'criterion-1',
            contentPath: 'premium.txt',
            resourceHash: 'b'.repeat(64),
            minimumConfirmations: 6,
          },
        }),
      );
      setStoreSeller(COMMERCE_FIXTURE_SELLER);
    });

    afterEach(() => {
      delete process.env[LOCKS_URL_ENV];
      resetRuntimeConfigForTests();
      setStoreSeller(undefined);
    });

    it('cannot be bought where the store runs no Lock Server', () => {
      renderListing();

      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByText('Purchases of this digital item are unavailable here.')).toBeInTheDocument();
    });

    it('hides the Held for you payment link on an existing pending hold when Locks are unavailable here', () => {
      const listing = view.listing!;
      const ownHold = createOrderFixture('pending_payment', {
        buyerPubky: authState.currentUserPubky ?? '',
        lines: [
          {
            ...createOrderFixture('pending_payment').lines[0],
            listingAggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
          },
        ],
      });
      view.projection = createListingProjectionFixture({
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      view.orders = [{ order: ownHold }];

      renderListing();

      expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouCta })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByText('Purchases of this digital item are unavailable here.')).toBeInTheDocument();
    });

    it("can be bought through the store's own Lock Server", async () => {
      process.env[LOCKS_URL_ENV] = 'https://locks.store.example';
      resetRuntimeConfigForTests();
      setStoreSeller(COMMERCE_FIXTURE_SELLER);
      renderListing();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.getByText(/approve the Bitcoin payment in your wallet/)).toBeInTheDocument();
    });
  });

  it('adds the selected variant to cart when the marketplace session is ready', async () => {
    const user = userEvent.setup();

    const listing = renderListing();
    await user.click(screen.getByRole('button', { name: 'Buy' }));

    expect(cartAdd).toHaveBeenCalledWith(
      `${listing.seller_id}:${listing.listing_id}`,
      'variant_01',
      1,
      variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
    );
    expect(screen.queryByRole('button', { name: 'Authorize with Pubky Ring' })).not.toBeInTheDocument();
  });

  describe('per-size stock', () => {
    const sizes = (...ids: string[]) =>
      toCommerceListingModel(
        createCommerceListingFixture({
          variants: ids.map((id) => ({
            id,
            options: { size: id.toUpperCase() },
            quantity: 3,
            mediaIds: [],
            enabled: true,
          })),
        }),
      );

    it('selects the first size that has stock and adds that size', async () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = createListingProjectionFixture({
        availableQuantity: 3,
        variants: [
          { variantId: 'size_s', availableQuantity: 0, soldOut: true },
          { variantId: 'size_m', availableQuantity: 3, soldOut: false },
        ],
      });
      const user = userEvent.setup();

      const listing = renderListing();
      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('SIZE_M'),
      );
      await user.click(screen.getByRole('button', { name: 'Buy' }));

      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'size_m',
        1,
        variantIdentityKey({ id: 'size_m', options: { size: 'SIZE_M' } }),
      );
    });

    it('lists a sold-out size as unavailable in the picker', async () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = createListingProjectionFixture({
        variants: [
          { variantId: 'size_s', availableQuantity: 0, soldOut: true },
          { variantId: 'size_m', availableQuantity: 3, soldOut: false },
        ],
      });
      const user = userEvent.setup();

      renderListing();
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));

      expect(await screen.findByRole('option', { name: 'SIZE_S · Sold out' })).toHaveAttribute('aria-disabled', 'true');
    });

    it('shows Sold out instead of Buy when every size is sold out', () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = createListingProjectionFixture({
        availableQuantity: 3,
        variants: [
          { variantId: 'size_s', availableQuantity: 0, soldOut: true },
          { variantId: 'size_m', availableQuantity: 0, soldOut: true },
        ],
      });

      renderListing();

      expect(screen.getByRole('button', { name: 'Sold out' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
    });

    it('takes the sold-out sizes from the public read when the viewer has no session', async () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      view.publicStock = 'available';
      view.publicStockVariants = [
        { variantId: 'size_s', soldOut: true },
        { variantId: 'size_m', soldOut: false },
      ];

      renderListing();

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('SIZE_M'),
      );
      expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
    });

    it('shows Sold out instead of Buy from the public read when every size is sold out', async () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      view.publicStock = 'available';
      view.publicStockVariants = [
        { variantId: 'size_s', soldOut: true },
        { variantId: 'size_m', soldOut: true },
      ];

      renderListing();

      expect(await screen.findByRole('button', { name: 'Sold out' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
    });

    it('reads a held listing as held, not sold out, when the service flags every held size', () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = createListingProjectionFixture({
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 2,
        variants: [
          { variantId: 'size_s', availableQuantity: 0, soldOut: true },
          { variantId: 'size_m', availableQuantity: 0, soldOut: true },
        ],
      });

      renderListing();

      expect(screen.getByText(CHECKOUT_HOLD_COPY.listingReserved)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: CHECKOUT_HOLD_COPY.heldWhileAnotherPays })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
    });

    it('reads a held listing as held from the public read when the viewer has no session', async () => {
      view.listing = sizes('size_s', 'size_m');
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      view.publicStock = 'reserved';
      view.publicStockVariants = [
        { variantId: 'size_s', soldOut: true },
        { variantId: 'size_m', soldOut: true },
      ];

      renderListing();

      expect(await screen.findByText(CHECKOUT_HOLD_COPY.listingReserved)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
    });
  });

  it('shows Sold out instead of Buy and Make offer when the service reads the listing sold', () => {
    view.projection = createListingProjectionFixture({ state: 'sold', availableQuantity: 0 });
    renderListing();

    expect(screen.getByRole('button', { name: 'Sold out' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
  });

  it('sells a made-to-order listing with no stock count, and says it is made to order', () => {
    view.projection = createListingProjectionFixture({ state: 'available', availableQuantity: 0, madeToOrder: true });
    renderListing();

    expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
    expect(screen.getByTestId('marketplace-listing-made-to-order')).toHaveTextContent('Made to order');
  });

  it('shows the holding sentence and disables checkout when the listing is reserved', () => {
    view.projection = createListingProjectionFixture({ state: 'reserved', availableQuantity: 0, reservedQuantity: 1 });
    renderListing();

    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(
      screen.getByText(
        'Another buyer is currently paying for this item. If payment does not complete, it will become available again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: CHECKOUT_HOLD_COPY.heldWhileAnotherPays })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
  });

  describe('another buyer holds the item and the viewer has no marketplace session (#50)', () => {
    beforeEach(() => {
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
    });

    it('shows the hold notice and disables Buy and Make offer from the public availability read', async () => {
      view.publicStock = 'reserved';

      renderListing();

      expect(await screen.findByText(CHECKOUT_HOLD_COPY.listingReserved)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: CHECKOUT_HOLD_COPY.heldWhileAnotherPays })).toBeDisabled();
      expect(screen.queryByRole('button', { name: /Make offer/ })).not.toBeInTheDocument();
      expect(publicAvailabilityRead).toHaveBeenCalledWith(view.listing?.seller_id, view.listing?.listing_id);
    });

    it('lets a viewer who may be the holder approve purchases to check', async () => {
      view.publicStock = 'reserved';
      const user = userEvent.setup();

      renderListing();

      await user.click(await screen.findByRole('button', { name: CHECKOUT_HOLD_COPY.holdOwnerCheckPrompt }));

      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    });

    it('leaves Buy and Make offer enabled when the public read says the item is available', async () => {
      view.publicStock = 'available';

      renderListing();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(publicAvailabilityRead).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Make offer' })).toBeEnabled();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: CHECKOUT_HOLD_COPY.holdOwnerCheckPrompt })).not.toBeInTheDocument();
    });

    it('shows no hold when the public read fails, rather than guessing', async () => {
      view.publicStockFailure = true;

      renderListing();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(publicAvailabilityRead).toHaveBeenCalled();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
    });

    it('does not read availability for a viewer whose session is fine', async () => {
      view.needsSession = false;
      view.projection = createListingProjectionFixture();
      view.projectionError = null;
      view.publicStock = 'reserved';

      renderListing();

      expect(publicAvailabilityRead).not.toHaveBeenCalled();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
    });
  });

  it('links Held for you to the viewer pending_payment order, not a session id', () => {
    const listing = view.listing;
    if (!listing) throw new Error('Expected listing fixture');
    const sessionId = 'sess_not-a-pubky-identifier';
    const ownHold = createOrderFixture('pending_payment', {
      buyerPubky: authState.currentUserPubky ?? '',
      lines: [
        {
          ...createOrderFixture('pending_payment').lines[0],
          listingAggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
        },
      ],
    });
    view.projection = createListingProjectionFixture({
      aggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
      sellerPubky: listing.seller_id,
      listingId: listing.listing_id,
      state: 'reserved',
      availableQuantity: 0,
      reservedQuantity: 1,
    });
    view.orders = [{ order: { ...ownHold, buyerPubky: sessionId } }];

    renderListing();

    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouCta })).not.toBeInTheDocument();
  });

  it('shows Held for you when the pending hold buyerPubky matches the viewer pubky', () => {
    const listing = view.listing;
    if (!listing) throw new Error('Expected listing fixture');
    const ownHold = createOrderFixture('pending_payment', {
      buyerPubky: authState.currentUserPubky ?? '',
      lines: [
        {
          ...createOrderFixture('pending_payment').lines[0],
          listingAggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
        },
      ],
    });
    view.projection = createListingProjectionFixture({
      aggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
      sellerPubky: listing.seller_id,
      listingId: listing.listing_id,
      state: 'reserved',
      availableQuantity: 0,
      reservedQuantity: 1,
    });
    view.orders = [{ order: ownHold }];
    view.offers = [
      {
        ...parseContractFaithfulOffer('accepted', 'active'),
        buyerPubky: authState.currentUserPubky ?? '',
        listingAggregateId: `listing:${listing.seller_id}_${listing.listing_id}`,
      },
    ];
    sessionState.pubky = authState.currentUserPubky;

    renderListing();

    const link = screen.getByRole('link', { name: 'Buy' });
    expect(link).toHaveAttribute('href', `/marketplace/checkout?order=${ownHold.id}`);
    expect(link).toHaveAttribute('data-buy-ready', 'true');
    expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouOfferCta })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: CHECKOUT_HOLD_COPY.heldForYouCta })).toBeDisabled();
    expect(
      screen.queryByText(
        'Another buyer is currently paying for this item. If payment does not complete, it will become available again.',
      ),
    ).not.toBeInTheDocument();
  });

  function acceptedOfferForListing(
    listingAggregateId: string,
    buyerPubky: string,
    awardState: 'active' | 'expired' = 'active',
  ) {
    return {
      ...parseContractFaithfulOffer('accepted', awardState),
      buyerPubky,
      listingAggregateId,
    };
  }

  function reserveCurrentListing() {
    const listing = view.listing;
    if (!listing) return { listing: view.listing, aggregateId: '' };
    const aggregateId = `listing:${listing.seller_id}_${listing.listing_id}`;
    view.projection = createListingProjectionFixture({
      aggregateId,
      sellerPubky: listing.seller_id,
      listingId: listing.listing_id,
      state: 'reserved',
      availableQuantity: 0,
      reservedQuantity: 1,
    });
    return { listing, aggregateId };
  }

  it('links the award buyer to checkout when the accepted offer buyerPubky matches the session pubky', () => {
    const { aggregateId } = reserveCurrentListing();
    const sessionPubky = 'b'.repeat(52);
    sessionState.pubky = sessionPubky;
    const offer = acceptedOfferForListing(aggregateId, sessionPubky);
    view.offers = [offer];

    renderListing();

    expect(document.querySelector('[data-surface="marketplace-listing-purchase"]')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Buy' });
    expect(link).toHaveAttribute('href', getMarketplaceOfferCheckoutRoute(offer.id));
    expect(link).toHaveAttribute('data-buy-ready', 'true');
    expect(screen.queryByRole('button', { name: CHECKOUT_HOLD_COPY.heldWhileAnotherPays })).not.toBeInTheDocument();
    expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
  });

  it("does not treat another pubky accepted offer as the viewer's hold", () => {
    const { aggregateId } = reserveCurrentListing();
    sessionState.pubky = 'b'.repeat(52);
    view.offers = [acceptedOfferForListing(aggregateId, 'c'.repeat(52))];

    renderListing();

    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouOfferCta })).not.toBeInTheDocument();
  });

  it('does not claim an offer hold without an active session pubky', () => {
    const { aggregateId } = reserveCurrentListing();
    sessionState.pubky = null;
    view.offers = [acceptedOfferForListing(aggregateId, 'b'.repeat(52))];

    renderListing();

    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouOfferCta })).not.toBeInTheDocument();
  });

  it('ignores an accepted offer that does not hold this listing', () => {
    const { aggregateId } = reserveCurrentListing();
    const sessionPubky = 'b'.repeat(52);
    sessionState.pubky = sessionPubky;
    view.offers = [
      acceptedOfferForListing('listing:other_item', sessionPubky),
      acceptedOfferForListing(aggregateId, sessionPubky, 'expired'),
    ];

    renderListing();

    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: CHECKOUT_HOLD_COPY.heldForYouOfferCta })).not.toBeInTheDocument();
  });

  function renderAuctionListingNeedingSession() {
    const auctionStartsAt = new Date(Date.now() - 60_000).toISOString();
    const auctionEndsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        listingId: 'rangefinder_camera',
        title: '35mm rangefinder camera',
        sale: {
          format: 'auction',
          startingPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
          minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
          startsAt: auctionStartsAt,
          endsAt: auctionEndsAt,
          antiSnipingWindowSeconds: 300,
          antiSnipingExtensionSeconds: 300,
        },
      }),
    );
    view.projection = null;
    view.projectionError = 'A marketplace session is required.';
    view.needsSession = true;
    renderListing();
  }

  it('uses an anti-sniping projection extension to keep bidding live', () => {
    const scheduledEndsAt = new Date(Date.now() - 60_000).toISOString();
    const projectedEndsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        sale: {
          format: 'auction',
          startingPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
          minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
          startsAt: new Date(Date.now() - 2 * 60_000).toISOString(),
          endsAt: scheduledEndsAt,
          antiSnipingWindowSeconds: 300,
          antiSnipingExtensionSeconds: 300,
        },
      }),
    );
    view.projection = createListingProjectionFixture({
      saleFormat: 'auction',
      auction: {
        startsAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        endsAt: projectedEndsAt,
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        currentPrice: { amountMinor: 6_900, currency: 'USD', exponent: 2 },
        leaderPubky: 'b'.repeat(52),
        bidCount: 4,
      },
    });

    renderListing();

    expect(screen.getByRole('button', { name: 'Place a bid' })).toBeEnabled();
  });

  it('requires an explicit signer choice when a hosted buyer places a bid without a marketplace session', async () => {
    authState.grantSigner = 'host';
    const user = userEvent.setup();

    renderAuctionListingNeedingSession();
    await user.click(screen.getByRole('button', { name: 'Place a bid' }));

    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Authorize with Pubky Ring' })).not.toBeInTheDocument();
    expect(screen.getByText(/Choose the signer that holds the same pubky/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pubky Ring' }));
    expect(screen.getByRole('button', { name: 'Authorize with Pubky Ring' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Authorize with Pubky Ring' }));
    expect(screen.queryByText('Sign in to Pubky Market.')).not.toBeInTheDocument();
    expect(screen.queryByText(/permission list/i)).not.toBeInTheDocument();
    expect(screen.queryByText(CAPABILITIES)).not.toBeInTheDocument();
    expect(screen.queryByText(/first Shop-scoped approval/i)).not.toBeInTheDocument();
  });

  it('labels an ended auction Auction ended and does not blame the seller for checkout unavailability', () => {
    const endedAt = new Date(Date.now() - 60_000).toISOString();
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        sale: {
          format: 'auction',
          startingPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
          minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
          startsAt: new Date(Date.now() - 2 * 60_000).toISOString(),
          endsAt: endedAt,
          antiSnipingWindowSeconds: 300,
          antiSnipingExtensionSeconds: 300,
        },
      }),
    );
    view.projection = createListingProjectionFixture({
      saleFormat: 'auction',
      auction: {
        startsAt: new Date(Date.now() - 2 * 60_000).toISOString(),
        endsAt: endedAt,
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        currentPrice: { amountMinor: 6_900, currency: 'USD', exponent: 2 },
        leaderPubky: 'b'.repeat(52),
        bidCount: 4,
      },
    });
    view.projectionError = "This listing isn't available for checkout right now.";

    renderListing();

    expect(screen.getByRole('button', { name: 'Auction ended' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('This auction is no longer open for bidding.');
    expect(screen.queryByText("This listing isn't available for checkout right now.")).not.toBeInTheDocument();
  });

  it('shows Unlimited on a digital-only variant instead of the quantity cap', () => {
    view.listing = toCommerceListingModel(
      createCommerceListingFixture({
        fulfillmentMethods: ['digital'],
        package: undefined,
        shippingOptions: [],
        variants: [
          {
            id: 'variant_pdf',
            options: { size: 'PDF' },
            quantity: COMMERCE_LISTING_MAX_QUANTITY,
            mediaIds: ['image_01'],
            enabled: true,
          },
          {
            id: 'variant_epub',
            options: { size: 'EPUB' },
            quantity: COMMERCE_LISTING_MAX_QUANTITY,
            mediaIds: ['image_01'],
            enabled: true,
          },
        ],
      }),
    );

    renderListing();

    const variant = screen.getByRole('combobox', { name: 'Choose listing variant' });
    expect(variant).toHaveTextContent('Unlimited');
    expect(variant).not.toHaveTextContent(String(COMMERCE_LISTING_MAX_QUANTITY));
  });

  it('reveals the service-grant approval card when a Ring buyer places a bid without a marketplace session', async () => {
    view.hasFullHomeserverGrant = true;
    const user = userEvent.setup();

    renderAuctionListingNeedingSession();
    await user.click(screen.getByRole('button', { name: 'Place a bid' }));

    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    expect(
      screen.getByText(/Approve with Pubky Ring to connect the marketplace for the identity signed in to Shop/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authorize with Pubky Ring' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Authorize with Pubky Ring' }));
    expect(
      screen.queryByText('Approve with Pubky Ring to connect the marketplace on this device.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/permission list/i)).not.toBeInTheDocument();
    expect(screen.queryByText(CAPABILITIES)).not.toBeInTheDocument();
  });

  describe('Buy button readiness and non-silent click handling (#608)', () => {
    it('exposes ready attributes when listing, variant, and session are settled', () => {
      renderListing();

      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
    });

    it('keeps Buy disabled and busy while account session restoration is in progress, even when availabilityNeedsSession is true', async () => {
      authState.isRestoringSession = true;
      view.projection = null;
      view.projectionError = 'A marketplace session is required.';
      view.needsSession = true;
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;

      const { rerender } = render(element());

      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('aria-busy', 'true');
      expect(buy).toHaveAttribute('data-buy-ready', 'false');

      authState.isRestoringSession = false;
      rerender(element());

      await waitFor(() => expect(buy).toBeEnabled());
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
    });

    it('keeps Buy disabled and busy before auth hydration and while a persisted grant restore is pending', async () => {
      authState.hasHydrated = false;
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;

      const { rerender } = render(element());

      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('aria-busy', 'true');
      expect(buy).toHaveAttribute('data-buy-ready', 'false');

      authState.hasHydrated = true;
      authState.session = null;
      authState.grantSessionRecordId = 'grant-record-1';
      rerender(element());

      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('aria-busy', 'true');
      expect(buy).toHaveAttribute('data-buy-ready', 'false');

      // Deferred restore settles as signed-out so the user is never deadlocked.
      authState.sessionRestoreDeferred = true;
      view.projection = null;
      view.needsSession = true;
      rerender(element());

      await waitFor(() => expect(buy).toBeEnabled());
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
    });

    it('keeps Buy disabled and busy while the marketplace grant session is minting or projection is loading', () => {
      view.projection = null;
      view.needsSession = true;
      useCommerceStore.setState({ isRestoringMarketplaceSession: true });
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;

      const { rerender } = render(element());

      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('aria-busy', 'true');
      expect(buy).toHaveAttribute('data-buy-ready', 'false');

      act(() => {
        useCommerceStore.setState({ isRestoringMarketplaceSession: false });
      });
      view.needsSession = false;
      view.projectionLoading = true;
      rerender(element());

      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('aria-busy', 'true');
      expect(buy).toHaveAttribute('data-buy-ready', 'false');

      view.projectionLoading = false;
      view.projection = createListingProjectionFixture();
      rerender(element());

      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
    });

    it('disables Buy when availabilityNeedsSession is true and there is no selectable variant', async () => {
      view.listing = toCommerceListingModel(createCommerceListingFixture({ variants: [] }));
      view.projection = null;
      view.needsSession = true;

      renderListing();

      const buy = screen.getByRole('button', { name: 'Buy' });
      await waitFor(() => expect(buy).toHaveAttribute('aria-busy', 'false'));
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'false');
    });

    it('disables Buy when availabilityNeedsSession is true and every variant is disabled', async () => {
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          variants: [{ id: 'disabled_01', options: { size: 'M' }, quantity: 3, mediaIds: [], enabled: false }],
        }),
      );
      view.projection = null;
      view.needsSession = true;

      renderListing();

      const buy = screen.getByRole('button', { name: 'Buy' });
      await waitFor(() => expect(buy).toHaveAttribute('aria-busy', 'false'));
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'false');
    });

    it('shows visible feedback in embedded mode when a signed-out buyer clicks Buy', async () => {
      authState.currentUserPubky = null;
      authState.session = null;
      view.projection = null;
      view.needsSession = true;
      hostRequest.mockReturnValue(true);
      const user = userEvent.setup();

      renderListing();

      const buy = screen.getByRole('button', { name: 'Buy' });
      await waitFor(() => expect(buy).toBeEnabled());
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');

      await user.click(buy);

      expect(hostRequest).toHaveBeenCalledWith('request-login');
      expect(authState.setShowSignInDialog).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith({
        variant: 'info',
        description: 'Sign in to Pubky App to continue.',
      });
    });

    it('keeps Buy busy while the initial public availability read is pending, then settles for reserved, available, or failed reads', async () => {
      const makeDeferred = () => {
        let resolve!: (
          value: { aggregateId: string; state: 'available' | 'reserved'; serverTime: string } | null,
        ) => void;
        let reject!: (error: unknown) => void;
        const promise = new Promise<{
          aggregateId: string;
          state: 'available' | 'reserved';
          serverTime: string;
        } | null>((yes, no) => {
          resolve = yes;
          reject = no;
        });
        return { promise, resolve, reject };
      };

      // 1. Deferred read resolves as reserved -> stays disabled with hold message.
      view.projection = null;
      view.needsSession = true;
      const reservedDeferred = makeDeferred();
      publicAvailabilityRead.mockReturnValueOnce(reservedDeferred.promise);
      renderListing();
      const firstBuy = screen.getByRole('button', { name: 'Buy' });
      expect(firstBuy).toBeDisabled();
      expect(firstBuy).toHaveAttribute('aria-busy', 'true');
      expect(firstBuy).toHaveAttribute('data-buy-ready', 'false');

      await act(async () => {
        reservedDeferred.resolve({
          aggregateId: `listing:${view.listing!.seller_id}_${view.listing!.listing_id}`,
          state: 'reserved',
          serverTime: '2026-10-13T07:45:00.000Z',
        });
        await reservedDeferred.promise;
      });
      expect(firstBuy).toBeDisabled();
      expect(firstBuy).toHaveAttribute('aria-busy', 'false');
      expect(firstBuy).toHaveAttribute('data-buy-ready', 'false');
      cleanup();

      // 2. Deferred read resolves as available -> enables Buy.
      const availableDeferred = makeDeferred();
      publicAvailabilityRead.mockReturnValueOnce(availableDeferred.promise);
      renderListing();
      const secondBuy = screen.getByRole('button', { name: 'Buy' });
      expect(secondBuy).toBeDisabled();
      expect(secondBuy).toHaveAttribute('aria-busy', 'true');
      expect(secondBuy).toHaveAttribute('data-buy-ready', 'false');

      await act(async () => {
        availableDeferred.resolve({
          aggregateId: `listing:${view.listing!.seller_id}_${view.listing!.listing_id}`,
          state: 'available',
          serverTime: '2026-10-13T07:45:00.000Z',
        });
        await availableDeferred.promise;
      });
      expect(secondBuy).toBeEnabled();
      expect(secondBuy).toHaveAttribute('aria-busy', 'false');
      expect(secondBuy).toHaveAttribute('data-buy-ready', 'true');
      cleanup();

      // 3. Deferred read fails -> settles non-busy so signed-out guests can still sign in.
      authState.currentUserPubky = null;
      authState.session = null;
      const failedDeferred = makeDeferred();
      publicAvailabilityRead.mockReturnValueOnce(failedDeferred.promise);
      renderListing();
      const thirdBuy = screen.getByRole('button', { name: 'Buy' });
      expect(thirdBuy).toBeDisabled();
      expect(thirdBuy).toHaveAttribute('aria-busy', 'true');
      expect(thirdBuy).toHaveAttribute('data-buy-ready', 'false');

      await act(async () => {
        failedDeferred.reject(new Error('offline'));
        await Promise.resolve();
      });
      await waitFor(() => expect(thirdBuy).toBeEnabled());
      expect(thirdBuy).toHaveAttribute('aria-busy', 'false');
      expect(thirdBuy).toHaveAttribute('data-buy-ready', 'true');
    });

    it('rechecks queued purchase intent against the refreshed projection on background restore and blocks reserved or sold-out adds', async () => {
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const user = userEvent.setup();

      // Reserved on background restore: zero cart.add + feedback toast.
      view.projection = null;
      view.needsSession = true;
      const { rerender, unmount } = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      view.needsSession = false;
      view.projectionLoading = false;
      view.projection = createListingProjectionFixture({
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      rerender(element());

      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(cartAdd).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith({
        variant: 'error',
        description: expect.stringContaining('Another buyer is currently paying'),
      });
      unmount();

      // Originally requested variant sold out on background restore even while another variant is available.
      toastSpy.mockClear();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          variants: [
            { id: 'size_s', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'size_m', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      view.projection = null;
      view.needsSession = true;
      const second = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      view.needsSession = false;
      view.projectionLoading = false;
      view.projection = createListingProjectionFixture({
        state: 'available',
        availableQuantity: 2,
        variants: [
          { variantId: 'size_s', soldOut: true },
          { variantId: 'size_m', soldOut: false },
        ],
      });
      second.rerender(element());

      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(cartAdd).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith({
        variant: 'error',
        description: 'The selected option is sold out.',
      });
    });

    it('waits for the refreshed projection after dialog onConnected before adding, and blocks reserved or sold-out results', async () => {
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const user = userEvent.setup();

      // 1. onConnected fired before projection resolves -> zero adds while pending, zero adds when reserved.
      view.projection = null;
      view.needsSession = true;
      const first = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      act(() => sessionConnect.onConnected?.());
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(projectionRefresh).toHaveBeenCalledTimes(1);
      expect(cartAdd).not.toHaveBeenCalled();

      view.needsSession = false;
      view.projectionLoading = true;
      view.projection = null;
      first.rerender(element());
      expect(cartAdd).not.toHaveBeenCalled();

      view.projectionLoading = false;
      view.projection = createListingProjectionFixture({
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      first.rerender(element());

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining('Another buyer is currently paying'),
        }),
      );
      expect(cartAdd).not.toHaveBeenCalled();
      first.unmount();

      // 2. onConnected followed by sold-out projection -> zero adds + feedback toast.
      toastSpy.mockClear();
      view.projection = null;
      view.needsSession = true;
      const second = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));
      act(() => sessionConnect.onConnected?.());
      expect(cartAdd).not.toHaveBeenCalled();

      view.needsSession = false;
      view.projectionLoading = false;
      view.projection = createListingProjectionFixture({ state: 'sold', availableQuantity: 0, reservedQuantity: 0 });
      second.rerender(element());

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: 'The selected option is sold out.',
        }),
      );
      expect(cartAdd).not.toHaveBeenCalled();
      second.unmount();

      // 3. onConnected followed by available projection -> exactly one add.
      toastSpy.mockClear();
      view.projection = null;
      view.needsSession = true;
      const third = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));
      act(() => sessionConnect.onConnected?.());
      expect(cartAdd).not.toHaveBeenCalled();

      view.needsSession = false;
      view.projectionLoading = false;
      view.projection = createListingProjectionFixture({ state: 'available', availableQuantity: 1 });
      third.rerender(element());

      await waitFor(() => expect(cartAdd).toHaveBeenCalledTimes(1));
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });

    it('waits for orders and offers to finish loading before attributing a reserved projection to another buyer', async () => {
      const listing = view.listing!;
      const aggregateId = `listing:${listing.seller_id}_${listing.listing_id}`;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const user = userEvent.setup();

      // 1. Viewer's own hold order lands after orders.isLoading finishes -> info toast for own hold, never another buyer.
      view.projection = null;
      view.needsSession = true;
      view.ordersLoading = true;
      view.offersLoading = true;
      const first = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));

      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        aggregateId,
        sellerPubky: listing.seller_id,
        listingId: listing.listing_id,
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      first.rerender(element());

      // Still loading hold lists: inline notice stays neutral and must not misclassify as another buyer yet.
      expect(toastSpy).not.toHaveBeenCalled();
      expect(cartAdd).not.toHaveBeenCalled();
      expect(
        screen.getByText('This item is currently reserved. Checking whether this hold belongs to you…'),
      ).toBeInTheDocument();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();

      const ownHold = createOrderFixture('pending_payment', {
        buyerPubky: authState.currentUserPubky ?? '',
        lines: [
          {
            ...createOrderFixture('pending_payment').lines[0],
            listingAggregateId: aggregateId,
          },
        ],
      });
      view.orders = [{ order: ownHold }];
      view.ordersLoading = false;
      view.offersLoading = false;
      first.rerender(element());

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'info',
          description: CHECKOUT_HOLD_COPY.heldForYouCta,
        }),
      );
      expect(toastSpy).not.toHaveBeenCalledWith({
        variant: 'error',
        description: expect.stringContaining('Another buyer is currently paying'),
      });
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
      expect(
        screen.queryByText('This item is currently reserved. Checking whether this hold belongs to you…'),
      ).not.toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();
      first.unmount();

      // 2. Both hold lists finish empty -> attributes hold to another buyer in both inline notice and toast.
      toastSpy.mockClear();
      view.orders = [];
      view.offers = [];
      view.ordersLoading = true;
      view.offersLoading = false;
      view.projection = null;
      view.needsSession = true;
      const second = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));

      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        aggregateId,
        sellerPubky: listing.seller_id,
        listingId: listing.listing_id,
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      second.rerender(element());
      expect(toastSpy).not.toHaveBeenCalled();
      expect(
        screen.getByText('This item is currently reserved. Checking whether this hold belongs to you…'),
      ).toBeInTheDocument();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();

      view.ordersLoading = false;
      second.rerender(element());

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining('Another buyer is currently paying'),
        }),
      );
      expect(screen.getByText(CHECKOUT_HOLD_COPY.listingReserved)).toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();
      second.unmount();

      // 3. Hold-list read fails -> neutral inline notice and toast, never falsely blames another buyer.
      toastSpy.mockClear();
      view.orders = [];
      view.offers = [];
      view.ordersLoading = true;
      view.ordersError = null;
      view.projection = null;
      view.needsSession = true;
      const third = render(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      await user.click(screen.getByRole('button', { name: 'Buy' }));

      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        aggregateId,
        sellerPubky: listing.seller_id,
        listingId: listing.listing_id,
        state: 'reserved',
        availableQuantity: 0,
        reservedQuantity: 1,
      });
      third.rerender(element());
      expect(toastSpy).not.toHaveBeenCalled();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();

      view.ordersLoading = false;
      view.ordersError = 'Failed to load orders';
      third.rerender(element());

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith({
          variant: 'error',
          description: expect.stringContaining("isn't available for checkout"),
        }),
      );
      expect(toastSpy).not.toHaveBeenCalledWith({
        variant: 'error',
        description: expect.stringContaining('Another buyer is currently paying'),
      });
      expect(
        screen.getByText("This item is currently reserved. We couldn't confirm who holds it right now."),
      ).toBeInTheDocument();
      expect(screen.queryByText(CHECKOUT_HOLD_COPY.listingReserved)).not.toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('keeps Buy busy during a single deferred canonical listing refresh, surfaces retry on failure or still-stale response, and enables Buy once revision catches up', async () => {
      const user = userEvent.setup();
      const rev1Record = createCommerceListingFixture({ revision: 1 });
      const rev2Record = createCommerceListingFixture({ revision: 2 });
      view.listing = toCommerceListingModel(rev1Record);
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 2,
        state: 'available',
        availableQuantity: 1,
      });

      let rejectFirst!: (reason?: unknown) => void;
      let resolveSecond!: (value: CommerceListingRecord | null) => void;
      let resolveThird!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((_resolve, reject) => {
              rejectFirst = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveSecond = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveThird = resolve;
            }),
        );

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());

      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(refreshListingCalls).toHaveBeenCalledWith(listing.seller_id, listing.listing_id, {
        preservePending: true,
        expectedGeneration: { writeId: listing.write_id },
      });

      const buyWhilePending = screen.getByRole('button', { name: 'Buy' });
      expect(buyWhilePending).toBeDisabled();
      expect(buyWhilePending).toHaveAttribute('aria-busy', 'true');
      expect(buyWhilePending).toHaveAttribute('data-buy-ready', 'false');

      // Re-rendering while the first refresh is still in flight does not launch a duplicate request.
      rerender(element());
      expect(refreshListingCalls).toHaveBeenCalledTimes(1);

      // 1. Settled failure stops busy, keeps Buy disabled, and exposes visible feedback + working Retry.
      await act(async () => {
        rejectFirst(new Error('network error'));
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      const buyAfterFailure = screen.getByRole('button', { name: 'Buy' });
      expect(buyAfterFailure).toBeDisabled();
      expect(buyAfterFailure).toHaveAttribute('aria-busy', 'false');
      expect(buyAfterFailure).toHaveAttribute('data-buy-ready', 'false');
      expect(
        screen.getByText("This listing changed since you loaded it and couldn't be updated yet."),
      ).toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();

      // 2. Clicking Retry issues a fresh refresh; a still-stale revision-1 response also stops busy and offers Retry.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      await act(async () => {
        resolveSecond(rev1Record);
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      const buyAfterStale = screen.getByRole('button', { name: 'Buy' });
      expect(buyAfterStale).toBeDisabled();
      expect(buyAfterStale).toHaveAttribute('aria-busy', 'false');
      expect(buyAfterStale).toHaveAttribute('data-buy-ready', 'false');

      // 3. Retrying again and catching up the cached record to revision 2 enables Buy and adds to cart on one click.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(3);

      await act(async () => {
        view.listing = toCommerceListingModel(rev2Record);
        resolveThird(rev2Record);
        await Promise.resolve();
      });
      rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      const buyReady = screen.getByRole('button', { name: 'Buy' });
      expect(buyReady).toHaveAttribute('aria-busy', 'false');
      expect(buyReady).toHaveAttribute('data-buy-ready', 'true');
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();

      await user.click(buyReady);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });

    it('cleans up an in-flight canonical listing refresh when switching to another listing', async () => {
      const listingA = toCommerceListingModel(createCommerceListingFixture({ listingId: 'listing_a', revision: 1 }));
      const listingB = toCommerceListingModel(createCommerceListingFixture({ listingId: 'listing_b', revision: 1 }));
      view.listing = listingA;
      view.projection = createListingProjectionFixture({
        listingId: 'listing_a',
        listingRevision: 2,
        state: 'available',
        availableQuantity: 1,
      });

      let rejectListingA!: (reason?: unknown) => void;
      refreshListingCalls.mockImplementationOnce(
        () =>
          new Promise<CommerceListingRecord | null>((_resolve, reject) => {
            rejectListingA = reject;
          }),
      );

      const { rerender } = render(
        <MarketplaceListing sellerPubky={listingA.seller_id} listingId={listingA.listing_id} />,
      );

      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');

      // Navigate to listing B whose cached record already matches its projection revision.
      view.listing = listingB;
      view.projection = createListingProjectionFixture({
        listingId: 'listing_b',
        listingRevision: 1,
        state: 'available',
        availableQuantity: 1,
      });
      rerender(<MarketplaceListing sellerPubky={listingB.seller_id} listingId={listingB.listing_id} />);

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      // Late rejection of listing A's slow refresh must not affect listing B.
      await act(async () => {
        rejectListingA(new Error('stale listing A failed'));
        await Promise.resolve();
      });

      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    it('recovers instead of sticking busy when overlapping refreshes for revisions 2 and 3 finish out of order and the cache falls behind revision 3 again', async () => {
      const user = userEvent.setup();
      const rev1Record = createCommerceListingFixture({ revision: 1 });
      const rev2Record = createCommerceListingFixture({ revision: 2 });
      const rev3Record = createCommerceListingFixture({ revision: 3 });
      view.listing = toCommerceListingModel(rev1Record);
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 2,
        state: 'available',
        availableQuantity: 1,
      });

      let resolveFor2!: (value: CommerceListingRecord | null) => void;
      let resolveFor3!: (value: CommerceListingRecord | null) => void;
      let resolveRecoveryStale!: (value: CommerceListingRecord | null) => void;
      let resolveRecoveryCatchUp!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveFor2 = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveFor3 = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRecoveryStale = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRecoveryCatchUp = resolve;
            }),
        );

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));

      // Projection advances to revision 3 while revision 2 refresh is still in flight.
      view.projection = createListingProjectionFixture({
        listingRevision: 3,
        state: 'available',
        availableQuantity: 1,
      });
      rerender(element());
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(2));

      // Revision 3 finishes first and catches the cache up.
      await act(async () => {
        view.listing = toCommerceListingModel(rev3Record);
        resolveFor3(rev3Record);
        await Promise.resolve();
      });
      rerender(element());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      // Simulate a late response or external write regressing the cached record back to revision 2 while projection stays at 3.
      await act(async () => {
        view.listing = toCommerceListingModel(rev2Record);
        resolveFor2(rev2Record);
        await Promise.resolve();
      });
      rerender(element());

      // Recovery must launch a fresh refresh targeting revision 3 (not get stuck busy on remembered attempt 3).
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(3));
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      // If recovery still sees revision 2, busy stops and Retry is exposed (even across repeated updates targeting 3).
      await act(async () => {
        resolveRecoveryStale(rev2Record);
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      for (let update = 0; update < 4; update += 1) {
        view.projection = createListingProjectionFixture({
          listingRevision: 3,
          state: 'available',
          availableQuantity: 1,
        });
        rerender(element());
      }
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Reload listing' })).toBeInTheDocument();

      // Clicking Reload listing recovers to revision 3 and enables Buy.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(4);
      await act(async () => {
        view.listing = toCommerceListingModel(rev3Record);
        resolveRecoveryCatchUp(rev3Record);
        await Promise.resolve();
      });
      rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(cartAdd).toHaveBeenCalledTimes(1);
    });

    it('omits sizes absent from explicit availability rows in the real variant picker for both public stock and projection', async () => {
      const user = userEvent.setup();
      const threeSizes = () =>
        toCommerceListingModel(
          createCommerceListingFixture({
            variants: [
              { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
              { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
              { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
            ],
          }),
        );

      // 1. Public stock explicitly lists only M and L: S must not appear in the picker with stale stock.
      view.listing = threeSizes();
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      const first = render(
        <MarketplaceListing sellerPubky={view.listing.seller_id} listingId={view.listing.listing_id} />,
      );

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('M · 2 left'),
      );
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const publicListbox = await screen.findByRole('listbox');
      expect(within(publicListbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      expect(within(publicListbox).getByRole('option', { name: 'M · 2 left' })).toBeInTheDocument();
      expect(within(publicListbox).getByRole('option', { name: 'L · 2 left' })).toBeInTheDocument();
      first.unmount();

      // 2. Authenticated projection explicitly lists only M and L: S must not appear in the picker.
      view.listing = threeSizes();
      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      render(<MarketplaceListing sellerPubky={view.listing.seller_id} listingId={view.listing.listing_id} />);

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('M · 2 left'),
      );
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const projectionListbox = await screen.findByRole('listbox');
      expect(within(projectionListbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      expect(within(projectionListbox).getByRole('option', { name: 'M · 2 left' })).toBeInTheDocument();
      expect(within(projectionListbox).getByRole('option', { name: 'L · 2 left' })).toBeInTheDocument();
    });

    it("never silently substitutes a buyer's explicit size choice when a refresh removes it, requiring an explicit replacement before Buy enables", async () => {
      const user = userEvent.setup();
      const threeSizesRecord = createCommerceListingFixture({
        revision: 1,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });
      view.listing = toCommerceListingModel(threeSizesRecord);
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 6,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());

      // Buyer explicitly picks M, then explicitly picks S via the real picker.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));

      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S · 2 left');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      // Refresh drops S from explicit availability rows while keeping M and L.
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });
      rerender(element());

      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      expect(
        screen.getByText('The option you selected is no longer available. Choose another option before buying.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();

      // Open picker: S is gone; explicitly selecting M clears the prompt and enables Buy for M only.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      await user.click(within(listbox).getByRole('option', { name: 'M · 2 left' }));

      await waitFor(() =>
        expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument(),
      );
      const buyAfterPick = screen.getByRole('button', { name: 'Buy' });
      expect(buyAfterPick).toBeEnabled();
      expect(buyAfterPick).toHaveAttribute('data-buy-ready', 'true');

      await user.click(buyAfterPick);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_02',
        1,
        variantIdentityKey({ id: 'variant_02', options: { size: 'M' } }),
      );
    });

    it('records an explicit choice when the buyer confirms the already-selected default size and prompts to choose again if it disappears', async () => {
      const user = userEvent.setup();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 1,
          variants: [
            { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 6,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());

      // S is already the default. Open the real picker and click S directly (no initial click on M).
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S · 2 left');
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));

      // Next availability update contains only M and L.
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });
      rerender(element());

      // Must NOT silently switch to M: prompt stays visible, picker shows placeholder, Buy stays disabled, 0 cart.add.
      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();

      // Explicitly selecting M clears the prompt and enables Buy for M.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      await user.click(within(listbox).getByRole('option', { name: 'M · 2 left' }));

      await waitFor(() =>
        expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument(),
      );
      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'true');

      await user.click(buy);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_02',
        1,
        variantIdentityKey({ id: 'variant_02', options: { size: 'M' } }),
      );
    });

    it("never silently substitutes a buyer's explicit size choice when public stock drops it before sign-in", async () => {
      const user = userEvent.setup();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 1,
          variants: [
            { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      const listing = view.listing;
      view.needsSession = true;
      view.projection = null;

      let resolvePublicStock!: (value: {
        state: 'available';
        availableQuantity: number;
        variants: Array<{ variantId: string; soldOut: boolean }>;
      }) => void;
      publicAvailabilityRead.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePublicStock = resolve;
          }),
      );

      render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

      // Buyer explicitly picks M, then S while public stock is still loading.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S · 2 left');

      // Public stock resolves with only M and L: no silent switch to M, Buy stays disabled, prompt asks to choose again.
      await act(async () => {
        resolvePublicStock({
          state: 'available',
          availableQuantity: 4,
          variants: [
            { variantId: 'variant_02', soldOut: false },
            { variantId: 'variant_03', soldOut: false },
          ],
        });
        await Promise.resolve();
      });

      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();

      // Explicitly selecting M clears the prompt and enables Buy.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      await user.click(within(listbox).getByRole('option', { name: 'M · 2 left' }));

      await waitFor(() =>
        expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument(),
      );
      expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    it('never silently substitutes the surviving size when a refresh reduces a multi-variant listing to one option', async () => {
      const user = userEvent.setup();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 1,
          variants: [
            { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: false },
        ],
      });

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());

      // Buyer explicitly picks M, then explicitly picks S.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S · 2 left');

      // Refresh updates the canonical record to revision 2 with ONLY surviving variant M (single-variant record).
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 2,
          variants: [{ id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true }],
        }),
      );
      view.projection = createListingProjectionFixture({
        listingRevision: 2,
        state: 'available',
        availableQuantity: 2,
        variants: undefined,
      });
      rerender(element());

      // No silent substitution to M: prompt and picker stay visible with placeholder, Buy stays disabled, 0 cart.add.
      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      expect(
        screen.getByText('The option you selected is no longer available. Choose another option before buying.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();

      // Explicitly selecting M clears the prompt and enables Buy for M.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).queryByRole('option', { name: /S ·/ })).not.toBeInTheDocument();
      await user.click(within(listbox).getByRole('option', { name: 'M · 2 left' }));

      await waitFor(() =>
        expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument(),
      );
      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'true');

      await user.click(buy);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_02',
        1,
        variantIdentityKey({ id: 'variant_02', options: { size: 'M' } }),
      );
    });

    it('resets removed-choice state cleanly when switching to a different single-variant listing', async () => {
      const user = userEvent.setup();
      const listingA = toCommerceListingModel(
        createCommerceListingFixture({
          listingId: 'listing_a',
          revision: 1,
          variants: [
            { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      const listingB = toCommerceListingModel(
        createCommerceListingFixture({
          listingId: 'listing_b',
          revision: 1,
          variants: [{ id: 'sole_variant', options: {}, quantity: 3, mediaIds: [], enabled: true }],
        }),
      );

      view.listing = listingA;
      view.projection = createListingProjectionFixture({
        listingId: 'listing_a',
        listingRevision: 1,
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: false },
        ],
      });

      const { rerender } = render(
        <MarketplaceListing sellerPubky={listingA.seller_id} listingId={listingA.listing_id} />,
      );

      // Explicitly select S, then drop S on listing A so the choose-again prompt is active.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));

      view.projection = createListingProjectionFixture({
        listingId: 'listing_a',
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: [{ variantId: 'variant_02', soldOut: false }],
      });
      rerender(<MarketplaceListing sellerPubky={listingA.seller_id} listingId={listingA.listing_id} />);

      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );

      // Navigate to a different single-variant listing: prompt and picker must clear, Buy must enable normally.
      view.listing = listingB;
      view.projection = createListingProjectionFixture({
        listingId: 'listing_b',
        listingRevision: 1,
        state: 'available',
        availableQuantity: 3,
        variants: undefined,
      });
      rerender(<MarketplaceListing sellerPubky={listingB.seller_id} listingId={listingB.listing_id} />);

      expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Choose listing variant' })).not.toBeInTheDocument();
      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'true');

      await user.click(buy);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listingB.seller_id}:${listingB.listing_id}`,
        'sole_variant',
        1,
        variantIdentityKey({ id: 'sole_variant', options: {} }),
      );
    });

    it('keeps Buy disabled and selects nothing when zero matching options remain in explicit availability', async () => {
      const user = userEvent.setup();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 1,
          variants: [
            { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
            { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          ],
        }),
      );
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: false },
        ],
      });

      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const { rerender } = render(element());

      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));

      // Availability now reports only a replacement variant not present in cached variants -> 0 visible options.
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: [{ variantId: 'variant_99', soldOut: false }],
      });
      rerender(element());

      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      const picker = screen.getByRole('combobox', { name: 'Choose listing variant' });
      expect(picker).toBeDisabled();
      expect(picker).toHaveTextContent('Choose an option');
      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeDisabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();
    });

    it('refreshes the listing and supports Reload recovery without an approved Shop session when public stock reports buyable sizes that none of the cached variants match', async () => {
      const user = userEvent.setup();
      const staleSingleS = createCommerceListingFixture({
        revision: 1,
        variants: [{ id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true }],
      });
      const freshML = createCommerceListingFixture({
        revision: 2,
        variants: [
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });

      // 1. Automatic refresh succeeds without an approved Shop session: obsolete S stays unbuyable while loading,
      //    then M and L appear and Buy opens the approval dialog.
      view.listing = toCommerceListingModel(staleSingleS);
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      let resolveFirstRefresh!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls.mockImplementationOnce(
        () =>
          new Promise<CommerceListingRecord | null>((resolve) => {
            resolveFirstRefresh = resolve;
          }),
      );

      const element = () => (
        <MarketplaceListing sellerPubky={staleSingleS.ownerPubky} listingId={staleSingleS.listingId} />
      );
      const first = render(element());

      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(refreshListingCalls).toHaveBeenCalledWith(staleSingleS.ownerPubky, staleSingleS.listingId, {
        preservePending: true,
        expectedGeneration: { writeId: view.listing?.write_id },
      });
      const buyWhileLoading = screen.getByRole('button', { name: 'Buy' });
      expect(buyWhileLoading).toBeDisabled();
      expect(buyWhileLoading).toHaveAttribute('aria-busy', 'true');
      expect(buyWhileLoading).toHaveAttribute('data-buy-ready', 'false');

      await act(async () => {
        view.listing = toCommerceListingModel(freshML);
        resolveFirstRefresh(freshML);
        await Promise.resolve();
      });
      first.rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('M · 2 left');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
      first.unmount();

      // 2. When automatic refresh fails (or returns stale S), busy stops, obsolete S remains unbuyable,
      //    and the buyer can recover via the Reload listing button to pick M/L and open approval.
      refreshListingCalls.mockReset();
      view.listing = toCommerceListingModel(staleSingleS);
      view.needsSession = true;
      view.projection = null;

      let rejectAuto!: (reason?: unknown) => void;
      let resolveRetryStillStale!: (value: CommerceListingRecord | null) => void;
      let resolveRetryFresh!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((_resolve, reject) => {
              rejectAuto = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRetryStillStale = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRetryFresh = resolve;
            }),
        );

      const second = render(element());
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));

      await act(async () => {
        rejectAuto(new Error('homeserver offline'));
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      // Retry #1 still returns stale S: stops busy and keeps Reload listing available (no loop).
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(2);
      await act(async () => {
        resolveRetryStillStale(staleSingleS);
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      // Retry #2 loads M & L: alert clears, valid sizes appear, and Buy opens Shop approval.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(3);
      await act(async () => {
        view.listing = toCommerceListingModel(freshML);
        resolveRetryFresh(freshML);
        await Promise.resolve();
      });
      second.rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('M · 2 left');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    });

    it('keeps Buy busy and never flashes Sold out during refresh or retry when surviving cached variants are sold out and server adds a buyable size', async () => {
      const user = userEvent.setup();
      const cachedSM = createCommerceListingFixture({
        revision: 1,
        fulfillmentMethods: ['pickup'],
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });
      const freshSL = createCommerceListingFixture({
        revision: 2,
        fulfillmentMethods: ['pickup'],
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 0, mediaIds: [], enabled: true },
          { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });

      view.listing = toCommerceListingModel(cachedSM);
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        availableQuantity: 2,
        variants: [
          { variantId: 'variant_01', soldOut: true },
          { variantId: 'variant_03', soldOut: false },
        ],
      });

      let rejectFirst!: (reason?: unknown) => void;
      let resolveRetry!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((_resolve, reject) => {
              rejectFirst = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRetry = resolve;
            }),
        );

      const element = () => <MarketplaceListing sellerPubky={cachedSM.ownerPubky} listingId={cachedSM.listingId} />;
      const { rerender } = render(element());

      // Loading: surviving S is sold out, but L is buyable on the server -> show busy Buy, never Sold out.
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Make offer' })).toBeInTheDocument();
      const buyLoading = screen.getByRole('button', { name: 'Buy' });
      expect(buyLoading).toBeDisabled();
      expect(buyLoading).toHaveAttribute('aria-busy', 'true');
      expect(buyLoading).toHaveAttribute('data-buy-ready', 'false');

      // Failure: stop busy, still no Sold out, surface Reload listing retry.
      await act(async () => {
        rejectFirst(new Error('homeserver error'));
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Make offer' })).toBeInTheDocument();
      const buyFailed = screen.getByRole('button', { name: 'Buy' });
      expect(buyFailed).toBeDisabled();
      expect(buyFailed).toHaveAttribute('aria-busy', 'false');
      expect(buyFailed).toHaveAttribute('data-buy-ready', 'false');

      // Retry pending: back to busy Buy, still no Sold out.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');

      // Settled rev 2 with [S(soldOut), L(available)]: Buy enables for L and opens Shop approval.
      await act(async () => {
        view.listing = toCommerceListingModel(freshSL);
        resolveRetry(freshSL);
        await Promise.resolve();
      });
      rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('L · 2 left');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    });

    it('refreshes without an approved Shop session when public stock restocks a cached zero-quantity non-made-to-order variant', async () => {
      const user = userEvent.setup();
      const staleZeroS = createCommerceListingFixture({
        revision: 1,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 0, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });
      const restockedS = createCommerceListingFixture({
        revision: 2,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 3, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 0, mediaIds: [], enabled: true },
        ],
      });

      view.listing = toCommerceListingModel(staleZeroS);
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        availableQuantity: 3,
        variants: [
          { variantId: 'variant_01', soldOut: false },
          { variantId: 'variant_02', soldOut: true },
        ],
      });

      let resolveStale!: (value: CommerceListingRecord | null) => void;
      let resolveRestocked!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveStale = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRestocked = resolve;
            }),
        );

      const element = () => <MarketplaceListing sellerPubky={staleZeroS.ownerPubky} listingId={staleZeroS.listingId} />;
      const { rerender } = render(element());

      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

      // Still-stale rev 1 (S still qty 0) must not mark caught up: offers Reload listing instead of Sold out.
      await act(async () => {
        resolveStale(staleZeroS);
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');

      // Reload listing catches up to restocked rev 2: S is buyable and Buy opens Shop approval.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(2);
      await act(async () => {
        view.listing = toCommerceListingModel(restockedS);
        resolveRestocked(restockedS);
        await Promise.resolve();
      });
      rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('S · 3 left');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    });

    it('keeps a cached zero-quantity made-to-order variant buyable without triggering a refresh', async () => {
      const madeToOrderListing = createCommerceListingFixture({
        revision: 1,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 0, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 0, mediaIds: [], enabled: true },
        ],
      });

      view.listing = toCommerceListingModel(madeToOrderListing);
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        madeToOrder: true,
        variants: [
          { variantId: 'variant_01', soldOut: false, madeToOrder: true },
          { variantId: 'variant_02', soldOut: true },
        ],
      });

      render(
        <MarketplaceListing sellerPubky={madeToOrderListing.ownerPubky} listingId={madeToOrderListing.listingId} />,
      );

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(refreshListingCalls).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    it('does not auto-refresh or mislabel a pending seller revision whose staged variants differ from published availability', async () => {
      const stagedRev2 = createCommerceListingFixture({
        revision: 2,
        variants: [
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_03', options: { size: 'L' }, quantity: 1, mediaIds: [], enabled: true },
        ],
      });
      authState.currentUserPubky = stagedRev2.ownerPubky;
      view.listing = {
        ...toCommerceListingModel(stagedRev2),
        sync_status: 'pending',
        write_id: 'pending-write-2',
      };
      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: [{ variantId: 'variant_01', availableQuantity: 2, soldOut: false }],
      });

      render(<MarketplaceListing sellerPubky={stagedRev2.ownerPubky} listingId={stagedRev2.listingId} />);

      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('M · 2 left'),
      );
      expect(refreshListingCalls).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
    });

    it('refreshes without an approved Shop session when public stock restocks a cached implicit single-variant zero-quantity listing', async () => {
      const user = userEvent.setup();
      const staleSingleZero = createCommerceListingFixture({
        revision: 1,
        variants: [{ id: 'variant_01', options: {}, quantity: 0, mediaIds: [], enabled: true }],
      });
      const restockedSingle = createCommerceListingFixture({
        revision: 2,
        variants: [{ id: 'variant_01', options: {}, quantity: 3, mediaIds: [], enabled: true }],
      });

      view.listing = {
        ...toCommerceListingModel(staleSingleZero),
        write_id: 'synced-write-1',
      };
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        madeToOrder: false,
        variants: [],
      });

      let resolveStale!: (value: CommerceListingRecord | null) => void;
      let resolveRestocked!: (value: CommerceListingRecord | null) => void;
      refreshListingCalls
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveStale = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<CommerceListingRecord | null>((resolve) => {
              resolveRestocked = resolve;
            }),
        );

      const element = () => (
        <MarketplaceListing sellerPubky={staleSingleZero.ownerPubky} listingId={staleSingleZero.listingId} />
      );
      const { rerender } = render(element());

      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(refreshListingCalls).toHaveBeenCalledWith(staleSingleZero.ownerPubky, staleSingleZero.listingId, {
        preservePending: true,
        expectedGeneration: { writeId: 'synced-write-1' },
      });
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      const buyLoading = screen.getByRole('button', { name: 'Buy' });
      expect(buyLoading).toBeDisabled();
      expect(buyLoading).toHaveAttribute('aria-busy', 'true');
      expect(buyLoading).toHaveAttribute('data-buy-ready', 'false');

      // Still-stale rev 1 (qty 0) offers Reload listing instead of stranding the guest on Sold out.
      await act(async () => {
        resolveStale(staleSingleZero);
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByTestId('marketplace-listing-refresh-failed')).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'false');

      // Reload listing catches up to restocked rev 2: Buy enables and opens Shop approval.
      await user.click(screen.getByRole('button', { name: 'Reload listing' }));
      expect(refreshListingCalls).toHaveBeenCalledTimes(2);
      await act(async () => {
        view.listing = {
          ...toCommerceListingModel(restockedSingle),
          write_id: 'synced-write-2',
        };
        resolveRestocked(restockedSingle);
        await Promise.resolve();
      });
      rerender(element());

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(screen.queryByTestId('marketplace-listing-refresh-failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    });

    it('keeps a cached implicit single-variant made-to-order zero-quantity listing buyable without triggering a refresh', async () => {
      const madeToOrderSingle = createCommerceListingFixture({
        revision: 1,
        variants: [{ id: 'variant_01', options: {}, quantity: 0, mediaIds: [], enabled: true }],
      });

      view.listing = toCommerceListingModel(madeToOrderSingle);
      view.needsSession = true;
      view.projection = null;
      publicAvailabilityRead.mockResolvedValue({
        state: 'available',
        madeToOrder: true,
        variants: [],
      });

      render(<MarketplaceListing sellerPubky={madeToOrderSingle.ownerPubky} listingId={madeToOrderSingle.listingId} />);

      await waitFor(() => expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled());
      expect(refreshListingCalls).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    it('clears selection and prompts to choose again when a refresh reuses the confirmed variant ID for a different size or SKU', async () => {
      const user = userEvent.setup();
      const rev1 = createCommerceListingFixture({
        revision: 1,
        variants: [
          { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_3', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });
      // Removing S shifts M into positional id variant_1 and L into variant_2.
      const rev2 = createCommerceListingFixture({
        revision: 2,
        variants: [
          { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });

      view.listing = toCommerceListingModel(rev1);
      view.needsSession = false;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 6,
        variants: [
          { variantId: 'variant_1', availableQuantity: 2, soldOut: false },
          { variantId: 'variant_2', availableQuantity: 2, soldOut: false },
          { variantId: 'variant_3', availableQuantity: 2, soldOut: false },
        ],
      });

      const element = () => <MarketplaceListing sellerPubky={rev1.ownerPubky} listingId={rev1.listingId} />;
      const { rerender } = render(element());

      // Buyer explicitly confirms S (variant_1) in the real picker.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'S · 2 left' }));
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      // Revision 2 lands with M shifted into variant_1: must clear selection and prompt to choose again.
      view.listing = toCommerceListingModel(rev2);
      view.projection = createListingProjectionFixture({
        listingRevision: 2,
        state: 'available',
        availableQuantity: 4,
        variants: [
          { variantId: 'variant_1', availableQuantity: 2, soldOut: false },
          { variantId: 'variant_2', availableQuantity: 2, soldOut: false },
        ],
      });
      rerender(element());

      await waitFor(() =>
        expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument(),
      );
      expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(cartAdd).not.toHaveBeenCalled();

      // Buyer explicitly selects M (the new variant_1), then Buy succeeds once.
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      await user.click(await screen.findByRole('option', { name: 'M · 2 left' }));
      expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${rev2.ownerPubky}:${rev2.listingId}`,
        'variant_1',
        1,
        variantIdentityKey(rev2.variants[0]),
      );
    });

    it('keeps service stock authoritative and blocks purchases when a non-owner views a retained pending seller row', async () => {
      const user = userEvent.setup();
      const pendingRev2 = createCommerceListingFixture({
        revision: 2,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      });
      const differentBuyer = 'c'.repeat(52);
      authState.currentUserPubky = differentBuyer;
      view.listing = {
        ...toCommerceListingModel(pendingRev2),
        sync_status: 'pending',
        write_id: 'pending-write-2',
      };
      view.needsSession = false;

      // 1. Service reports listing sold at rev 1 -> non-owner sees Sold out, zero auto-refresh, zero cart writes.
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'sold',
        availableQuantity: 0,
        variants: [
          { variantId: 'variant_01', availableQuantity: 0, soldOut: true },
          { variantId: 'variant_02', availableQuantity: 0, soldOut: true },
        ],
      });

      const element = () => (
        <MarketplaceListing sellerPubky={pendingRev2.ownerPubky} listingId={pendingRev2.listingId} />
      );
      const { rerender } = render(element());

      expect(screen.getByRole('button', { name: 'Sold out' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Buy' })).not.toBeInTheDocument();
      expect(refreshListingCalls).not.toHaveBeenCalled();
      expect(cartAdd).not.toHaveBeenCalled();

      // 2. Service reports rev 1 available with S sold out and M available -> honors S sold-out flag AND blocks Buy on unconfirmed staged data.
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: [
          { variantId: 'variant_01', availableQuantity: 0, soldOut: true },
          { variantId: 'variant_02', availableQuantity: 2, soldOut: false },
        ],
      });
      rerender(element());

      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      const buyButton = screen.getByRole('button', { name: 'Buy' });
      expect(buyButton).toBeDisabled();
      expect(buyButton).toHaveAttribute('data-buy-ready', 'false');
      expect(screen.getByTestId('marketplace-listing-staged-unconfirmed-notice')).toHaveTextContent(
        "This listing isn't available for checkout right now.",
      );
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      expect(await screen.findByRole('option', { name: 'S · Sold out' })).toHaveAttribute('aria-disabled', 'true');
      const mediumOption = screen.getByRole('option', { name: 'M · 2 left' });
      expect(mediumOption).not.toHaveAttribute('aria-disabled', 'true');
      await user.click(mediumOption);
      expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
      expect(refreshListingCalls).not.toHaveBeenCalled();
      expect(cartAdd).not.toHaveBeenCalled();

      // 3. Switching back to the seller owner preserves staged stock display even when rev 1 projection is sold.
      authState.currentUserPubky = pendingRev2.ownerPubky;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'sold',
        availableQuantity: 0,
        variants: [
          { variantId: 'variant_01', availableQuantity: 0, soldOut: true },
          { variantId: 'variant_02', availableQuantity: 0, soldOut: true },
        ],
      });
      rerender(element());

      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('marketplace-listing-staged-unconfirmed-notice')).not.toBeInTheDocument();
      await user.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
      const ownerSmallOption = await screen.findByRole('option', { name: 'S · 2 left' });
      expect(ownerSmallOption).not.toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('option', { name: 'M · 2 left' })).not.toHaveAttribute('aria-disabled', 'true');
      await user.click(ownerSmallOption);
      expect(refreshListingCalls).not.toHaveBeenCalled();
    });

    it('keeps Buy busy without flashing Sold out while initial public availability is pending for a cached zero-quantity synced listing', async () => {
      const zeroSingle = createCommerceListingFixture({
        revision: 1,
        variants: [{ id: 'variant_01', options: {}, quantity: 0, mediaIds: [], enabled: true }],
      });

      view.listing = toCommerceListingModel(zeroSingle);
      view.needsSession = true;
      view.projection = null;

      let resolveFirstPublic!: (value: { state: 'available' | 'sold'; madeToOrder: boolean; variants: [] }) => void;
      publicAvailabilityRead.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstPublic = resolve;
          }),
      );

      const first = render(<MarketplaceListing sellerPubky={zeroSingle.ownerPubky} listingId={zeroSingle.listingId} />);

      // Initial public availability is still in flight: Buy must stay busy, never flash Sold out.
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      const buyPending = screen.getByRole('button', { name: 'Buy' });
      expect(buyPending).toBeDisabled();
      expect(buyPending).toHaveAttribute('aria-busy', 'true');
      expect(buyPending).toHaveAttribute('data-buy-ready', 'false');
      expect(refreshListingCalls).not.toHaveBeenCalled();

      // Settling as sold transitions cleanly to Sold out without triggering refresh.
      await act(async () => {
        resolveFirstPublic({ state: 'sold', madeToOrder: false, variants: [] });
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Sold out' })).toBeDisabled());
      expect(refreshListingCalls).not.toHaveBeenCalled();
      first.unmount();

      // Settling as available transitions smoothly from busy Buy to canonical refresh with zero Sold out flash.
      let resolveSecondPublic!: (value: { state: 'available' | 'sold'; madeToOrder: boolean; variants: [] }) => void;
      publicAvailabilityRead.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondPublic = resolve;
          }),
      );
      refreshListingCalls.mockImplementationOnce(() => new Promise(() => {}));

      render(<MarketplaceListing sellerPubky={zeroSingle.ownerPubky} listingId={zeroSingle.listingId} />);
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');

      await act(async () => {
        resolveSecondPublic({ state: 'available', madeToOrder: false, variants: [] });
        await Promise.resolve();
      });
      await waitFor(() => expect(refreshListingCalls).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: 'Sold out' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('aria-busy', 'true');
    });

    it('preserves implicit single-variant Buy when availability omits per-variant rows', async () => {
      const user = userEvent.setup();
      view.listing = toCommerceListingModel(
        createCommerceListingFixture({
          revision: 1,
          variants: [{ id: 'variant_01', options: {}, quantity: 2, mediaIds: [], enabled: true }],
        }),
      );
      const listing = view.listing;
      view.projection = createListingProjectionFixture({
        listingRevision: 1,
        state: 'available',
        availableQuantity: 2,
        variants: undefined,
      });

      render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
      expect(buy).toHaveAttribute('aria-busy', 'false');

      await user.click(buy);
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: {} }),
      );
    });

    it('preserves the pending purchase across a transient projection reload while the approval dialog is open', async () => {
      view.projection = null;
      view.needsSession = true;
      const listing = view.listing!;
      const element = () => <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />;
      const user = userEvent.setup();

      const { rerender } = render(element());

      await user.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      // Scope reset transiently clears needsSession while isLoading becomes true and projection is still null.
      view.needsSession = false;
      view.projectionLoading = true;
      view.projection = null;
      rerender(element());

      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
      expect(cartAdd).not.toHaveBeenCalled();

      // Once the projection actually resolves, the dialog closes and the purchase completes once.
      view.projectionLoading = false;
      view.projection = createListingProjectionFixture();
      rerender(element());

      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument());
      expect(cartAdd).toHaveBeenCalledTimes(1);
      expect(cartAdd).toHaveBeenCalledWith(
        `${listing.seller_id}:${listing.listing_id}`,
        'variant_01',
        1,
        variantIdentityKey({ id: 'variant_01', options: { size: '42' } }),
      );
    });
  });
});
