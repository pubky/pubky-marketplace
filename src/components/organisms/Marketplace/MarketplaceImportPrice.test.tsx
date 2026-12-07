import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { expect, it, vi } from 'vitest';
import {
  IMPORT_CONDITION_OPTIONS,
  type ImportSettingsFormData,
  importSettingsFormDefaults,
  importSettingsSchemaWithPriceError,
  toImportSettings,
} from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import portuguese from '../../../../messages/pt-BR.json';
import { MarketplaceConnectorImportSettings } from './MarketplaceConnectorImportSettings';
import { MarketplaceInventoryImportSettings } from './MarketplaceInventoryImportSettings';

vi.unmock('next-intl');

function Form({ connector, currency = 'USD' }: { connector: boolean; currency?: ImportSettingsFormData['currency'] }) {
  const validation = useTranslations('Validation');
  const { control } = useForm<ImportSettingsFormData>({
    mode: 'onChange',
    resolver: useLocalizedFormResolver(
      importSettingsSchemaWithPriceError((currency, decimals) =>
        validation('flatShippingPrice', { currency, decimals }),
      ),
    ),
    defaultValues: {
      ...importSettingsFormDefaults,
      countryCode: 'BR',
      currency,
      shippingMode: 'flat',
      shippingPrice: '4.25',
    },
  });
  const price = useWatch({ control, name: 'shippingPrice' });
  const { shipping } = toImportSettings({
    ...importSettingsFormDefaults,
    shippingMode: 'flat',
    currency,
    shippingPrice: price,
  });
  return (
    <>
      {connector ? (
        <MarketplaceConnectorImportSettings
          control={control}
          domain="store.example"
          currency={currency}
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
          currencyOptions={[currency]}
          conditionOptions={IMPORT_CONDITION_OPTIONS}
          format="shopify"
        />
      )}
      <output>{shipping?.mode === 'flat' ? shipping.priceMinor : ''}</output>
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
    expect(input).not.toHaveAttribute('inputmode');
    fireEvent.change(input, { target: { value: '7,90' } });
    expect(input).toHaveValue('7,90');
    expect(screen.getByRole('status')).toHaveTextContent('790');
  },
);

it.each([false, true])('rejects grouped flat rates on both import paths (connector %s)', async (connector) => {
  render(
    <NextIntlClientProvider locale="pt-BR" messages={portuguese} timeZone="UTC">
      <Form connector={connector} />
    </NextIntlClientProvider>,
  );
  const input = screen.getByDisplayValue('4,25');
  for (const value of ['1.500', '1.234,56']) {
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveValue(value);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(await screen.findByRole('alert')).toHaveTextContent(/milhar/i);
  }
  fireEvent.change(input, { target: { value: '1234,56' } });
  expect(screen.getByRole('status')).toHaveTextContent('123456');
});

it.each([
  ['USD', '1.500', '1,50', 150],
  ['EUR', '15.000', '15,00', 1500],
  ['JPY', '2.000', '2000', 2000],
] as const)('keeps the intended minor units in %s', (currency, ambiguous, valid, minor) => {
  render(
    <NextIntlClientProvider locale="pt-BR" messages={portuguese} timeZone="UTC">
      <Form connector currency={currency} />
    </NextIntlClientProvider>,
  );
  const input = screen.getByDisplayValue('4,25');
  fireEvent.change(input, { target: { value: ambiguous } });
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  fireEvent.change(input, { target: { value: valid } });
  expect(screen.getByRole('status')).toHaveTextContent(String(minor));
});

it('preserves the caret when editing a grouped amount in the middle', async () => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="pt-BR" messages={portuguese} timeZone="UTC">
      <Form connector={false} />
    </NextIntlClientProvider>,
  );
  const input = screen.getByDisplayValue<HTMLInputElement>('4,25');
  await user.click(input);
  input.setSelectionRange(1, 1);
  await user.keyboard('.');
  expect(input).toHaveValue('4.,25');
  expect(input.selectionStart).toBe(2);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await user.keyboard('{Backspace}');
  expect(input).toHaveValue('4,25');
  expect(input.selectionStart).toBe(1);
  expect(screen.getByRole('status')).toHaveTextContent('425');
});
