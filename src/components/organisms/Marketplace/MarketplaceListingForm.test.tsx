import { createRef, useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as intl from 'next-intl';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMERCE_LISTING_MAX_QUANTITY, getAuctionDurationsMinutes } from '@/config/commerce';
import { seedDraftFormFromListing } from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing';
import {
  type CreateMarketplaceListingData,
  createMarketplaceListingDefaults,
  createMarketplaceListingPublishChecklist,
  createMarketplaceListingSchema,
  isCreateMarketplaceListingPublishReady,
} from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import { formDataFromRecord } from '@/hooks/useEditMarketplaceListing/useEditMarketplaceListing';
import type {
  ListingMediaItem,
  UseListingMediaManagerResult,
} from '@/hooks/useListingMediaManager/useListingMediaManager';
import { DIGITAL_DELIVERY_COPY } from '@/libs/commerce/digital';
import { PICKUP_NOTHING_PUBLISHED_TOAST } from '@/libs/commerce/pickup';
import { tryAmountInputToMoney } from '@/libs/commerce/pricing';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';
import { createCommerceListingFixture } from '@/test/fixtures/commerce/commerce';
import { setHeavySuiteBudgets } from '@/test-utils/load-budget';
import { setStoreSeller } from '@/test-utils/store-mode';
import { MarketplaceListingForm, type MarketplaceListingStoreSync } from './MarketplaceListingForm';

setHeavySuiteBudgets();

// The form reads the deployment's `pickup_available` capability through the
// controller seam (§A7). Tests default it to ON; the capability-off describe
// flips it. The editor's owner read is stubbed too so edit-mode mounts do
// not touch the network.
const pickupCapability = vi.hoisted(() => ({
  available: true,
  pending: false,
  commitSetPickupDetails: vi.fn(async () => ({ ok: true })),
}));

// The digital delivery capability (/health) and the seller's own payment
// config (the PayPal warning) ride the same controller seam.
const digitalCapability = vi.hoisted(() => ({
  available: true,
  pending: false,
  paypalAvailable: false,
  getSellerPaymentConfig: vi.fn(),
  getIndicativeBtcRate: vi.fn(),
}));

// Presets are device-local (Dexie) and not under test here; the row's own
// behavior (apply fills fields and untoggles free shipping) IS — so the hook
// is mocked with one preset for that single test.
const shippingPresetsMock = vi.hoisted(() => ({
  saveFromFields: vi.fn(async () => true),
  presets: [] as Array<{
    id: string;
    owner_id: string;
    label: string;
    price_minor: number;
    currency: string;
    estimated_min_days: number;
    estimated_max_days: number;
    created_at: number;
    updated_at: number;
  }>,
}));

vi.mock('@/hooks/useMarketplaceShippingPresets/useMarketplaceShippingPresets', () => ({
  useMarketplaceShippingPresets: () => ({
    presets: shippingPresetsMock.presets,
    isLoading: false,
    saveFromFields: shippingPresetsMock.saveFromFields,
    remove: vi.fn(),
  }),
}));

vi.mock('@/controllers/commerce/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/controllers/commerce/commerce')>();
  return {
    ...actual,
    CommerceController: {
      ...actual.CommerceController,
      fetchPickupAvailable: () =>
        pickupCapability.pending ? new Promise<boolean>(() => {}) : Promise.resolve(pickupCapability.available),
      fetchSellerPickupDetails: () =>
        Promise.resolve({ listingAggregateId: 'listing:agg', current: null, lastVersion: 0 }),
      commitSetPickupDetails: pickupCapability.commitSetPickupDetails,
      hasFullHomeserverGrant: () => true,
      fetchDigitalDeliveryCapability: () =>
        digitalCapability.pending
          ? new Promise(() => {})
          : Promise.resolve({ available: digitalCapability.available, maxBytes: 52_428_800 }),
      getSellerPaymentConfig: digitalCapability.getSellerPaymentConfig,
      getIndicativeBtcRate: digitalCapability.getIndicativeBtcRate,
      fetchSellerDigitalDelivery: () =>
        Promise.resolve({ listingAggregateId: 'listing:agg', current: null, lastVersion: 0, pinnedVersions: [] }),
    },
  };
});

vi.mock('@/config/commerce', async () => ({
  ...(await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce')),
  getAuctionDurationsMinutes: vi.fn(() => [7 * 24 * 60]),
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

const RATE = {
  satUsd: 0.001,
  btcUsd: 100_000,
  lastUpdatedAt: new Date('2026-10-15T09:40:00Z'),
  fiatPerBtc: {
    USD: '100000',
    EUR: '90000',
    CHF: '80000',
    GBP: '75000',
    JPY: '15000000',
    CAD: '135000',
    AUD: '150000',
  },
};

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
});

beforeEach(() => {
  // The shipping-preset picker renders only when presets exist; keep the
  // shared mock empty unless a test opts in (the snapshot stays picker-free).
  shippingPresetsMock.presets = [];
  shippingPresetsMock.saveFromFields.mockReset().mockResolvedValue(true);
  pickupCapability.available = true;
  pickupCapability.pending = false;
  digitalCapability.available = true;
  digitalCapability.pending = false;
  digitalCapability.paypalAvailable = false;
  digitalCapability.getIndicativeBtcRate.mockReset().mockResolvedValue(RATE);
  digitalCapability.getSellerPaymentConfig.mockReset();
  digitalCapability.getSellerPaymentConfig.mockImplementation(async () => ({
    bitcoinAvailable: true,
    bitcoinOfferAvailable: true,
    paypalAvailable: digitalCapability.paypalAvailable,
  }));
  useAuthStore.setState({ currentUserPubky: null });
  pickupCapability.commitSetPickupDetails.mockReset();
  pickupCapability.commitSetPickupDetails.mockResolvedValue({ ok: true });
  vi.mocked(toast).mockReset();
  vi.mocked(getAuctionDurationsMinutes).mockReturnValue([7 * 24 * 60]);
});

function buildMedia(items: ListingMediaItem[] = []): UseListingMediaManagerResult {
  return {
    items,
    maxPhotos: 8,
    error: null,
    inputRef: createRef<HTMLInputElement>(),
    onInputChange: vi.fn(),
    addFiles: vi.fn(),
    choose: vi.fn(),
    removeItem: vi.fn(),
    moveItem: vi.fn(),
    setAltText: vi.fn(),
    seed: vi.fn(),
    restore: vi.fn(),
    reset: vi.fn(),
    prepare: vi.fn(),
  };
}

function photoItem(key: string, altText = ''): ListingMediaItem {
  return {
    key,
    kind: 'new',
    file: new File(['x'], `${key}.jpg`, { type: 'image/jpeg' }),
    previewUrl: `blob:${key}`,
    altText,
  };
}

function imageFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });
}

function fileDrag(files: File[]) {
  return { dataTransfer: { types: ['Files'], files, dropEffect: 'none' as DataTransfer['dropEffect'] } };
}

function photoDropZone(): HTMLElement {
  const zone = document.getElementById('listing-section-photos')?.querySelector('[data-slot="card"]');
  if (!(zone instanceof HTMLElement)) throw new Error('Photo drop zone was not rendered.');
  return zone;
}

function expectIconOnlyButtonsToHaveLabels(container: HTMLElement) {
  const iconOnlyButtons = Array.from(container.querySelectorAll('button')).filter(
    (button) => button.textContent?.trim() === '' && button.querySelector('svg') !== null,
  );
  expect(iconOnlyButtons.length).toBeGreaterThan(0);
  for (const button of iconOnlyButtons) {
    expect(button).toHaveAttribute('aria-label', expect.stringMatching(/\S/));
  }
}

function FormHarness({
  fulfillment = 'shipping',
  defaultValues = {},
  onSubmit = vi.fn(),
  onPublished,
  media = buildMedia(),
  isPublishing = false,
  mode = 'create' as const,
  saleTermsLocked = false,
  listingId,
  submittedFulfillment,
  publishBlocked = null,
  publishGuardReady = true,
  storeSync = null,
  formRef,
}: {
  fulfillment?: CreateMarketplaceListingData['fulfillment'];
  defaultValues?: Partial<CreateMarketplaceListingData>;
  onSubmit?: (options?: { silent?: boolean }) => Promise<boolean | void>;
  submittedFulfillment?: CreateMarketplaceListingData['fulfillment'][];
  onPublished?: () => void;
  media?: UseListingMediaManagerResult;
  isPublishing?: boolean;
  mode?: 'create' | 'edit';
  saleTermsLocked?: boolean;
  listingId?: string;
  publishBlocked?: import('@/libs/commerce/listing-publish-guards').ListingPublishBlockReason | null;
  publishGuardReady?: boolean;
  storeSync?: MarketplaceListingStoreSync | null;
  formRef?: { current: UseFormReturn<CreateMarketplaceListingData> | null };
}) {
  const form = useForm<CreateMarketplaceListingData>({
    defaultValues: { ...createMarketplaceListingDefaults, countryCode: 'US', fulfillment, ...defaultValues },
  });
  useEffect(() => {
    if (formRef) formRef.current = form;
  }, [form, formRef]);
  return (
    <MarketplaceListingForm
      form={form}
      media={media}
      onSubmit={async (options) => {
        submittedFulfillment?.push(form.getValues('fulfillment'));
        return onSubmit(options);
      }}
      onPublished={onPublished}
      isPublishing={isPublishing}
      mode={mode}
      saleTermsLocked={saleTermsLocked}
      listingId={listingId}
      publishBlocked={publishBlocked}
      publishGuardReady={publishGuardReady}
      storeSync={storeSync}
    />
  );
}

