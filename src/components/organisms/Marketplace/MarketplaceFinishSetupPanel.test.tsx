import { fireEvent, render, screen } from '@testing-library/react';
import * as intl from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreState } from '@/config/store-mode';
import { STORE_SETUP_PERSIST_KEY } from '@/stores/persistedKeys';
import { useStoreSetupStore } from '@/stores/storeSetup/storeSetup.store';
import spanish from '../../../../messages/es.json';
import indonesian from '../../../../messages/id.json';
import brazilian from '../../../../messages/pt-BR.json';
import portuguese from '../../../../messages/pt-PT.json';
import turkish from '../../../../messages/tr.json';
import { MarketplaceFinishSetupPanel } from './MarketplaceFinishSetupPanel';

const SELLER = 'o'.repeat(52);
const runtime = vi.hoisted(() => ({
  viewer: 'o'.repeat(52) as string | null,
  state: { kind: 'claimed', seller: 'o'.repeat(52), source: 'claim', claimMode: true } as StoreState,
}));

vi.mock('@/config/store-mode', () => ({ getStoreState: () => runtime.state }));
vi.mock('@/config/base-path', () => ({ getShopBaseUrl: () => 'https://shop.example/base' }));
vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string | null }) => unknown) =>
    selector({ currentUserPubky: runtime.viewer }),
}));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

describe('MarketplaceFinishSetupPanel', () => {
  beforeEach(() => {
    runtime.viewer = SELLER;
    runtime.state = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };
    useStoreSetupStore.getState().reset();
    window.localStorage.clear();
  });

  it('shows all setup steps for the seller with an empty catalog in claim mode', () => {
    render(<MarketplaceFinishSetupPanel catalogEmpty />);

    expect(screen.getByRole('heading', { name: 'Finish setting up your shop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create your first listing' })).toHaveAttribute(
      'href',
      '/marketplace/sell',
    );
    expect(screen.getByRole('link', { name: 'payment settings' })).toHaveAttribute('href', '/marketplace/settings');
    expect(screen.getByTestId('copy-field-value')).toHaveTextContent(
      `https://shop.example/base/marketplace/shop/${SELLER}`,
    );
    expect(screen.getByText(/You can now remove/)).toHaveTextContent('STORE_CLAIM_TOKEN');
    expect(screen.getByText(/You can now remove/)).toHaveTextContent('STORE_SETUP_LINK');
  });

  it.each([
    { language: 'es', catalog: spanish },
    { language: 'pt-BR', catalog: brazilian },
    { language: 'pt-PT', catalog: portuguese },
    { language: 'tr', catalog: turkish },
    { language: 'id', catalog: indonesian },
  ])('renders localized setup copy and preserves env var names in $language', async ({ language, catalog }) => {
    const actual = await vi.importActual<typeof intl>('next-intl');
    const translations = vi.spyOn(intl, 'useTranslations').mockImplementation(actual.useTranslations);
    try {
      render(
        <intl.NextIntlClientProvider locale={language} messages={catalog} timeZone="UTC">
          <MarketplaceFinishSetupPanel catalogEmpty />
        </intl.NextIntlClientProvider>,
      );

      expect(screen.getByRole('button', { name: catalog.StoreClaim.finishDismiss })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: catalog.StoreClaim.finishTitle })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: catalog.StoreClaim.finishCreateListing })).toHaveAttribute(
        'href',
        '/marketplace/sell',
      );
      expect(
        screen.getByRole('button', { name: `${catalog.ProductCopy.copy} ${catalog.StoreClaim.finishShopLink}` }),
      ).toBeInTheDocument();
      const settingsLinkLabel = catalog.StoreClaim.finishGetPaid.match(/<settings>(.+?)<\/settings>/)?.[1];
      expect(settingsLinkLabel).toBeTruthy();
      expect(screen.getByRole('link', { name: settingsLinkLabel })).toHaveAttribute('href', '/marketplace/settings');
      expect(screen.getByText('STORE_CLAIM_TOKEN').tagName).toBe('CODE');
      expect(screen.getByText('STORE_SETUP_LINK').tagName).toBe('CODE');
      expect(screen.queryByText(/Finish setting up your shop|Create your first listing|Shop link/)).toBeNull();
    } finally {
      translations.mockRestore();
    }
  });

  const hiddenCases: Array<[string, { state?: StoreState; viewer?: string; catalogEmpty?: boolean }]> = [
    ['a pinned store', { state: { kind: 'claimed', seller: SELLER, source: 'pinned', claimMode: false } }],
    ['another viewer', { viewer: 'y'.repeat(52) }],
    ['a non-empty catalog', { catalogEmpty: false }],
  ];

  it.each(hiddenCases)('stays hidden for %s', (_label, options) => {
    Object.assign(runtime, options);
    render(<MarketplaceFinishSetupPanel catalogEmpty={options.catalogEmpty ?? true} />);
    expect(screen.queryByTestId('finish-setup-panel')).not.toBeInTheDocument();
  });

  it('persists dismissal independently per seller and shows the panel for other owners', () => {
    const sellerB = 'y'.repeat(52);
    const sellerC = 'z'.repeat(52);
    const { rerender } = render(<MarketplaceFinishSetupPanel catalogEmpty />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss finish setup' }));

    expect(screen.queryByTestId('finish-setup-panel')).not.toBeInTheDocument();
    expect(useStoreSetupStore.getState().dismissedSellers).toEqual([SELLER]);
    expect(STORE_SETUP_PERSIST_KEY).toBe('shop-store-setup-storage');
    expect(window.localStorage.getItem(STORE_SETUP_PERSIST_KEY)).toContain(`"dismissedSellers":["${SELLER}"]`);

    runtime.viewer = sellerB;
    runtime.state = { kind: 'claimed', seller: sellerB, source: 'claim', claimMode: true };
    rerender(<MarketplaceFinishSetupPanel catalogEmpty />);
    expect(screen.getByTestId('finish-setup-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss finish setup' }));
    expect(screen.queryByTestId('finish-setup-panel')).not.toBeInTheDocument();
    expect(useStoreSetupStore.getState().dismissedSellers).toEqual([SELLER, sellerB]);

    // Returning to Seller A stays hidden, while Seller C still sees the panel.
    runtime.viewer = SELLER;
    runtime.state = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };
    rerender(<MarketplaceFinishSetupPanel catalogEmpty />);
    expect(screen.queryByTestId('finish-setup-panel')).not.toBeInTheDocument();

    runtime.viewer = sellerC;
    runtime.state = { kind: 'claimed', seller: sellerC, source: 'claim', claimMode: true };
    rerender(<MarketplaceFinishSetupPanel catalogEmpty />);
    expect(screen.getByTestId('finish-setup-panel')).toBeInTheDocument();
  });
});
