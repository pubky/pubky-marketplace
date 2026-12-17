import type { Session } from '@synonymdev/pubky';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDatabase } from '@/database/franky/franky.helpers';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import { CommerceCartItemModel } from '@/models/commerce/commerce.models';
import type { ToastOptions } from '@/molecules/Toaster/toast';
import { LocalCommerceService } from '@/services/local/commerce/commerce';
import { useAuthStore } from '@/stores/auth/auth.store';
import { COMMERCE_FIXTURE_BUYER, createCommerceListingFixture } from '@/test/fixtures/commerce/commerce';
import { asOpaque } from '@/test-utils/type-assertions';
import type { MarketplaceCartItem } from './useMarketplaceCart';
import {
  groupMarketplaceCartItems,
  marketplaceCartShippingTotals,
  priceForCartItem,
  useMarketplaceCart,
} from './useMarketplaceCart';

const toastSpy = vi.hoisted(() => vi.fn<(options: ToastOptions) => void>());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: toastSpy,
}));

function cartItem({
  sellerPubky,
  title,
  variantId,
  quantity,
  amountMinor,
  currency,
  exponent,
  shippingOptions = [],
  shippingProfileId,
}: {
  sellerPubky: string;
  title: string;
  variantId: string;
  quantity: number;
  amountMinor: number;
  currency: string;
  exponent: number;
  shippingOptions?: unknown[];
  shippingProfileId?: string;
}): MarketplaceCartItem {
  return asOpaque<MarketplaceCartItem>({
    id: `${sellerPubky}:${title}:${variantId}`,
    listingId: `${sellerPubky}:${title}`,
    variantId,
    quantity,
    listing: {
      record: {
        ownerPubky: sellerPubky,
        listingId: title,
        title,
        variants: [{ id: variantId, options: {}, quantity: 10 }],
        sale: { format: 'fixed_price', unitPrice: { amountMinor, currency, exponent }, acceptsOffers: false },
        media: [],
        shippingOptions,
        ...(shippingProfileId === undefined ? {} : { shippingProfileId }),
      },
    },
  });
}

