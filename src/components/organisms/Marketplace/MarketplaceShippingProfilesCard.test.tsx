import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShippingProfileSnapshot } from '@/libs/commerce/shipping-profile';
import { asOpaque } from '@/test-utils/type-assertions';
import { MarketplaceShippingProfilesCard } from './MarketplaceShippingProfilesCard';

const hook = vi.hoisted(() => ({
  save: vi.fn(async () => true),
  remove: vi.fn(async () => true),
  profiles: [] as unknown[],
  fetchShippingThresholdsAvailable: vi.fn(async () => false),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    fetchShippingThresholdsAvailable: hook.fetchShippingThresholdsAvailable,
  },
}));

vi.mock('@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles', () => ({
  useMarketplaceShippingProfiles: () => ({
    state: { status: 'ready', profiles: hook.profiles, unreadable: [] },
    save: hook.save,
    remove: hook.remove,
  }),
}));

const profile = asOpaque<ShippingProfileSnapshot>({
  sha256: 'a'.repeat(64),
  record: {
    schemaVersion: 1,
    recordType: 'shipping_profile',
    ownerPubky: 'o'.repeat(52),
    revision: 3,
    createdAt: '2026-11-05T10:00:00.000Z',
    updatedAt: '2026-11-05T10:00:00.000Z',
    profileId: 'worldwide',
    name: 'Worldwide',
    currency: 'USD',
    exponent: 2,
    origins: ['US'],
    excludedCountries: [],
    zones: [
      {
        zoneId: 'us',
        name: 'United States',
        countries: ['US'],
        carrierHint: 'ups',
        rates: [
          {
            pricing: 'flat',
            rateId: 'std',
            label: 'Standard',
            estimatedMinDays: 4,
            estimatedMaxDays: 8,
            amountMinor: 479,
            trackingIncluded: true,
          },
        ],
      },
    ],
  },
});

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
});

beforeEach(() => {
  hook.save.mockClear();
  hook.profiles = [profile];
  hook.fetchShippingThresholdsAvailable.mockReset().mockResolvedValue(false);
});

