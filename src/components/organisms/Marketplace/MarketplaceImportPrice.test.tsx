import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { expect, it, vi } from 'vitest';
import {
  IMPORT_CONDITION_OPTIONS,
  type ImportSettingsFormData,
  importSettingsFormDefaults,
} from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { majorToMinor } from '@/pipes/commerce/import-settings';
import portuguese from '../../../../messages/pt-BR.json';
import { MarketplaceConnectorImportSettings } from './MarketplaceConnectorImportSettings';
import { MarketplaceInventoryImportSettings } from './MarketplaceInventoryImportSettings';

vi.unmock('next-intl');

function Form({ connector }: { connector: boolean }) {
  const { control } = useForm<ImportSettingsFormData>({
    defaultValues: { ...importSettingsFormDefaults, shippingMode: 'flat', shippingPrice: '4.25' },
  });
  const price = useWatch({ control, name: 'shippingPrice' });
  return (
    <>
      {connector ? (
        <MarketplaceConnectorImportSettings
          control={control}
          domain="store.example"
          currency="USD"
          provider="woocommerce"
          productCount={1}
          variantCount={1}
          untrackedVariants={0}
          conditionOptions={IMPORT_CONDITION_OPTIONS}
          variantMode="native"
          busy={false}
          onReview={vi.fn()}
          onBack={vi.fn()}
          onChooseFreeShipping={vi.fn()}
        />
      ) : (
        <MarketplaceInventoryImportSettings
          control={control}
          currencyOptions={['USD']}
          conditionOptions={IMPORT_CONDITION_OPTIONS}
          format="shopify"
        />
      )}
      <output>{majorToMinor(price, 2)}</output>
    </>
  );
}

it.each([false, true])(
  'reads and writes the localized flat rate without changing the minor units (connector %s)',
  (connector) => {
    render(
      <NextIntlClientProvider locale="pt-BR" messages={portuguese} timeZone="UTC">
        <Form connector={connector} />
      </NextIntlClientProvider>,
    );
    const input = screen.getByDisplayValue('4,25');
    fireEvent.change(input, { target: { value: '7,90' } });
    expect(input).toHaveValue('7,90');
    expect(screen.getByRole('status')).toHaveTextContent('790');
  },
);
