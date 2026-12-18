import { describe, expect, it } from 'vitest';
import {
  buildRegisterVariants,
  cartItemHasVariantIdentityMismatch,
  cartItemVariantNeedsReselection,
  everyOfferedVariantSoldOut,
  firstAvailableVariantId,
  isVariantMissingFromAvailability,
  isVariantSoldOut,
  listingSoldOutVariantIds,
  madeToOrderVariantIds,
  missingAvailabilityVariantIds,
  projectionReadsSoldOut,
  soldOutVariantIds,
  tracksVariantStock,
  UNIDENTIFIED_VARIANT_IDENTITY,
  variantDisplayDetails,
  variantIdentityKey,
} from './listing-variants';

const USD = (amountMinor: number) => ({ amountMinor, currency: 'USD', exponent: 2 });

const variant = (
  id: string,
  quantity: number,
  extra: { enabled?: boolean; sku?: string; priceOverride?: ReturnType<typeof USD> } = {},
) => ({
  id,
  quantity,
  enabled: extra.enabled ?? true,
  ...(extra.sku ? { sku: extra.sku } : {}),
  ...(extra.priceOverride ? { priceOverride: extra.priceOverride } : {}),
});

describe('buildRegisterVariants', () => {
  it('lists the enabled variants in record order with optional skus', () => {
    expect(
      buildRegisterVariants([
        variant('size_s', 1, { sku: 'SHIRT-S' }),
        variant('size_x', 9, { enabled: false }),
        variant('size_m', 4),
      ]),
    ).toEqual([
      { id: 'size_s', quantity: 1, sku: 'SHIRT-S' },
      { id: 'size_m', quantity: 4 },
    ]);
  });

  it('returns nothing for fewer than two enabled variants', () => {
    expect(buildRegisterVariants([])).toBeUndefined();
    expect(buildRegisterVariants([variant('size_m', 4)])).toBeUndefined();
    expect(buildRegisterVariants([variant('size_s', 1, { enabled: false }), variant('size_m', 4)])).toBeUndefined();
  });

  it('keeps an enabled variant with no stock', () => {
    expect(buildRegisterVariants([variant('size_s', 0), variant('size_m', 4)])).toEqual([
      { id: 'size_s', quantity: 0 },
      { id: 'size_m', quantity: 4 },
    ]);
  });

  it("carries each priced variant's own price and none for the others", () => {
    expect(
      buildRegisterVariants([
        variant('size_s', 3),
        variant('size_l', 2, { priceOverride: USD(150) }),
        variant('size_x', 9, { enabled: false, priceOverride: USD(999) }),
      ]),
    ).toEqual([
      { id: 'size_s', quantity: 3 },
      { id: 'size_l', quantity: 2, unitPrice: USD(150) },
    ]);
  });

  it('registers a sole enabled variant that sells at its own price, so the service charges it', () => {
    expect(buildRegisterVariants([variant('only', 4, { priceOverride: USD(4_500) })])).toEqual([
      { id: 'only', quantity: 4, unitPrice: USD(4_500) },
    ]);
    expect(
      buildRegisterVariants([variant('a', 1, { enabled: false, priceOverride: USD(1) }), variant('b', 4)]),
    ).toBeUndefined();
  });
});

describe('tracksVariantStock', () => {
  it('needs two enabled variants', () => {
    expect(tracksVariantStock([variant('size_s', 1), variant('size_m', 1)])).toBe(true);
    expect(tracksVariantStock([variant('size_s', 1), variant('size_m', 1, { enabled: false })])).toBe(false);
    expect(tracksVariantStock([])).toBe(false);
  });
});

