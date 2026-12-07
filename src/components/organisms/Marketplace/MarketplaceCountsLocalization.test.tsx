import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { MarketplaceStarRating } from '@/molecules/MarketplaceStarRating/MarketplaceStarRating';
import spanish from '../../../../messages/es.json';
import turkish from '../../../../messages/tr.json';
import { ListingSelectionBanner } from './MarketplaceListingTableControls';

vi.unmock('next-intl');

it('shows the selected listing count and the bulk action in Turkish', () => {
  render(
    <NextIntlClientProvider locale="tr" messages={turkish} timeZone="UTC">
      <ListingSelectionBanner
        pageSelected={2}
        pageSize={2}
        matching={12}
        selected={2}
        allMatchingSelected={false}
        onSelectAllMatching={vi.fn()}
        onClear={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('2 ilan seçildi.');
  expect(screen.getByRole('button', { name: 'Eşleşen 12 ilanın tümünü seç' })).toBeInTheDocument();
});

it('localizes the decimal rating and both counts in the Spanish accessible name', () => {
  render(
    <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
      <MarketplaceStarRating rating={4.5} basis={{ buyers: 1, orders: 2 }} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('img')).toHaveAccessibleName('4,5 de 5 según 1 comprador, 2 pedidos');
});
