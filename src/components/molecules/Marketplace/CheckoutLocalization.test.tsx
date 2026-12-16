import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import spanish from '../../../../messages/es.json';
import { MarketplaceCheckoutSteps } from './MarketplaceCheckoutSteps';
import { PrivateSellerNotice, SellerSaleTerms } from './SellerSaleTerms';

vi.unmock('next-intl');

it('names private sellers and explains their role on the listing in Spanish', () => {
  render(
    <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
      <PrivateSellerNotice sellerName="Tienda {A}" />
      <SellerSaleTerms declaration="private" />
    </NextIntlClientProvider>,
  );
  expect(screen.getByTestId('private-seller-notice')).toHaveTextContent('Tienda {A} vende como particular.');
  const info = screen.getByRole('button', { name: spanish.ProductCopy.aboutThisSale });
  expect(info).toHaveTextContent(spanish.ProductCopy.aboutThisSale);
  fireEvent.click(info);
  expect(screen.getByTestId('info-hint-content')).toHaveTextContent('14 días');
  expect(screen.getByTestId('info-hint-content')).toHaveTextContent(
    spanish.ProductCopy.youBuyFromTheSellerNotSynonymSynonymProvides,
  );
});

it.each([
  [1, 'Carrito'],
  [2, 'Revisión del pedido'],
  [3, 'Pago'],
] as const)('announces step %i in Spanish', (step, label) => {
  render(
    <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
      <MarketplaceCheckoutSteps currentStep={step} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('group')).toHaveAccessibleName(new RegExp(label + '$'));
});

it('announces payment confirmation once the checkout is complete', () => {
  render(
    <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
      <MarketplaceCheckoutSteps currentStep={3} completed />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('group')).toHaveAccessibleName('Pago confirmado');
});
