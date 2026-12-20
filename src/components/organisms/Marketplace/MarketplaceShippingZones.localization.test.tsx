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
import { emptyShippingRate, emptyShippingZone, type ShippingZoneFormValue } from '@/libs/commerce/shipping-zones-form';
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

function ListingEditorHarness({ zones, manualError }: { zones: ShippingZoneFormValue[]; manualError?: string }) {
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
      {manualError && (
        <button
          type="button"
          onClick={() => form.setError('shippingZoneValues', { type: 'manual', message: manualError })}
        >
          Trigger manual error
        </button>
      )}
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

  it('shows the localized threshold error on edit while publishing is disabled', async () => {
    const user = userEvent.setup();
    const rate = emptyShippingRate({ pricing: 'flat_free_over', amount: '5', freeOverAmount: '50' });
    const zone = emptyShippingZone({ name: 'España', countries: 'ES', rates: [rate] });
    render(
      <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
        <ListingEditorHarness zones={[zone]} />
      </NextIntlClientProvider>,
    );
    const input = screen.getByLabelText('Gratis a partir de (USD)');
    const message = 'Zona 1, tarifa 1: introduce un umbral positivo de envío gratis en USD.';
    await user.clear(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await user.type(input, '0');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    await user.type(input, ',50');
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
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

    const spanishError = 'Zona 1, tarifa 1: introduce un umbral positivo de envío gratis en USD.';
    expect(await screen.findByText(spanishError)).toBeInTheDocument();

    // Typing a valid threshold clears the alert instead of falling back to the stale English Zod message.
    const thresholdInput = screen.getByLabelText('Gratis a partir de (USD)');
    await user.clear(thresholdInput);
    await user.type(thresholdInput, '50');

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(screen.queryByText(/Zone 1, rate 1/i)).not.toBeInTheDocument();
  });

  it('clears a manual threshold_not_supported error in MarketplaceListingShippingMode as soon as the seller downgrades the rate', async () => {
    const user = userEvent.setup();
    mocks.fetchShippingThresholdsAvailable.mockResolvedValue(false);
    const manualError =
      'Zona 1, tarifa 1: los umbrales de envío gratis no están disponibles en esta implementación. Cambia a una tarifa estándar antes de guardar.';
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
          freeOverAmount: '50.00',
          minDays: '3',
          maxDays: '7',
        },
      ],
    });
    render(
      <NextIntlClientProvider locale="es" messages={spanish} timeZone="UTC">
        <ListingEditorHarness zones={[zone]} manualError={manualError} />
      </NextIntlClientProvider>,
    );

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Trigger manual error' }));
    expect(await screen.findByText(manualError)).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: spanish.MarketplaceShippingZonesEditor.chargedAs }));
    await user.click(screen.getByRole('option', { name: spanish.MarketplaceShippingZonesEditor.pricingFlat }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});
