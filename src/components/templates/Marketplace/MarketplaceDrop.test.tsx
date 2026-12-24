import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ROUTES, getMarketplaceShopRoute } from '@/app/routes';
import { catalogLocales } from '@/test-utils/catalog-locales';
import { setStoreSeller } from '@/test-utils/store-mode';
import english from '../../../../messages/en-US.json';
import { MarketplaceDrop } from './MarketplaceDrop';

vi.unmock('next-intl');

const archive = vi.hoisted(() => ({ endsAt: '2026-08-29T20:00:00.000Z' as string | null }));
const SELLER = 's'.repeat(52);
const toggleShopFollow = vi.hoisted(() => vi.fn());

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    refreshShopOrGetCached: vi.fn(async () => ({ name: 'Analog Sound Co.' })),
  },
}));

vi.mock('@/hooks/useMarketplaceDrop/useMarketplaceDrop', () => ({
  useMarketplaceDrop: () => ({
    record: {
      ownerPubky: SELLER,
      dropId: 'vol1',
      title: 'Field Recordings Vol. 1',
      description: 'One hundred numbered copies, first come first served.',
      media: [],
      startsAt: '2026-08-19T20:00:00.000Z',
      endsAt: archive.endsAt,
      perBuyerLimit: 2,
      revision: 1,
    },
    recordError: null,
    projection: {
      totalQuantity: 100,
      perBuyerLimit: 2,
      startsAt: '2026-08-19T20:00:00.000Z',
      endsAt: archive.endsAt,
    },
    displayState: 'ended_sold_out',
    isLoading: false,
    clockOffsetMs: 0,
    adapterMode: 'transaction-service',
    readyCheck: null,
    refresh: vi.fn(async () => {}),
  }),
}));

vi.mock('@/hooks/useMarketplaceDropClaim/useMarketplaceDropClaim', () => ({
  useMarketplaceDropClaim: () => ({}),
}));

vi.mock('@/hooks/useCommerceShopFollow/useCommerceShopFollow', () => ({
  useCommerceShopFollow: () => ({
    isFollowing: false,
    isLoading: false,
    isMutating: false,
    toggle: toggleShopFollow,
  }),
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: 'b'.repeat(52) }),
}));

vi.mock('@/stores/commerce/commerce.store', () => ({
  useCommerceStore: (selector: (state: { marketplaceSession: object }) => unknown) =>
    selector({ marketplaceSession: {} }),
}));

vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', async () => {
  const { createMarketplaceMediaHooks } = await import('@/test/mocks/marketplace-media-hooks');
  return createMarketplaceMediaHooks(() => null);
});

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

describe('MarketplaceDrop', () => {
  it.each(catalogLocales)('shows the archive outcome and open-ended window in %s', async (locale) => {
    const { default: messages } = await import(`../../../../messages/${locale}.json`);
    archive.endsAt = null;
    try {
      render(
        <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
          <MarketplaceDrop sellerPubky={SELLER} dropId="vol1" />
        </NextIntlClientProvider>,
      );
      expect(await screen.findByRole('heading', { name: messages.MarketplaceUiLabels.soldOut })).toBeInTheDocument();
      expect(screen.getByText(messages.MarketplaceDrop.archiveSoldOut)).toBeInTheDocument();
      const start = new Date('2026-08-19T20:00:00.000Z').toLocaleString(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      expect(
        screen.getByText(messages.MarketplaceDrop.archiveWindowOpenEnd.replace('{start}', start)),
      ).toBeInTheDocument();
    } finally {
      archive.endsAt = '2026-08-29T20:00:00.000Z';
    }
  });

  it('offers seller watch and catalog follow-ups on a sold-out archive', async () => {
    const user = userEvent.setup();

    render(
      <NextIntlClientProvider locale="en-US" messages={english} timeZone="UTC">
        <MarketplaceDrop sellerPubky={SELLER} dropId="vol1" />
      </NextIntlClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Watch this seller' }));

    expect(toggleShopFollow).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: 'Browse similar' })).toHaveAttribute('href', APP_ROUTES.MARKETPLACE);
    expect(screen.getByRole('link', { name: /View shop/i })).toHaveAttribute('href', getMarketplaceShopRoute(SELLER));
  });

  describe('store mode', () => {
    afterEach(() => setStoreSeller(undefined));

    it('leads back to the store shop instead of the drops and market pages it does not serve', () => {
      setStoreSeller(SELLER);
      render(
        <NextIntlClientProvider locale="en-US" messages={english} timeZone="UTC">
          <MarketplaceDrop sellerPubky={SELLER} dropId="vol1" />
        </NextIntlClientProvider>,
      );

      expect(screen.getByRole('link', { name: 'Shop' })).toHaveAttribute('href', getMarketplaceShopRoute(SELLER));
      expect(screen.getByRole('link', { name: 'Browse the shop' })).toHaveAttribute(
        'href',
        getMarketplaceShopRoute(SELLER),
      );
      expect(document.querySelector('a[href="/marketplace/drops"]')).toBeNull();
    });
  });
});
