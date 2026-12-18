import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMERCE_LISTING_MAX_QUANTITY, getAuctionDurationsMinutes } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  LISTING_DRAFT_AUTOSAVE_MS,
  LISTING_DRAFT_RESUME_STORAGE_KEY,
  markListingDraftResumeId,
} from '@/libs/commerce/listing-drafts';
import { commerceListingRecordSchema } from '@/libs/commerce/marketplace-records';
import type { CommerceListingDraftModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import { createCommerceListingFixture } from '@/test/fixtures/commerce/commerce';
import { setStoreSeller } from '@/test-utils/store-mode';
import { asOpaque } from '@/test-utils/type-assertions';
import {
  buildListingVariants,
  normalizeDraftForm,
  resolveListingShipping,
  seedDraftFormFromListing,
  useCreateMarketplaceListing,
} from './useCreateMarketplaceListing';
import { createMarketplaceListingSchema } from './useCreateMarketplaceListing.types';

const OWNER = 'y'.repeat(52);
const PUBLISHED_KEY_STATUS = {
  local: null,
  publication: 'matches' as const,
  publishedKeyId: 'k'.repeat(32),
};
const NO_KEY_STATUS = { local: null, publication: 'missing' as const, publishedKeyId: null };

vi.mock('@/config/commerce', async () => ({
  ...(await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce')),
  getAuctionDurationsMinutes: vi.fn(() => [7 * 24 * 60]),
  getCommerceAdapterMode: () => 'transaction-service',
}));
const mediaState = vi.hoisted(() => ({
  prepared: true,
  items: [] as Array<{
    key: string;
    kind: 'new';
    file: File;
    previewUrl: string;
    altText: string;
  }>,
}));
const mediaFns = vi.hoisted(() => ({
  restore: vi.fn(),
  reset: vi.fn(),
}));

const coverRecord = {
  id: 'image_01',
  type: 'image' as const,
  url: `pubky://${OWNER}/pub/pubky.app/marketplace/v1/media/image_01`,
  contentHash: 'a'.repeat(64),
  mimeType: 'image/jpeg',
  byteSize: 3,
  width: 1200,
  height: 1600,
  altText: 'Brown leather boots',
};

const secondRecord = {
  ...coverRecord,
  id: 'image_02',
  url: `pubky://${OWNER}/pub/pubky.app/marketplace/v1/media/image_02`,
  contentHash: 'b'.repeat(64),
  altText: 'Boot soles showing light wear',
};

const commerceState = vi.hoisted(() => ({
  marketplaceSession: {
    pubky: 'y'.repeat(52),
    capabilities: '/pub/pubky.app/:rw',
    issuedAt: '2026-08-21T12:00:00.000Z',
    expiresAt: '2026-09-21T12:00:00.000Z',
  } as { pubky: string; capabilities: string; issuedAt: string; expiresAt: string } | null,
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (store: { currentUserPubky: string }) => unknown) => selector({ currentUserPubky: OWNER }),
}));

vi.mock('@/stores/commerce/commerce.store', () => ({
  useCommerceStore: Object.assign((selector: (store: typeof commerceState) => unknown) => selector(commerceState), {
    getState: () => commerceState,
  }),
}));

vi.mock('@/hooks/useListingMediaManager/useListingMediaManager', () => ({
  useListingMediaManager: () => ({
    items: mediaState.items,
    maxPhotos: 8,
    error: null,
    inputRef: { current: null },
    onInputChange: vi.fn(),
    choose: vi.fn(),
    removeItem: vi.fn(),
    moveItem: vi.fn(),
    setAltText: vi.fn(),
    seed: vi.fn(),
    restore: mediaFns.restore,
    reset: mediaFns.reset,
    prepare: vi.fn(async () =>
      mediaState.prepared
        ? {
            ok: true,
            media: [coverRecord, secondRecord],
            uploads: [
              { record: coverRecord, bytes: new Uint8Array([1, 2, 3]) },
              { record: secondRecord, bytes: new Uint8Array([4, 5, 6]) },
            ],
          }
        : { ok: false, reason: 'no-photos' },
    ),
  }),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getListingDrafts: vi.fn(async () => []),
    commitUpdateListingDraft: vi.fn(),
    commitDeleteListingDraft: vi.fn(),
    commitCreateMedia: vi.fn(),
    commitUpsertListing: vi.fn(async () => ({ registered: true, verified: true })),
    getSellerPaymentConfig: vi.fn(async () => ({
      bitcoinAvailable: true,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    })),
    getMyDeliveryKeyStatus: vi.fn(),
    fetchShippingProfile: vi.fn(),
    fetchShippingThresholdsAvailable: vi.fn(async () => false),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

describe('useCreateMarketplaceListing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuctionDurationsMinutes).mockReturnValue([7 * 24 * 60]);
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([]);
    mediaState.prepared = true;
    mediaState.items = [];
    sessionStorage.removeItem(LISTING_DRAFT_RESUME_STORAGE_KEY);
    commerceState.marketplaceSession = {
      pubky: OWNER,
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-08-21T12:00:00.000Z',
      expiresAt: '2026-09-21T12:00:00.000Z',
    };
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue({
      bitcoinAvailable: true,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    });
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(PUBLISHED_KEY_STATUS);
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('018f47d2-6a27-7c23-a49d-6b21bb770121');
  });

  afterEach(() => {
    setStoreSeller(undefined);
    vi.useRealTimers();
  });

  it('publishes a solo shop listing without a chosen category using the protocol fallback category', async () => {
    setStoreSeller(OWNER);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Solo roast coffee');
      result.current.form.setValue('description', 'Fresh roasted whole beans.');
      result.current.form.setValue('price', '18.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    const createdId = await act(() => result.current.submit());

    expect(createdId).not.toBeNull();
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: 'other', attributes: undefined }),
      null,
    );
  });

  it('publishes a typed UK country as its ISO code GB', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'uk');
    });

    await act(async () => {
      await result.current.submit();
    });

    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0]).toMatchObject({
      location: { countryCode: 'GB', region: undefined },
    });
  });

  it('uploads every prepared photo and publishes a schema-valid owner listing in media order', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    let createdId: string | null = null;
    await act(async () => {
      createdId = await result.current.submit();
    });

    expect(CommerceController.commitCreateMedia).toHaveBeenNthCalledWith(1, 'image_01', new Uint8Array([1, 2, 3]));
    expect(CommerceController.commitCreateMedia).toHaveBeenNthCalledWith(2, 'image_02', new Uint8Array([4, 5, 6]));
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
    const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(listing).success).toBe(true);
    expect(listing).toMatchObject({
      ownerPubky: OWNER,
      listingId: '018f47d26a277c23a49d6b21bb770121',
      title: 'Vintage leather boots',
      fulfillmentMethods: ['pickup'],
      sale: { format: 'fixed_price', unitPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 } },
      media: [{ id: 'image_01' }, { id: 'image_02' }],
      variants: [{ id: 'variant_1', quantity: 1, mediaIds: ['image_01', 'image_02'] }],
      taxonomyVersion: 2,
      categoryId: 'fashion-men-footwear-boots',
      attributes: { size: 'US 9' },
    });
    expect(createdId).toBe(`${OWNER}:018f47d26a277c23a49d6b21bb770121`);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Listing published' }));
  });

  it('blocks publishing when the seller has no payment method', async () => {
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue({
      bitcoinAvailable: false,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    });
    const { result } = renderHook(() => useCreateMarketplaceListing());

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('no-method');
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  describe('a Paykit outage', () => {
    const outage = {
      bitcoinAvailable: false,
      bitcoinOfferAvailable: false,
      paypalAvailable: false,
      paykitUnreachable: true,
    };
    const healthy = { bitcoinAvailable: true, bitcoinOfferAvailable: true, paypalAvailable: false };

    afterEach(() => {
      vi.useRealTimers();
    });

    it('says Paykit is unreachable, not "add a payment method", and clears itself when Paykit is back', async () => {
      vi.useFakeTimers();
      vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue(outage);
      const { result } = renderHook(() => useCreateMarketplaceListing());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.publishBlocked).toBe('paykit-unreachable');
      expect(result.current.publishGuardReady).toBe(true);

      await act(async () => {
        await result.current.submit();
      });
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        description: 'Paykit is temporarily unreachable. Try again in a moment.',
      });
      expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();

      vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue(healthy);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(result.current.publishBlocked).toBeNull();
    });

    it('keeps showing the outage during a recheck, and blanks the guard again when its inputs change', async () => {
      vi.useFakeTimers();
      vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue(outage);
      const { result } = renderHook(() => useCreateMarketplaceListing());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.publishBlocked).toBe('paykit-unreachable');

      let finishRead: (config: typeof healthy | typeof outage) => void = () => {};
      vi.mocked(CommerceController.getSellerPaymentConfig).mockImplementation(
        () =>
          new Promise((resolve) => {
            finishRead = resolve as typeof finishRead;
          }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(result.current.publishGuardReady).toBe(true);
      expect(result.current.publishBlocked).toBe('paykit-unreachable');

      await act(async () => {
        finishRead(healthy);
      });
      expect(result.current.publishBlocked).toBeNull();

      vi.mocked(CommerceController.getSellerPaymentConfig).mockImplementation(
        () =>
          new Promise((resolve) => {
            finishRead = resolve as typeof finishRead;
          }),
      );
      vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(PUBLISHED_KEY_STATUS);
      act(() =>
        result.current.form.setValue(
          'fulfillment',
          result.current.form.getValues('fulfillment') === 'shipping' ? 'pickup' : 'shipping',
        ),
      );
      expect(result.current.publishGuardReady).toBe(false);

      await act(async () => {
        finishRead(outage);
      });
      expect(result.current.publishBlocked).toBe('paykit-unreachable');
      expect(result.current.publishGuardReady).toBe(true);
    });
  });

  it('blocks publishing a listing that ships until the seller has a published delivery key', async () => {
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(NO_KEY_STATUS);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => result.current.form.setValue('fulfillment', 'shipping'));
    await waitFor(() => expect(result.current.publishBlocked).toBe('no-delivery-key'));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('no-delivery-key');
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Create your delivery key before publishing a listing that ships',
    });
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  it('lifts the delivery-key block when the listing switches to pickup, without reading the key', async () => {
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(NO_KEY_STATUS);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => result.current.form.setValue('fulfillment', 'shipping'));
    await waitFor(() => expect(result.current.publishBlocked).toBe('no-delivery-key'));
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockClear();

    act(() => result.current.form.setValue('fulfillment', 'pickup'));

    await waitFor(() => expect(result.current.publishBlocked).toBeNull());
    expect(CommerceController.getMyDeliveryKeyStatus).not.toHaveBeenCalled();
  });

  it('says the delivery key could not be checked when its status read fails', async () => {
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => result.current.form.setValue('fulfillment', 'shipping'));

    await waitFor(() => expect(result.current.publishBlocked).toBe('delivery-key-unverified'));
  });

  it('blocks publishing when the public payment-config request is rejected', async () => {
    vi.mocked(CommerceController.getSellerPaymentConfig).mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useCreateMarketplaceListing());

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('unverified');
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  it('reports the two truths separately when the record published but service registration failed', async () => {
    vi.mocked(CommerceController.commitUpsertListing).mockResolvedValueOnce({ registered: false, verified: true });
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    let createdId: string | null = null;
    await act(async () => {
      createdId = await result.current.submit();
    });

    // Publishing SUCCEEDED — the submit reports it as such, with the honest
    // registration caveat, and the draft is consumed (no duplicate on retry).
    expect(createdId).toBe(`${OWNER}:018f47d26a277c23a49d6b21bb770121`);
    expect(toast).toHaveBeenCalledWith({
      description: 'Published, but not yet registered for checkout — retry from your listing',
    });
    expect(CommerceController.commitDeleteListingDraft).toHaveBeenCalled();
  });

  it('reports confirmation pending — never a failed publish — while the homeserver has not served the listing back', async () => {
    vi.mocked(CommerceController.commitUpsertListing).mockResolvedValueOnce({ registered: true, verified: false });
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    let createdId: string | null = null;
    await act(async () => {
      createdId = await result.current.submit();
    });

    // The write was acked — the submit reports it as published with the
    // honest confirmation caveat ("do not publish it again" is the point),
    // and the draft is consumed so a retry cannot duplicate the listing.
    expect(createdId).toBe(`${OWNER}:018f47d26a277c23a49d6b21bb770121`);
    expect(toast).toHaveBeenCalledWith({
      title: 'Listing published — confirmation pending',
      description:
        'Your homeserver accepted the listing but has not served it back yet. Check your seller dashboard in a moment before publishing it again.',
    });
    expect(CommerceController.commitDeleteListingDraft).toHaveBeenCalled();
  });

  it('emits a free shipping option (no price) when free shipping is on', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'shipping');
      result.current.form.setValue('freeShipping', true);
      result.current.form.setValue('countryCode', 'US');
      result.current.form.setValue('packageWeight', '1200');
      result.current.form.setValue('packageLength', '350');
      result.current.form.setValue('packageWidth', '250');
      result.current.form.setValue('packageHeight', '150');
    });

    let createdId: string | null = null;
    await act(async () => {
      createdId = await result.current.submit();
    });

    expect(createdId).not.toBeNull();
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
    const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    const parsed = commerceListingRecordSchema.parse(listing);
    // The free option carries no price at all — never a zero-priced flat one.
    expect(parsed.shippingOptions).toEqual([
      expect.objectContaining({ id: 'seller_flat_rate', pricing: 'free', label: 'Seller shipping' }),
    ]);
    expect(parsed.shippingOptions[0]).not.toHaveProperty('price');
  });

  it('reuses the same listing id when a failed submit is retried — never a duplicate record', async () => {
    let uuidCounter = 0;
    vi.mocked(globalThis.crypto.randomUUID).mockImplementation(
      () => `018f47d2-6a27-7c23-a49d-6b21bb7702${String(20 + uuidCounter++).padStart(2, '0')}`,
    );
    vi.mocked(CommerceController.commitUpsertListing)
      .mockRejectedValueOnce(new Error('homeserver unreachable'))
      .mockResolvedValueOnce({ registered: true, verified: true });
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    await act(async () => {
      await result.current.submit();
    });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error', description: 'Could not publish this listing.' }),
    );
    expect(CommerceController.commitDeleteListingDraft).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.submit();
    });

    const firstAttempt = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0] as { listingId: string };
    const retryAttempt = vi.mocked(CommerceController.commitUpsertListing).mock.calls[1][0] as { listingId: string };
    expect(retryAttempt.listingId).toBe(firstAttempt.listingId);
  });

  it('publishes a bitcoin-priced listing as BTC money with exponent 8', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('currency', 'BTC');
      result.current.form.setValue('price', '15000');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    await act(async () => {
      await result.current.submit();
    });

    const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(listing).success).toBe(true);
    expect(listing).toMatchObject({
      sale: { format: 'fixed_price', unitPrice: { amountMinor: 15_000, currency: 'BTC', exponent: 8 } },
    });
  });

  it.each([
    { currency: 'EUR', price: '119.90', shipping: '9.90', priceMinor: 11_990, shippingMinor: 990, exponent: 2 },
    { currency: 'CHF', price: '99.95', shipping: '8.50', priceMinor: 9_995, shippingMinor: 850, exponent: 2 },
    { currency: 'GBP', price: '89.00', shipping: '7.25', priceMinor: 8_900, shippingMinor: 725, exponent: 2 },
    { currency: 'JPY', price: '15000', shipping: '1200', priceMinor: 15_000, shippingMinor: 1_200, exponent: 0 },
    { currency: 'CAD', price: '149.99', shipping: '14.00', priceMinor: 14_999, shippingMinor: 1_400, exponent: 2 },
    { currency: 'AUD', price: '159.50', shipping: '15.00', priceMinor: 15_950, shippingMinor: 1_500, exponent: 2 },
  ] as const)(
    'publishes a $currency listing with price and shipping in $currency minor units (exponent $exponent)',
    async ({ currency, price, shipping, priceMinor, shippingMinor, exponent }) => {
      const { result } = renderHook(() => useCreateMarketplaceListing());
      act(() => {
        result.current.form.setValue('title', 'Vintage leather boots');
        result.current.form.setValue('description', 'Well cared for boots with light wear.');
        result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
        result.current.form.setValue('attrSize', 'US 9');
        result.current.form.setValue('currency', currency);
        result.current.form.setValue('price', price);
        result.current.form.setValue('fulfillment', 'shipping');
        result.current.form.setValue('shippingPrice', shipping);
        result.current.form.setValue('packageWeight', '500');
        result.current.form.setValue('packageLength', '30');
        result.current.form.setValue('packageWidth', '20');
        result.current.form.setValue('packageHeight', '10');
        result.current.form.setValue('countryCode', 'US');
      });

      await act(async () => {
        await result.current.submit();
      });

      const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
      expect(commerceListingRecordSchema.safeParse(listing).success).toBe(true);
      expect(listing).toMatchObject({
        sale: { format: 'fixed_price', unitPrice: { amountMinor: priceMinor, currency, exponent } },
        shippingOptions: [{ pricing: 'flat', price: { amountMinor: shippingMinor, currency, exponent } }],
      });
    },
  );

  // The service refuses a Locks-gated listing (`digitalLock`) outside USD, BTC and SAT
  // (`locks_currency_unsupported`). The studio never authors a lock, in any currency,
  // so that refusal cannot come from a listing published here.
  it.each(['USD', 'EUR', 'CHF', 'GBP', 'JPY', 'CAD', 'AUD', 'BTC'] as const)(
    'publishes a digital %s listing without a Locks gate',
    async (currency) => {
      const { result } = renderHook(() => useCreateMarketplaceListing());
      act(() => {
        result.current.form.setValue('title', 'Printable field guide');
        result.current.form.setValue('description', 'A printable guide for the trail.');
        result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
        result.current.form.setValue('attrSize', 'US 9');
        result.current.form.setValue('currency', currency);
        result.current.form.setValue('price', '1500');
        result.current.form.setValue('fulfillment', 'digital');
        result.current.form.setValue('countryCode', 'US');
      });

      await act(async () => {
        await result.current.submit();
      });

      const listing = commerceListingRecordSchema.parse(
        vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0],
      );
      expect(listing.fulfillmentMethods).toEqual(['digital']);
      expect(listing).not.toHaveProperty('digitalLock');
      expect(listing.sale).toMatchObject({ unitPrice: { currency } });
    },
  );

  function fillAuction(result: { current: ReturnType<typeof useCreateMarketplaceListing> }, duration?: string) {
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('saleFormat', 'auction');
      result.current.form.setValue('currency', 'BTC');
      result.current.form.setValue('price', '15000');
      result.current.form.setValue('fulfillment', 'shipping');
      result.current.form.setValue('freeShipping', true);
      result.current.form.setValue('packageWeight', '500');
      result.current.form.setValue('packageLength', '30');
      result.current.form.setValue('packageWidth', '20');
      result.current.form.setValue('packageHeight', '10');
      result.current.form.setValue('countryCode', 'US');
      if (duration !== undefined) result.current.form.setValue('auctionDurationMinutes', duration);
    });
  }

  function auctionLengthMinutes(): number {
    const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(listing).success).toBe(true);
    const sale = (listing as { sale: { startsAt: string; endsAt: string } }).sale;
    return (Date.parse(sale.endsAt) - Date.parse(sale.startsAt)) / 60_000;
  }

  it('publishes a 7-day auction when the deploy offers only the default length', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    fillAuction(result);

    await act(async () => {
      await result.current.submit();
    });

    expect(auctionLengthMinutes()).toBe(7 * 24 * 60);
  });

  it('publishes the chosen auction length when the deploy offers it', async () => {
    vi.mocked(getAuctionDurationsMinutes).mockReturnValue([7 * 24 * 60, 15]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    fillAuction(result, '15');

    await act(async () => {
      await result.current.submit();
    });

    expect(auctionLengthMinutes()).toBe(15);
  });

  it('converts imperial package inputs to exact millimeters and grams on publish', async () => {
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'shipping');
      result.current.form.setValue('shippingPrice', '12.00');
      result.current.form.setValue('packageWeight', '42.3');
      result.current.form.setValue('packageLength', '13.8');
      result.current.form.setValue('packageWidth', '9.8');
      result.current.form.setValue('packageHeight', '5.9');
      result.current.form.setValue('measurementSystem', 'imperial');
      result.current.form.setValue('countryCode', 'US');
    });

    await act(async () => {
      await result.current.submit();
    });

    const listing = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(listing).success).toBe(true);
    expect(listing).toMatchObject({
      package: {
        weightGrams: 1_199, // 42.3 oz × 28.349523125
        lengthMillimeters: 351, // 13.8 in × 25.4
        widthMillimeters: 249, // 9.8 in × 25.4
        heightMillimeters: 150, // 5.9 in × 25.4
      },
    });
  });

  it('does not publish when media preparation fails', async () => {
    mediaState.prepared = false;
    const { result } = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots');
      result.current.form.setValue('description', 'Well cared for boots with light wear.');
      result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      result.current.form.setValue('attrSize', 'US 9');
      result.current.form.setValue('price', '125.00');
      result.current.form.setValue('fulfillment', 'pickup');
      result.current.form.setValue('countryCode', 'US');
    });

    await act(() => result.current.submit());

    expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'error' }));
  });

  it('autosaves draft form values after local hydration', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.form.setValue('title', 'Autosaved boots');
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(LISTING_DRAFT_AUTOSAVE_MS);
    });

    expect(CommerceController.commitUpdateListingDraft).toHaveBeenCalledWith(
      '018f47d26a277c23a49d6b21bb770121',
      expect.objectContaining({ title: 'Autosaved boots' }),
      {},
    );
  });

  it('autosaves a draft even when publishing has no payment method', async () => {
    vi.useFakeTimers();
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue({
      bitcoinAvailable: false,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    });
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.form.setValue('title', 'Draft without payment settings');
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(LISTING_DRAFT_AUTOSAVE_MS);
    });

    expect(CommerceController.commitUpdateListingDraft).toHaveBeenCalledWith(
      '018f47d26a277c23a49d6b21bb770121',
      expect.objectContaining({ title: 'Draft without payment settings' }),
      {},
    );
  });

  it('prompts instead of silently hydrating a contentful draft', async () => {
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('draftlisting01', { title: 'Draft boots' }),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.restoredDraft).toBe(false);
    expect(result.current.form.getValues('title')).toBe('');
    expect(result.current.pendingRestore).toMatchObject({
      listingId: 'draftlisting01',
      title: 'Draft boots',
      extraCount: 0,
    });
    expect(CommerceController.commitUpdateListingDraft).not.toHaveBeenCalled();
  });

  it('hydrates form and photos after Resume and discards the pending listing id', async () => {
    const photo = new File([new Uint8Array([1, 2, 3])], 'front.jpg', { type: 'image/jpeg', lastModified: 42 });
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow(
        'draftlisting01',
        {
          title: 'Draft boots',
          mediaRefs: [
            {
              kind: 'new',
              key: 'photo_front',
              altText: 'Front',
              name: 'front.jpg',
              type: 'image/jpeg',
              lastModified: 42,
            },
          ],
          activeSectionId: 'listing-section-item',
        },
        { media_blobs: { photo_front: photo } },
      ),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => result.current.resumeDraft());
    await waitFor(() => expect(result.current.restoredDraft).toBe(true));

    expect(result.current.pendingRestore).toBeNull();
    expect(result.current.form.getValues('title')).toBe('Draft boots');
    expect(result.current.activeSectionId).toBe('listing-section-item');
    expect(mediaFns.restore).toHaveBeenCalledWith([
      expect.objectContaining({ kind: 'new', key: 'photo_front', altText: 'Front' }),
    ]);

    act(() => result.current.reset());

    expect(result.current.restoredDraft).toBe(false);
    expect(result.current.form.getValues('title')).toBe('');
    expect(CommerceController.commitDeleteListingDraft).toHaveBeenCalledWith('draftlisting01');
    expect(CommerceController.commitDeleteListingDraft).not.toHaveBeenCalledWith('018f47d26a277c23a49d6b21bb770121');
  });

  it("migrates a legacy draft's 'SATS' currency to the canonical 'BTC' on targeted resume", async () => {
    markListingDraftResumeId('draftlisting02');
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('draftlisting02', { title: 'Legacy bitcoin draft', currency: 'SATS', price: '15000' }),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.pendingRestore).toBeNull();
    expect(result.current.restoredDraft).toBe(true);
    expect(result.current.form.getValues('currency')).toBe('BTC');
    expect(result.current.form.getValues('price')).toBe('15000');
  });

  it.each(['USD', 'EUR', 'CHF', 'GBP', 'JPY', 'CAD', 'AUD', 'BTC'] as const)(
    'resumes a draft priced in %s without migrating it',
    async (currency) => {
      markListingDraftResumeId('draftlisting03');
      vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
        listingDraftRow('draftlisting03', { title: 'Multi-currency draft', currency, price: '1500' }),
      ]);
      const { result } = renderHook(() => useCreateMarketplaceListing());
      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.restoredDraft).toBe(true);
      expect(result.current.form.getValues('currency')).toBe(currency);
      expect(result.current.form.getValues('price')).toBe('1500');
    },
  );

  // Sol re-review P1: a duplicate drafted on the pre-fix head could be saved
  // after adding Ship or Local pickup with the cap still in its quantity.
  it.each(['shipping_and_digital', 'pickup_and_digital'] as const)(
    'resumes a pre-fix %s duplicate draft holding the unlimited cap without letting it publish',
    async (fulfillment) => {
      markListingDraftResumeId('draftlisting09');
      vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
        listingDraftRow('draftlisting09', {
          title: 'Field guide',
          description: 'A printable guide.',
          price: '10.00',
          fulfillment,
          seededFromTitle: 'Field guide',
          seededAuctionAsFixedPrice: false,
          variants: [
            {
              sku: '',
              size: 'pdf',
              color: '',
              style: '',
              quantity: String(COMMERCE_LISTING_MAX_QUANTITY),
              unlimited: false,
              priceOverride: '',
            },
          ],
        }),
      ]);
      const { result } = renderHook(() => useCreateMarketplaceListing());
      await act(async () => {
        await Promise.resolve();
      });
      const quantityBlocked = () => {
        const parsed = createMarketplaceListingSchema.safeParse(result.current.form.getValues());
        return !parsed.success && parsed.error.issues.some((issue) => issue.path.join('.') === 'variants.0.quantity');
      };

      expect(result.current.restoredDraft).toBe(true);
      expect(result.current.form.getValues('fulfillment')).toBe(fulfillment);
      expect(result.current.form.getValues('variants.0')).toMatchObject({ quantity: '', unlimited: false });
      expect(quantityBlocked()).toBe(true);

      act(() => result.current.form.setValue('variants.0.quantity', '3'));
      expect(quantityBlocked()).toBe(false);
    },
  );

  it('restores a duplicated listing draft with source title metadata', async () => {
    markListingDraftResumeId('draftlisting03');
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('draftlisting03', {
        title: 'Vintage leather boots',
        saleFormat: 'fixed_price',
        seededFromTitle: 'Vintage leather boots',
        seededAuctionAsFixedPrice: true,
      }),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.restoredDraft).toBe(true);
    expect(result.current.seededFromTitle).toBe('Vintage leather boots');
    expect(result.current.seededAuctionAsFixedPrice).toBe(true);
    expect(result.current.form.getValues('saleFormat')).toBe('fixed_price');
  });

  it('autosaves photo blobs with the form JSON', async () => {
    vi.useFakeTimers();
    const photo = new File([new Uint8Array([9, 8, 7])], 'front.jpg', { type: 'image/jpeg', lastModified: 7 });
    mediaState.items = [
      { key: 'photo_front', kind: 'new', file: photo, previewUrl: 'blob:front', altText: 'Front of the boots' },
    ];
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.form.setValue('title', 'Boots with photos');
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(LISTING_DRAFT_AUTOSAVE_MS);
    });

    expect(CommerceController.commitUpdateListingDraft).toHaveBeenCalledWith(
      '018f47d26a277c23a49d6b21bb770121',
      expect.objectContaining({
        title: 'Boots with photos',
        mediaRefs: [expect.objectContaining({ kind: 'new', key: 'photo_front', name: 'front.jpg' })],
      }),
      { photo_front: photo },
    );
  });

  it('skips empty autosave while a restore prompt is open', async () => {
    vi.useFakeTimers();
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('draftlisting01', { title: 'Keep me' }),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.pendingRestore?.listingId).toBe('draftlisting01');
    act(() => {
      vi.advanceTimersByTime(LISTING_DRAFT_AUTOSAVE_MS);
    });
    expect(CommerceController.commitUpdateListingDraft).not.toHaveBeenCalled();
  });

  it('flushes the draft on pagehide before the debounce fires', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      result.current.form.setValue('title', 'Flushed on hide');
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await Promise.resolve();
    });

    expect(CommerceController.commitUpdateListingDraft).toHaveBeenCalledWith(
      '018f47d26a277c23a49d6b21bb770121',
      expect.objectContaining({ title: 'Flushed on hide' }),
      {},
    );
  });

  it('saves the draft and marks it to reopen directly when the seller leaves for settings', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      result.current.form.setValue('title', 'Back after the delivery key');
    });

    await act(async () => {
      result.current.keepDraftForReturn();
      await Promise.resolve();
    });

    expect(sessionStorage.getItem(LISTING_DRAFT_RESUME_STORAGE_KEY)).toBe('018f47d26a277c23a49d6b21bb770121');
    expect(CommerceController.commitUpdateListingDraft).toHaveBeenCalledWith(
      '018f47d26a277c23a49d6b21bb770121',
      expect.objectContaining({ title: 'Back after the delivery key' }),
      {},
    );
  });

  it('marks no draft to reopen while a restore prompt is open', async () => {
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('draftlisting01', { title: 'Keep me' }),
    ]);
    const { result } = renderHook(() => useCreateMarketplaceListing());
    await waitFor(() => expect(result.current.pendingRestore?.listingId).toBe('draftlisting01'));

    act(() => {
      result.current.keepDraftForReturn();
    });

    expect(sessionStorage.getItem(LISTING_DRAFT_RESUME_STORAGE_KEY)).toBeNull();
    expect(CommerceController.commitUpdateListingDraft).not.toHaveBeenCalled();
  });

  it('blocks a duplicated listing draft carrying a $50 threshold when shipping_thresholds capability is false, keeps values visible, and allows publishing after downgrade', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(false);
    const source = createCommerceListingFixture({
      listingId: 'source_threshold',
      fulfillmentMethods: ['physical', 'shipping'],
      shippingZones: [
        {
          zoneId: 'us',
          name: 'United States',
          countries: ['US'],
          rates: [
            {
              pricing: 'flat_free_over',
              rateId: 'std_free',
              label: 'Standard',
              amountMinor: 500,
              freeOverMinor: 5_000,
              estimatedMinDays: 3,
              estimatedMaxDays: 7,
            },
          ],
        },
      ],
    });
    const duplicated = seedDraftFormFromListing(source, 'metric');
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('dup_threshold_draft', duplicated),
    ]);

    const { result } = renderHook(() => useCreateMarketplaceListing());
    await waitFor(() => expect(result.current.pendingRestore?.listingId).toBe('dup_threshold_draft'));

    act(() => result.current.resumeDraft());
    await waitFor(() => expect(result.current.restoredDraft).toBe(true));

    // Copied threshold values stay visible so the seller does not lose work.
    expect(result.current.form.getValues('shippingZoneValues')[0]?.rates[0]).toMatchObject({
      pricing: 'flat_free_over',
      amount: '5.00',
      freeOverAmount: '50.00',
    });

    // Submitting as a new listing while capability is false is blocked.
    let submitted: string | null = 'sentinel';
    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBeNull();
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: expect.stringContaining('free-shipping thresholds are not available'),
    });

    // Downgrading the copied rate to flat publishes cleanly.
    act(() => {
      const zones = result.current.form.getValues('shippingZoneValues');
      result.current.form.setValue('shippingZoneValues', [
        {
          ...zones[0]!,
          rates: [{ ...zones[0]!.rates[0]!, pricing: 'flat' }],
        },
      ]);
      result.current.form.clearErrors('shippingZoneValues');
    });
    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBe(`${OWNER}:dup_threshold_draft`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledWith(
      expect.objectContaining({
        shippingZones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat', amountMinor: 500 })],
          }),
        ],
      }),
      null,
    );
  });

  it('blocks new and duplicated profile-mode listings referencing a threshold profile when shipping_thresholds capability is false', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(false);
    const thresholdProfileSnapshot = {
      sha256: 'a'.repeat(64),
      record: {
        schemaVersion: 1 as const,
        recordType: 'shipping_profile' as const,
        ownerPubky: OWNER,
        revision: 1,
        createdAt: '2026-11-05T10:00:00.000Z',
        updatedAt: '2026-11-05T10:00:00.000Z',
        profileId: 'threshold_profile',
        name: 'Free over $50',
        currency: 'USD' as const,
        exponent: 2,
        origins: ['US'],
        excludedCountries: [],
        zones: [
          {
            zoneId: 'us',
            name: 'United States',
            countries: ['US'],
            rates: [
              {
                pricing: 'flat_free_over' as const,
                rateId: 'std_free',
                label: 'Standard',
                amountMinor: 500,
                freeOverMinor: 5_000,
                estimatedMinDays: 3,
                estimatedMaxDays: 7,
              },
            ],
          },
        ],
      },
    };
    const flatProfileSnapshot = {
      ...thresholdProfileSnapshot,
      record: {
        ...thresholdProfileSnapshot.record,
        profileId: 'standard_profile',
        name: 'Standard US',
        zones: [
          {
            zoneId: 'us',
            name: 'United States',
            countries: ['US'],
            rates: [
              {
                pricing: 'flat' as const,
                rateId: 'std',
                label: 'Standard',
                amountMinor: 500,
                estimatedMinDays: 3,
                estimatedMaxDays: 7,
              },
            ],
          },
        ],
      },
    };
    vi.mocked(CommerceController.fetchShippingProfile).mockImplementation(async (_owner, profileId) => {
      if (profileId === 'threshold_profile') return thresholdProfileSnapshot;
      if (profileId === 'standard_profile') return flatProfileSnapshot;
      return null;
    });

    // 1. Brand-new listing selecting a threshold profile is blocked while keeping form state intact.
    const fresh = renderHook(() => useCreateMarketplaceListing());
    act(() => {
      fresh.result.current.form.setValue('title', 'Fresh profile listing');
      fresh.result.current.form.setValue('description', 'Fresh listing description with enough length.');
      fresh.result.current.form.setValue('categoryId', 'fashion-men-footwear-boots');
      fresh.result.current.form.setValue('attrSize', 'US 9');
      fresh.result.current.form.setValue('price', '25.00');
      fresh.result.current.form.setValue('countryCode', 'US');
      fresh.result.current.form.setValue('fulfillment', 'shipping');
      fresh.result.current.form.setValue('shippingMode', 'profile');
      fresh.result.current.form.setValue('shippingProfileId', 'threshold_profile');
      fresh.result.current.form.setValue('packageWeight', '500');
      fresh.result.current.form.setValue('packageLength', '30');
      fresh.result.current.form.setValue('packageWidth', '20');
      fresh.result.current.form.setValue('packageHeight', '10');
    });

    let submitted: string | null = 'sentinel';
    await act(async () => {
      submitted = await fresh.result.current.submit();
    });
    expect(submitted).toBeNull();
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
    expect(fresh.result.current.form.getValues('shippingProfileId')).toBe('threshold_profile');
    expect(fresh.result.current.form.getFieldState('shippingProfileId').error?.message).toContain(
      'free-shipping thresholds, which are not available',
    );
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: expect.stringContaining('free-shipping thresholds, which are not available'),
    });
    fresh.unmount();

    // 2. Duplicated listing draft referencing the threshold profile is also blocked.
    const source = createCommerceListingFixture({
      listingId: 'source_profile_threshold',
      fulfillmentMethods: ['physical', 'shipping'],
      shippingProfileId: 'threshold_profile',
      shippingZones: undefined,
    });
    const duplicated = seedDraftFormFromListing(source, 'metric');
    vi.mocked(CommerceController.getListingDrafts).mockResolvedValue([
      listingDraftRow('dup_profile_threshold', duplicated),
    ]);

    const { result } = renderHook(() => useCreateMarketplaceListing());
    await waitFor(() => expect(result.current.pendingRestore?.listingId).toBe('dup_profile_threshold'));

    act(() => result.current.resumeDraft());
    await waitFor(() => expect(result.current.restoredDraft).toBe(true));
    expect(result.current.form.getValues('shippingMode')).toBe('profile');
    expect(result.current.form.getValues('shippingProfileId')).toBe('threshold_profile');

    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBeNull();
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
    expect(result.current.form.getValues('shippingProfileId')).toBe('threshold_profile');

    // Switching to a non-threshold profile publishes cleanly.
    act(() => {
      result.current.form.setValue('shippingProfileId', 'standard_profile');
      result.current.form.clearErrors('shippingProfileId');
    });
    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBe(`${OWNER}:dup_profile_threshold`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledWith(
      expect.objectContaining({ shippingProfileId: 'standard_profile' }),
      null,
    );
  });
});

