import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDatabase } from '@/database/franky/franky.helpers';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import { CommerceCartItemModel } from '@/models/commerce/commerce.models';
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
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
    await clearDatabase();
    useAuthStore.setState({
      hasHydrated: true,
      currentUserPubky: COMMERCE_FIXTURE_BUYER,
      session: null,
      hasProfile: true,
      isRestoringSession: false,
      isLoggingOut: false,
      sessionRestoreDeferred: false,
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
      await LocalCommerceService.upsertCartItem(COMMERCE_FIXTURE_BUYER, teeId, 'variant_1', 1, 200);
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
});
