import { act, render, screen, within } from '@testing-library/react';
import * as intl from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/atoms/Tooltip/Tooltip';
import { catalogItemFromCatalogEntry } from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import type { MarketplaceWatchlistEntry } from '@/hooks/useMarketplaceWatchlist/useMarketplaceWatchlist';
import type { Pubky } from '@/models/models.types';
import { UserDetailsModel } from '@/models/user/details/userDetails';
import type { MarketplaceFeedNotification } from '@/pipes/marketplaceNotification/marketplaceNotification.types';
import type { MarketplaceWatchAlertFeedItem } from '@/pipes/marketplaceWatch/marketplaceWatchAlert.types';
import { createCommerceCatalogEntryFixture } from '@/test/fixtures/commerce/commerce';
import { createWatchAlertFeedItemFixture } from '@/test/fixtures/commerce/watch-alerts';
import { setStoreSeller } from '@/test-utils/store-mode';
import turkish from '../../../../messages/tr.json';
import { MarketplaceWatchlist } from './MarketplaceWatchlist';

const sellerSummary = vi.hoisted(() => ({ displayName: 'Proof of Film' }));
const view = vi.hoisted(() => ({
  entries: [] as MarketplaceWatchlistEntry[],
  watchAlerts: [] as MarketplaceWatchAlertFeedItem[],
  notifications: [] as MarketplaceFeedNotification[],
  isSignedIn: true,
  watchlistSyncStatus: 'synced' as string,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/marketplace/watchlist',
}));

vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', async () => {
  return await import('@/test/mocks/marketplace-media-hooks');
});

vi.mock('@/hooks/useMarketplaceWatchlist/useMarketplaceWatchlist', () => ({
  useMarketplaceWatchlist: () => ({
    entries: view.entries,
    isLoading: false,
    isSignedIn: view.isSignedIn,
    watchlistSyncStatus: view.watchlistSyncStatus,
    syncWatchlist: vi.fn(),
  }),
}));

vi.mock('@/hooks/useMarketplaceWatchAlertFeed/useMarketplaceWatchAlertFeed', () => ({
  useMarketplaceWatchAlertFeed: () => ({ items: view.watchAlerts }),
}));

vi.mock('@/hooks/useMarketplaceNotificationFeed/useMarketplaceNotificationFeed', () => ({
  useMarketplaceNotificationFeed: () => ({ items: view.notifications }),
}));

vi.mock('@/hooks/useMarketplaceWatchDetection/useMarketplaceWatchDetection', () => ({
  useMarketplaceWatchDetection: () => {},
}));

vi.mock('@/hooks/useCommerceFavorite/useCommerceFavorite', () => ({
  useCommerceFavorite: () => ({ isFavorite: true, isLoading: false, isMutating: false, toggle: vi.fn() }),
}));

vi.mock('@/hooks/useMarketplaceLiveBid/useMarketplaceLiveBid', () => ({
  useMarketplaceLiveBid: () => ({ ref: () => {}, bid: null }),
}));

// A fixed profile unless a scene reads the real one from the local database.
const profileView = vi.hoisted(() => ({ real: false }));

vi.mock('@/hooks/useUserProfile/useUserProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useUserProfile/useUserProfile')>();
  return {
    useUserProfile: (...args: Parameters<typeof actual.useUserProfile>) =>
      profileView.real ? actual.useUserProfile(...args) : { profile: { name: 'Rival Bidder' }, isLoading: false },
  };
});

const sellerSummaryCalls = vi.hoisted(() => ({ options: [] as Array<{ includeReputation?: boolean } | undefined> }));

vi.mock('@/hooks/useMarketplaceSellerSummary/useMarketplaceSellerSummary', () => ({
  useMarketplaceSellerSummary: (_sellerPubky: string, options?: { includeReputation?: boolean }) => {
    sellerSummaryCalls.options.push(options);
    return {
      shop: null,
      reputation: { status: 'unavailable' },
      displayName: sellerSummary.displayName,
    };
  },
}));

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

