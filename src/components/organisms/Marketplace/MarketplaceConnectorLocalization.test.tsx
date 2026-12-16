import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { MarketplaceListingStoreFollow } from '@/molecules/Marketplace/MarketplaceListingStoreFollow';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import indonesian from '../../../../messages/id.json';
import { MarketplaceConnectionStatusCheck } from './MarketplaceConnectionStatusCheck';

vi.unmock('next-intl');

describe('store connection status in Indonesian', () => {
  it.each([
    [true, indonesian.StoreSync.scopeListing],
    [false, indonesian.StoreSync.scopeConnection],
  ] as const)('explains the scope of an inventory sync setting (overridden: %s)', (overridden, label) => {
    render(
      <NextIntlClientProvider locale="id" messages={indonesian} timeZone="UTC">
        <MarketplaceListingStoreFollow
          group="price"
          domain="contoh.myshopify.com"
          state={{ follows: false, overridden }}
          editInStoreUrl={null}
          saving={false}
          onToggle={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(label, { exact: false })).toBeVisible();
    expect(screen.getByRole('switch')).toHaveAccessibleName(/Harga/);
  });

  it.each([1, 12])('uses the local product and location labels for a count of %s', (count) => {
    const connection = connectionFixture();
    render(
      <NextIntlClientProvider locale="id" messages={indonesian} timeZone="UTC">
        <MarketplaceConnectionStatusCheck
          phase="connected"
          result={{
            connection,
            health: null,
            productCount: count,
            catalogReadable: true,
            store: { shopName: 'Contoh', locationCount: count, grantedScopes: [] },
          }}
          onCheck={vi.fn()}
          storeLabel="Shopify"
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByText(`${count} produk siap diimpor.`)).toBeInTheDocument();
    expect(screen.getByText(`${count} lokasi`)).toBeInTheDocument();
    expect(screen.getByText('Terhubung ke Contoh')).toBeInTheDocument();
  });
});