describe('sold-out reading', () => {
  const rows = [
    { variantId: 'size_s', soldOut: true },
    { variantId: 'size_m', soldOut: false },
  ];

  it('collects the sizes the service reports sold out', () => {
    expect([...soldOutVariantIds(rows)]).toEqual(['size_s']);
    expect(soldOutVariantIds(undefined).size).toBe(0);
    expect(soldOutVariantIds(null).size).toBe(0);
  });

  it('takes no size as sold out from a held listing, whose flags count held units', () => {
    expect([...listingSoldOutVariantIds({ state: 'available', variants: rows })]).toEqual(['size_s']);
    expect([...listingSoldOutVariantIds({ state: 'sold', variants: rows })]).toEqual(['size_s']);
    expect(listingSoldOutVariantIds({ state: 'reserved', variants: rows }).size).toBe(0);
    expect(listingSoldOutVariantIds(null).size).toBe(0);
  });

  it('treats a size as sold out from the service or from a zero record quantity', () => {
    const sold = soldOutVariantIds(rows);
    expect(isVariantSoldOut(variant('size_s', 3), sold)).toBe(true);
    expect(isVariantSoldOut(variant('size_m', 3), sold)).toBe(false);
    expect(isVariantSoldOut(variant('size_m', 0), sold)).toBe(true);
  });

  it('reads the listing sold out only when every offered size is', () => {
    const variants = [variant('size_s', 3), variant('size_m', 3), variant('size_x', 3, { enabled: false })];
    expect(everyOfferedVariantSoldOut(variants, new Set(['size_s']))).toBe(false);
    expect(everyOfferedVariantSoldOut(variants, new Set(['size_s', 'size_m']))).toBe(true);
    expect(everyOfferedVariantSoldOut([], new Set())).toBe(false);
  });

  it('picks the first size a buyer can choose', () => {
    const variants = [variant('size_s', 3), variant('size_m', 3), variant('size_l', 3, { enabled: false })];
    expect(firstAvailableVariantId(variants, new Set(['size_s']))).toBe('size_m');
    expect(firstAvailableVariantId(variants, new Set(['size_s', 'size_m']))).toBeUndefined();
  });

  it('reads a projection sold out from state, quantity or every size', () => {
    expect(projectionReadsSoldOut({ state: 'sold' })).toBe(true);
    expect(projectionReadsSoldOut({ state: 'available', availableQuantity: 0 })).toBe(true);
    expect(projectionReadsSoldOut({ state: 'available', availableQuantity: 4, variants: rows })).toBe(false);
    expect(
      projectionReadsSoldOut({
        state: 'available',
        availableQuantity: 4,
        variants: rows.map((row) => ({ ...row, soldOut: true })),
      }),
    ).toBe(true);
  });

  it('keeps a held listing reading as held even when every size has no free stock', () => {
    expect(
      projectionReadsSoldOut({
        state: 'reserved',
        availableQuantity: 0,
        variants: rows.map((row) => ({ ...row, soldOut: true })),
      }),
    ).toBe(false);
  });
});