function listingDraftRow(
  listingId: string,
  form: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): CommerceListingDraftModelSchema {
  return {
    id: `${OWNER}:${listingId}`,
    owner_id: OWNER,
    listing_id: listingId,
    data: { ownerPubky: OWNER, listingId, form: JSON.parse(JSON.stringify(form)) },
    created_at: 1_000,
    updated_at: 2_000,
    ...extra,
  } as CommerceListingDraftModelSchema;
}

describe('seedDraftFormFromListing', () => {
  it('copies sellable fields and excludes ids, revision, and photos', () => {
    const source = createCommerceListingFixture({
      listingId: 'boots_01',
      revision: 4,
      variants: [
        {
          id: 'variant_keep',
          sku: 'BOOTS',
          options: { size: '42', color: 'Brown' },
          quantity: 2,
          mediaIds: ['image_01'],
          enabled: true,
        },
      ],
    });
    const draft = seedDraftFormFromListing(source, 'metric');
    expect(draft).toMatchObject({
      title: source.title,
      description: source.description,
      categoryId: source.categoryId,
      condition: source.condition,
      saleFormat: 'fixed_price',
      price: '125.00',
      seededFromTitle: source.title,
      seededAuctionAsFixedPrice: false,
      variants: [{ sku: 'BOOTS-copy', size: '42', color: 'Brown', style: '', quantity: '2', priceOverride: '' }],
    });
    expect(draft).not.toHaveProperty('listingId');
    expect(draft).not.toHaveProperty('revision');
    expect(draft).not.toHaveProperty('media');
  });

  it('converts an auction source to fixed price', () => {
    const source = createCommerceListingFixture({
      sale: {
        format: 'auction',
        startingPrice: { amountMinor: 10_000, currency: 'USD', exponent: 2 },
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        startsAt: '2026-08-19T20:00:00.000Z',
        endsAt: '2026-08-29T20:00:00.000Z',
        antiSnipingWindowSeconds: 120,
        antiSnipingExtensionSeconds: 120,
      },
    });
    const draft = seedDraftFormFromListing(source, 'metric');
    expect(draft.saleFormat).toBe('fixed_price');
    expect(draft.seededAuctionAsFixedPrice).toBe(true);
    expect(draft.price).toBe('100.00');
  });

  it('duplicates a digital listing with its delivery options', () => {
    const source = createCommerceListingFixture({
      fulfillmentMethods: ['pickup', 'digital'],
      package: undefined,
      shippingOptions: [],
    });
    expect(seedDraftFormFromListing(source, 'metric').fulfillment).toBe('pickup_and_digital');
  });

  it('refuses to duplicate a Locks listing', () => {
    const source = createCommerceListingFixture({
      fulfillmentMethods: ['digital'],
      package: undefined,
      shippingOptions: [],
      digitalLock: {
        policyUri: `pubky://${fixtureSellerPubky()}/pub/locks.app/policy.json`,
        criterionId: 'criterion-1',
        contentPath: 'content/file.bin',
        resourceHash: 'b'.repeat(64),
        minimumConfirmations: 1,
      },
    });
    expect(() => seedDraftFormFromListing(source, 'metric')).toThrow('unsupported-fulfillment');
  });

  it('copies unlimited stock only for a digital-only listing at the quantity cap', () => {
    const variant = {
      id: 'variant_01',
      options: { size: 'pdf' },
      quantity: COMMERCE_LISTING_MAX_QUANTITY,
      mediaIds: ['image_01'],
      enabled: true,
    };
    const digital = seedDraftFormFromListing(
      createCommerceListingFixture({
        fulfillmentMethods: ['digital'],
        package: undefined,
        shippingOptions: [],
        variants: [variant],
      }),
      'metric',
    );
    expect(digital.variants[0]).toMatchObject({ unlimited: true, quantity: '' });
    const physical = seedDraftFormFromListing(
      createCommerceListingFixture({ variants: [{ ...variant, options: { size: '42' } }] }),
      'metric',
    );
    expect(physical.variants[0]).toMatchObject({ unlimited: false, quantity: String(COMMERCE_LISTING_MAX_QUANTITY) });
    const mixed = seedDraftFormFromListing(
      createCommerceListingFixture({
        fulfillmentMethods: ['physical', 'shipping', 'digital'],
        variants: [variant],
      }),
      'metric',
    );
    expect(mixed.variants[0].unlimited).toBe(false);
  });
});

