import type { Session } from '@synonymdev/pubky';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from '@/controllers/auth/auth';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import { ShopHostSessionProvider } from '@/providers/ShopHostSessionProvider/ShopHostSessionProvider';
import type { MarketplaceListingProjection } from '@/services/marketplace/marketplace';
import { marketplaceSessionRequired } from '@/services/marketplace/marketplace-approval-failure';
import { isAuthSessionPending } from '@/stores/auth/auth.selectors';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { AUTH_PERSIST_KEY } from '@/stores/persistedKeys';
import {
  COMMERCE_FIXTURE_SELLER,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { toCommerceListingModel, toCommerceShopModel } from '@/test/fixtures/commerce/listing-models';
import { createListingProjectionFixture } from '@/test/fixtures/commerce/projections';
import { asOpaque } from '@/test-utils/type-assertions';
import { MarketplaceListing } from './MarketplaceListing';

const mocks = vi.hoisted(() => ({
  embedded: true,
  hosted: true,
  pathname: `/marketplace/listing/${'a'.repeat(52)}/boots_01`,
  cartAdd: vi.fn(),
  toast: vi.fn(),
  requestHostAction: vi.fn(() => true),
  getProjection: vi.fn<() => Promise<MarketplaceListingProjection>>(),
  refreshListing: vi.fn<(seller: unknown, id: unknown) => Promise<null>>(async () => null),
  onSessionConnect: undefined as (() => void) | undefined,
  listing: null as ReturnType<typeof toCommerceListingModel> | null,
  shop: null as ReturnType<typeof toCommerceShopModel> | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>()),
  getEmbeddedFlag: () => mocks.embedded,
  getFrameAncestors: () => (mocks.embedded ? ["'self'"] : []),
  getMarketplaceGrantFlowEnabled: () => true,
}));

vi.mock('@/libs/shop-session/bridge', () => ({
  getShopHostWindow: () => (mocks.hosted ? window : null),
  parseShopHostSession: () => null,
  requestShopHostAction: mocks.requestHostAction,
  publishShopHostPath: vi.fn(),
  shopWrapperReturnPath: () => null,
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: mocks.toast,
}));

vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return { ...actual, getCommerceAdapterMode: () => 'transaction-service', getCommercePollIntervalMs: () => 60_000 };
});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier: () => unknown) => querier(),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getListing: () => mocks.listing,
    getShop: () => mocks.shop,
    refreshShopOrGetCached: () => Promise.resolve(null),
    refreshListing: (seller: unknown, id: unknown) => mocks.refreshListing(seller, id),
    getOrFetchListing: () => Promise.resolve(null),
    isListingConfirmedRemoved: () => Promise.resolve(false),
    getPublicListingAvailability: () => Promise.resolve({ state: 'available' as const }),
    fetchSellerPaymentBadges: () => Promise.resolve(null),
    fetchShippingProfile: () => Promise.resolve(null),
    hasFullHomeserverGrant: () => true,
    canRegisterListings: () => false,
    ensureListingRegistered: vi.fn(async () => {}),
    getMarketplaceListingProjection: () => mocks.getProjection(),
    syncListingRegistration: vi.fn(),
    cacheMarketplaceListingProjection: vi.fn(),
  },
}));

