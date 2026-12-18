import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CreateMarketplaceListingData,
  createMarketplaceListingDefaults,
} from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import { emptyShippingZone, type ShippingZoneFormValue } from '@/libs/commerce/shipping-zones-form';
import { MarketplaceListingShippingMode } from './MarketplaceListingShippingMode';

const mocks = vi.hoisted(() => ({
  fetchShippingThresholdsAvailable: vi.fn(async () => false),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    fetchShippingThresholdsAvailable: mocks.fetchShippingThresholdsAvailable,
  },
}));

vi.mock('@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles', () => ({
  useMarketplaceShippingProfiles: () => ({
    state: { status: 'ready', profiles: [], unreadable: [] },
    save: vi.fn(async () => true),
    remove: vi.fn(async () => true),
  }),
}));

function Harness({ zones }: { zones: ShippingZoneFormValue[] }) {
  const form = useForm<CreateMarketplaceListingData>({
    defaultValues: {
      ...createMarketplaceListingDefaults,
      shippingMode: 'custom',
      shippingZoneValues: zones,
    },
  });
  return <MarketplaceListingShippingMode form={form} isPublishing={false} zonesAllowed />;
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
});

beforeEach(() => {
  mocks.fetchShippingThresholdsAvailable.mockReset().mockResolvedValue(false);
});

describe('MarketplaceListingShippingMode shipping_thresholds capability gating', () => {
  it('hides threshold pricing options on custom listing zones when shipping_thresholds is false', async () => {
    const user = userEvent.setup();
    render(<Harness zones={[emptyShippingZone({ name: 'US', countries: 'US' })]} />);

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));

    expect(screen.getByRole('option', { name: 'One price per order' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'First item plus each additional item' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Free' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
  });

  it('exposes threshold pricing options on custom listing zones when shipping_thresholds is true', async () => {
    const user = userEvent.setup();
    mocks.fetchShippingThresholdsAvailable.mockResolvedValue(true);
    render(<Harness zones={[emptyShippingZone({ name: 'US', countries: 'US' })]} />);

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));

    expect(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Per item with a free shipping minimum' })).toBeInTheDocument();
  });

  it('preserves editing and downgrading an already-stored per_item_free_over rate when capability is false', async () => {
    const user = userEvent.setup();
    const zone = emptyShippingZone({
      name: 'US',
      countries: 'US',
      rates: [
        {
          rateId: 'r1',
          label: 'Standard',
          pricing: 'per_item_free_over',
          amount: '4.99',
          additionalAmount: '1.50',
          freeOverAmount: '50.00',
          minDays: '3',
          maxDays: '7',
        },
      ],
    });
    render(<Harness zones={[zone]} />);

    await waitFor(() => expect(mocks.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Free from (USD)')).toHaveValue('50.00');

    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    expect(screen.getByRole('option', { name: 'Per item with a free shipping minimum' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'First item plus each additional item' }));

    expect(screen.queryByLabelText('Free from (USD)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
  });
});
