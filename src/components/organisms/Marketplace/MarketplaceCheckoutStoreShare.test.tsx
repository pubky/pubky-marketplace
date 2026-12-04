import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectorShareChoice } from '@/application/commerce/commerce';
import { CONNECTOR_SHARE_CONSENT_COPY } from '@/config/commerce-copy';
import english from '../../../../messages/en-US.json';
import { MarketplaceCheckoutStoreShare } from './MarketplaceCheckoutStoreShare';

vi.unmock('next-intl');

const SELLER = 's'.repeat(52);
const STORES = new Map<string, ConnectorShareChoice>([
  [SELLER, { sellerPubky: SELLER, shopDomain: 'dezentralshop.ch', keyId: 'k', publicKey: new Uint8Array(32) }],
]);

function renderInEnglish(ui: ReactElement) {
  return render(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale="en-US" messages={english} timeZone="UTC">
        {children}
      </NextIntlClientProvider>
    ),
  });
}

describe('MarketplaceCheckoutStoreShare', () => {
  it.each(['en-US', 'pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
    'shows the versioned consent in checkout language %s',
    async (locale) => {
      const { default: messages } = await import(`../../../../messages/${locale}.json`);
      render(
        <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
          <MarketplaceCheckoutStoreShare stores={STORES} chosen={new Set()} onChange={vi.fn()} />
        </NextIntlClientProvider>,
      );
      const box = screen.getByRole('checkbox', { name: CONNECTOR_SHARE_CONSENT_COPY.label('dezentralshop.ch') });
      expect(box.closest('[lang]')).toHaveAttribute('lang', 'en-US');
      expect(box).toHaveAccessibleDescription(CONNECTOR_SHARE_CONSENT_COPY.helper);
      const note = screen.queryByRole('note');
      if (locale === 'en-US') {
        expect(note).not.toBeInTheDocument();
      } else {
        expect(note).toHaveTextContent(messages.ProductCopy.storeConsentLanguageNote);
        expect(note?.closest('[lang]')).toHaveAttribute('lang', locale);
      }
      expect(messages.ProductCopy).not.toHaveProperty('shareAddressWithStore');
      expect(messages.ProductCopy).not.toHaveProperty('thisSellerShipsThroughTheirOwnOnlineStoreIf');
    },
  );

  it('renders nothing for a checkout with no connected store', () => {
    const { container } = renderInEnglish(
      <MarketplaceCheckoutStoreShare stores={new Map()} chosen={new Set()} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('offers an unticked checkbox that names the store', () => {
    renderInEnglish(<MarketplaceCheckoutStoreShare stores={STORES} chosen={new Set()} onChange={vi.fn()} />);
    const box = screen.getByRole('checkbox', { name: CONNECTOR_SHARE_CONSENT_COPY.label('dezentralshop.ch') });
    expect(box).not.toBeChecked();
    expect(screen.getByText(CONNECTOR_SHARE_CONSENT_COPY.helper)).toBeInTheDocument();
  });

  it('reports the buyer choice, and shows a ticked box when chosen', async () => {
    const onChange = vi.fn();
    const { rerender } = renderInEnglish(
      <MarketplaceCheckoutStoreShare stores={STORES} chosen={new Set()} onChange={onChange} />,
    );
    await userEvent.setup().click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(SELLER, true);

    rerender(<MarketplaceCheckoutStoreShare stores={STORES} chosen={new Set([SELLER])} onChange={onChange} />);
    expect(screen.getByRole('checkbox')).toBeChecked();
  });
});