describe('made-to-order stock', () => {
  it('names the made-to-order sizes, or every size of a one-variant listing', () => {
    const sizes = [variant('size_s', 0), variant('size_m', 0)];
    expect(
      madeToOrderVariantIds(
        {
          state: 'available',
          madeToOrder: true,
          variants: [
            { variantId: 'size_s', soldOut: true },
            { variantId: 'size_m', soldOut: false, madeToOrder: true },
          ],
        },
        sizes,
      ),
    ).toEqual(new Set(['size_m']));
    expect(madeToOrderVariantIds({ state: 'available', madeToOrder: true }, [variant('only', 1)])).toEqual(
      new Set(['only']),
    );
    expect(madeToOrderVariantIds({ state: 'available' }, sizes).size).toBe(0);
    expect(madeToOrderVariantIds(null, sizes).size).toBe(0);
  });

  it('never reads a made-to-order size or listing as sold out, whatever the record says', () => {
    const made = new Set(['size_m']);
    expect(isVariantSoldOut(variant('size_m', 0), new Set(), made)).toBe(false);
    expect(isVariantSoldOut(variant('size_s', 0), new Set(), made)).toBe(true);
    expect(everyOfferedVariantSoldOut([variant('size_s', 0), variant('size_m', 0)], new Set(['size_s']), made)).toBe(
      false,
    );
    expect(firstAvailableVariantId([variant('size_s', 0), variant('size_m', 0)], new Set(), made)).toBe('size_m');
    expect(projectionReadsSoldOut({ state: 'available', availableQuantity: 0, madeToOrder: true })).toBe(false);
    expect(projectionReadsSoldOut({ state: 'available', availableQuantity: 0 })).toBe(true);
  });

  it('flags a missing variant only when explicit per-size rows are present', () => {
    expect(isVariantMissingFromAvailability('variant_01', null)).toBe(false);
    expect(isVariantMissingFromAvailability('variant_01', undefined)).toBe(false);
    // Implicit single-variant listing omits rows (or uses an empty array).
    expect(isVariantMissingFromAvailability('variant_01', {})).toBe(false);
    expect(isVariantMissingFromAvailability('variant_01', { variants: [] })).toBe(false);
    expect(
      isVariantMissingFromAvailability('variant_01', {
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      }),
    ).toBe(true);
    expect(
      isVariantMissingFromAvailability('variant_02', {
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      }),
    ).toBe(false);

    const three = [{ id: 'variant_01' }, { id: 'variant_02' }, { id: 'variant_03' }];
    expect(missingAvailabilityVariantIds(three, null)).toEqual(new Set());
    expect(missingAvailabilityVariantIds(three, {})).toEqual(new Set());
    expect(missingAvailabilityVariantIds(three, { variants: [] })).toEqual(new Set());
    expect(
      missingAvailabilityVariantIds(three, {
        variants: [
          { variantId: 'variant_02', soldOut: false },
          { variantId: 'variant_03', soldOut: false },
        ],
      }),
    ).toEqual(new Set(['variant_01']));
  });

  it('fingerprints variant identity by id, trimmed SKU, and normalized options to detect reused positional IDs', () => {
    // Reordered option keys and whitespace produce the same fingerprint.
    expect(variantIdentityKey({ id: 'variant_1', sku: ' SKU-S ', options: { size: 'S', color: 'Blue' } })).toBe(
      variantIdentityKey({ id: 'variant_1', sku: 'SKU-S', options: { color: 'Blue', size: 'S' } }),
    );

    // Reusing variant_1 for a different option value or SKU changes the fingerprint.
    expect(variantIdentityKey({ id: 'variant_1', options: { size: 'S' } })).not.toBe(
      variantIdentityKey({ id: 'variant_1', options: { size: 'M' } }),
    );
    expect(variantIdentityKey({ id: 'variant_1', sku: 'SKU-S', options: {} })).not.toBe(
      variantIdentityKey({ id: 'variant_1', sku: 'SKU-M', options: {} }),
    );

    // Implicit single-variant listings with empty options and no SKU remain stable across restocks.
    expect(variantIdentityKey({ id: 'variant_1', options: {} })).toBe(
      variantIdentityKey({ id: 'variant_1', sku: undefined, options: {} }),
    );
  });

  it('derives display details and flags cart lines whose captured variant identity no longer matches', () => {
    const small = { id: 'variant_1', sku: 'TEE-S', options: { size: 'S' }, quantity: 2, enabled: true };
    const mediumReusingId = { id: 'variant_1', sku: 'TEE-M', options: { size: 'M' }, quantity: 2, enabled: true };
    const large = { id: 'variant_2', sku: 'TEE-L', options: { size: 'L' }, quantity: 2, enabled: true };

    expect(variantDisplayDetails(small)).toEqual(['S']);
    expect(variantDisplayDetails({ sku: ' SKU-ONLY ', options: {} })).toEqual(['SKU-ONLY']);
    expect(variantDisplayDetails({ options: {} })).toEqual([]);

    const smallIdentity = variantIdentityKey(small);

    // Matching identity across a restock stays valid.
    expect(
      cartItemVariantNeedsReselection({
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        listing: { record: { variants: [{ ...small, quantity: 5 }, large] } },
      }),
    ).toBe(false);

    // Positional ID reuse (M shifted into variant_1) is flagged as an identity mismatch.
    expect(
      cartItemHasVariantIdentityMismatch({
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        listing: { record: { variants: [mediumReusingId, large] } },
      }),
    ).toBe(true);
    expect(
      cartItemVariantNeedsReselection({
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        listing: { record: { variants: [mediumReusingId, large] } },
      }),
    ).toBe(true);

    // Disabled or removed variant with a captured identity is flagged.
    expect(
      cartItemVariantNeedsReselection({
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        listing: { record: { variants: [{ ...small, enabled: false }, large] } },
      }),
    ).toBe(true);

    // Accepted offer lines remain fixed at their server award.
    expect(
      cartItemVariantNeedsReselection({
        variantId: 'variant_1',
        variantIdentity: smallIdentity,
        pricingSource: 'offer',
        listing: { record: { variants: [mediumReusingId, large] } },
      }),
    ).toBe(false);

    // Unidentified legacy sentinel stays flagged even if the same variant ID comes back as a new enabled option.
    const xlReusingId = { id: 'variant_3', sku: 'TEE-XL', options: { size: 'XL' }, quantity: 2, enabled: true };
    expect(
      cartItemHasVariantIdentityMismatch({
        variantId: 'variant_3',
        variantIdentity: UNIDENTIFIED_VARIANT_IDENTITY,
        listing: { record: { variants: [xlReusingId] } },
      }),
    ).toBe(true);
    expect(
      cartItemVariantNeedsReselection({
        variantId: 'variant_3',
        variantIdentity: UNIDENTIFIED_VARIANT_IDENTITY,
        listing: { record: { variants: [xlReusingId] } },
      }),
    ).toBe(true);
  });
});
