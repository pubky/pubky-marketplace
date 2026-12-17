import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMERCE_LISTING_MAX_QUANTITY } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { commerceListingRecordSchema } from '@/libs/commerce/marketplace-records';
import { toast } from '@/molecules/Toaster/toast';
import { useEditMarketplaceListing } from './useEditMarketplaceListing';

const OWNER = 'y'.repeat(52);
const PUBLISHED_KEY_STATUS = {
  local: null,
  publication: 'matches' as const,
  publishedKeyId: 'k'.repeat(32),
};
const NO_KEY_STATUS = { local: null, publication: 'missing' as const, publishedKeyId: null };
const OTHER = 'z'.repeat(52);
const LISTING_ID = 'listing01';

const existingMedia = {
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

const publishedRecord = {
  schemaVersion: 1 as const,
  recordType: 'listing' as const,
  ownerPubky: OWNER,
  revision: 2,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-02T10:00:00.000Z',
  listingId: LISTING_ID,
  state: 'active' as const,
  title: 'Vintage leather boots',
  description: 'Well cared for boots with light wear.',
  taxonomyVersion: 1 as const,
  categoryId: 'fashion',
  condition: 'good' as const,
  tags: ['vintage', 'leather', 'boots'],
  location: { countryCode: 'US', region: 'NY' },
  media: [existingMedia],
  variants: [
    {
      id: 'variant_1',
      options: { size: '42' },
      quantity: 3,
      mediaIds: ['image_01'],
      enabled: true,
    },
  ],
  sale: {
    format: 'fixed_price' as const,
    unitPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
    acceptsOffers: true,
  },
  fulfillmentMethods: ['pickup' as const],
  shippingOptions: [],
  returnPolicy: { acceptsReturns: true, returnWindowDays: 30, buyerPaysReturnShipping: true },
  adultOnly: false,
};

const authState = vi.hoisted(() => ({ currentUserPubky: 'y'.repeat(52) }));
const commerceState = vi.hoisted(() => ({ marketplaceSession: {} }));

vi.mock('@/config/commerce', async () => ({
  ...(await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce')),
  getCommerceAdapterMode: () => 'transaction-service',
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (store: { currentUserPubky: string }) => unknown) => selector(authState),
}));

vi.mock('@/stores/commerce/commerce.store', () => ({
  useCommerceStore: (selector: (store: typeof commerceState) => unknown) => selector(commerceState),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getOrFetchListing: vi.fn(),
    getMarketplaceSellerListingProjection: vi.fn(),
    commitCreateMedia: vi.fn(),
    commitUpsertListing: vi.fn(async () => ({ registered: true, verified: true })),
    getMarketplaceMediaOwnerHomeserver: vi.fn(async () => null),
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

describe('useEditMarketplaceListing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.currentUserPubky = OWNER;
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(structuredClone(publishedRecord));
    vi.mocked(CommerceController.getMarketplaceSellerListingProjection).mockResolvedValue(null);
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue({
      bitcoinAvailable: true,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    });
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(PUBLISHED_KEY_STATUS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('hydrates the form and photos from the published record', async () => {
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));

    await waitFor(() => expect(result.current.status).toBe('ready'));

    expect(result.current.form.getValues()).toMatchObject({
      title: 'Vintage leather boots',
      price: '125.00',
      fulfillment: 'pickup',
      returnDays: '30',
      variants: [{ size: '42', quantity: '3' }],
    });
    expect(result.current.media.items).toEqual([
      expect.objectContaining({ kind: 'existing', key: 'image_01', altText: 'Brown leather boots' }),
    ]);
    expect(result.current.saleTermsLocked).toBe(false);
    expect(CommerceController.getMarketplaceSellerListingProjection).not.toHaveBeenCalled();
  });

  it('republishes the same listing with a bumped revision and reused media', async () => {
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots — resoled');
      result.current.form.setValue('price', '150.00');
    });

    let savedId: string | null = null;
    await act(async () => {
      savedId = await result.current.submit();
    });

    expect(savedId).toBe(`${OWNER}:${LISTING_ID}`);
    // No new photos were added, so nothing re-uploads.
    expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
    const updated = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(updated).success).toBe(true);
    expect(updated).toMatchObject({
      ownerPubky: OWNER,
      listingId: LISTING_ID,
      revision: 3,
      createdAt: publishedRecord.createdAt,
      state: 'active',
      title: 'Vintage leather boots — resoled',
      sale: { format: 'fixed_price', unitPrice: { amountMinor: 15_000 }, acceptsOffers: true },
      media: [{ id: 'image_01' }],
    });
  });

  describe('a listing whose parts follow a connected store', () => {
    const storeListing = () =>
      structuredClone({
        ...publishedRecord,
        variants: [
          { id: 'shopify-aaa', sku: 'A', options: { size: '42' }, quantity: 3, mediaIds: ['image_01'], enabled: true },
          {
            id: 'shopify-bbb',
            sku: 'B',
            options: { size: '43' },
            quantity: 2,
            mediaIds: ['image_01'],
            enabled: false,
            priceOverride: { amountMinor: 20_000, currency: 'USD', exponent: 2 },
          },
        ],
      });

    async function open(follows: { content: boolean; price: boolean; variants: boolean }) {
      vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(storeListing());
      const hook = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID, { follows }));
      await waitFor(() => expect(hook.result.current.status).toBe('ready'));
      return hook.result;
    }

    const saved = () => vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0] as typeof publishedRecord;

    it('saves the store’s title, description and photos whatever the form holds, and uploads nothing', async () => {
      const result = await open({ content: true, price: false, variants: false });
      act(() => {
        result.current.form.setValue('title', 'Typed over the store');
        result.current.form.setValue('description', 'Typed text');
        result.current.form.setValue('price', '99.00');
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(saved()).toMatchObject({
        title: 'Vintage leather boots',
        description: 'Well cared for boots with light wear.',
        media: [{ id: 'image_01' }],
        sale: { unitPrice: { amountMinor: 9_900 } },
      });
      expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
    });

    it('saves the store’s price and price overrides, and keeps the seller’s own stock', async () => {
      const result = await open({ content: false, price: true, variants: false });
      act(() => {
        result.current.form.setValue('price', '1.00');
        result.current.form.setValue('variants.1.priceOverride', '3.00');
        result.current.form.setValue('variants.0.quantity', '7');
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(saved().sale.unitPrice.amountMinor).toBe(12_500);
      expect(saved().variants.map(({ id }) => id)).toEqual(['shopify-aaa', 'shopify-bbb']);
      expect(saved().variants[0]).toMatchObject({ quantity: 7 });
      expect(saved().variants[1]).toMatchObject({ priceOverride: { amountMinor: 20_000 } });
    });

    it('keeps the listing’s own variants, ids and disabled ones, taking only stock from the form', async () => {
      const result = await open({ content: false, price: false, variants: true });
      act(() => {
        result.current.form.setValue('variants.0.sku', 'TYPED');
        result.current.form.setValue('variants.0.quantity', '9');
      });

      await act(async () => {
        await result.current.submit();
      });

      expect(saved().variants.map(({ id, enabled }) => [id, enabled])).toEqual([
        ['shopify-aaa', true],
        ['shopify-bbb', false],
      ]);
      expect(saved().variants[0]).toMatchObject({ sku: 'A', quantity: 9, options: { size: '42' } });
    });

    it('rewrites the variants as the form has them when nothing follows the store', async () => {
      const result = await open({ content: false, price: false, variants: false });

      await act(async () => {
        await result.current.submit();
      });

      expect(saved().variants.map(({ id }) => id)).toEqual(['variant_1', 'variant_2']);
    });

    it('writes nothing while the linked stores are not known, whichever button asks, and says why unless silent', async () => {
      vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(storeListing());
      const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID, { storeSyncReady: false }));
      await waitFor(() => expect(result.current.status).toBe('ready'));

      await act(async () => {
        await result.current.submit();
      });
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining('store connection') }),
      );
      vi.mocked(toast).mockClear();
      await act(async () => {
        await result.current.submit({ silent: true });
      });

      expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    });

    it('refuses to save when a variant row was removed while their prices follow the store', async () => {
      const result = await open({ content: false, price: true, variants: false });
      act(() => result.current.form.setValue('variants', [result.current.form.getValues('variants.1')]));

      await act(async () => {
        await result.current.submit();
      });

      expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining('cannot be added or removed') }),
      );
    });

    it('takes every variant row back when a row was removed here and the group follows the store again', async () => {
      const result = await open({ content: false, price: false, variants: false });
      act(() => result.current.form.setValue('variants', [result.current.form.getValues('variants.1')]));
      expect(result.current.form.getValues('variants')).toHaveLength(1);

      act(() => result.current.resetFollowedGroup('variants'));

      expect(result.current.form.getValues('variants').map(({ sku, quantity }) => [sku, quantity])).toEqual([
        ['A', '3'],
        ['B', '2'],
      ]);
    });

    it('refuses a save whose removed variant row became a followed price while the save was running', async () => {
      vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(storeListing());
      const hook = renderHook(({ follows }) => useEditMarketplaceListing(OWNER, LISTING_ID, { follows }), {
        initialProps: { follows: { content: false, price: false, variants: false } },
      });
      await waitFor(() => expect(hook.result.current.status).toBe('ready'));
      act(() => hook.result.current.form.setValue('variants', [hook.result.current.form.getValues('variants.1')]));
      let release: (config: {
        bitcoinAvailable: boolean;
        bitcoinOfferAvailable: boolean;
        paypalAvailable: boolean;
      }) => void = () => {};
      vi.mocked(CommerceController.getSellerPaymentConfig).mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve as typeof release;
          }),
      );

      let saving: Promise<string | null> = Promise.resolve(null);
      act(() => {
        saving = hook.result.current.submit();
      });
      hook.rerender({ follows: { content: false, price: true, variants: false } });
      await act(async () => {
        release({ bitcoinAvailable: true, bitcoinOfferAvailable: true, paypalAvailable: false });
        await saving;
      });

      expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining('cannot be added or removed') }),
      );
    });

    it('restores the published currency with the price when the price follows the store again', async () => {
      const result = await open({ content: false, price: false, variants: false });
      act(() => {
        result.current.form.setValue('currency', 'EUR');
        result.current.form.setValue('price', '999.00');
        result.current.form.setValue('variants.1.priceOverride', '3.00');
      });

      act(() => result.current.resetFollowedGroup('price'));

      expect(result.current.form.getValues('currency')).toBe('USD');
      expect(result.current.form.getValues('price')).toBe('125.00');
      expect(result.current.form.getValues('variants.1.priceOverride')).toBe('200.00');
    });

    it('saves a followed group as published when it began following while the save was running', async () => {
      vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(storeListing());
      const hook = renderHook(({ follows }) => useEditMarketplaceListing(OWNER, LISTING_ID, { follows }), {
        initialProps: { follows: { content: false, price: false, variants: false } },
      });
      await waitFor(() => expect(hook.result.current.status).toBe('ready'));
      act(() => hook.result.current.form.setValue('title', 'Typed while not following'));
      let release: (config: {
        bitcoinAvailable: boolean;
        bitcoinOfferAvailable: boolean;
        paypalAvailable: boolean;
      }) => void = () => {};
      vi.mocked(CommerceController.getSellerPaymentConfig).mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve as typeof release;
          }),
      );

      let saving: Promise<string | null> = Promise.resolve(null);
      act(() => {
        saving = hook.result.current.submit();
      });
      hook.rerender({ follows: { content: true, price: false, variants: false } });
      await act(async () => {
        release({ bitcoinAvailable: true, bitcoinOfferAvailable: true, paypalAvailable: false });
        await saving;
      });

      expect(saved().title).toBe('Vintage leather boots');
    });

    it('puts a followed group’s fields back to the published values', async () => {
      const result = await open({ content: false, price: false, variants: false });
      act(() => {
        result.current.form.setValue('title', 'Typed');
        result.current.form.setValue('description', 'Typed text');
        result.current.form.setValue('price', '1.00');
        result.current.form.setValue('variants.0.sku', 'TYPED');
        result.current.form.setValue('variants.1.priceOverride', '3.00');
      });

      act(() => result.current.resetFollowedGroup('content'));
      expect(result.current.form.getValues('title')).toBe('Vintage leather boots');
      expect(result.current.form.getValues('description')).toBe('Well cared for boots with light wear.');
      expect(result.current.media.items).toEqual([expect.objectContaining({ kind: 'existing', key: 'image_01' })]);
      expect(result.current.form.getValues('price')).toBe('1.00');

      act(() => result.current.resetFollowedGroup('price'));
      expect(result.current.form.getValues('price')).toBe('125.00');
      expect(result.current.form.getValues('variants.1.priceOverride')).toBe('200.00');

      act(() => result.current.resetFollowedGroup('variants'));
      expect(result.current.form.getValues('variants.0.sku')).toBe('A');
    });
  });

  it('republishes a listing saved with UK as GB, and a typed uk as GB', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(
      structuredClone({ ...publishedRecord, location: { countryCode: 'UK', region: 'London' } }),
    );
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.form.getValues('countryCode')).toBe('UK');

    await act(async () => {
      await result.current.submit();
    });
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0]).toMatchObject({
      location: { countryCode: 'GB', region: 'London' },
    });

    act(() => result.current.form.setValue('countryCode', 'uk'));
    await act(async () => {
      await result.current.submit();
    });
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[1][0]).toMatchObject({
      location: { countryCode: 'GB' },
    });
  });

  it('reports an acked edit whose read-back lags as saved and pending, never as failed', async () => {
    vi.mocked(CommerceController.commitUpsertListing).mockResolvedValueOnce({ registered: false, verified: false });
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    let savedId: string | null = null;
    await act(async () => {
      savedId = await result.current.submit();
    });

    expect(savedId).toBe(`${OWNER}:${LISTING_ID}`);
    expect(toast).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Changes saved — confirmation pending' }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'error' }));
  });

  it('refuses to publish when the seller has no payment method', async () => {
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue({
      bitcoinAvailable: false,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    });
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('no-method');
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  it('reports a Paykit outage, keeps it showing during a recheck, and clears it when Paykit is back', async () => {
    const outage = {
      bitcoinAvailable: false,
      bitcoinOfferAvailable: false,
      paypalAvailable: false,
      paykitUnreachable: true,
    };
    const healthy = { bitcoinAvailable: true, bitcoinOfferAvailable: true, paypalAvailable: false };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(CommerceController.getSellerPaymentConfig).mockResolvedValue(outage);
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.publishBlocked).toBe('paykit-unreachable'));

    let finishRead: (config: typeof healthy) => void = () => {};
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
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.publishBlocked).toBeNull();
  });

  it('refuses to save a listing that ships while the seller has no published delivery key', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['shipping' as const],
      package: { weightGrams: 500, lengthMillimeters: 300, widthMillimeters: 200, heightMillimeters: 100 },
      shippingOptions: [
        {
          id: 'seller_flat_rate',
          pricing: 'free' as const,
          label: 'Free shipping',
          estimatedMinDays: 2,
          estimatedMaxDays: 5,
        },
      ],
    });
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(NO_KEY_STATUS);
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await waitFor(() => expect(result.current.publishBlocked).toBe('no-delivery-key'));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('no-delivery-key');
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  it('saves a pickup listing without reading the delivery key', async () => {
    vi.mocked(CommerceController.getMyDeliveryKeyStatus).mockResolvedValue(NO_KEY_STATUS);
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await waitFor(() => expect(result.current.publishGuardReady).toBe(true));
    await waitFor(() => expect(result.current.publishBlocked).toBeNull());

    await act(async () => {
      await result.current.submit();
    });

    expect(CommerceController.commitUpsertListing).toHaveBeenCalledOnce();
  });

  it('refuses to publish when the public payment-config request is rejected', async () => {
    vi.mocked(CommerceController.getSellerPaymentConfig).mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.publishBlocked).toBe('unverified');
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();
  });

  it('hydrates a free-shipping listing and re-emits the free variant (no price) on save', async () => {
    const freeShippingRecord = {
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['shipping' as const],
      package: { weightGrams: 500, lengthMillimeters: 300, widthMillimeters: 200, heightMillimeters: 100 },
      shippingOptions: [
        {
          id: 'seller_flat_rate',
          pricing: 'free' as const,
          label: 'Free shipping',
          estimatedMinDays: 2,
          estimatedMaxDays: 5,
        },
      ],
    };
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(freeShippingRecord);

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    expect(result.current.form.getValues()).toMatchObject({
      fulfillment: 'shipping',
      freeShipping: true,
      shippingLabel: 'Free shipping',
      shippingPrice: '',
      shippingMinDays: '2',
      shippingMaxDays: '5',
    });

    let savedId: string | null = null;
    await act(async () => {
      savedId = await result.current.submit();
    });

    expect(savedId).toBe(`${OWNER}:${LISTING_ID}`);
    const updated = commerceListingRecordSchema.parse(
      vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0],
    );
    expect(updated.shippingOptions).toEqual([
      expect.objectContaining({ pricing: 'free', label: 'Free shipping', estimatedMinDays: 2, estimatedMaxDays: 5 }),
    ]);
    expect(updated.shippingOptions[0]).not.toHaveProperty('price');
  });

  it.each([
    { currency: 'EUR', exponent: 2, amountMinor: 11_990, shippingMinor: 990, price: '119.90', shipping: '9.90' },
    { currency: 'JPY', exponent: 0, amountMinor: 15_000, shippingMinor: 1_200, price: '15000', shipping: '1200' },
  ] as const)(
    'hydrates and republishes a $currency listing in its own currency',
    async ({ currency, exponent, amountMinor, shippingMinor, price, shipping }) => {
      vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
        ...structuredClone(publishedRecord),
        fulfillmentMethods: ['shipping' as const],
        package: { weightGrams: 500, lengthMillimeters: 300, widthMillimeters: 200, heightMillimeters: 100 },
        sale: { format: 'fixed_price' as const, unitPrice: { amountMinor, currency, exponent }, acceptsOffers: true },
        shippingOptions: [
          {
            id: 'seller_flat_rate',
            pricing: 'flat' as const,
            label: 'Tracked',
            price: { amountMinor: shippingMinor, currency, exponent },
            estimatedMinDays: 2,
            estimatedMaxDays: 5,
          },
        ],
      });

      const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
      await waitFor(() => expect(result.current.status).toBe('ready'));

      expect(result.current.form.getValues()).toMatchObject({ currency, price, shippingPrice: shipping });

      await act(async () => {
        await result.current.submit();
      });

      const updated = commerceListingRecordSchema.parse(
        vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0],
      );
      expect(updated.sale).toMatchObject({ unitPrice: { amountMinor, currency, exponent } });
      expect(updated.shippingOptions[0]).toMatchObject({ price: { amountMinor: shippingMinor, currency, exponent } });
    },
  );

  it('refuses a listing priced in a currency the studio does not offer', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      sale: {
        format: 'fixed_price' as const,
        unitPrice: { amountMinor: 12_500, currency: 'SEK', exponent: 2 },
        acceptsOffers: true,
      },
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));

    await waitFor(() => expect(result.current.status).toBe('unsupported'));
    expect(result.current.ownedListing).toMatchObject({ listingId: LISTING_ID });
  });

  it('exposes the loaded record for Delete once the listing is ready, and not before', async () => {
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    expect(result.current.ownedListing).toBeNull();

    await waitFor(() => expect(result.current.status).toBe('ready'));

    expect(result.current.ownedListing).toMatchObject({ listingId: LISTING_ID, title: 'Vintage leather boots' });
  });

  it('round-trips unknown record members through an edit (open-world records)', async () => {
    // A member added by a newer writer that this client knows nothing about
    // must survive a read-modify-write untouched (social/v1 alignment).
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(
      structuredClone({ ...publishedRecord, futureField: { promo: 'launch-week' } }),
    );
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => {
      result.current.form.setValue('title', 'Vintage leather boots — resoled');
    });
    await act(async () => {
      await result.current.submit();
    });

    const updated = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0] as Record<string, unknown>;
    expect(updated.futureField).toEqual({ promo: 'launch-week' });
    expect(updated.title).toBe('Vintage leather boots — resoled');
  });

  it('hydrates structured attributes into the form and preserves foreign attributes verbatim', async () => {
    const recordWithAttributes = {
      ...structuredClone(publishedRecord),
      taxonomyVersion: 2,
      categoryId: 'fashion-men-tops-hoodies',
      attributes: {
        size: 'L',
        brand: 'Champion',
        color: ['grey', 'navy'],
        // A vocabulary value this build does not know: not form-manageable.
        source: 'estate-sale',
        // A key this build's taxonomy does not define at all.
        'graded-by': 'PSA 9',
      },
    };
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(recordWithAttributes);

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    expect(result.current.form.getValues()).toMatchObject({
      categoryId: 'fashion-men-tops-hoodies',
      attrSize: 'L',
      attrBrand: 'Champion',
      attrColors: ['grey', 'navy'],
      // The foreign source value stays out of the form (it would fail the
      // vocabulary validation) — it is preserved outside it instead.
      attrSource: '',
    });

    act(() => {
      result.current.form.setValue('title', 'Heavyweight varsity fleece — washed');
      result.current.form.setValue('attrSize', 'XL');
    });

    await act(async () => {
      await result.current.submit();
    });

    const updated = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(commerceListingRecordSchema.safeParse(updated).success).toBe(true);
    expect(updated).toMatchObject({
      revision: 3,
      attributes: {
        size: 'XL',
        brand: 'Champion',
        color: ['grey', 'navy'],
        source: 'estate-sale',
        'graded-by': 'PSA 9',
      },
    });
  });

  it('preserves auction sale terms verbatim when editing an auction', async () => {
    // Auctions are shipping-only (local pickup design §A2), so the auction
    // record carries the shipped-listing vocabulary with its package facts.
    const auctionRecord = {
      ...structuredClone(publishedRecord),
      sale: {
        format: 'auction' as const,
        startingPrice: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
        minimumIncrement: { amountMinor: 625, currency: 'USD', exponent: 2 },
        startsAt: '2026-08-01T10:00:00.000Z',
        endsAt: '2026-08-08T10:00:00.000Z',
        antiSnipingWindowSeconds: 120,
        antiSnipingExtensionSeconds: 120,
      },
      fulfillmentMethods: ['physical' as const],
      package: { weightGrams: 1_200, lengthMillimeters: 350, widthMillimeters: 250, heightMillimeters: 150 },
      shippingOptions: [
        {
          id: 'seller_flat_rate',
          pricing: 'flat' as const,
          label: 'Standard shipping',
          price: { amountMinor: 1_200, currency: 'USD', exponent: 2 },
          estimatedMinDays: 3,
          estimatedMaxDays: 7,
        },
      ],
    };
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue(auctionRecord);
    vi.mocked(CommerceController.getMarketplaceSellerListingProjection).mockResolvedValue({
      reservePrice: { amountMinor: 200_000, currency: 'USD', exponent: 2 },
    } as never);

    const { result, unmount } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.saleTermsLocked).toBe(true);
    expect(result.current.form.getValues('reservePrice')).toBe('2000.00');

    act(() => {
      result.current.form.setValue('description', 'Updated description with more provenance detail.');
      // A hostile or accidental price change must not alter published terms.
      result.current.form.setValue('price', '999.00');
    });

    await act(async () => {
      await result.current.submit();
    });

    const updated = vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][0];
    expect(updated).toMatchObject({ revision: 3, sale: auctionRecord.sale });
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][1]).toEqual({
      amountMinor: 200_000,
      currency: 'USD',
      exponent: 2,
    });

    act(() => {
      result.current.form.setValue('reservePrice', '');
    });
    await act(async () => {
      await result.current.submit();
    });
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[1][1]).toBeNull();

    unmount();
    vi.mocked(CommerceController.commitUpsertListing).mockClear();
    vi.mocked(CommerceController.getMarketplaceSellerListingProjection).mockResolvedValue(null);
    const withoutProjection = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(withoutProjection.result.current.status).toBe('ready'));
    await act(async () => {
      await withoutProjection.result.current.submit();
    });
    expect(vi.mocked(CommerceController.commitUpsertListing).mock.calls[0][1]).toBeUndefined();
  });

  it('refuses to edit another seller’s listing', async () => {
    authState.currentUserPubky = OTHER;
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));

    await waitFor(() => expect(result.current.status).toBe('not-owner'));
    expect(CommerceController.getOrFetchListing).not.toHaveBeenCalled();
  });

  it('hydrates unlimited stock only when a digital-only variant is at the quantity cap', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['digital' as const],
      package: undefined,
      shippingOptions: [],
      variants: [{ ...publishedRecord.variants[0], quantity: COMMERCE_LISTING_MAX_QUANTITY }],
    });
    const digital = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(digital.result.current.status).toBe('ready'));
    // No number is carried: leaving digital-only must not inherit the cap as physical stock.
    expect(digital.result.current.form.getValues('variants')[0]).toMatchObject({ unlimited: true, quantity: '' });
    digital.unmount();

    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      variants: [{ ...publishedRecord.variants[0], quantity: COMMERCE_LISTING_MAX_QUANTITY }],
    });
    const physical = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(physical.result.current.status).toBe('ready'));
    expect(physical.result.current.form.getValues('variants')[0].unlimited).toBe(false);
  });

  it('hydrates a digital-only listing (digital delivery design §2)', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['digital' as const],
      package: undefined,
      shippingOptions: [],
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.form.getValues('fulfillment')).toBe('digital');
  });

  it('hydrates a listing that ships and delivers digitally', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['physical' as const, 'shipping' as const, 'digital' as const],
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.form.getValues('fulfillment')).toBe('shipping_and_digital');
  });

  it('refuses Locks listings the studio cannot author', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['digital' as const],
      digitalLock: {
        policyUri: `pubky://${OWNER}/pub/locks.app/policy.json`,
        criterionId: 'criterion-1',
        contentPath: 'content/file.bin',
        resourceHash: 'b'.repeat(64),
        minimumConfirmations: 1,
      },
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('unsupported'));
  });

  it('reports not-found when the record cannot be loaded', async () => {
    vi.mocked(CommerceController.getOrFetchListing).mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));

    await waitFor(() => expect(result.current.status).toBe('not-found'));
  });

  it('allows editing or downgrading a grandfathered threshold rate on an existing listing when capability is false, while blocking a pricing-kind switch', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(false);
    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['physical' as const, 'shipping' as const],
      package: { weightGrams: 500, lengthMillimeters: 300, widthMillimeters: 200, heightMillimeters: 100 },
      shippingOptions: [
        {
          id: 'zone_pricing',
          pricing: 'flat' as const,
          label: 'Shipping',
          price: { amountMinor: 500, currency: 'USD', exponent: 2 },
          estimatedMinDays: 3,
          estimatedMaxDays: 7,
        },
      ],
      shippingZones: [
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
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    // Switching the pricing kind (flat_free_over -> per_item_free_over) is NOT grandfathered and must be blocked.
    act(() => {
      const zones = result.current.form.getValues('shippingZoneValues');
      result.current.form.setValue('shippingZoneValues', [
        {
          ...zones[0]!,
          rates: [{ ...zones[0]!.rates[0]!, pricing: 'per_item_free_over', additionalAmount: '2.00' }],
        },
      ]);
    });
    let saved: string | null = 'sentinel';
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBeNull();
    expect(CommerceController.commitUpsertListing).not.toHaveBeenCalled();

    // Editing the grandfathered (zoneId, rateId, pricing) threshold rate succeeds.
    act(() => {
      const zones = result.current.form.getValues('shippingZoneValues');
      result.current.form.setValue('shippingZoneValues', [
        {
          ...zones[0]!,
          rates: [{ ...zones[0]!.rates[0]!, pricing: 'flat_free_over', freeOverAmount: '75.00' }],
        },
      ]);
      result.current.form.clearErrors('shippingZoneValues');
    });
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBe(`${OWNER}:${LISTING_ID}`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledTimes(1);
    expect(CommerceController.commitUpsertListing).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        shippingZones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat_free_over', freeOverMinor: 7_500 })],
          }),
        ],
      }),
      undefined,
    );

    // Downgrading the grandfathered threshold rate to flat also succeeds.
    act(() => {
      const zones = result.current.form.getValues('shippingZoneValues');
      result.current.form.setValue('shippingZoneValues', [
        {
          ...zones[0]!,
          rates: [{ ...zones[0]!.rates[0]!, pricing: 'flat' }],
        },
      ]);
    });
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBe(`${OWNER}:${LISTING_ID}`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledTimes(2);
    expect(CommerceController.commitUpsertListing).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        shippingZones: [
          expect.objectContaining({
            rates: [expect.objectContaining({ pricing: 'flat', amountMinor: 500 })],
          }),
        ],
      }),
      undefined,
    );
  });

  it('grandfathers an existing published threshold shippingProfileId when capability is false while blocking switches to a different threshold profile', async () => {
    vi.mocked(CommerceController.fetchShippingThresholdsAvailable).mockResolvedValue(false);
    const makeProfileSnapshot = (profileId: string, pricing: 'flat_free_over' | 'flat') => ({
      sha256: 'a'.repeat(64),
      record: {
        schemaVersion: 1 as const,
        recordType: 'shipping_profile' as const,
        ownerPubky: OWNER,
        revision: 1,
        createdAt: '2026-11-05T10:00:00.000Z',
        updatedAt: '2026-11-05T10:00:00.000Z',
        profileId,
        name: profileId,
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
              pricing === 'flat_free_over'
                ? {
                    pricing: 'flat_free_over' as const,
                    rateId: 'std_free',
                    label: 'Standard',
                    amountMinor: 500,
                    freeOverMinor: 5_000,
                    estimatedMinDays: 3,
                    estimatedMaxDays: 7,
                  }
                : {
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
    });

    vi.mocked(CommerceController.fetchShippingProfile).mockImplementation(async (_owner, profileId) => {
      if (profileId === 'threshold_profile_a') return makeProfileSnapshot('threshold_profile_a', 'flat_free_over');
      if (profileId === 'threshold_profile_b') return makeProfileSnapshot('threshold_profile_b', 'flat_free_over');
      if (profileId === 'standard_profile') return makeProfileSnapshot('standard_profile', 'flat');
      return null;
    });

    vi.mocked(CommerceController.getOrFetchListing).mockResolvedValue({
      ...structuredClone(publishedRecord),
      fulfillmentMethods: ['physical' as const, 'shipping' as const],
      package: { weightGrams: 500, lengthMillimeters: 300, widthMillimeters: 200, heightMillimeters: 100 },
      shippingOptions: [
        {
          id: 'zone_pricing',
          pricing: 'flat' as const,
          label: 'Shipping',
          price: { amountMinor: 500, currency: 'USD', exponent: 2 },
          estimatedMinDays: 3,
          estimatedMaxDays: 7,
        },
      ],
      shippingProfileId: 'threshold_profile_a',
    });

    const { result } = renderHook(() => useEditMarketplaceListing(OWNER, LISTING_ID));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    // Keeping the existing grandfathered threshold profile succeeds.
    let saved: string | null = 'sentinel';
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBe(`${OWNER}:${LISTING_ID}`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledTimes(1);
    expect(CommerceController.commitUpsertListing).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ shippingProfileId: 'threshold_profile_a' }),
      undefined,
    );

    // Switching to a different threshold-bearing profile is NOT grandfathered and must be blocked.
    act(() => {
      result.current.form.setValue('shippingProfileId', 'threshold_profile_b');
    });
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBeNull();
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledTimes(1);
    expect(result.current.form.getValues('shippingProfileId')).toBe('threshold_profile_b');
    expect(result.current.form.getFieldState('shippingProfileId').error?.message).toContain(
      'free-shipping thresholds, which are not available',
    );
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: expect.stringContaining('free-shipping thresholds, which are not available'),
    });

    // Switching to a non-threshold profile succeeds cleanly.
    act(() => {
      result.current.form.setValue('shippingProfileId', 'standard_profile');
      result.current.form.clearErrors('shippingProfileId');
    });
    await act(async () => {
      saved = await result.current.submit();
    });
    expect(saved).toBe(`${OWNER}:${LISTING_ID}`);
    expect(CommerceController.commitUpsertListing).toHaveBeenCalledTimes(2);
    expect(CommerceController.commitUpsertListing).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ shippingProfileId: 'standard_profile' }),
      undefined,
    );
  });
});