describe('MarketplaceListingForm', () => {
  it('renders the complete physical listing contract', () => {
    render(<FormHarness />);

    expect(screen.getByRole('heading', { name: 'Photos' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Item' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Price & format' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Delivery & returns' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review & publish' })).toBeInTheDocument();
    expect(screen.getByText('Pricing currency')).toBeInTheDocument();
    expect(screen.getByText('Flat shipping (USD)')).toBeInTheDocument();
    expect(screen.getByText('Weight (g)')).toBeInTheDocument();
    expect(screen.getByText('Length (cm)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeDisabled();
    expect(screen.getByText('You can add these later')).toBeInTheDocument();
  });

  it('lets the description grow with its text up to a cap, then scroll', () => {
    render(<FormHarness />);

    const description = screen.getByPlaceholderText(
      'Condition, provenance, measurements, and anything a buyer should know',
    );
    // A fixed height keeps a long description in a 100px box; the field sizes to its content between a floor
    // and a ceiling instead, the ceiling higher from the sm breakpoint up.
    expect(description).not.toHaveClass('h-25');
    expect(description).toHaveClass('field-sizing-content', 'h-auto', 'min-h-36', 'max-h-64', 'sm:max-h-96');
  });

  it('offers only the 7-day auction, with no length choice, by default', () => {
    const { container } = render(<FormHarness defaultValues={{ saleFormat: 'auction' }} />);

    const optionTexts = Array.from(container.querySelectorAll('option')).map((option) => option.textContent);
    expect(optionTexts).toContain('7-day auction');
    expect(screen.queryByText('Auction length')).not.toBeInTheDocument();
  });

  it('offers the deploy auction lengths, preselecting the first', async () => {
    vi.mocked(getAuctionDurationsMinutes).mockReturnValue([7 * 24 * 60, 15]);
    const formRef: { current: UseFormReturn<CreateMarketplaceListingData> | null } = { current: null };
    const { container } = render(<FormHarness defaultValues={{ saleFormat: 'auction' }} formRef={formRef} />);

    expect(screen.getByText('Auction length')).toBeInTheDocument();
    const optionTexts = Array.from(container.querySelectorAll('option')).map((option) => option.textContent);
    expect(optionTexts).toEqual(expect.arrayContaining(['Auction', '7 days', '15 minutes']));
    await waitFor(() => expect(formRef.current?.getValues('auctionDurationMinutes')).toBe(String(7 * 24 * 60)));
  });

  it.each(['profile', 'custom'] as const)(
    'returns a %s-priced draft to flat shipping when it becomes an auction',
    async (shippingMode) => {
      const formRef: { current: UseFormReturn<CreateMarketplaceListingData> | null } = { current: null };
      render(<FormHarness defaultValues={{ saleFormat: 'fixed_price', shippingMode }} formRef={formRef} />);
      expect(formRef.current?.getValues('shippingMode')).toBe(shippingMode);

      act(() => formRef.current?.setValue('saleFormat', 'auction'));

      await waitFor(() => expect(formRef.current?.getValues('shippingMode')).toBe('flat'));
      expect(screen.getByText('Flat shipping (USD)')).toBeInTheDocument();
    },
  );

  it('hides the auction length when editing a published auction', () => {
    vi.mocked(getAuctionDurationsMinutes).mockReturnValue([7 * 24 * 60, 15]);
    render(<FormHarness mode="edit" saleTermsLocked defaultValues={{ saleFormat: 'auction' }} />);

    expect(screen.queryByText('Auction length')).not.toBeInTheDocument();
  });

  it('hides package fields for pickup listings', () => {
    render(<FormHarness fulfillment="pickup" />);

    expect(screen.queryByText('Flat shipping (USD)')).not.toBeInTheDocument();
    expect(screen.queryByText('Weight (g)')).not.toBeInTheDocument();
  });

  it('keeps the section rail sticky', () => {
    render(<FormHarness />);

    expect(screen.getByRole('navigation', { name: 'Listing sections' }).closest('aside')).toHaveClass('sticky');
  });

  it('pins the section rail and section jumps below the main header', () => {
    render(<FormHarness />);

    for (const name of ['Listing sections']) {
      const rail = screen.getByRole('navigation', { name }).closest('aside');
      expect(rail).toHaveClass('top-(--header-offset-main)');
      expect(rail).not.toHaveClass('top-24');
    }
    expect(document.getElementById('listing-section-photos')).toHaveClass('lg:scroll-mt-(--header-offset-main)');
  });

  it('pins the mobile step bar, and mobile section jumps, below the mobile header', () => {
    render(<FormHarness />);

    const stepper = screen.getByTestId('listing-mobile-stepper');
    expect(stepper).toHaveClass('sticky', 'top-(--header-offset-mobile)');
    expect(stepper).not.toHaveClass('top-2');
    expect(document.getElementById('listing-section-photos')).toHaveClass(
      'scroll-mt-[calc(var(--header-offset-mobile)+8.5rem)]',
    );
  });
});

function deliveryBox(name: 'Ship' | 'Local pickup' | 'Digital delivery') {
  return screen.getByRole('checkbox', { name });
}

async function waitForPickupEnabled() {
  await waitFor(() => {
    expect(deliveryBox('Local pickup')).toBeEnabled();
  });
}

describe('MarketplaceListingForm pickup capability (§A7)', () => {
  beforeEach(() => {
    pickupCapability.available = true;
  });

  it('offers Ship, Local pickup and Digital delivery when the deployment has both', async () => {
    render(<FormHarness />);

    await waitForPickupEnabled();
    expect(deliveryBox('Ship')).toBeChecked();
    expect(deliveryBox('Local pickup')).not.toBeChecked();
    expect(deliveryBox('Digital delivery')).not.toBeChecked();
    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).toBeEnabled();
    });
  });

  it('shows a skeleton and keeps pickup off while pickup capability is unknown', () => {
    pickupCapability.pending = true;
    render(<FormHarness />);

    expect(screen.getByTestId('pickup-capability-skeleton')).toHaveAttribute(
      'aria-label',
      'Checking pickup availability',
    );
    expect(deliveryBox('Local pickup')).toBeDisabled();
  });

  it('keeps a restored pickup value while pickup capability is still unknown', () => {
    pickupCapability.pending = true;
    render(<FormHarness fulfillment="pickup" />);

    expect(deliveryBox('Local pickup')).toBeChecked();
    expect(deliveryBox('Ship')).not.toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('pickup-capability-skeleton')).toBeInTheDocument();
  });

  it('offers shipping only, coerces a pickup value, and says why when the deployment has no pickup', async () => {
    pickupCapability.available = false;
    render(<FormHarness fulfillment="pickup" />);

    expect(await screen.findByText('Local pickup is not available on this deployment.')).toBeInTheDocument();
    // …and the stale pickup value is coerced to shipping the way the auction
    // path does, so the shipping/package fields come back.
    await waitFor(() => {
      expect(screen.getByText('Weight (g)')).toBeInTheDocument();
    });
    expect(deliveryBox('Ship')).toBeChecked();
    expect(deliveryBox('Local pickup')).not.toBeChecked();
    expect(deliveryBox('Local pickup')).toBeDisabled();
  });

  it('does not mount the pickup-details editor in create mode — it points at the edit page', async () => {
    render(<FormHarness fulfillment="shipping_and_pickup" listingId="boots_01" />);

    expect(
      await screen.findByText("Publish first, then add your meeting point from the listing's edit page."),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-surface="pickup-details-editor"]')).toBeNull();
  });

  it('mounts the pickup-details editor in edit mode when the listing offers pickup', async () => {
    render(<FormHarness fulfillment="shipping_and_pickup" mode="edit" listingId="boots_01" />);

    await waitFor(() => {
      expect(document.querySelector('[data-surface="pickup-details-editor"]')).not.toBeNull();
    });
    expect(screen.queryByText(/Publish first, then add your meeting point/)).not.toBeInTheDocument();
  });

  it('refuses to save a pickup listing that still has no meeting point', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    const onPublished = vi.fn();
    render(
      <FormHarness
        fulfillment="pickup"
        mode="edit"
        listingId="boots_01"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
        onPublished={onPublished}
      />,
    );

    expect(await screen.findByLabelText('Pickup details version 0')).toHaveTextContent('No details saved · counter v0');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description:
        'Add a meeting point before saving a pickup listing. Buyers can otherwise place an order with nowhere to meet.',
    });
  });

  it('saves the listing then the dirty pickup details before publishing', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    const onPublished = vi.fn();
    render(
      <FormHarness
        fulfillment="pickup"
        mode="edit"
        listingId="boots_01"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
        onPublished={onPublished}
      />,
    );

    await user.type(await screen.findByLabelText('Meeting point'), 'Harbor Market, stall 12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(pickupCapability.commitSetPickupDetails).toHaveBeenCalledWith(
        'boots_01',
        expect.objectContaining({
          expectedVersion: 0,
          details: expect.objectContaining({ kind: 'spot', spot: 'Harbor Market, stall 12' }),
        }),
      );
    });
    await waitFor(() => {
      expect(onPublished).toHaveBeenCalledOnce();
    });
  });

  it('reverts fulfillment when pickup set fails after listing persist', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn(async () => true);
    const onPublished = vi.fn();
    const submittedFulfillment: CreateMarketplaceListingData['fulfillment'][] = [];
    pickupCapability.commitSetPickupDetails.mockRejectedValueOnce(new Error('injected set failure'));
    render(
      <FormHarness
        fulfillment="shipping"
        mode="edit"
        listingId="boots_01"
        submittedFulfillment={submittedFulfillment}
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
          shippingPrice: '12.00',
          packageWeight: '1200',
          packageLength: '35.0',
          packageWidth: '25.0',
          packageHeight: '15.0',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
        onPublished={onPublished}
      />,
    );

    await waitForPickupEnabled();
    await user.click(deliveryBox('Local pickup'));
    await user.click(deliveryBox('Ship'));
    await user.type(await screen.findByLabelText('Meeting point'), 'Harbor Market, stall 12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(2);
    });
    expect(submittedFulfillment).toEqual(['pickup', 'shipping']);
    expect(onPublished).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: PICKUP_NOTHING_PUBLISHED_TOAST,
    });
  });

  it('saves a shipping-only edit without writing pickup details', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    const onPublished = vi.fn();
    render(
      <FormHarness
        fulfillment="shipping"
        mode="edit"
        listingId="boots_01"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
          shippingPrice: '12.00',
          packageWeight: '1200',
          packageLength: '35.0',
          packageWidth: '25.0',
          packageHeight: '15.0',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
        onPublished={onPublished}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledOnce();
    });
    expect(pickupCapability.commitSetPickupDetails).not.toHaveBeenCalled();
    expect(onPublished).toHaveBeenCalledOnce();
  });

  it('opens the photo picker and submits through the form owner', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {});
    const media = buildMedia([photoItem('one', 'Front')]);
    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        onSubmit={onSubmit}
        media={media}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add photos (1/8)' }));
    await user.click(screen.getByRole('button', { name: 'Publish listing' }));

    expect(media.choose).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('focuses sections from anchor navigation', async () => {
    const user = userEvent.setup();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    render(<FormHarness />);

    await user.click(screen.getAllByRole('link', { name: /Price & format/ })[0]);

    expect(document.activeElement).toHaveAttribute('id', 'listing-section-price');
  });

  it('advances the mobile step indicator without unmounting sections', async () => {
    const user = userEvent.setup();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    render(<FormHarness />);

    expect(screen.getByText('Step 1 of 5')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Next/ }));

    expect(screen.getByText('Step 2 of 5')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Photos' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review & publish' })).toBeInTheDocument();
  });

  it('drops filled title, description, price, and category from the publish checklist', async () => {
    const user = userEvent.setup({ delay: null });
    render(<FormHarness />);

    const requiredItems = () => {
      const heading = screen.getByText('Required to publish');
      return Array.from(heading.parentElement?.querySelectorAll('ul li') ?? []).map((item) => item.textContent);
    };
    expect(requiredItems()).toEqual(expect.arrayContaining(['Title', 'Description', 'Category', 'Price']));
    const remainingBefore = requiredItems().length;

    await user.type(screen.getByLabelText('Title'), 'Vintage leather boots');
    await user.type(screen.getByLabelText('Description'), 'Well cared for boots with light wear.');
    await user.type(screen.getByLabelText('Price (USD)'), '125.00');
    await user.click(screen.getByRole('combobox', { name: 'Category' }));
    await user.click(await screen.findByRole('option', { name: 'Fashion' }));

    expect(requiredItems()).not.toEqual(expect.arrayContaining(['Title']));
    expect(requiredItems()).not.toEqual(expect.arrayContaining(['Description']));
    expect(requiredItems()).not.toEqual(expect.arrayContaining(['Category']));
    expect(requiredItems()).not.toEqual(expect.arrayContaining(['Price']));
    expect(requiredItems().length).toBeLessThan(remainingBefore);
  });

  it('takes Required to publish › Country to the Country field in Item and focuses it', async () => {
    const user = userEvent.setup({ delay: null });
    const scrolled: Element[] = [];
    window.HTMLElement.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    render(<FormHarness defaultValues={{ countryCode: '' }} />);

    const required = screen.getByText('Required to publish').parentElement as HTMLElement;
    await user.click(within(required).getByRole('link', { name: 'Country' }));

    const country = screen.getByLabelText('Country');
    expect(country).toHaveFocus();
    expect(scrolled).toContain(country);
    expect(scrolled).toContain(document.getElementById('listing-section-item'));
    expect(scrolled).not.toContain(document.getElementById('listing-section-shipping'));
  });

  it('marks the fields publishing needs as Required, and only those', () => {
    render(<FormHarness fulfillment="shipping" />);

    const label = (text: string | RegExp) =>
      screen.getAllByText(text).find((node) => node.tagName === 'LABEL') as HTMLElement;
    for (const required of ['Title', 'Description', 'Category', /^Price \(/, 'Country', /^Weight \(/]) {
      expect(label(required), String(required)).toHaveAttribute('data-required', 'true');
    }
    expect(label('Region (optional)')).not.toHaveAttribute('data-required');
    // Assistive tech hears it too; the "Required" text itself is CSS content.
    expect(screen.getByLabelText('Title')).toHaveAttribute('aria-required', 'true');
    expect(screen.getByLabelText('Region (optional)')).not.toHaveAttribute('aria-required');
    // Ship is on and shipping isn't free, so the flat rate is required too.
    expect(label(/^Flat shipping \(/)).toHaveAttribute('data-required', 'true');
  });

  it('marks a required item specific, Size on sized apparel, as Required', () => {
    render(<FormHarness fulfillment="shipping" defaultValues={{ categoryId: 'fashion-men-bottoms-jeans' }} />);

    const size = screen.getAllByText('Size').find((node) => node.tagName === 'LABEL');
    expect(size).toHaveAttribute('data-required', 'true');
  });

  it('keeps Category and sized-apparel Size optional in Solo shop mode', () => {
    setStoreSeller('ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u');
    try {
      render(
        <FormHarness
          fulfillment="pickup"
          defaultValues={{
            title: 'Solo tee',
            description: 'Heavyweight cotton tee.',
            countryCode: 'US',
            categoryId: 'fashion-men-bottoms-jeans',
            price: '35.00',
          }}
          media={buildMedia([photoItem('one')])}
        />,
      );

      const categoryLabel = screen.getAllByText('Category').find((node) => node.tagName === 'LABEL');
      expect(categoryLabel).not.toHaveAttribute('data-required');
      const sizeLabel = screen.getAllByText(/Size/).find((node) => node.tagName === 'LABEL');
      expect(sizeLabel).not.toHaveAttribute('data-required');
      expect(screen.getByRole('button', { name: 'Publish listing' })).toBeEnabled();
    } finally {
      setStoreSeller(undefined);
    }
  });

  it('keeps publish disabled when description is empty even if other minimums are filled', () => {
    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={{ title: 'Vintage boots', categoryId: 'fashion', price: '125.00', description: '' }}
        media={buildMedia([photoItem('one', 'Front')])}
      />,
    );

    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeDisabled();
    expect(screen.getByText('Required to publish').parentElement).toHaveTextContent('Description');
  });

  it('allows publishing without optional photo descriptions', () => {
    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        media={buildMedia([photoItem('one')])}
      />,
    );

    expect(document.getElementById('listing-section-photos')).toHaveAttribute('data-section-complete', 'true');
    expect(document.getElementById('listing-section-review')).toHaveAttribute('data-section-complete', 'true');
    expect(screen.queryByText('Photo descriptions')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeEnabled();
  });

  it('keeps physical listings unpublished until shipping fields are filled or pickup is chosen', () => {
    const first = render(
      <FormHarness
        fulfillment="shipping"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
      />,
    );

    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeDisabled();
    expect(screen.getByText('Shipping details')).toBeInTheDocument();
    first.unmount();

    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125.00',
        }}
        media={buildMedia([photoItem('one', 'Front')])}
      />,
    );

    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeEnabled();
  });

  it('defaults returns to final sale while remaining editable', () => {
    render(<FormHarness />);

    expect(screen.getByLabelText('Returns')).toHaveTextContent('Final sale');
  });

  it('renders photos in order with cover badge, reorder, and remove controls', async () => {
    const user = userEvent.setup();
    const media = buildMedia([photoItem('one', 'Front'), photoItem('two', 'Back'), photoItem('three', 'Sole')]);
    render(<FormHarness media={media} />);

    expect(screen.getByText('Cover')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add photos (3/8)' })).toBeInTheDocument();
    // The cover cannot move earlier and the last photo cannot move later.
    expect(screen.getByRole('button', { name: 'Move photo 1 earlier' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move photo 3 later' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Move photo 2 earlier' }));
    expect(media.moveItem).toHaveBeenCalledWith('two', -1);

    await user.click(screen.getByRole('button', { name: 'Move photo 1 later' }));
    expect(media.moveItem).toHaveBeenCalledWith('one', 1);

    await user.click(screen.getByRole('button', { name: 'Remove photo 3' }));
    expect(media.removeItem).toHaveBeenCalledWith('three');
  });

  it('edits per-photo descriptions through the media manager', async () => {
    const user = userEvent.setup();
    const media = buildMedia([photoItem('one')]);
    render(<FormHarness media={media} />);

    await user.type(screen.getByLabelText('Photo description'), 'F');
    expect(media.setAltText).toHaveBeenCalledWith('one', 'F');
  });

  it('disables adding photos once the studio limit is reached', () => {
    const media = buildMedia(
      Array.from({ length: 8 }, (_, index) => photoItem(`photo-${index + 1}`, `Photo ${index + 1}`)),
    );
    render(<FormHarness media={media} />);

    expect(screen.getByRole('button', { name: 'Add photos (8/8)' })).toBeDisabled();
  });

  it('highlights the photos card only while files are dragged over it', () => {
    render(<FormHarness />);
    const zone = photoDropZone();
    const button = screen.getByRole('button', { name: 'Add photos (0/8)' });
    const payload = fileDrag([imageFile('boot.jpg')]);

    const textDrag = { dataTransfer: { types: ['text/plain'], files: [] } };
    expect(fireEvent.dragEnter(zone, textDrag)).toBe(true);
    expect(zone).not.toHaveAttribute('data-drag-over');

    expect(fireEvent.dragEnter(zone, payload)).toBe(false);
    expect(screen.getByText('Drop photos here')).toBeInTheDocument();
    fireEvent.dragEnter(button, payload);
    fireEvent.dragLeave(zone, payload);
    expect(zone).toHaveAttribute('data-drag-over', 'true');

    fireEvent.dragLeave(button, payload);
    expect(zone).not.toHaveAttribute('data-drag-over');
  });

  it('adds dropped files through the picker path', () => {
    const media = buildMedia();
    render(<FormHarness media={media} />);
    const zone = photoDropZone();
    const files = [imageFile('boot.jpg'), new File(['hello'], 'notes.txt', { type: 'text/plain' })];
    const payload = fileDrag(files);

    fireEvent.dragEnter(zone, payload);
    expect(fireEvent.dragOver(zone, payload)).toBe(false);
    expect(payload.dataTransfer.dropEffect).toBe('copy');
    expect(fireEvent.drop(zone, payload)).toBe(false);

    expect(media.addFiles).toHaveBeenCalledWith(files);
    expect(zone).not.toHaveAttribute('data-drag-over');
  });

  it('ignores dropped files while publishing without letting the browser open them', () => {
    const media = buildMedia();
    render(<FormHarness media={media} isPublishing />);
    const zone = photoDropZone();
    const payload = fileDrag([imageFile('boot.jpg')]);

    fireEvent.dragEnter(zone, payload);
    expect(zone).not.toHaveAttribute('data-drag-over');
    fireEvent.dragOver(zone, payload);
    expect(payload.dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(zone, payload)).toBe(false);
    expect(media.addFiles).not.toHaveBeenCalled();
  });

  it('locks the sale format and relabels submit in edit mode', () => {
    render(<FormHarness mode="edit" />);

    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    expect(screen.getByText('The sale format cannot change after publishing.')).toBeInTheDocument();
  });

  it('locks the price for published auctions', () => {
    render(<FormHarness mode="edit" saleTermsLocked />);

    expect(screen.getByLabelText('Price (USD)')).toBeDisabled();
    expect(
      screen.getByText('Auction terms (format, starting price, and schedule) are fixed once the auction is published.'),
    ).toBeInTheDocument();
  });

  it('adds and removes inventory variants', async () => {
    const user = userEvent.setup();
    render(<FormHarness fulfillment="pickup" />);

    await user.click(screen.getByRole('button', { name: 'Add variant' }));
    expect(screen.getAllByText('Seller SKU')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Remove variant 2' }));
    expect(screen.getAllByText('Seller SKU')).toHaveLength(1);
  });

  it('labels every icon-only control in listing forms', async () => {
    const user = userEvent.setup();
    const media = buildMedia([photoItem('one', 'Front'), photoItem('two', 'Back')]);
    const { container } = render(<FormHarness media={media} />);

    await user.click(screen.getByRole('button', { name: 'Add variant' }));

    expectIconOnlyButtonsToHaveLabels(container);
  });
});