describe('buildListingVariants', () => {
  it('writes the quantity cap for an unlimited variant and the entered number otherwise', () => {
    const media = [] as Parameters<typeof buildListingVariants>[1];
    const base = { sku: '', size: '', color: '', style: '', priceOverride: '' };
    expect(
      buildListingVariants({ currency: 'USD', variants: [{ ...base, quantity: '3', unlimited: true }] }, media)[0]
        .quantity,
    ).toBe(COMMERCE_LISTING_MAX_QUANTITY);
    expect(
      buildListingVariants({ currency: 'USD', variants: [{ ...base, quantity: '4', unlimited: false }] }, media)[0]
        .quantity,
    ).toBe(4);
  });
});

describe('normalizeDraftForm', () => {
  it('loads an older draft variant without unlimited as a numbered quantity', () => {
    const older = normalizeDraftForm({
      variants: [{ sku: '', size: '', color: '', style: '', quantity: '2', priceOverride: '' }],
    });
    expect(older.variants?.[0].unlimited).toBe(false);
    const flagged = normalizeDraftForm({
      variants: [{ sku: '', size: '', color: '', style: '', quantity: '2', priceOverride: '', unlimited: true }],
    });
    expect(flagged.variants?.[0].unlimited).toBe(true);
  });
});

function fixtureSellerPubky(): string {
  return createCommerceListingFixture().ownerPubky;
}

describe('resolveListingShipping', () => {
  const profileData = () =>
    asOpaque<Parameters<typeof resolveListingShipping>[1]>({
      fulfillment: 'shipping',
      shippingMode: 'profile',
      shippingProfileId: 'worldwide',
      currency: 'USD',
    });

  it.each([
    ['the network fails', () => Promise.reject(new Error('offline'))],
    [
      'the profile is malformed or too large',
      () => Promise.reject(new TypeError('The shipping profile is too large.')),
    ],
    ['the profile is missing', () => Promise.resolve(null)],
  ])('refuses the save with the could-not-be-read message when %s', async (_name, read) => {
    vi.mocked(CommerceController.fetchShippingProfile).mockImplementationOnce(read);

    const result = await resolveListingShipping(OWNER, profileData());

    expect(result).toMatchObject({ ok: false, reason: 'profile-missing' });
  });
});