vi.mock('@/hooks/useDefaultAddressCountry/useDefaultAddressCountry', () => ({
  useDefaultAddressCountry: () => '',
}));
vi.mock('@/hooks/useMarketplaceCartCount/useMarketplaceCartCount', () => ({
  useMarketplaceCartCount: () => 0,
}));
vi.mock('@/hooks/useMarketplaceActivityUnread/useMarketplaceActivityUnread', () => ({
  useMarketplaceActivityUnread: () => 0,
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
    add: mocks.cartAdd,
    update: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn(),
  }),
}));
vi.mock('@/hooks/useMarketplaceSessionConnect/useMarketplaceSessionConnect', () => ({
  useMarketplaceSessionConnect: (options: { onConnected?: () => void }) => {
    mocks.onSessionConnect = options.onConnected;
    return {
      status: 'awaiting',
      authorizationUrl: 'pubkyauth://signin_grant?caps=%2Fpub%2Fpubky.app%2Fmarketplace-service%2Fv1%2F%3Arw',
      errorMessage: null,
      requestsFullGrant: false,
      requestsGrantReconnect: false,
      requestsGrantBootstrap: true,
      requestsPassport: false,
      approvalSigner: 'Pubky Ring',
      start: vi.fn(),
      cancel: vi.fn(),
      copyAuthUrl: vi.fn(async () => {}),
      openInRing: vi.fn(),
      isOpeningRing: false,
    };
  },
}));
vi.mock('@/services/marketplace/marketplace-session', () => ({
  MarketplaceSessionService: { getActiveSession: () => null },
}));
vi.mock('@/hooks/useMarketplaceOffers/useMarketplaceOffers', () => ({
  useMarketplaceOffers: () => ({ offers: [], isLoading: false, error: null, needsSession: false, refresh: vi.fn() }),
}));
vi.mock('@/hooks/useMarketplaceOrders/useMarketplaceOrders', () => ({
  useMarketplaceOrders: () => ({ orders: [], isLoading: false, error: null, needsSession: false, refresh: vi.fn() }),
}));
vi.mock('@/hooks/useMarketplaceReviews/useMarketplaceReviews', () => ({
  useListingRating: () => null,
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

describe('MarketplaceListing hosted handshake timeout and real projection composition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    AuthController.setHostSessionMode(false);
    useAuthStore.getState().reset();
    useAuthStore.setState({ hasHydrated: true });
    useCommerceStore.setState({ marketplaceSession: null, isRestoringMarketplaceSession: false });
    mocks.embedded = true;
    mocks.hosted = true;
    mocks.requestHostAction.mockReturnValue(true);
    mocks.refreshListing.mockReset();
    mocks.refreshListing.mockResolvedValue(null);
    mocks.listing = toCommerceListingModel(createCommerceListingFixture());
    mocks.shop = toCommerceShopModel(createCommerceShopFixture());
    mocks.pathname = `/marketplace/listing/${COMMERCE_FIXTURE_SELLER}/${mocks.listing.listing_id}`;
    mocks.getProjection.mockRejectedValue(
      marketplaceSessionRequired('A marketplace session is required.', 'getListing'),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    AuthController.setHostSessionMode(false);
    localStorage.clear();
  });

  it('unblocks projection polling, Buy readiness, and requireAuth after a hosted handshake timeout with a persisted standalone grant', async () => {
    localStorage.setItem(
      AUTH_PERSIST_KEY,
      JSON.stringify({
        state: {
          currentUserPubky: 'old-standalone-user',
          sessionExport: null,
          grantSessionRecordId: 'standalone-grant-1',
          grantSigner: 'bitkit',
          hasProfile: true,
          hasHydrated: false,
        },
        version: 0,
      }),
    );
    await useAuthStore.persist.rehydrate();
    expect(useAuthStore.getState().isRestoringSession).toBe(true);
    expect(isAuthSessionPending(useAuthStore.getState())).toBe(true);

    vi.useFakeTimers();
    const listing = mocks.listing!;
    render(
      <ShopHostSessionProvider>
        <MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />
      </ShopHostSessionProvider>,
    );

    // No host snapshot arrives within 10s -> hosted handshake times out to temporary-error
    // and ShopHostSessionProvider renders the public listing route underneath.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    vi.useRealTimers();

    expect(isAuthSessionPending(useAuthStore.getState())).toBe(false);
    expect(useAuthStore.getState().grantSessionRecordId).toBe('standalone-grant-1');
    expect(JSON.parse(localStorage.getItem(AUTH_PERSIST_KEY)!).state.grantSessionRecordId).toBe('standalone-grant-1');

    // Real useMarketplaceProjection polls and resolves to needsSession=true, enabling Buy.
    await waitFor(() => {
      const buy = screen.getByRole('button', { name: 'Buy' });
      expect(buy).toBeEnabled();
      expect(buy).toHaveAttribute('aria-busy', 'false');
      expect(buy).toHaveAttribute('data-buy-ready', 'true');
    });
    expect(mocks.getProjection).toHaveBeenCalled();

    mocks.requestHostAction.mockClear();
    mocks.toast.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));

    expect(mocks.requestHostAction).toHaveBeenCalledWith('request-login');
    expect(mocks.toast).toHaveBeenCalledWith({
      variant: 'info',
      description: 'Sign in to Pubky App to continue.',
    });
    expect(mocks.toast).not.toHaveBeenCalledWith({
      variant: 'info',
      description: 'Restoring your session. Try again in a moment.',
    });
  });

  it('composes real useMarketplaceProjection with pendingPurchaseRef across a transient reload while approval is open', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    let resolveReload!: (value: MarketplaceListingProjection) => void;
    const readyProjection = createListingProjectionFixture();
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveReload = resolve;
          }),
      );

    const listing = mocks.listing!;
    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

    // Updating marketplaceSession resets the real projection hook's scope:
    // needsSession flips false while isLoading=true and projection=null.
    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
    });

    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();
    expect(mocks.cartAdd).not.toHaveBeenCalled();

    // Once the real projection resolves, the dialog closes and the queued purchase runs once.
    await act(async () => {
      resolveReload(readyProjection);
      await Promise.resolve();
    });

    await waitFor(() => expect(mocks.cartAdd).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();
    expect(mocks.cartAdd).toHaveBeenCalledWith(
      `${listing.seller_id}:${listing.listing_id}`,
      listing.record.variants[0]!.id,
      1,
      variantIdentityKey(listing.record.variants[0]!),
    );
  });

  it.each([
    ['reserved', createListingProjectionFixture({ state: 'reserved', availableQuantity: 0, reservedQuantity: 1 }), 0],
    ['sold', createListingProjectionFixture({ state: 'sold', availableQuantity: 0, reservedQuantity: 0 }), 0],
    ['available', createListingProjectionFixture({ state: 'available', availableQuantity: 1 }), 1],
  ] as const)(
    'exercises the real dialog onConnected callback with a deferred real projection resolving as %s',
    async (outcome, resolvedProjection, expectedAdds) => {
      mocks.embedded = false;
      mocks.hosted = false;
      mocks.requestHostAction.mockReturnValue(false);
      const buyer = 'b'.repeat(52);
      useAuthStore.setState({
        hasHydrated: true,
        currentUserPubky: buyer,
        session: asOpaque<Session>({ grant: {} }),
        hasProfile: true,
        isRestoringSession: false,
        isLoggingOut: false,
        sessionRestoreDeferred: false,
      });

      let resolveAfterConnect!: (value: MarketplaceListingProjection) => void;
      mocks.getProjection
        .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
        .mockImplementationOnce(
          () =>
            new Promise<MarketplaceListingProjection>((resolve) => {
              resolveAfterConnect = resolve;
            }),
        );

      const listing = mocks.listing!;
      render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
      });

      fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
      expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

      // Fire the actual MarketplaceSessionConnectDialog onConnected callback before the deferred projection resolves.
      mocks.toast.mockClear();
      act(() => {
        mocks.onSessionConnect?.();
      });

      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();
      });
      await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));
      expect(mocks.cartAdd).not.toHaveBeenCalled();

      await act(async () => {
        resolveAfterConnect(resolvedProjection);
        await Promise.resolve();
      });

      if (expectedAdds === 1) {
        await waitFor(() => expect(mocks.cartAdd).toHaveBeenCalledTimes(1));
        expect(mocks.cartAdd).toHaveBeenCalledWith(
          `${listing.seller_id}:${listing.listing_id}`,
          listing.record.variants[0]!.id,
          1,
          variantIdentityKey(listing.record.variants[0]!),
        );
      } else {
        await waitFor(() =>
          expect(mocks.toast).toHaveBeenCalledWith({
            variant: 'error',
            description:
              outcome === 'reserved'
                ? expect.stringContaining('Another buyer is currently paying')
                : 'The selected option is sold out.',
          }),
        );
        expect(mocks.cartAdd).not.toHaveBeenCalled();
      }
    },
  );

  it('clears the pending purchase intent when the buyer cancels the approval dialog before a background restore lands', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockResolvedValueOnce(createListingProjectionFixture({ state: 'available', availableQuantity: 1 }));

    const listing = mocks.listing!;
    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();
    });

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
    });

    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });
    expect(mocks.cartAdd).not.toHaveBeenCalled();
  });

  it('reuses the session-change projection read when marketplaceSession is written immediately before onConnected (2 reads total, 1 add)', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    let resolveAuthenticatedRead!: (value: MarketplaceListingProjection) => void;
    const availableProjection = createListingProjectionFixture({ state: 'available', availableQuantity: 1 });
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveAuthenticatedRead = resolve;
          }),
      );

    const listing = mocks.listing!;
    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });
    expect(mocks.getProjection).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

    // Match useMarketplaceSessionConnect: write marketplaceSession to the store immediately before firing onConnected.
    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
      mocks.onSessionConnect?.();
    });

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Enable purchases' })).not.toBeInTheDocument();
    });
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));
    expect(mocks.cartAdd).not.toHaveBeenCalled();

    // Resolving that single authenticated response completes the Buy without starting a third read.
    await act(async () => {
      resolveAuthenticatedRead(availableProjection);
      await Promise.resolve();
    });

    await waitFor(() => expect(mocks.cartAdd).toHaveBeenCalledTimes(1));
    expect(mocks.getProjection).toHaveBeenCalledTimes(2);
    expect(mocks.cartAdd).toHaveBeenCalledWith(
      `${listing.seller_id}:${listing.listing_id}`,
      listing.record.variants[0]!.id,
      1,
      variantIdentityKey(listing.record.variants[0]!),
    );
  });

  it('reuses an already in-flight session-change projection read when onConnected fires after the store write committed', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    let resolveAuthenticatedRead!: (value: MarketplaceListingProjection) => void;
    const availableProjection = createListingProjectionFixture({ state: 'available', availableQuantity: 1 });
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveAuthenticatedRead = resolve;
          }),
      );

    const listing = mocks.listing!;
    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
    });
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));

    act(() => {
      mocks.onSessionConnect?.();
    });

    await act(async () => {
      resolveAuthenticatedRead(availableProjection);
      await Promise.resolve();
    });

    await waitFor(() => expect(mocks.cartAdd).toHaveBeenCalledTimes(1));
    expect(mocks.getProjection).toHaveBeenCalledTimes(2);
  });

  it('rejects a queued variant dropped by a newer projection revision with zero cart adds and visible feedback', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    mocks.listing = toCommerceListingModel(
      createCommerceListingFixture({
        revision: 1,
        variants: [
          { id: 'variant_01', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_02', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
          { id: 'variant_03', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
        ],
      }),
    );
    const listing = mocks.listing;

    let resolveAuthenticatedRead!: (value: MarketplaceListingProjection) => void;
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveAuthenticatedRead = resolve;
          }),
      );

    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    // Queue variant_01 on cached revision 1.
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
      mocks.onSessionConnect?.();
    });
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));

    // Post-approval projection resolves at revision 2 with only variant_02 and variant_03.
    await act(async () => {
      resolveAuthenticatedRead(
        createListingProjectionFixture({
          listingRevision: 2,
          state: 'available',
          availableQuantity: 4,
          variants: [
            { variantId: 'variant_02', soldOut: false },
            { variantId: 'variant_03', soldOut: false },
          ],
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        variant: 'error',
        description: 'That option is no longer listed. Reload the item and choose again.',
      }),
    );
    expect(mocks.cartAdd).not.toHaveBeenCalled();
    expect(mocks.refreshListing).toHaveBeenCalledWith(listing.seller_id, listing.listing_id);
    expect(mocks.getProjection).toHaveBeenCalledTimes(2);
    // Buyer's queued variant_01 must not be silently replaced by M after approval.
    expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');
  });

  it('stops with changed-listing feedback when a newer projection revision omits rows, while preserving implicit single-variant adds on matching revision', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    // 1. Newer revision (2 > 1) with omitted per-variant rows: stop with changed-listing feedback and refresh canonical record.
    const listing = mocks.listing!;
    let resolveNewerRevision!: (value: MarketplaceListingProjection) => void;
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveNewerRevision = resolve;
          }),
      );

    const first = render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
      mocks.onSessionConnect?.();
    });
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveNewerRevision(
        createListingProjectionFixture({
          listingRevision: 2,
          state: 'available',
          availableQuantity: 1,
          variants: undefined,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        variant: 'error',
        description: 'This listing changed since you loaded it. Review the latest details and try again.',
      }),
    );
    expect(mocks.cartAdd).not.toHaveBeenCalled();
    expect(mocks.refreshListing).toHaveBeenCalledWith(listing.seller_id, listing.listing_id);
    first.unmount();

    // 2. Implicit single-variant case on matching revision (1 === 1, variants omitted): succeeds with 1 cart add.
    mocks.toast.mockClear();
    mocks.cartAdd.mockClear();
    mocks.refreshListing.mockClear();
    mocks.getProjection.mockReset();
    useCommerceStore.setState({ marketplaceSession: null });

    let resolveSameRevision!: (value: MarketplaceListingProjection) => void;
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveSameRevision = resolve;
          }),
      );

    render(<MarketplaceListing sellerPubky={listing.seller_id} listingId={listing.listing_id} />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
      mocks.onSessionConnect?.();
    });
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveSameRevision(
        createListingProjectionFixture({
          listingRevision: 1,
          state: 'available',
          availableQuantity: 1,
          variants: undefined,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(mocks.cartAdd).toHaveBeenCalledTimes(1));
    expect(mocks.refreshListing).not.toHaveBeenCalled();
    expect(mocks.getProjection).toHaveBeenCalledTimes(2);
  });

  it('rejects a queued purchase and prompts to choose again when approval resolves on rev 2 with a reused positional variant ID', async () => {
    mocks.embedded = false;
    mocks.hosted = false;
    mocks.requestHostAction.mockReturnValue(false);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: buyer,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });

    const rev1 = createCommerceListingFixture({
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_3', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      revision: 2,
      variants: [
        { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    mocks.listing = toCommerceListingModel(rev1);

    let resolveAuthenticatedRead!: (value: MarketplaceListingProjection) => void;
    mocks.getProjection
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveAuthenticatedRead = resolve;
          }),
      );

    const element = () => <MarketplaceListing sellerPubky={rev1.ownerPubky} listingId={rev1.listingId} />;
    const { rerender } = render(element());

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');
    });

    // Queue S (variant_1) on cached revision 1.
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(screen.getByRole('heading', { name: 'Enable purchases' })).toBeInTheDocument();

    // Revision 2 updates the cached record (M shifted into variant_1) before approval resolves.
    mocks.listing = toCommerceListingModel(rev2);
    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          expiresAt: '2099-01-01T00:00:00.000Z',
          capabilities: '/marketplace/:rw',
          issuedAt: '2026-04-17T00:00:00.000Z',
        },
      });
      mocks.onSessionConnect?.();
    });
    rerender(element());
    await waitFor(() => expect(mocks.getProjection).toHaveBeenCalledTimes(2));

    // Authenticated rev-2 projection settles with variant_1 (now M) available.
    await act(async () => {
      resolveAuthenticatedRead(
        createListingProjectionFixture({
          listingRevision: 2,
          state: 'available',
          availableQuantity: 4,
          variants: [
            { variantId: 'variant_1', soldOut: false },
            { variantId: 'variant_2', soldOut: false },
          ],
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        variant: 'error',
        description: 'That option is no longer listed. Reload the item and choose again.',
      }),
    );
    expect(mocks.cartAdd).not.toHaveBeenCalled();
    expect(screen.getByTestId('marketplace-listing-variant-reselect-notice')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Choose listing variant' })).toHaveTextContent('Choose an option');
    expect(screen.getByRole('button', { name: 'Buy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'false');

    // Only after the buyer explicitly picks M (variant_1) and clicks Buy again does cart.add run once.
    fireEvent.click(screen.getByRole('combobox', { name: 'Choose listing variant' }));
    fireEvent.click(await screen.findByRole('option', { name: 'M · 2 left' }));
    expect(screen.queryByTestId('marketplace-listing-variant-reselect-notice')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Buy' })).toHaveAttribute('data-buy-ready', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(mocks.cartAdd).toHaveBeenCalledTimes(1);
    expect(mocks.cartAdd).toHaveBeenCalledWith(
      `${rev2.ownerPubky}:${rev2.listingId}`,
      'variant_1',
      1,
      variantIdentityKey(rev2.variants[0]),
    );
  });
});