describe('groupMarketplaceCartItems', () => {
  it('groups cart lines by seller in first-seen order', () => {
    const firstSeller = 's'.repeat(52);
    const secondSeller = 'o'.repeat(52);

    const groups = groupMarketplaceCartItems([
      cartItem({
        sellerPubky: firstSeller,
        title: 'boots',
        variantId: '42',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
      }),
      cartItem({
        sellerPubky: secondSeller,
        title: 'camera',
        variantId: 'body',
        quantity: 1,
        amountMinor: 4500,
        currency: 'USD',
        exponent: 2,
      }),
      cartItem({
        sellerPubky: firstSeller,
        title: 'jacket',
        variantId: 'm',
        quantity: 1,
        amountMinor: 8900,
        currency: 'USD',
        exponent: 2,
      }),
    ]);

    expect(groups.map((group) => group.sellerPubky)).toEqual([firstSeller, secondSeller]);
    expect(groups[0].items.map((item) => item.listing.record.title)).toEqual(['boots', 'jacket']);
    expect(groups[1].items.map((item) => item.listing.record.title)).toEqual(['camera']);
  });

  it('keeps per-seller subtotals separated by pricing asset', () => {
    const sellerPubky = 's'.repeat(52);

    const [group] = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 2,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
      }),
      cartItem({
        sellerPubky,
        title: 'camera',
        variantId: 'body',
        quantity: 3,
        amountMinor: 15000,
        currency: 'BTC',
        exponent: 8,
      }),
    ]);

    expect(group.subtotals).toEqual([
      { amountMinor: 2400, currency: 'USD', exponent: 2 },
      { amountMinor: 45000, currency: 'BTC', exponent: 8 },
    ]);
  });

  it('adds one seller flat shipping charge to the pre-order total', () => {
    const sellerPubky = 's'.repeat(52);
    const [group] = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground',
            price: { amountMinor: 500, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
    ]);

    expect(marketplaceCartShippingTotals([group], () => 'shipping')).toEqual({
      totals: [{ amountMinor: 500, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
    expect(marketplaceCartShippingTotals([group], () => 'pickup').totals).toEqual([]);
  });

  it('charges flat shipping once per seller order line', () => {
    const sellerPubky = 's'.repeat(52);
    const group = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground',
            price: { amountMinor: 500, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
      cartItem({
        sellerPubky,
        title: 'jacket',
        variantId: 'm',
        quantity: 1,
        amountMinor: 8900,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground',
            price: { amountMinor: 500, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
    ]);

    expect(marketplaceCartShippingTotals(group, () => 'shipping')).toEqual({
      totals: [{ amountMinor: 1000, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
    // Digital delivery design §3 "Mixed carts": the jacket's buyer took the digital version.
    expect(
      marketplaceCartShippingTotals(group, (item) => (item.listing.record.title === 'jacket' ? 'digital' : 'shipping')),
    ).toEqual({
      totals: [{ amountMinor: 500, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
  });

  it('leaves a zone-priced line out: its legacy flat option is for old readers, not for the total', () => {
    const sellerPubky = 's'.repeat(52);
    const legacy = {
      id: 'zone_pricing',
      pricing: 'flat',
      label: 'Worldwide',
      price: { amountMinor: 900, currency: 'USD', exponent: 2 },
      estimatedMinDays: 4,
      estimatedMaxDays: 12,
    };
    const group = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'tee',
        variantId: '1',
        quantity: 2,
        amountMinor: 2500,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [legacy],
        shippingProfileId: 'worldwide',
      }),
    ]);

    expect(marketplaceCartShippingTotals(group, () => 'shipping')).toEqual({
      totals: [],
      hasCalculatedShipping: false,
    });
  });

  it('still charges the flat line beside a zone-priced one', () => {
    const sellerPubky = 's'.repeat(52);
    const flat = {
      id: 'ground',
      pricing: 'flat',
      label: 'Ground',
      price: { amountMinor: 500, currency: 'USD', exponent: 2 },
      estimatedMinDays: 3,
      estimatedMaxDays: 7,
    };
    const group = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'tee',
        variantId: '1',
        quantity: 1,
        amountMinor: 2500,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [{ ...flat, id: 'zone_pricing', price: { ...flat.price, amountMinor: 900 } }],
        shippingProfileId: 'worldwide',
      }),
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '2',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [flat],
      }),
    ]);

    expect(marketplaceCartShippingTotals(group, () => 'shipping').totals).toEqual([
      { amountMinor: 500, currency: 'USD', exponent: 2 },
    ]);
  });

  it('charges priceable lines while flagging calculated lines', () => {
    const sellerPubky = 's'.repeat(52);
    const group = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'shippo',
            pricing: 'calculated',
            label: 'Calculated',
            provider: 'shippo',
            serviceCode: 'ground',
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
      cartItem({
        sellerPubky,
        title: 'jacket',
        variantId: 'm',
        quantity: 1,
        amountMinor: 8900,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground',
            price: { amountMinor: 500, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
    ]);

    expect(marketplaceCartShippingTotals(group, () => 'shipping')).toEqual({
      totals: [{ amountMinor: 500, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: true,
    });
  });

  it('charges shipping once for a quantity-two line', () => {
    const sellerPubky = 's'.repeat(52);
    const [group] = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 2,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'ground',
            pricing: 'flat',
            label: 'Ground',
            price: { amountMinor: 500, currency: 'USD', exponent: 2 },
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
    ]);

    expect(marketplaceCartShippingTotals([group], () => 'shipping')).toEqual({
      totals: [{ amountMinor: 500, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
  });

  it('reports calculated shipping instead of inventing a client-side amount', () => {
    const sellerPubky = 's'.repeat(52);
    const [group] = groupMarketplaceCartItems([
      cartItem({
        sellerPubky,
        title: 'boots',
        variantId: '42',
        quantity: 1,
        amountMinor: 1200,
        currency: 'USD',
        exponent: 2,
        shippingOptions: [
          {
            id: 'shippo',
            pricing: 'calculated',
            label: 'Calculated',
            provider: 'shippo',
            serviceCode: 'ground',
            estimatedMinDays: 3,
            estimatedMaxDays: 7,
          },
        ],
      }),
    ]);

    expect(marketplaceCartShippingTotals([group], () => 'shipping')).toEqual({
      totals: [],
      hasCalculatedShipping: true,
    });
  });
});

describe('useMarketplaceCart variant identity protection across listing refreshes', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await clearDatabase();
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: COMMERCE_FIXTURE_BUYER,
      session: asOpaque<Session>({ grant: {} }),
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
    });
  });

  it('skips flagged calculated-shipping lines in marketplaceCartShippingTotals while preserving unchanged siblings', () => {
    const flaggedCalculated = asOpaque<MarketplaceCartItem>({
      id: 'seller-a:tee:variant_1',
      listingId: 'seller-a:tee',
      variantId: 'variant_1',
      quantity: 1,
      variantIdentity: variantIdentityKey({ id: 'variant_1', sku: 'TEE-S', options: { size: 'S' } }),
      listing: {
        record: {
          ownerPubky: 'seller-a',
          title: 'Pubky Tee',
          variants: [{ id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, enabled: true }],
          sale: { format: 'fixed_price', unitPrice: { amountMinor: 2_000, currency: 'USD', exponent: 2 } },
          shippingOptions: [{ pricing: 'calculated', label: 'Carrier rate' }],
        },
      },
    });
    const unchangedFlat = cartItem({
      sellerPubky: 'seller-a',
      title: 'mug',
      variantId: 'v1',
      quantity: 1,
      amountMinor: 1_500,
      currency: 'USD',
      exponent: 2,
      shippingOptions: [{ pricing: 'flat', price: { amountMinor: 500, currency: 'USD', exponent: 2 } }],
    });

    expect(marketplaceCartShippingTotals(groupMarketplaceCartItems([flaggedCalculated]), () => 'shipping')).toEqual({
      totals: [],
      hasCalculatedShipping: false,
    });
    expect(
      marketplaceCartShippingTotals(groupMarketplaceCartItems([flaggedCalculated, unchangedFlat]), () => 'shipping'),
    ).toEqual({
      totals: [{ amountMinor: 500, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
  });

  it('flags an existing cart line for reselection when refresh reuses variant_1 for a different size, preserves unchanged lines, and recovers after explicit reselection', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'tee_refresh',
      title: 'Pubky Tee',
      revision: 1,
      sale: {
        format: 'fixed_price',
        unitPrice: { amountMinor: 2_000, currency: 'USD', exponent: 2 },
        acceptsOffers: false,
      },
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_3', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'tee_refresh',
      title: 'Pubky Tee',
      revision: 2,
      sale: {
        format: 'fixed_price',
        unitPrice: { amountMinor: 2_000, currency: 'USD', exponent: 2 },
        acceptsOffers: false,
      },
      variants: [
        {
          id: 'variant_1',
          sku: 'TEE-M',
          options: { size: 'M' },
          priceOverride: { amountMinor: 2_500, currency: 'USD', exponent: 2 },
          quantity: 2,
          mediaIds: [],
          enabled: true,
        },
        { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const unchanged = createCommerceListingFixture({
      listingId: 'camera_keep',
      title: 'Film Camera',
      revision: 1,
      sale: {
        format: 'fixed_price',
        unitPrice: { amountMinor: 5_000, currency: 'USD', exponent: 2 },
        acceptsOffers: false,
      },
      variants: [{ id: 'variant_1', sku: 'CAM-1', options: {}, quantity: 3, mediaIds: [], enabled: true }],
    });
    const teeId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const cameraId = `${unchanged.ownerPubky}:${unchanged.listingId}`;

    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertListing(unchanged, 'synced');
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 1, 100);
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, cameraId, 'variant_1', 1, 110);

    const { result } = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(result.current.ordinaryItems).toHaveLength(2));
    expect(result.current.hasVariantReselection).toBe(false);
    expect(result.current.subtotals).toEqual([{ amountMinor: 7_000, currency: 'USD', exponent: 2 }]);

    // Background canonical refresh replaces cached rev 1 with rev 2 (M shifted into variant_1).
    await act(async () => {
      await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });
    });

    await waitFor(() => expect(result.current.hasVariantReselection).toBe(true));
    const teeLine = result.current.ordinaryItems.find((line) => line.listingId === teeId);
    const cameraLine = result.current.ordinaryItems.find((line) => line.listingId === cameraId);
    expect(teeLine?.variantNeedsReselection).toBe(true);
    expect(teeLine?.variantLabel).toEqual(['S']);
    expect(teeLine ? priceForCartItem(teeLine) : undefined).toBeNull();
    expect(cameraLine?.variantNeedsReselection).toBe(false);
    expect(cameraLine ? priceForCartItem(cameraLine) : null).toEqual({
      amountMinor: 5_000,
      currency: 'USD',
      exponent: 2,
    });
    expect(result.current.subtotals).toEqual([{ amountMinor: 5_000, currency: 'USD', exponent: 2 }]);

    // Quantity update on the flagged line cannot overwrite its stale identity with M.
    await act(async () => {
      await result.current.update(teeId, 'variant_1', 2);
    });
    const storedAfterUpdate = (await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).find(
      (row) => row.listing_id === teeId,
    );
    expect(storedAfterUpdate?.quantity).toBe(1);
    expect(storedAfterUpdate?.variant_identity).toBe(variantIdentityKey(rev1.variants[0]));

    // Explicit buyer reselection of M (variant_1) on rev 2 clears the reselection flag and restores subtotals.
    await act(async () => {
      await LocalCommerceService.upsertCartItem(
        COMMERCE_FIXTURE_BUYER,
        teeId,
        'variant_1',
        1,
        200,
        variantIdentityKey(rev2.variants[0]),
      );
    });
    await waitFor(() => expect(result.current.hasVariantReselection).toBe(false));
    expect(result.current.subtotals).toEqual([{ amountMinor: 7_500, currency: 'USD', exponent: 2 }]);

    // Unchanged restock keeps the cart line valid with zero false positives.
    const rev3Restock = createCommerceListingFixture({
      listingId: 'tee_refresh',
      title: 'Pubky Tee',
      revision: 3,
      sale: rev2.sale,
      variants: [{ ...rev2.variants[0], quantity: 6 }, rev2.variants[1]],
    });
    await act(async () => {
      await LocalCommerceService.upsertListing(rev3Restock, 'synced', { preservePending: true });
    });
    await waitFor(() =>
      expect(result.current.ordinaryItems.find((line) => line.listingId === teeId)?.listing.revision).toBe(3),
    );
    expect(result.current.hasVariantReselection).toBe(false);
  });

  it('flags a legacy cart row without variant_identity when a refresh shifts another size into the same variant ID', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'legacy_tee',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'legacy_tee',
      revision: 2,
      variants: [{ id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;
    await LocalCommerceService.upsertListing(rev1, 'synced');
    await CommerceCartItemModel.upsert({
      id: `${COMMERCE_FIXTURE_BUYER}|${listingId}|variant_1`,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: listingId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 100,
      updated_at: 100,
    });

    const { result } = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(result.current.ordinaryItems).toHaveLength(1));
    expect(result.current.hasVariantReselection).toBe(false);

    await act(async () => {
      await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });
    });

    await waitFor(() => expect(result.current.hasVariantReselection).toBe(true));
    expect(result.current.ordinaryItems[0]?.variantNeedsReselection).toBe(true);
    expect(result.current.ordinaryItems[0]?.variantLabel).toEqual(['S']);
  });

  it('keeps an already-missing legacy variant_3 row blocked when refresh brings back variant_3 as XL until explicit Buy', async () => {
    const rev1OnlySM = createCommerceListingFixture({
      listingId: 'legacy_xl_tee',
      title: 'Legacy XL Tee',
      revision: 1,
      sale: {
        format: 'fixed_price',
        unitPrice: { amountMinor: 3_000, currency: 'USD', exponent: 2 },
        acceptsOffers: false,
      },
      shippingOptions: [
        {
          id: 'ship_flat_tee',
          pricing: 'flat',
          label: 'Standard',
          estimatedMinDays: 3,
          estimatedMaxDays: 5,
          price: { amountMinor: 600, currency: 'USD', exponent: 2 },
        },
      ],
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2BringsXL = createCommerceListingFixture({
      listingId: 'legacy_xl_tee',
      title: 'Legacy XL Tee',
      revision: 2,
      sale: rev1OnlySM.sale,
      shippingOptions: rev1OnlySM.shippingOptions,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_3', sku: 'TEE-XL', options: { size: 'XL' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const unchanged = createCommerceListingFixture({
      listingId: 'unchanged_mug',
      title: 'Ceramic Mug',
      revision: 1,
      sale: {
        format: 'fixed_price',
        unitPrice: { amountMinor: 1_500, currency: 'USD', exponent: 2 },
        acceptsOffers: false,
      },
      shippingOptions: [
        {
          id: 'ship_flat_mug',
          pricing: 'flat',
          label: 'Standard',
          estimatedMinDays: 3,
          estimatedMaxDays: 5,
          price: { amountMinor: 400, currency: 'USD', exponent: 2 },
        },
      ],
      variants: [{ id: 'variant_1', sku: 'MUG-1', options: {}, quantity: 3, mediaIds: [], enabled: true }],
    });
    const teeId = `${rev1OnlySM.ownerPubky}:${rev1OnlySM.listingId}`;
    const mugId = `${unchanged.ownerPubky}:${unchanged.listingId}`;

    await LocalCommerceService.upsertListing(rev1OnlySM, 'synced');
    await LocalCommerceService.upsertListing(unchanged, 'synced');
    await CommerceCartItemModel.upsert({
      id: `${COMMERCE_FIXTURE_BUYER}|${teeId}|variant_3`,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: teeId,
      variant_id: 'variant_3',
      quantity: 1,
      added_at: 100,
      updated_at: 100,
    });
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, mugId, 'variant_1', 1, 110);

    const { result } = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(result.current.ordinaryItems).toHaveLength(2));
    expect(result.current.hasVariantReselection).toBe(true);
    expect(result.current.subtotals).toEqual([{ amountMinor: 1_500, currency: 'USD', exponent: 2 }]);

    // Automatic refresh brings back variant_3 as XL: the legacy line must stay flagged and excluded from totals/shipping.
    await act(async () => {
      await LocalCommerceService.upsertListing(rev2BringsXL, 'synced', { preservePending: true });
    });

    await waitFor(() =>
      expect(result.current.ordinaryItems.find((line) => line.listingId === teeId)?.listing.revision).toBe(2),
    );
    const flaggedLine = result.current.ordinaryItems.find((line) => line.listingId === teeId);
    expect(flaggedLine?.variantNeedsReselection).toBe(true);
    expect(flaggedLine ? priceForCartItem(flaggedLine) : undefined).toBeNull();
    expect(result.current.hasVariantReselection).toBe(true);
    expect(result.current.subtotals).toEqual([{ amountMinor: 1_500, currency: 'USD', exponent: 2 }]);
    expect(marketplaceCartShippingTotals(result.current.groups, () => 'shipping')).toEqual({
      totals: [{ amountMinor: 400, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });

    // Only an explicit buyer Buy for XL clears the block and restores XL's price and shipping.
    await act(async () => {
      await result.current.add(teeId, 'variant_3', 1, variantIdentityKey(rev2BringsXL.variants[2]));
    });
    await waitFor(() => expect(result.current.hasVariantReselection).toBe(false));
    expect(result.current.subtotals).toEqual([{ amountMinor: 4_500, currency: 'USD', exponent: 2 }]);
    expect(marketplaceCartShippingTotals(result.current.groups, () => 'shipping')).toEqual({
      totals: [{ amountMinor: 1_000, currency: 'USD', exponent: 2 }],
      hasCalculatedShipping: false,
    });
  });

  it('rejects stale-render cart.add and cart.update races when Dexie refreshed to a shifted variant before lock acquisition', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'race_tee',
      title: 'Race Tee',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 3, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 3, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'race_tee',
      title: 'Race Tee',
      revision: 2,
      variants: [{ id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 3, mediaIds: [], enabled: true }],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const smallIdentity = variantIdentityKey(rev1.variants[0]);

    // 1. Stale cart.add race: caller sends S's expectedVariantIdentity after rev 2 (M in variant_1) committed.
    await LocalCommerceService.upsertListing(rev2, 'synced');
    const first = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(first.result.current.isLoading).toBe(false));

    await act(async () => {
      await first.result.current.add(listingId, 'variant_1', 1, smallIdentity);
    });
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    expect(toastSpy).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Could not add this item to the cart.',
    });
    first.unmount();

    // 2. Stale cart.update race: hook rendered rev 1 (S), then rev 2 commits before the stale update handler runs.
    toastSpy.mockClear();
    await clearDatabase();
    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 1, 100, smallIdentity);

    const second = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(second.result.current.ordinaryItems).toHaveLength(1));
    const staleUpdate = second.result.current.update;

    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });

    await act(async () => {
      await staleUpdate(listingId, 'variant_1', 2);
    });

    const rowsAfterRace = await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER);
    expect(rowsAfterRace).toHaveLength(1);
    expect(rowsAfterRace[0]).toEqual(
      expect.objectContaining({
        quantity: 1,
        variant_identity: smallIdentity,
        variant_label: ['S'],
      }),
    );
    expect(toastSpy).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Could not add this item to the cart.',
    });
  });

  it('suppresses undo on flagged lines and refuses undo for both new and legacy rows when variant_1 shifts during the undo window', async () => {
    const rev1 = createCommerceListingFixture({
      listingId: 'undo_tee',
      title: 'Undo Tee',
      revision: 1,
      variants: [
        { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, mediaIds: [], enabled: true },
        { id: 'variant_2', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true },
      ],
    });
    const rev2 = createCommerceListingFixture({
      listingId: 'undo_tee',
      title: 'Undo Tee',
      revision: 2,
      variants: [{ id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, mediaIds: [], enabled: true }],
    });
    const listingId = `${rev1.ownerPubky}:${rev1.listingId}`;
    const smallIdentity = variantIdentityKey(rev1.variants[0]);

    // 1. Flagged line removal does not offer Undo.
    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 1, 100, smallIdentity);
    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });

    const flagged = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(flagged.result.current.hasVariantReselection).toBe(true));
    await act(async () => {
      await flagged.result.current.remove(listingId, 'variant_1');
    });
    expect(toastSpy).not.toHaveBeenCalled();
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    flagged.unmount();

    // 2. New cart row removed at rev 1 (S), then rev 2 (M in variant_1) refreshes before Undo -> Undo refuses.
    await clearDatabase();
    await LocalCommerceService.upsertListing(rev1, 'synced');
    await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, listingId, 'variant_1', 1, 100, smallIdentity);

    const freshHook = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(freshHook.result.current.ordinaryItems).toHaveLength(1));
    await act(async () => {
      await freshHook.result.current.remove(listingId, 'variant_1');
    });
    const freshUndo = toastSpy.mock.calls.at(-1)?.[0]?.action?.onClick;
    expect(freshUndo).toBeDefined();

    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });
    toastSpy.mockClear();
    await act(async () => {
      await freshUndo?.();
    });
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    expect(toastSpy).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Could not restore this item. Please add it again.',
    });
    freshHook.unmount();

    // 3. Legacy cart row (variant_identity === undefined) removed at rev 1 (S), then rev 2 refreshes -> Undo still refuses.
    toastSpy.mockClear();
    await clearDatabase();
    await LocalCommerceService.upsertListing(rev1, 'synced');
    await CommerceCartItemModel.upsert({
      id: `${COMMERCE_FIXTURE_BUYER}|${listingId}|variant_1`,
      owner_id: COMMERCE_FIXTURE_BUYER,
      listing_id: listingId,
      variant_id: 'variant_1',
      quantity: 1,
      added_at: 100,
      updated_at: 100,
    });

    const legacyHook = renderHook(() => useMarketplaceCart());
    await waitFor(() => expect(legacyHook.result.current.ordinaryItems).toHaveLength(1));
    expect(legacyHook.result.current.ordinaryItems[0]?.variantIdentity).toBeUndefined();
    await act(async () => {
      await legacyHook.result.current.remove(listingId, 'variant_1');
    });
    const legacyUndo = toastSpy.mock.calls.at(-1)?.[0]?.action?.onClick;
    expect(legacyUndo).toBeDefined();

    await LocalCommerceService.upsertListing(rev2, 'synced', { preservePending: true });
    toastSpy.mockClear();
    await act(async () => {
      await legacyUndo?.();
    });
    expect(await LocalCommerceService.getCartItems(COMMERCE_FIXTURE_BUYER)).toEqual([]);
    expect(toastSpy).toHaveBeenCalledWith({
      variant: 'error',
      description: 'Could not restore this item. Please add it again.',
    });
  });
});
