import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { MarketplaceCartItem } from '@/hooks/useMarketplaceCart/useMarketplaceCart';
import { variantIdentityKey } from '@/libs/commerce/listing-variants';
import { createCommerceSandboxCatalog } from '@/libs/commerce/sandbox-catalog';
import type { ShippingProfileSnapshot } from '@/libs/commerce/shipping-profile';
import { asOpaque } from '@/test-utils/type-assertions';
import { useMarketplaceShippingGroups, zonedLinesOf } from './useMarketplaceShippingGroups';

const listing = createCommerceSandboxCatalog().listings.find(({ sale }) => sale.format === 'fixed_price')!;
const price = listing.sale.format === 'fixed_price' ? listing.sale.unitPrice : listing.sale.startingPrice;

const INLINE_ZONES = [
  {
    zoneId: 'eu',
    name: 'Europe',
    countries: ['DE'],
    rates: [
      {
        pricing: 'per_item' as const,
        rateId: 'std',
        label: 'Standard',
        estimatedMinDays: 4,
        estimatedMaxDays: 8,
        firstMinor: 900,
        additionalMinor: 300,
      },
    ],
  },
];

const PROFILE_SNAPSHOT = asOpaque<ShippingProfileSnapshot>({
  sha256: 'aa'.repeat(32),
  record: {
    schemaVersion: 1,
    recordType: 'shipping_profile',
    ownerPubky: listing.ownerPubky,
    revision: 1,
    createdAt: '2026-11-05T10:00:00.000Z',
    updatedAt: '2026-11-05T10:00:00.000Z',
    profileId: 'worldwide',
    name: 'Worldwide',
    currency: price.currency,
    exponent: price.exponent,
    origins: ['US'],
    excludedCountries: [],
    zones: INLINE_ZONES,
  },
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    fetchShippingProfile: vi.fn(),
  },
}));

function makeItem(overrides: {
  id: string;
  listingId: string;
  variantId?: string;
  quantity?: number;
  variantIdentity?: string;
  record?: Record<string, unknown>;
}): MarketplaceCartItem {
  return asOpaque<MarketplaceCartItem>({
    id: overrides.id,
    listingId: `${listing.ownerPubky}:${overrides.listingId}`,
    variantId: overrides.variantId ?? listing.variants[0].id,
    quantity: overrides.quantity ?? 1,
    ...(overrides.variantIdentity !== undefined ? { variantIdentity: overrides.variantIdentity } : {}),
    listing: {
      id: `${listing.ownerPubky}:${overrides.listingId}`,
      seller_id: listing.ownerPubky,
      listing_id: overrides.listingId,
      record: {
        ...listing,
        listingId: overrides.listingId,
        fulfillmentMethods: ['physical' as const],
        ...overrides.record,
      },
      revision: 1,
      state: 'active',
      category_id: listing.categoryId,
      format: listing.sale.format,
      currency: price.currency,
      price_minor: price.amountMinor,
      sync_status: 'synced',
      updated_at: Date.parse(listing.updatedAt),
    },
  });
}

describe('useMarketplaceShippingGroups variant reselection exclusion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(CommerceController.fetchShippingProfile).mockResolvedValue(PROFILE_SNAPSHOT);
  });

  it('drops flagged inline-zone lines from zonedLinesOf and produces zero shipping amounts', () => {
    const smallRev1 = { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, enabled: true };
    const mediumRev2 = { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, enabled: true };
    const flaggedInline = makeItem({
      id: 'flagged-inline',
      listingId: 'tee_inline',
      variantId: 'variant_1',
      variantIdentity: variantIdentityKey(smallRev1),
      record: {
        shippingZones: INLINE_ZONES,
        variants: [mediumRev2],
      },
    });

    expect(zonedLinesOf([flaggedInline])).toEqual([]);

    const { result } = renderHook(() => useMarketplaceShippingGroups([flaggedInline], 'DE'));
    expect(result.current.groups).toEqual([]);
    expect(result.current.amounts).toEqual([]);
    expect(result.current.hasZonedGroups).toBe(false);
  });

  it('excludes flagged shipping-profile lines so unchanged siblings sharing the profile stay ready without asset-mismatch', async () => {
    const smallRev1 = { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, enabled: true };
    const mediumRev2 = { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, enabled: true };
    const flaggedProfile = makeItem({
      id: 'flagged-profile',
      listingId: 'tee_profile',
      variantId: 'variant_1',
      variantIdentity: variantIdentityKey(smallRev1),
      record: {
        shippingProfileId: 'worldwide',
        variants: [mediumRev2],
      },
    });
    const unchangedSibling = makeItem({
      id: 'unchanged-sibling',
      listingId: 'mug_profile',
      quantity: 2,
      record: {
        shippingProfileId: 'worldwide',
      },
    });

    expect(zonedLinesOf([flaggedProfile, unchangedSibling])).toHaveLength(1);
    expect(zonedLinesOf([flaggedProfile, unchangedSibling])[0]?.id).toBe('unchanged-sibling');

    const { result } = renderHook(() => useMarketplaceShippingGroups([flaggedProfile, unchangedSibling], 'DE'));
    await waitFor(() => expect(result.current.groups[0]?.state.status).toBe('ready'));

    expect(result.current.groups).toHaveLength(1);
    expect(result.current.groups[0]?.units).toBe(2);
    expect(result.current.amounts).toEqual([
      { amountMinor: 900 + 300, currency: price.currency, exponent: price.exponent },
    ]);
  });
});