describe('MarketplaceShippingProfilesCard', () => {
  it('uses the selected currency for rates on a new profile', async () => {
    const user = userEvent.setup();
    render(<MarketplaceShippingProfilesCard />);

    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.click(screen.getByRole('combobox', { name: 'Currency' }));
    await user.click(screen.getByRole('option', { name: 'Japanese yen (JPY)' }));

    expect(screen.getByLabelText('Price (JPY)')).toBeInTheDocument();
  });

  it('keeps the original snapshot and unknown zone and rate members if the profile list reloads mid-edit', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MarketplaceShippingProfilesCard />);

    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));
    hook.profiles = [{ ...profile, sha256: 'b'.repeat(64), record: { ...profile.record, revision: 4 } }];
    rerender(<MarketplaceShippingProfilesCard />);
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
    expect(hook.save).toHaveBeenCalledWith(
      profile,
      expect.objectContaining({
        zones: [
          expect.objectContaining({
            zoneId: 'us',
            carrierHint: 'ups',
            rates: [expect.objectContaining({ rateId: 'std', amountMinor: 479, trackingIncluded: true })],
          }),
        ],
      }),
    );
  });

  it.each([
    { currency: 'XTS', exponent: 3, amountMinor: 4790, label: 'a currency the studio cannot author' },
    { currency: 'USD', exponent: 3, amountMinor: 4790, label: 'a known currency with other decimals' },
    { currency: 'JPY', exponent: 0, amountMinor: 479, label: 'a currency with no decimals' },
  ])('keeps the stored asset when editing a profile in $label', async ({ currency, exponent, amountMinor }) => {
    const user = userEvent.setup();
    const stored = structuredClone(profile);
    stored.record.currency = currency;
    stored.record.exponent = exponent;
    (stored.record.zones[0].rates[0] as { amountMinor: number }).amountMinor = amountMinor;
    hook.profiles = [stored];
    render(<MarketplaceShippingProfilesCard />);

    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));
    expect(screen.getByRole('combobox', { name: 'Currency' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
    expect(hook.save).toHaveBeenCalledWith(
      stored,
      expect.objectContaining({
        currency,
        exponent,
        zones: [expect.objectContaining({ rates: [expect.objectContaining({ amountMinor })] })],
      }),
    );
  });

  it('hides threshold pricing options for new rates when shipping_thresholds capability is false or unreadable', async () => {
    const user = userEvent.setup();
    render(<MarketplaceShippingProfilesCard />);

    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));

    expect(screen.getByRole('option', { name: 'One price per order' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'First item plus each additional item' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Free' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
  });

  it('hides threshold pricing options when /health capability fetch rejects', async () => {
    const user = userEvent.setup();
    hook.fetchShippingThresholdsAvailable.mockRejectedValue(new TypeError('offline'));
    render(<MarketplaceShippingProfilesCard />);

    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));

    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
  });

  it('exposes both threshold pricing options when shipping_thresholds capability is true and validates positive thresholds', async () => {
    const user = userEvent.setup();
    hook.fetchShippingThresholdsAvailable.mockResolvedValue(true);
    render(<MarketplaceShippingProfilesCard />);

    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.type(screen.getByLabelText('Profile name'), 'Threshold Test');
    await user.type(screen.getByLabelText('Zone name'), 'US');
    await user.type(screen.getByLabelText('Countries'), 'US');
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    expect(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Per item with a free shipping minimum' }));

    const freeOverInput = screen.getByLabelText('Free from (USD)');
    expect(freeOverInput).toHaveAccessibleDescription(
      'Shipping is free when the item subtotal for this shipping group reaches or exceeds this amount.',
    );

    await user.type(screen.getByLabelText('First item (USD)'), '4.99');
    await user.type(screen.getByLabelText('Each additional (USD)'), '1.50');
    await user.type(freeOverInput, '0');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(
      await screen.findByText('Zone 1, rate 1: enter a positive free-shipping threshold in USD.'),
    ).toBeInTheDocument();
    expect(hook.save).not.toHaveBeenCalled();
  });

  it('lets sellers edit or downgrade an already-stored threshold rate while hiding thresholds for new rates when capability is false', async () => {
    const user = userEvent.setup();
    const thresholdProfile = asOpaque<ShippingProfileSnapshot>({
      ...structuredClone(profile),
      record: {
        ...structuredClone(profile.record),
        zones: [
          {
            zoneId: 'us',
            name: 'United States',
            countries: ['US'],
            rates: [
              {
                pricing: 'flat_free_over',
                rateId: 'std_free',
                label: 'Standard',
                estimatedMinDays: 4,
                estimatedMaxDays: 8,
                amountMinor: 500,
                freeOverMinor: 5000,
              },
            ],
          },
        ],
      },
    });
    hook.profiles = [thresholdProfile];
    render(<MarketplaceShippingProfilesCard />);

    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));

    // Existing threshold rate stays visible & editable, and its own pricing option stays selectable.
    const freeOverInput = screen.getByLabelText('Free from (USD)');
    expect(freeOverInput).toHaveValue('50.00');
    await user.clear(freeOverInput);
    await user.type(freeOverInput, '75.00');

    // Dropdown offers the current stored threshold mode plus non-threshold downgrades, not the other threshold mode.
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    expect(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' }));

    // Adding a second rate inside the same profile still hides both threshold options on the new rate.
    await user.click(screen.getByRole('button', { name: 'Add a rate' }));
    const selects = screen.getAllByRole('combobox', { name: 'Charged as' });
    await user.click(selects[1]);
    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Per item with a free shipping minimum' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'One price per order' }));
    await user.click(screen.getByRole('button', { name: 'Remove rate 2 of zone 1' }));

    // Seller can also downgrade the stored threshold rate cleanly to flat and save.
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    await user.click(screen.getByRole('option', { name: 'One price per order' }));
    expect(screen.queryByLabelText('Free from (USD)')).not.toBeInTheDocument();

    // Once downgraded to flat, threshold options disappear from its picker.
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    expect(screen.queryByRole('option', { name: 'Flat rate with a free shipping minimum' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'One price per order' }));

    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
    expect(hook.save).toHaveBeenCalledWith(
      thresholdProfile,
      expect.objectContaining({
        zones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat', amountMinor: 500 })],
          }),
        ],
      }),
    );
  });

  it('prevents duplicate profile creation on repeated Save clicks during a deferred capability check and keeps inputs/actions disabled', async () => {
    const user = userEvent.setup();
    let resolveCapability!: (value: boolean) => void;
    hook.fetchShippingThresholdsAvailable.mockResolvedValueOnce(true).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveCapability = resolve;
        }),
    );
    render(<MarketplaceShippingProfilesCard />);

    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.type(screen.getByLabelText('Profile name'), 'Deferred New');
    await user.type(screen.getByLabelText('Zone name'), 'US');
    await user.type(screen.getByLabelText('Countries'), 'US');
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    await user.click(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' }));
    await user.type(screen.getByLabelText('Price (USD)'), '5.00');
    await user.type(screen.getByLabelText('Free from (USD)'), '50.00');

    const saveButton = screen.getByRole('button', { name: 'Save profile' });
    const cancelButton = screen.getByRole('button', { name: 'Cancel' });

    // Rapid synchronous double-click before React commits disabled state must still submit only once.
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);

    await waitFor(() => expect(saveButton).toBeDisabled());
    expect(cancelButton).toBeDisabled();
    expect(screen.getByLabelText('Profile name')).toBeDisabled();
    expect(screen.getByLabelText('Free from (USD)')).toBeDisabled();
    expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(2);
    expect(hook.save).not.toHaveBeenCalled();

    await act(async () => {
      resolveCapability(true);
    });

    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
    expect(hook.save).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        name: 'Deferred New',
        zones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat_free_over', freeOverMinor: 5000 })],
          }),
        ],
      }),
    );
  });

  it('prevents overlapping saves on an edited threshold profile and invalidates pending submission on Cancel or unmount during a deferred capability check', async () => {
    const user = userEvent.setup();
    const thresholdProfile = asOpaque<ShippingProfileSnapshot>({
      ...structuredClone(profile),
      record: {
        ...structuredClone(profile.record),
        zones: [
          {
            zoneId: 'us',
            name: 'United States',
            countries: ['US'],
            rates: [
              {
                pricing: 'flat_free_over',
                rateId: 'std_free',
                label: 'Standard',
                estimatedMinDays: 4,
                estimatedMaxDays: 8,
                amountMinor: 500,
                freeOverMinor: 5000,
              },
            ],
          },
        ],
      },
    });
    hook.profiles = [thresholdProfile];

    let resolveEditCheck!: (value: boolean) => void;
    let resolveCancelCheck!: (value: boolean) => void;
    let resolveUnmountCheck!: (value: boolean) => void;
    hook.fetchShippingThresholdsAvailable
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveEditCheck = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveCancelCheck = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveUnmountCheck = resolve;
          }),
      );

    const { unmount } = render(<MarketplaceShippingProfilesCard />);
    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));

    // 1. Edit $50 -> $60 and click Save twice + try Cancel during deferred capability check -> Cancel stays disabled and save runs once.
    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));
    const freeOverInput = screen.getByLabelText('Free from (USD)');
    await user.clear(freeOverInput);
    await user.type(freeOverInput, '60.00');

    const saveButton = screen.getByRole('button', { name: 'Save profile' });
    const cancelButton = screen.getByRole('button', { name: 'Cancel' });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    fireEvent.click(cancelButton);

    await waitFor(() => expect(saveButton).toBeDisabled());
    expect(cancelButton).toBeDisabled();
    expect(screen.getByLabelText('Profile name')).toBeDisabled();
    expect(hook.save).not.toHaveBeenCalled();

    await act(async () => {
      resolveEditCheck(false);
    });
    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
    expect(hook.save).toHaveBeenCalledWith(
      thresholdProfile,
      expect.objectContaining({
        zones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat_free_over', freeOverMinor: 6000 })],
          }),
        ],
      }),
    );

    // 2. Same-tick Save + Cancel before React commits disabled -> editor closes and pending submission is invalidated.
    hook.save.mockClear();
    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));
    const sameTickSave = screen.getByRole('button', { name: 'Save profile' });
    const sameTickCancel = screen.getByRole('button', { name: 'Cancel' });
    act(() => {
      sameTickSave.click();
      sameTickCancel.click();
    });
    expect(screen.queryByLabelText('Profile name')).not.toBeInTheDocument();
    await act(async () => {
      resolveCancelCheck(false);
    });
    expect(hook.save).not.toHaveBeenCalled();

    // 3. Unmounting while the deferred capability check is in flight invalidates the pending submission so save is never called.
    await user.click(screen.getByRole('button', { name: 'Edit Worldwide' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    unmount();

    await act(async () => {
      resolveUnmountCheck(false);
    });
    expect(hook.save).not.toHaveBeenCalled();
  });

  it('releases the submit guard in finally when validation fails after a deferred capability check', async () => {
    const user = userEvent.setup();
    let resolveCheck!: (value: boolean) => void;
    hook.fetchShippingThresholdsAvailable
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveCheck = resolve;
          }),
      )
      .mockResolvedValueOnce(true);

    render(<MarketplaceShippingProfilesCard />);
    await waitFor(() => expect(hook.fetchShippingThresholdsAvailable).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Add profile' }));
    await user.type(screen.getByLabelText('Zone name'), 'US');
    await user.type(screen.getByLabelText('Countries'), 'US');
    await user.click(screen.getByRole('combobox', { name: 'Charged as' }));
    await user.click(screen.getByRole('option', { name: 'Flat rate with a free shipping minimum' }));
    await user.type(screen.getByLabelText('Price (USD)'), '5.00');
    await user.type(screen.getByLabelText('Free from (USD)'), '50.00');

    // Leave Profile name empty -> fails validation after capability resolves.
    const saveButton = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.click(saveButton);
    await waitFor(() => expect(saveButton).toBeDisabled());

    await act(async () => {
      resolveCheck(true);
    });

    await waitFor(() => expect(saveButton).not.toBeDisabled());
    expect(await screen.findByText('Give the profile a name of 1-100 characters.')).toBeInTheDocument();
    expect(hook.save).not.toHaveBeenCalled();

    // Guard was released: filling the name and saving succeeds.
    await user.type(screen.getByLabelText('Profile name'), 'Fixed Name');
    await user.click(saveButton);
    await waitFor(() => expect(hook.save).toHaveBeenCalledTimes(1));
  });
});
