import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import indonesian from '../../../../messages/id.json';
import { MarketplaceConnectionStatusCheck } from './MarketplaceConnectionStatusCheck';

vi.unmock('next-intl');

describe('store connection status in Indonesian', () => {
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