describe('MarketplaceListingForm scoped status watch', () => {
  function StatusWatchHarness({
    defaultValues,
    media = buildMedia([photoItem('one', 'Front')]),
  }: {
    defaultValues?: Partial<CreateMarketplaceListingData>;
    media?: UseListingMediaManagerResult;
  }) {
    const form = useForm<CreateMarketplaceListingData>({
      defaultValues: {
        ...createMarketplaceListingDefaults,
        countryCode: 'US',
        fulfillment: 'pickup',
        title: 'Vintage boots',
        description: 'Well cared for boots.',
        categoryId: 'fashion-shoes-boots',
        price: '125.00',
        ...defaultValues,
      },
    });
    return (
      <>
        <button type="button" onClick={() => form.setValue('title', 'ab')}>
          shorten-title
        </button>
        <button type="button" onClick={() => form.setValue('description', '')}>
          clear-description
        </button>
        <button type="button" onClick={() => form.setValue('categoryId', '')}>
          clear-category
        </button>
        <button type="button" onClick={() => form.setValue('price', '')}>
          clear-price
        </button>
        <button
          type="button"
          onClick={() =>
            form.setValue('variants', [
              { sku: '', size: '', color: '', style: '', quantity: '0', unlimited: false, priceOverride: '' },
            ])
          }
        >
          invalidate-variants
        </button>
        <button type="button" onClick={() => form.setValue('fulfillment', 'shipping')}>
          set-physical
        </button>
        <button type="button" onClick={() => form.setValue('shippingLabel', 'Ground')}>
          set-shipping-label
        </button>
        <button type="button" onClick={() => form.setValue('shippingPrice', '12.00')}>
          set-shipping-price
        </button>
        <button type="button" onClick={() => form.setValue('shippingMinDays', '3')}>
          set-shipping-min
        </button>
        <button type="button" onClick={() => form.setValue('shippingMaxDays', '7')}>
          set-shipping-max
        </button>
        <button type="button" onClick={() => form.setValue('packageWeight', '1200')}>
          set-weight
        </button>
        <button type="button" onClick={() => form.setValue('packageLength', '35.0')}>
          set-length
        </button>
        <button type="button" onClick={() => form.setValue('packageWidth', '25.0')}>
          set-width
        </button>
        <button type="button" onClick={() => form.setValue('packageHeight', '15.0')}>
          set-height
        </button>
        <button type="button" onClick={() => form.setValue('returnDays', '30')}>
          set-returns
        </button>
        <MarketplaceListingForm form={form} media={media} onSubmit={async () => {}} isPublishing={false} />
      </>
    );
  }

  const sectionComplete = (sectionId: string) =>
    document.getElementById(`listing-section-${sectionId}`)?.getAttribute('data-section-complete');

  it('starts with every watched section complete', () => {
    render(<StatusWatchHarness />);

    expect(sectionComplete('item')).toBe('true');
    expect(sectionComplete('price')).toBe('true');
    expect(sectionComplete('shipping')).toBe('true');
    expect(sectionComplete('review')).toBe('true');
  });

  it.each([
    ['title', 'shorten-title', 'item'],
    ['description', 'clear-description', 'item'],
    ['category', 'clear-category', 'item'],
    ['price', 'clear-price', 'price'],
    ['variants', 'invalidate-variants', 'price'],
  ] as const)('marks the %s watched field incomplete via %s', async (_field, button, sectionId) => {
    const user = userEvent.setup({ delay: null });
    render(<StatusWatchHarness />);

    await user.click(screen.getByRole('button', { name: button }));

    expect(sectionComplete(sectionId)).toBe('false');
  });

  it('completes the shipping section once every shipping field is set', async () => {
    const user = userEvent.setup({ delay: null });
    render(<StatusWatchHarness />);

    await user.click(screen.getByRole('button', { name: 'set-physical' }));
    expect(sectionComplete('shipping')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'set-shipping-label' }));
    await user.click(screen.getByRole('button', { name: 'set-shipping-price' }));
    await user.click(screen.getByRole('button', { name: 'set-shipping-min' }));
    await user.click(screen.getByRole('button', { name: 'set-shipping-max' }));
    await user.click(screen.getByRole('button', { name: 'set-weight' }));
    await user.click(screen.getByRole('button', { name: 'set-length' }));
    await user.click(screen.getByRole('button', { name: 'set-width' }));
    await user.click(screen.getByRole('button', { name: 'set-height' }));

    expect(sectionComplete('shipping')).toBe('true');
  });

  it('hides the returns policy prompt once return days are set', async () => {
    const user = userEvent.setup({ delay: null });
    render(<StatusWatchHarness />);

    expect(screen.getByText('Returns policy')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'set-returns' }));

    expect(screen.queryByText('Returns policy')).not.toBeInTheDocument();
  });
});