function watchlistEntry(checkedAt = Date.now() - 11_000): MarketplaceWatchlistEntry {
  const seller = 'n'.repeat(52);
  const item = catalogItemFromCatalogEntry(
    createCommerceCatalogEntryFixture({
      id: `${seller}:rangefinder_camera`,
      seller_id: seller,
      listing_id: 'rangefinder_camera',
      title: '35mm rangefinder camera',
      price: { amountMinor: 18_500, currency: 'USD', exponent: 2 },
    }),
  );

  return {
    listingId: item.id,
    sellerId: seller,
    rawListingId: item.listingId,
    watchedAt: Date.now() - 60_000,
    item,
    snapshot: {
      id: `owner|${item.id}`,
      owner_id: 'o'.repeat(52),
      listing_id: item.id,
      title: item.title,
      index_revision: 2,
      index_state: 'active',
      price_minor: 18_500,
      price_currency: 'USD',
      price_exponent: 2,
      auction_ends_at: null,
      server_revision: 4,
      projection_state: null,
      bid_count: null,
      bid_amount_minor: null,
      leader_pubky: null,
      ending_soon_alerted_ends_at: null,
      checked_at: checkedAt,
    },
  };
}

describe('MarketplaceWatchlist', () => {
  beforeEach(() => {
    sellerSummary.displayName = 'Proof of Film';
    view.entries = [watchlistEntry()];
    view.watchAlerts = [];
    view.notifications = [];
    view.isSignedIn = true;
    view.watchlistSyncStatus = 'synced';
  });

  it('renders the seller name and expanded checked copy', () => {
    sellerSummaryCalls.options = [];
    render(<MarketplaceWatchlist />);

    expect(screen.getByText('Proof of Film')).toBeInTheDocument();
    expect(screen.getByText('Checked 11 sec ago')).toBeInTheDocument();
    expect(sellerSummaryCalls.options).toEqual([{ includeReputation: false }]);
  });

  it('renders just now for a zero-second checked label', () => {
    view.entries = [watchlistEntry(Date.now())];

    render(<MarketplaceWatchlist />);

    expect(screen.getByText('Checked just now')).toBeInTheDocument();
  });

  it('updates the complete Turkish checked label as seconds and minutes pass', async () => {
    const actual = await vi.importActual<typeof import('next-intl')>('next-intl');
    const translations = vi.spyOn(intl, 'useTranslations').mockImplementation(actual.useTranslations);
    const locale = vi.spyOn(intl, 'useLocale').mockImplementation(actual.useLocale);
    vi.useFakeTimers();
    try {
      view.entries = [watchlistEntry(Date.now())];
      render(
        <intl.NextIntlClientProvider locale="tr" timeZone="UTC" messages={turkish}>
          <MarketplaceWatchlist />
        </intl.NextIntlClientProvider>,
      );

      expect(screen.getByText('Az önce kontrol edildi')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(11_000));
      expect(screen.getByText('11 saniye önce kontrol edildi')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(49_000));
      expect(screen.getByText('1 dk önce kontrol edildi')).toBeInTheDocument();
    } finally {
      translations.mockRestore();
      locale.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps device alert links and unseen state in labeled notification rows', () => {
    const timestamp = Date.now() - 11_000;
    view.watchAlerts = [
      createWatchAlertFeedItemFixture('outbid', { isUnseen: true, timestamp }),
      createWatchAlertFeedItemFixture('ending_soon', { timestamp }),
    ];

    const { container } = render(
      <TooltipProvider>
        <MarketplaceWatchlist />
      </TooltipProvider>,
    );

    const rows = container.querySelectorAll<HTMLElement>('[data-cy="marketplace-watch-alert-item"]');
    expect(rows).toHaveLength(2);
    rows.forEach((row, index) => {
      expect(within(row).getByText('Detected by device')).toBeInTheDocument();
      expect(within(row).getByRole('link', { name: /Vintage mechanical keyboard/ })).toHaveAttribute(
        'href',
        view.watchAlerts[index].href,
      );
      expect(within(row).getByText('11s')).toBeInTheDocument();
    });
    expect(rows[0].querySelector('[data-cy="notification-unread-dot"]')).toBeInTheDocument();
    expect(rows[1].querySelector('[data-cy="notification-unread-dot"]')).not.toBeInTheDocument();
  });

  it('combines service and device notifications newest first in one section', () => {
    view.watchAlerts = [createWatchAlertFeedItemFixture('ending_soon', { timestamp: 200 })];
    view.notifications = [
      {
        id: 'marketplace:outbid',
        source: 'marketplace',
        type: 'outbid',
        actorPubky: 'a'.repeat(52),
        aggregateId: 'listing:auction',
        timestamp: 100,
        isUnread: false,
        href: '/marketplace/listing/auction',
      },
    ];
    render(
      <TooltipProvider>
        <MarketplaceWatchlist />
      </TooltipProvider>,
    );
    const section = screen.getByRole('region', { name: 'Auction notifications' });
    const rows = section.querySelectorAll(
      '[data-cy="marketplace-watch-alert-item"], [data-cy="marketplace-notification-item"]',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Auction ending soon');
    expect(rows[0]).toHaveTextContent('Detected by device');
    expect(rows[1]).toHaveTextContent('Rival Bidder');
    expect(rows[1]).not.toHaveTextContent('Detected by device');
    expect(screen.queryByRole('heading', { name: 'Detected on this device' })).not.toBeInTheDocument();
  });

  it('says private sync is unavailable when the data key cannot be released', () => {
    view.watchlistSyncStatus = 'unavailable';

    render(<MarketplaceWatchlist />);

    expect(screen.getByText('Private sync is unavailable right now')).toBeInTheDocument();
    expect(screen.getByText('Proof of Film')).toBeInTheDocument();
  });

  it('says this browser cannot sync, and keeps the list, without the Web Locks API', () => {
    view.watchlistSyncStatus = 'unsupported';

    render(<MarketplaceWatchlist />);

    expect(screen.getByText('This browser cannot sync your watchlist')).toBeInTheDocument();
    expect(screen.queryByText('Private sync is unavailable right now')).not.toBeInTheDocument();
    expect(screen.getByText('Proof of Film')).toBeInTheDocument();
  });

  it('labels a watched auction Ended once its end time passes although the index row says active', () => {
    const entry = watchlistEntry();
    entry.item = {
      ...entry.item!,
      saleFormat: 'auction',
      auction: {
        startsAt: '2026-01-01T00:00:00.000Z',
        endsAt: '2026-01-08T00:00:00.000Z',
        buyNowPrice: null,
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
      },
    };
    expect(entry.item.state).toBe('active');
    view.entries = [entry];

    render(<MarketplaceWatchlist />);

    expect(screen.getAllByText('Ended').length).toBeGreaterThan(0);
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
  });

  it('labels a watched fixed-price listing Active', () => {
    render(<MarketplaceWatchlist />);

    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('shows no unavailable notice once sync succeeds', () => {
    render(<MarketplaceWatchlist />);

    expect(screen.queryByText('Private sync is unavailable right now')).not.toBeInTheDocument();
    expect(screen.queryByText('This browser cannot sync your watchlist')).not.toBeInTheDocument();
  });

  it('shows an outbid row from a bidder with an avatar in a store without a CDN', async () => {
    const bidder = 'a'.repeat(52) as Pubky;
    profileView.real = true;
    setStoreSeller('n'.repeat(52));
    try {
      await UserDetailsModel.create({
        id: bidder,
        name: 'Alice Example',
        bio: '',
        image: `pubky://${bidder}/pub/pubky.app/files/0000000000000`,
        status: null,
        links: null,
        indexed_at: Date.now(),
      });
      view.notifications = [
        {
          id: 'marketplace:outbid',
          source: 'marketplace',
          type: 'outbid',
          actorPubky: bidder,
          aggregateId: 'listing:auction',
          timestamp: 100,
          isUnread: false,
          href: '/marketplace/listing/auction',
        },
      ];
      render(
        <TooltipProvider>
          <MarketplaceWatchlist />
        </TooltipProvider>,
      );
      expect(await screen.findByText('Alice Example')).toBeInTheDocument();
    } finally {
      profileView.real = false;
      setStoreSeller(undefined);
      await UserDetailsModel.table.clear();
    }
  });
});
