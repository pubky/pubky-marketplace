import { fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import { useConnectionStatusCheck } from '@/hooks/useConnectionStatusCheck/useConnectionStatusCheck';
import { MarketplaceConnectorsService } from '@/services/marketplace/marketplace-connectors';
import { useAuthStore } from '@/stores/auth/auth.store';
import { catalogLocales } from '@/test-utils/catalog-locales';
import { connectorRefusal } from '@/test-utils/connector-errors';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import english from '../../../../messages/en-US.json';
import { MarketplaceConnectionStatusCheck } from './MarketplaceConnectionStatusCheck';

vi.unmock('next-intl');

const shop = connectionFixture({ provider: 'shopify', pushes: { quarantined: 2 } });
const missingScopes = ['write_orders', 'Vendor.scope-X'];

function StatusCheck() {
  const { phase, result, run } = useConnectionStatusCheck();
  return (
    <MarketplaceConnectionStatusCheck
      phase={phase}
      result={result}
      onCheck={() => void run({ connectionId: shop.id, attempts: 1 })}
      storeLabel="Shopify"
    />
  );
}

afterEach(() => {
  useAuthStore.setState({ currentUserPubky: null });
  vi.restoreAllMocks();
});

it.each(['missingScopes', 'rejectedKeys'] as const)(
  'updates the completed check for %s when the seller switches language without checking again',
  async (reason) => {
    useAuthStore.setState({ currentUserPubky: 's'.repeat(52) });
    const list = vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([shop]);
    const check = vi.spyOn(MarketplaceConnectorsService, 'check');
    if (reason === 'missingScopes') {
      check.mockResolvedValue({
        kind: 'connector_check',
        connectionId: shop.id,
        shopName: 'Example Store',
        grantedScopes: ['read_products'],
        missingScopes,
        locationCount: 1,
        catalogReadable: true,
      });
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue({
        kind: 'connector_catalog',
        connectionId: shop.id,
        products: [],
        nextPage: null,
      });
    } else {
      const rejected = connectionFixture({ ...shop, status: 'error', lastError: { message: 'credentials_rejected' } });
      list.mockResolvedValueOnce([shop]).mockResolvedValue([rejected]);
      check.mockRejectedValue(connectorRefusal('credentials_rejected'));
    }

    const panel = (locale: string, messages: typeof english) => (
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <StatusCheck />
      </NextIntlClientProvider>
    );
    const view = render(panel('en-US', english));
    fireEvent.click(screen.getByRole('button', { name: english.MarketplaceConnectionStatusCheck.checkConnection }));
    await screen.findByRole('alert');

    for (const locale of catalogLocales) {
      const { default: messages } = await import(`../../../../messages/${locale}.json`);
      view.rerender(panel(locale, messages));
      const text = createTranslator({ locale, messages, namespace: 'StoreConnectionHealth' });
      const diagnostic =
        reason === 'missingScopes'
          ? text('missingScopes', { scopes: missingScopes.join(', ') })
          : text('rejectedKeys', { store: 'Shopify' });
      const card = within(screen.getByRole('alert'));
      expect(card.getByText(diagnostic)).toBeVisible();
      expect(card.getByText(text('quarantinedOrders', { count: 2 }))).toBeVisible();
    }

    expect(check).toHaveBeenCalledTimes(1);
  },
);