describe('MarketplaceListingForm free shipping', () => {
  it('disables the flat price while free shipping is on and keeps it for toggling back', async () => {
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ shippingPrice: '12.00' }} />);

    const price = screen.getByLabelText(/Flat shipping/);
    expect(price).toBeEnabled();

    await user.click(screen.getByRole('checkbox', { name: 'Free shipping' }));
    expect(price).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Free shipping' }));
    expect(price).toBeEnabled();
    expect(price).toHaveValue('12.00');
  });

  it('treats a free-shipping listing as shipping-section complete without a price', () => {
    render(
      <FormHarness
        defaultValues={{
          freeShipping: true,
          shippingPrice: '',
          packageWeight: '1200',
          packageLength: '35.0',
          packageWidth: '25.0',
          packageHeight: '15.0',
        }}
      />,
    );

    expect(
      document.querySelector('[data-surface="listing-section-shipping"]')?.getAttribute('data-section-complete'),
    ).toBe('true');
  });

  it('untoggles free shipping and fills the price when a preset is applied', async () => {
    shippingPresetsMock.presets = [
      {
        id: 'preset_1',
        owner_id: 'y'.repeat(52),
        label: 'Standard shipping',
        price_minor: 1200,
        currency: 'USD',
        estimated_min_days: 3,
        estimated_max_days: 7,
        created_at: 1,
        updated_at: 1,
      },
    ];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ freeShipping: true, shippingPrice: '' }} />);

    const price = screen.getByLabelText(/Flat shipping/);
    expect(price).toBeDisabled();

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));
    await user.click(await screen.findByRole('option', { name: /Standard shipping/ }));

    await waitFor(() => expect(price).toBeEnabled());
    expect(price).toHaveValue('12.00');
    expect(screen.getByRole('checkbox', { name: 'Free shipping' })).not.toBeChecked();
  });

  it.each([
    { checked: true, saved: true, expected: 1 },
    { checked: false, saved: true, expected: 0 },
    { checked: true, saved: false, expected: 0 },
  ])(
    'saves only requested presets after successful listing save ($checked, $saved)',
    async ({ checked, saved, expected }) => {
      const user = userEvent.setup();
      const onSubmit = vi.fn(async () => saved);
      render(
        <FormHarness
          onSubmit={onSubmit}
          media={buildMedia([photoItem('one')])}
          defaultValues={{
            title: 'Vintage boots',
            description: 'Well cared for boots.',
            categoryId: 'fashion',
            price: '125.00',
            currency: 'USD',
            shippingLabel: 'Tracked',
            shippingPrice: '12.00',
            shippingMinDays: '3',
            shippingMaxDays: '7',
            packageWeight: '1200',
            packageLength: '35',
            packageWidth: '25',
            packageHeight: '15',
          }}
        />,
      );
      const checkbox = screen.getByRole('checkbox', { name: 'Save delivery details as preset' });
      expect(screen.queryByRole('button', { name: 'Save as preset' })).not.toBeInTheDocument();
      if (checked) await user.click(checkbox);
      expect(shippingPresetsMock.saveFromFields).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Publish listing' }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalled());
      expect(shippingPresetsMock.saveFromFields).toHaveBeenCalledTimes(expected);
      if (expected)
        expect(shippingPresetsMock.saveFromFields).toHaveBeenCalledWith(
          null,
          {
            shippingLabel: 'Tracked',
            shippingPrice: '12.00',
            shippingMinDays: '3',
            shippingMaxDays: '7',
          },
          'USD',
        );
    },
  );

  it('offers every listing currency in the pricing currency picker', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);

    await user.click(screen.getByRole('combobox', { name: 'Pricing currency' }));

    for (const name of [
      'US dollars (USD)',
      'Euros (EUR)',
      'Swiss francs (CHF)',
      'British pounds (GBP)',
      'Japanese yen (JPY)',
      'Canadian dollars (CAD)',
      'Australian dollars (AUD)',
      'Bitcoin (₿)',
    ]) {
      expect(screen.getByRole('option', { name })).toBeInTheDocument();
    }
    expect(screen.getAllByRole('option')).toHaveLength(8);
  });

  it.each([
    { currency: 'EUR', unit: 'EUR', price: '125.00', shipping: '12.00' },
    { currency: 'CHF', unit: 'CHF', price: '125.00', shipping: '12.00' },
    { currency: 'JPY', unit: 'JPY', price: '12500', shipping: '1200' },
    { currency: 'BTC', unit: '₿', price: '150000', shipping: '15000' },
  ] as const)('labels and exemplifies price inputs in $currency', ({ currency, unit, price, shipping }) => {
    render(<FormHarness defaultValues={{ currency }} />);

    expect(screen.getByLabelText(`Price (${unit})`)).toHaveAttribute('placeholder', price);
    expect(screen.getByLabelText(`Flat shipping (${unit})`)).toHaveAttribute('placeholder', shipping);
  });

  it.each([
    ['en-US', '12.50', '7.90', '7,90', '1,500', '7.901'],
    ['pt-BR', '12,50', '7,90', '7.90', '1.500', '7,901'],
  ])('displays, edits and validates the variant price in %s', (locale, prefill, entered, other, grouped, excessive) => {
    const language = vi.spyOn(intl, 'useLocale').mockReturnValue(locale);
    try {
      const formRef: { current: UseFormReturn<CreateMarketplaceListingData> | null } = { current: null };
      render(
        <FormHarness
          formRef={formRef}
          defaultValues={{
            currency: 'USD',
            variants: [{ ...createMarketplaceListingDefaults.variants[0], priceOverride: '12.50' }],
          }}
        />,
      );
      const input = screen.getByRole('textbox', { name: /^Price override/ });
      expect(input).toHaveValue(prefill);
      expect(input).not.toHaveAttribute('inputmode');
      for (const [value, minor] of [
        [entered, 790],
        [other, null],
        [grouped, null],
        [excessive, null],
      ] as const) {
        fireEvent.change(input, { target: { value } });
        expect(input).toHaveValue(value);
        const data = formRef.current!.getValues();
        expect(
          tryAmountInputToMoney(data.variants[0].priceOverride, { currency: data.currency, exponent: 2 })
            ?.amountMinor ?? null,
        ).toBe(minor);
        const result = createMarketplaceListingSchema.safeParse(data);
        const invalidOverride =
          !result.success && result.error.issues.some((issue) => issue.path.join('.') === 'variants.0.priceOverride');
        expect(invalidOverride).toBe(minor === null);
      }
    } finally {
      language.mockRestore();
    }
  });

  it('switches the price input unit when the seller picks another currency', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);
    expect(screen.getByLabelText('Price (USD)')).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Pricing currency' }));
    await user.click(screen.getByRole('option', { name: 'Japanese yen (JPY)' }));

    expect(screen.getByLabelText('Price (JPY)')).toHaveAttribute('placeholder', '12500');
    expect(screen.queryByText(/Bitcoin prices are entered in whole base units/)).not.toBeInTheDocument();
  });

  it('keeps the bitcoin base-unit hint for bitcoin only', () => {
    render(<FormHarness defaultValues={{ currency: 'BTC' }} />);

    expect(screen.getByText(/Bitcoin prices are entered in whole base units/)).toBeInTheDocument();
  });

  function chfPreset(overrides: Partial<(typeof shippingPresetsMock.presets)[number]> = {}) {
    return {
      id: 'preset_chf',
      owner_id: 'y'.repeat(52),
      label: 'Swiss Post',
      price_minor: 800,
      currency: 'CHF',
      estimated_min_days: 2,
      estimated_max_days: 4,
      created_at: 1,
      updated_at: 1,
      ...overrides,
    };
  }

  it('offers presets on listings in any currency, with each price in its own currency', async () => {
    shippingPresetsMock.presets = [
      chfPreset(),
      chfPreset({ id: 'preset_usd', label: 'UPS', currency: 'USD', price_minor: 1200 }),
    ];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'EUR' }} />);

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));

    expect(await screen.findByRole('option', { name: /Swiss Post · CHF.8\.00/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /UPS · \$12\.00/ })).toBeInTheDocument();
  });

  it('shows the display-currency hint beside a preset price, like any price', async () => {
    shippingPresetsMock.presets = [chfPreset()];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'EUR' }} />);

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));

    // CHF 8.00 = 0.0001 BTC = $10.00 for a buyer displaying in dollars.
    expect(await screen.findByRole('option', { name: /Swiss Post · CHF.8\.00 ≈ \$10\.00/ })).toBeInTheDocument();
  });

  it('converts a preset into the listing currency, fills the field, and says so before saving', async () => {
    shippingPresetsMock.presets = [chfPreset()];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'EUR', freeShipping: true, shippingPrice: '' }} />);
    await waitFor(() => expect(digitalCapability.getIndicativeBtcRate).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));
    await user.click(await screen.findByRole('option', { name: /Swiss Post/ }));

    // CHF 8.00 = 0.0001 BTC = EUR 9.00
    await waitFor(() => expect(screen.getByLabelText(/Flat shipping/)).toHaveValue('9.00'));
    expect(screen.getByRole('status')).toHaveTextContent('Converted from CHF');
    expect(screen.getByRole('status')).toHaveTextContent('€9.00');
    expect(screen.getByRole('status')).toHaveTextContent('Check the amount before you publish');
  });

  it('converts into a listing currency without decimals', async () => {
    shippingPresetsMock.presets = [chfPreset({ id: 'preset_usd', currency: 'USD', price_minor: 1000 })];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'JPY', freeShipping: true, shippingPrice: '' }} />);
    await waitFor(() => expect(digitalCapability.getIndicativeBtcRate).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));
    await user.click(await screen.findByRole('option', { name: /Swiss Post/ }));

    await waitFor(() => expect(screen.getByLabelText(/Flat shipping/)).toHaveValue('1500'));
  });

  it('applies a preset already in the listing currency without a conversion note', async () => {
    shippingPresetsMock.presets = [chfPreset()];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'CHF', freeShipping: true, shippingPrice: '' }} />);

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));
    await user.click(await screen.findByRole('option', { name: /Swiss Post/ }));

    await waitFor(() => expect(screen.getByLabelText(/Flat shipping/)).toHaveValue('8.00'));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('refuses to guess when no rate is available: the field is untouched and the seller is told', async () => {
    digitalCapability.getIndicativeBtcRate.mockRejectedValue(new Error('rates down'));
    shippingPresetsMock.presets = [chfPreset()];
    const user = userEvent.setup();
    render(<FormHarness defaultValues={{ currency: 'EUR', freeShipping: true, shippingPrice: '' }} />);
    await waitFor(() => expect(digitalCapability.getIndicativeBtcRate).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: /shipping preset/i }));
    await user.click(await screen.findByRole('option', { name: /Swiss Post/ }));

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'error',
        description: expect.stringContaining('could not be converted to EUR'),
      }),
    );
    expect(screen.getByLabelText(/Flat shipping/)).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Free shipping' })).toBeChecked();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each(['EUR', 'CHF', 'JPY', 'BTC'] as const)('saves a preset in the %s listing currency', async (currency) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    render(
      <FormHarness
        onSubmit={onSubmit}
        media={buildMedia([photoItem('one')])}
        defaultValues={{
          title: 'Vintage boots',
          description: 'Well cared for boots.',
          categoryId: 'fashion',
          price: '125',
          currency,
          shippingLabel: 'Tracked',
          shippingPrice: '12',
          shippingMinDays: '3',
          shippingMaxDays: '7',
          packageWeight: '1200',
          packageLength: '35',
          packageWidth: '25',
          packageHeight: '15',
        }}
      />,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'Save delivery details as preset' });
    expect(checkbox).toBeEnabled();
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Publish listing' }));

    await waitFor(() => expect(shippingPresetsMock.saveFromFields).toHaveBeenCalledTimes(1));
    expect(shippingPresetsMock.saveFromFields).toHaveBeenCalledWith(null, expect.any(Object), currency);
  });

  it('does not offer to save free shipping as a preset', () => {
    render(<FormHarness defaultValues={{ freeShipping: true }} />);

    expect(screen.getByRole('checkbox', { name: 'Save delivery details as preset' })).toBeDisabled();
  });
});

