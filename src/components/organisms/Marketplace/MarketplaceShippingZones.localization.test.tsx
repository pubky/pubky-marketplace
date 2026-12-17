import { zodResolver } from '@hookform/resolvers/zod';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { useForm } from 'react-hook-form';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CreateMarketplaceListingData,
  createMarketplaceListingDefaults,
  createMarketplaceListingSchema,
} from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import { emptyShippingZone, type ShippingZoneFormValue } from '@/libs/commerce/shipping-zones-form';
import spanish from '../../../../messages/es.json';
import { MarketplaceListingShippingMode } from './MarketplaceListingShippingMode';
import { MarketplaceShippingProfilesCard } from './MarketplaceShippingProfilesCard';

vi.unmock('next-intl');

const mocks = vi.hoisted(() => ({
  save: vi.fn(async () => true),
  remove: vi.fn(async () => true),
  fetchShippingThresholdsAvailable: vi.fn(async () => true),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    fetchShippingThresholdsAvailable: mocks.fetchShippingThresholdsAvailable,
  },
}));

vi.mock('@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles', () => ({
  useMarketplaceShippingProfiles: () => ({
    state: { status: 'ready', profiles: [], unreadable: [] },
    save: mocks.save,
    remove: mocks.remove,
  }),
}));

function ListingEditorHarness({ zones }: { zones: ShippingZoneFormValue[] }) {
  const form = useForm<CreateMarketplaceListingData>({
    resolver: zodResolver(createMarketplaceListingSchema),
    defaultValues: {
      ...createMarketplaceListingDefaults,
      shippingMode: 'custom',
      shippingZoneValues: zones,
    },
  });
  return (
    <form onSubmit={form.handleSubmit(() => {})}>
      <MarketplaceListingShippingMode form={form} isPublishing={false} zonesAllowed />
      <button type="submit">Validate</button>
    </form>
  );
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
});

beforeEach(() => {
  mocks.save.mockClear();
  mocks.fetchShippingThresholdsAvailable.mockReset().mockResolvedValue(true);
});

describe('Shipping threshold validation localization (Spanish)', () => {
  it('renders the complete Spanish threshold error with localized zone and rate numbers in MarketplaceShippingProfilesCard', async () => {
    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
        <MarketplaceShippingProfilesCard />
      </NextIntlClientProvider>,
    );

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: spanish.MarketplaceShippingProfilesCard.addProfile }));
    await user.type(screen.getByLabelText(spanish.MarketplaceShippingProfilesCard.profileName), 'Prueba');
    await user.type(screen.getByLabelText(spanish.MarketplaceShippingZonesEditor.zoneName), 'ES');
    await user.type(screen.getByLabelText(spanish.MarketplaceShippingZonesEditor.countries), 'ES');
    await user.click(screen.getByRole('combobox', { name: spanish.MarketplaceShippingZonesEditor.chargedAs }));
    await user.click(screen.getByRole('option', { name: spanish.MarketplaceShippingZonesEditor.pricingFlatFreeOver }));
    await user.type(screen.getByLabelText('Precio (USD)'), '5,00');
    await user.type(screen.getByLabelText('Gratis a partir de (USD)'), '0');
    await user.click(screen.getByRole('button', { name: spanish.MarketplaceShippingProfilesCard.saveProfile }));

    expect(
      await screen.findByText('Zona 1, tarifa 1: introduce un umbral positivo de envío gratis en USD.'),
    ).toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('renders the complete Spanish threshold error with localized zone and rate numbers in MarketplaceListingShippingMode', async () => {
    const user = userEvent.setup();
    const zone = emptyShippingZone({
      name: 'ES',
      countries: 'ES',
      rates: [
        {
          rateId: 'r1',
          label: 'Estándar',
          pricing: 'flat_free_over',
          amount: '5.00',
          additionalAmount: '',
          freeOverAmount: '0',
          minDays: '3',
          maxDays: '7',
        },
      ],
    });
    render(
      <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
        <ListingEditorHarness zones={[zone]} />
      </NextIntlClientProvider>,
    );

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Validate' }));

    expect(
      await screen.findByText('Zona 1, tarifa 1: introduce un umbral positivo de envío gratis en USD.'),
    ).toBeInTheDocument();
  });
});