describe('MarketplaceListingForm publish gate vs schema', () => {
  const pickupReady = {
    title: 'Vintage boots',
    description: 'Well cared for boots.',
    categoryId: 'fashion',
    price: '125.00',
  };

  it.each([
    {
      label: 'pickup schema-valid with photo',
      fulfillment: 'pickup' as const,
      values: pickupReady,
      photos: 1,
      enabled: true,
    },
    {
      label: 'empty description',
      fulfillment: 'pickup' as const,
      values: { ...pickupReady, description: '' },
      photos: 1,
      enabled: false,
    },
    {
      label: 'physical without shipping',
      fulfillment: 'shipping' as const,
      values: pickupReady,
      photos: 1,
      enabled: false,
    },
    {
      label: 'physical with shipping fields',
      fulfillment: 'shipping' as const,
      values: {
        ...pickupReady,
        shippingPrice: '12.00',
        packageWeight: '1200',
        packageLength: '35.0',
        packageWidth: '25.0',
        packageHeight: '15.0',
      },
      photos: 1,
      enabled: true,
    },
    {
      label: 'schema-valid without photo',
      fulfillment: 'pickup' as const,
      values: pickupReady,
      photos: 0,
      enabled: false,
    },
  ])('Publish enabled iff schema-valid plus photos ($label)', ({ fulfillment, values, photos, enabled }) => {
    render(
      <FormHarness
        fulfillment={fulfillment}
        defaultValues={values}
        media={photos > 0 ? buildMedia([photoItem('one', 'Front')]) : buildMedia()}
      />,
    );

    const formValues = { ...createMarketplaceListingDefaults, countryCode: 'US', fulfillment, ...values };
    const schemaValid = createMarketplaceListingSchema.safeParse(formValues).success;
    expect(isCreateMarketplaceListingPublishReady(formValues, photos)).toBe(schemaValid && photos > 0);
    expect(isCreateMarketplaceListingPublishReady(formValues, photos)).toBe(enabled);
    if (enabled) {
      expect(screen.getByRole('button', { name: 'Publish listing' })).toBeEnabled();
    } else {
      expect(screen.getByRole('button', { name: 'Publish listing' })).toBeDisabled();
    }
  });
});

describe('MarketplaceListingForm durable publish guards at the button', () => {
  const pickupReady = {
    title: 'Vintage boots',
    description: 'Well cared for boots.',
    categoryId: 'fashion',
    price: '125.00',
  };

  it.each([
    ['no-method', 'Payment method', 'Configure a payment method before publishing'],
    ['session', 'Selling approval', 'Enable selling to publish'],
    ['unsigned', 'Sign in', 'Sign in before publishing'],
    [
      'unverified',
      'Payment settings',
      'We could not verify your payment settings. Reconnect your session and try again.',
    ],
    ['no-delivery-key', 'Delivery key', 'Create your delivery key before publishing a listing that ships'],
    ['delivery-key-unverified', 'Delivery key', 'We could not check your delivery key. Try again.'],
  ] as const)('disables Publish and lists %s on Review', (reason, checklist, title) => {
    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={pickupReady}
        media={buildMedia([photoItem('one', 'Front')])}
        publishBlocked={reason}
      />,
    );

    const publish = screen.getByRole('button', { name: 'Publish listing' });
    expect(publish).toBeDisabled();
    expect(publish).toHaveAttribute('aria-describedby', 'listing-publish-guard');
    expect(screen.getByText(checklist)).toBeInTheDocument();
    expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    expect(document.getElementById('listing-section-review')).toHaveAttribute('data-section-complete', 'false');
    expect(screen.getByRole('alert')).toHaveAttribute('data-surface', 'listing-publish-guard');
  });

  it('keeps Publish disabled while guards are still checking', () => {
    render(
      <FormHarness
        fulfillment="pickup"
        defaultValues={pickupReady}
        media={buildMedia([photoItem('one', 'Front')])}
        publishGuardReady={false}
      />,
    );

    expect(screen.getByRole('button', { name: 'Publish listing' })).toBeDisabled();
    expect(screen.getByText('Checking payment settings…')).toBeInTheDocument();
  });
});

describe('MarketplaceListingForm digital delivery (digital delivery design §2)', () => {
  const editReady = {
    title: 'Field guide',
    description: 'A printable field guide.',
    categoryId: 'fashion',
    price: '12.00',
    shippingPrice: '4.00',
    packageWeight: '300',
    packageLength: '30.0',
    packageWidth: '20.0',
    packageHeight: '2.0',
  };

  it('adds Digital delivery beside shipping and keeps the shipping fields', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    const submittedFulfillment: CreateMarketplaceListingData['fulfillment'][] = [];
    render(
      <FormHarness
        mode="edit"
        listingId="guide_01"
        defaultValues={editReady}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
        submittedFulfillment={submittedFulfillment}
      />,
    );

    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).toBeEnabled();
    });
    await user.click(deliveryBox('Digital delivery'));
    expect(screen.getByText('Weight (g)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledOnce();
    });
    expect(submittedFulfillment).toEqual(['shipping_and_digital']);
  });

  it('skips the shipping and package fields for a digital-only listing', () => {
    render(<FormHarness fulfillment="digital" />);

    expect(deliveryBox('Digital delivery')).toBeChecked();
    expect(deliveryBox('Ship')).not.toBeChecked();
    expect(screen.queryByText('Flat shipping (USD)')).not.toBeInTheDocument();
    expect(screen.queryByText('Weight (g)')).not.toBeInTheDocument();
  });

  it('never lets the only checked option be cleared', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);

    expect(deliveryBox('Ship')).toBeDisabled();
    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).toBeEnabled();
    });
    await user.click(deliveryBox('Digital delivery'));
    expect(deliveryBox('Ship')).toBeEnabled();
    await user.click(deliveryBox('Ship'));

    expect(deliveryBox('Ship')).not.toBeChecked();
    expect(deliveryBox('Digital delivery')).toBeChecked();
    expect(deliveryBox('Digital delivery')).toBeDisabled();
  });

  it('ships auctions only', async () => {
    render(<FormHarness fulfillment="shipping_and_digital" defaultValues={{ saleFormat: 'auction' }} />);

    expect(await screen.findByText(DIGITAL_DELIVERY_COPY.auctionsShipOnly)).toBeInTheDocument();
    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).not.toBeChecked();
    });
    expect(deliveryBox('Digital delivery')).toBeDisabled();
    expect(deliveryBox('Local pickup')).toBeDisabled();
    expect(deliveryBox('Ship')).toBeChecked();
  });

  it('drops digital from a new listing and says why when the deployment cannot deliver', async () => {
    digitalCapability.available = false;
    render(<FormHarness fulfillment="shipping_and_digital" />);

    expect(await screen.findByText(DIGITAL_DELIVERY_COPY.unavailable)).toBeInTheDocument();
    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).not.toBeChecked();
    });
    expect(deliveryBox('Digital delivery')).toBeDisabled();
    expect(deliveryBox('Ship')).toBeChecked();
  });

  it('keeps a published digital choice on an edit when the deployment turns it off', async () => {
    digitalCapability.available = false;
    render(<FormHarness fulfillment="shipping_and_digital" mode="edit" listingId="guide_01" />);

    expect(await screen.findByText(DIGITAL_DELIVERY_COPY.unavailable)).toBeInTheDocument();
    expect(deliveryBox('Digital delivery')).toBeChecked();
    expect(deliveryBox('Digital delivery')).toBeEnabled();
    expect(document.querySelector('[data-surface="digital-delivery-editor"]')).toBeNull();
  });

  it('mounts the digital delivery panel on the edit page of a digital listing', async () => {
    render(<FormHarness fulfillment="shipping_and_digital" mode="edit" listingId="guide_01" />);

    await waitFor(() => {
      expect(document.querySelector('[data-surface="digital-delivery-editor"]')).not.toBeNull();
    });
    expect(await screen.findByText(/^Not set yet/)).toBeInTheDocument();
  });

  it('does not mount the panel for a new listing or a listing without digital delivery', () => {
    const { unmount } = render(<FormHarness fulfillment="digital" />);
    expect(document.querySelector('[data-surface="digital-delivery-editor"]')).toBeNull();
    unmount();

    render(<FormHarness fulfillment="shipping" mode="edit" listingId="guide_01" />);
    expect(document.querySelector('[data-surface="digital-delivery-editor"]')).toBeNull();
  });

  it('asks to save the listing first when digital delivery is newly checked, then opens once saved', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => true);
    render(
      <FormHarness
        mode="edit"
        listingId="guide_01"
        defaultValues={editReady}
        media={buildMedia([photoItem('one', 'Front')])}
        onSubmit={onSubmit}
      />,
    );

    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).toBeEnabled();
    });
    await user.click(deliveryBox('Digital delivery'));
    expect(
      screen.getByText('Save the listing with Digital delivery first, then set how buyers receive it.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(/^Not set yet/)).toBeInTheDocument();
  });

  it('points a new digital listing at the edit page for delivery setup', () => {
    render(<FormHarness fulfillment="digital" />);

    expect(
      screen.getByText("Publish first, then set how buyers receive it from the listing's edit page."),
    ).toBeInTheDocument();
  });

  it('warns about PayPal reversals on a digital listing when the shop accepts PayPal', async () => {
    useAuthStore.setState({ currentUserPubky: 'seller_pubky' });
    digitalCapability.paypalAvailable = true;
    const { unmount } = render(<FormHarness fulfillment="shipping_and_digital" />);

    expect(await screen.findByTestId('listing-digital-paypal-warning')).toHaveTextContent(
      DIGITAL_DELIVERY_COPY.paypalWarning,
    );
    unmount();

    render(<FormHarness fulfillment="shipping" />);
    await waitFor(() => {
      expect(deliveryBox('Digital delivery')).toBeEnabled();
    });
    expect(screen.queryByTestId('listing-digital-paypal-warning')).not.toBeInTheDocument();
  });

  it('shows no PayPal warning when the shop does not accept PayPal', async () => {
    useAuthStore.setState({ currentUserPubky: 'seller_pubky' });
    render(<FormHarness fulfillment="digital" />);

    await waitFor(() => {
      expect(digitalCapability.getSellerPaymentConfig).toHaveBeenCalledWith('seller_pubky');
    });
    await act(async () => {
      await digitalCapability.getSellerPaymentConfig.mock.results[0]?.value;
    });
    expect(screen.queryByTestId('listing-digital-paypal-warning')).not.toBeInTheDocument();
  });

  it('offers Unlimited only while the listing is digital-only and shows Unlimited in place of the quantity', async () => {
    const user = userEvent.setup();
    const shipping = render(<FormHarness fulfillment="shipping" />);
    expect(screen.queryByRole('checkbox', { name: 'Unlimited' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('1');
    shipping.unmount();

    const mixed = render(<FormHarness fulfillment="shipping_and_digital" />);
    expect(screen.queryByRole('checkbox', { name: 'Unlimited' })).not.toBeInTheDocument();
    mixed.unmount();

    render(<FormHarness fulfillment="digital" />);
    expect(screen.getByRole('checkbox', { name: 'Unlimited' })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Unlimited' }));
    expect(screen.getByRole('checkbox', { name: 'Unlimited' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('Unlimited');
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toBeDisabled();
  });

  it('drops Unlimited when the listing is no longer digital-only', async () => {
    const user = userEvent.setup();
    render(<FormHarness fulfillment="digital" />);
    await user.click(screen.getByRole('checkbox', { name: 'Unlimited' }));
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('Unlimited');

    await user.click(deliveryBox('Ship'));
    expect(screen.queryByRole('checkbox', { name: 'Unlimited' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toBeEnabled();

    await user.click(deliveryBox('Ship'));
    expect(screen.getByRole('checkbox', { name: 'Unlimited' })).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('');
  });
});

// Polish review P1: an unlimited variant hydrated from a published listing
// must not carry the quantity cap into a listing that ships or offers pickup.
describe('MarketplaceListingForm unlimited stock leaving digital-only', () => {
  const unlimitedRecord = () =>
    createCommerceListingFixture({
      fulfillmentMethods: ['digital'],
      package: undefined,
      shippingOptions: [],
      variants: [
        {
          id: 'variant_01',
          options: { size: 'pdf' },
          quantity: COMMERCE_LISTING_MAX_QUANTITY,
          mediaIds: ['image_01'],
          enabled: true,
        },
      ],
    });
  const hydrate = {
    edit: () => formDataFromRecord(unlimitedRecord(), 'USD', 'metric', null),
    duplicate: () => seedDraftFormFromListing(unlimitedRecord(), 'metric'),
  } as const;
  const inventoryBlocked = (values: CreateMarketplaceListingData) =>
    createMarketplaceListingPublishChecklist(values, 1).includes('Inventory');

  it.each([
    ['edit', 'Ship', 'shipping_and_digital'],
    ['edit', 'Local pickup', 'pickup_and_digital'],
    ['duplicate', 'Ship', 'shipping_and_digital'],
    ['duplicate', 'Local pickup', 'pickup_and_digital'],
  ] as const)('needs a real count on the %s journey once %s is added', async (journey, method, fulfillment) => {
    const user = userEvent.setup();
    const formRef: { current: UseFormReturn<CreateMarketplaceListingData> | null } = { current: null };
    render(
      <FormHarness
        mode={journey === 'edit' ? 'edit' : 'create'}
        listingId={journey === 'edit' ? 'guide_01' : undefined}
        defaultValues={hydrate[journey]()}
        formRef={formRef}
      />,
    );
    const form = () => formRef.current as UseFormReturn<CreateMarketplaceListingData>;
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('Unlimited');
    expect(inventoryBlocked(form().getValues())).toBe(false);

    if (method === 'Local pickup') await waitForPickupEnabled();
    await user.click(deliveryBox(method));

    expect(form().getValues('fulfillment')).toBe(fulfillment);
    expect(form().getValues('variants.0')).toMatchObject({ unlimited: false, quantity: '' });
    expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('');
    expect(inventoryBlocked(form().getValues())).toBe(true);
    expect(createMarketplaceListingSchema.safeParse(form().getValues()).success).toBe(false);

    await user.type(screen.getByRole('textbox', { name: 'Quantity' }), '3');
    expect(form().getValues('variants.0.quantity')).toBe('3');
    expect(inventoryBlocked(form().getValues())).toBe(false);
  });
});

describe('MarketplaceListingForm store sync', () => {
  type Follows = { content: boolean; price: boolean; variants: boolean };
  const group = (follows: boolean) => ({ follows, overridden: false });
  const syncFor = (
    follows: Follows,
    domain = 'demo.myshopify.com',
    connectionId = 'c1',
  ): MarketplaceListingStoreSync['syncs'][number] => ({
    connectionId,
    domain,
    editInStoreUrl: `https://${domain}/admin/products/9001`,
    groups: { content: group(follows.content), price: group(follows.price), variants: group(follows.variants) },
  });
  const storeSync = (syncs: MarketplaceListingStoreSync['syncs'], onToggle = vi.fn()): MarketplaceListingStoreSync => ({
    syncs,
    saving: null,
    onToggle,
  });
  const record = () => createCommerceListingFixture();
  const edit = (sync: MarketplaceListingStoreSync | null) => (
    <FormHarness
      mode="edit"
      listingId="boots_01"
      media={buildMedia([photoItem('p1', 'Front')])}
      defaultValues={formDataFromRecord(record(), 'USD', 'metric', null)}
      storeSync={sync}
    />
  );
  const ALL = { content: true, price: true, variants: true };

  it('shows the parts that follow the store read-only, with a way to edit them in the store', () => {
    render(edit(storeSync([syncFor(ALL)])));

    expect(screen.getByRole('textbox', { name: /^Title/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /^Description/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /^Price \(/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Seller SKU' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /^Price override/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Add photos/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove photo 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add variant' })).toBeDisabled();
    expect(screen.getAllByRole('link', { name: /Edit in Shopify/ })[0]).toHaveAttribute(
      'href',
      'https://demo.myshopify.com/admin/products/9001',
    );
    expect(screen.getByRole('textbox', { name: /^Quantity/ })).toBeEnabled();
  });

  it('does not let variants be added or removed while their prices follow the store', () => {
    const two = createCommerceListingFixture({
      variants: [
        { id: 'variant_01', options: { size: '42' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_02', options: { size: '43' }, quantity: 3, mediaIds: [], enabled: true },
      ],
    });
    const form = (sync: MarketplaceListingStoreSync) => (
      <FormHarness
        mode="edit"
        listingId="boots_01"
        media={buildMedia([photoItem('p1', 'Front')])}
        defaultValues={formDataFromRecord(two, 'USD', 'metric', null)}
        storeSync={sync}
      />
    );
    const { rerender } = render(form(storeSync([syncFor({ content: false, price: true, variants: false })])));

    expect(screen.getByRole('button', { name: 'Add variant' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove variant 1' })).toBeDisabled();
    expect(screen.getAllByRole('textbox', { name: 'Seller SKU' })[0]).toBeEnabled();

    rerender(form(storeSync([syncFor({ content: false, price: false, variants: false })])));
    expect(screen.getByRole('button', { name: 'Add variant' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove variant 1' })).toBeEnabled();
  });

  it('refuses photos dropped on a listing whose photos follow the store', () => {
    const media = buildMedia([photoItem('p1', 'Front')]);
    const { rerender } = render(
      <FormHarness
        mode="edit"
        listingId="boots_01"
        media={media}
        defaultValues={formDataFromRecord(record(), 'USD', 'metric', null)}
        storeSync={storeSync([syncFor(ALL)])}
      />,
    );
    const file = imageFile('dropped.jpg');

    fireEvent.drop(photoDropZone(), fileDrag([file]));
    expect(media.addFiles).not.toHaveBeenCalled();

    rerender(
      <FormHarness
        mode="edit"
        listingId="boots_01"
        media={media}
        defaultValues={formDataFromRecord(record(), 'USD', 'metric', null)}
        storeSync={storeSync([syncFor({ content: false, price: true, variants: true })])}
      />,
    );
    fireEvent.drop(photoDropZone(), fileDrag([file]));
    expect(media.addFiles).toHaveBeenCalledTimes(1);
  });

  it('keeps stock editable and unlocks only the parts the listing opted out of', () => {
    render(edit(storeSync([syncFor({ content: true, price: false, variants: true })])));

    expect(screen.getByRole('textbox', { name: /^Title/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /^Price \(/ })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: /^Price override/ })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Seller SKU' })).toBeDisabled();
  });

  it('locks a part that any of two linked stores follows, with a switch for each store', () => {
    render(
      edit(
        storeSync([
          syncFor({ content: false, price: false, variants: false }, 'first.myshopify.com', 'c1'),
          syncFor({ content: true, price: false, variants: false }, 'second.myshopify.com', 'c2'),
        ]),
      ),
    );

    expect(screen.getByRole('textbox', { name: /^Title/ })).toBeDisabled();
    expect(
      screen.getByRole('switch', { name: 'Title, description and photos follow first.myshopify.com' }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('switch', { name: 'Title, description and photos follow second.myshopify.com' }),
    ).toBeChecked();
  });

  it('leaves every field editable for a listing no store is linked to', () => {
    render(edit(null));

    expect(screen.getByRole('textbox', { name: /^Title/ })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: /^Price \(/ })).toBeEnabled();
    expect(screen.queryByTestId('store-follow-content')).not.toBeInTheDocument();
  });

  it('does not let a follow switch be used while the listing is being saved', () => {
    render(
      <FormHarness
        mode="edit"
        listingId="boots_01"
        isPublishing
        media={buildMedia([photoItem('p1', 'Front')])}
        defaultValues={formDataFromRecord(record(), 'USD', 'metric', null)}
        storeSync={storeSync([syncFor(ALL)])}
      />,
    );

    expect(screen.getByRole('switch', { name: 'Price follow demo.myshopify.com' })).toBeDisabled();
  });

  it('turns a part into the listing’s own through its switch, naming the store', async () => {
    const onToggle = vi.fn();
    render(edit(storeSync([syncFor(ALL)], onToggle)));

    await userEvent.click(screen.getByRole('switch', { name: 'Price follow demo.myshopify.com' }));

    expect(onToggle).toHaveBeenCalledWith('c1', 'price');
  });
});
