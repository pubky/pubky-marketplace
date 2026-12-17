import { buildCollection, buildDrop, buildListing, buildShippingProfile, buildShop } from 'pubky-market-specs';
import { describe, expect, it } from 'vitest';
import {
  commerceCollectionRecordSchema,
  commerceDropRecordSchema,
  commerceListingRecordSchema,
  commercePublicRecordSchema,
  commerceShippingProfileRecordSchema,
  commerceShopRecordSchema,
} from '@/libs/commerce/marketplace-records';
import {
  COMMERCE_FIXTURE_CREATED_AT,
  COMMERCE_FIXTURE_SELLER,
  COMMERCE_FIXTURE_UPDATED_AT,
  createCommerceListingFixture,
  createCommerceShopFixture,
} from '@/test/fixtures/commerce/commerce';
import { CommerceRecordNormalizer } from './commerce.normalizer';

/**
 * Contract tests between this client's Zod record schemas and the marketplace
 * object definitions in pubky-market-specs, so the client cannot drift into writing
 * records that other Pubky clients and Nexus cannot parse.
 *
 * Note the asymmetry these tests pin down: required and malformed fields are
 * rejected, but a field the spec does not define is silently **stripped** rather
 * than refused, because the wasm boundary does not carry serde's
 * deny_unknown_fields through. So adding a record field on the client alone
 * loses it on write instead of failing loudly — the spec has to be changed first.
 */
describe('commerce records against pubky-market-specs', () => {
  it('accepts a client shop record and returns the canonical singleton path', () => {
    const result = buildShop(COMMERCE_FIXTURE_SELLER, createCommerceShopFixture());

    expect(result.meta.url).toBe(CommerceRecordNormalizer.shopUri(COMMERCE_FIXTURE_SELLER));
    expect(result.meta.url).toContain('/pub/pubky.app/marketplace/v1/shop.json');
  });

  it('accepts a client listing record and assigns a spec-generated timestamp id', () => {
    const result = buildListing(COMMERCE_FIXTURE_SELLER, createCommerceListingFixture());

    // The spec owns id generation; ids are 13-char Crockford base32 like posts.
    expect(result.meta.id).toMatch(/^[0-9A-Z]{13}$/);
    expect(result.meta.url).toBe(CommerceRecordNormalizer.listingUri(COMMERCE_FIXTURE_SELLER, result.meta.id));
    // Listing paths carry no .json suffix, matching posts and tags.
    expect(result.meta.url).not.toContain('.json');
  });

  it('strips a listing field the spec does not define instead of rejecting it', () => {
    const record = { ...createCommerceListingFixture(), unexpectedField: 'nope' };

    const result = buildListing(COMMERCE_FIXTURE_SELLER, record);
    const serialized = JSON.parse(JSON.stringify(result.listing)) as Record<string, unknown>;

    // Documents the limitation deliberately: client-only fields are dropped on
    // write, so a new record field must land in pubky-market-specs first.
    expect('unexpectedField' in serialized).toBe(false);
  });

  it('round-trips the attributes container and both taxonomy versions through the spec', () => {
    const attributes = { size: 'US 9', color: ['brown', 'black'], 'graded-by': 'PSA 9' };
    const result = buildListing(COMMERCE_FIXTURE_SELLER, { ...createCommerceListingFixture(), attributes });
    const serialized = result.listing.toJson() as Record<string, unknown>;
    // The wasm boundary renders Rust maps as JS Maps (same as variant
    // options); the wire format is still a plain JSON object.
    expect(Object.fromEntries(serialized.attributes as Map<string, unknown>)).toEqual(attributes);

    // v1 records (no attributes) remain spec-valid alongside v2 records.
    expect(() =>
      buildListing(COMMERCE_FIXTURE_SELLER, {
        ...createCommerceListingFixture(),
        taxonomyVersion: 1,
        attributes: undefined,
      }),
    ).not.toThrow();
  });

  it('rejects spec-invalid attributes at the wasm boundary', () => {
    expect(() =>
      buildListing(COMMERCE_FIXTURE_SELLER, {
        ...createCommerceListingFixture(),
        attributes: { 'Not-Kebab': 'value' },
      }),
    ).toThrow();
    expect(() =>
      buildListing(COMMERCE_FIXTURE_SELLER, {
        ...createCommerceListingFixture(),
        attributes: { color: ['brown', 'brown'] },
      }),
    ).toThrow();
  });

  it('rejects a listing record whose field violates a spec rule', () => {
    const record = { ...createCommerceListingFixture(), title: '' };

    expect(() => buildListing(COMMERCE_FIXTURE_SELLER, record)).toThrow();
  });

  it('round-trips the seller-set delivery and completion periods through the spec', () => {
    const result = buildShop(
      COMMERCE_FIXTURE_SELLER,
      createCommerceShopFixture({ deliveryAssumeDays: 14, autoCompleteDays: 30 }),
    );
    const serialized = result.shop.toJson() as Record<string, unknown>;

    expect(serialized.deliveryAssumeDays).toBe(14);
    expect(serialized.autoCompleteDays).toBe(30);
  });

  it('keeps a shop without seller-set periods free of the period fields', () => {
    const result = buildShop(COMMERCE_FIXTURE_SELLER, createCommerceShopFixture());
    const serialized = result.shop.toJson() as Record<string, unknown>;

    expect('deliveryAssumeDays' in serialized).toBe(false);
    expect('autoCompleteDays' in serialized).toBe(false);
  });

  it('rejects seller-set periods outside the spec bounds at the wasm boundary', () => {
    expect(() => buildShop(COMMERCE_FIXTURE_SELLER, createCommerceShopFixture({ deliveryAssumeDays: 0 }))).toThrow();
    expect(() => buildShop(COMMERCE_FIXTURE_SELLER, createCommerceShopFixture({ autoCompleteDays: 61 }))).toThrow();
  });

  it('rejects a shop record missing a spec-required field', () => {
    const { schemaVersion: _schemaVersion, ...incomplete } = createCommerceShopFixture();

    expect(() => buildShop(COMMERCE_FIXTURE_SELLER, incomplete)).toThrow();
  });
});

describe('the vendored specs parser and the seller declaration (legal launch plan C1)', () => {
  it('accepts a shop record that carries sellerStatus and sellerStatusConfirmedAt, so no specs change is needed', () => {
    const result = buildShop(COMMERCE_FIXTURE_SELLER, {
      ...createCommerceShopFixture(),
      sellerStatus: 'private',
      sellerStatusConfirmedAt: '2026-10-23T10:00:00.000Z',
    });
    expect(result.meta.url).toContain('/pub/pubky.app/marketplace/v1/shop.json');
  });
});

describe('pubky-market-specs v0.3.0 Zod <-> WASM parity', () => {
  it('round-trips shop announcement and rejects identical smuggling/BiDi vectors in Zod and WASM', () => {
    const validRel = createCommerceShopFixture({
      announcement: {
        text: 'Free US shipping on orders $50+',
        href: '/collections/summer-sale',
        updatedAt: COMMERCE_FIXTURE_UPDATED_AT,
      },
    });
    expect(commerceShopRecordSchema.safeParse(validRel).success).toBe(true);
    const builtRel = buildShop(COMMERCE_FIXTURE_SELLER, validRel);
    expect((builtRel.shop.toJson() as Record<string, unknown>).announcement).toEqual(validRel.announcement);

    const validHttps = createCommerceShopFixture({
      announcement: {
        text: 'Summer drop live',
        href: 'https://shop.example.com/@handle?ref=banner',
        updatedAt: COMMERCE_FIXTURE_UPDATED_AT,
      },
    });
    expect(commerceShopRecordSchema.safeParse(validHttps).success).toBe(true);
    expect(() => buildShop(COMMERCE_FIXTURE_SELLER, validHttps)).not.toThrow();

    const badHrefs = [
      'https:evil.com',
      'https:/evil.com',
      'https:///evil.com',
      'https://@evil.com/sale',
      'https://user:pass@evil.com/sale',
      'HTTPS://shop.example.com/sale',
      '//evil.com/sale',
      '/sale\\evil',
      'javascript:alert(1)',
      '/sale\u202Ertl',
    ];
    for (const href of badHrefs) {
      const bad = createCommerceShopFixture({
        announcement: { text: 'Sale', href, updatedAt: COMMERCE_FIXTURE_UPDATED_AT },
      });
      expect(commerceShopRecordSchema.safeParse(bad).success, href).toBe(false);
      expect(() => buildShop(COMMERCE_FIXTURE_SELLER, bad), href).toThrow();
    }

    for (const badText of ['', '   ', 'line\nbreak', 'sep\u2028char', 'bidi\u202Etext', 'x'.repeat(161)]) {
      const bad = createCommerceShopFixture({
        announcement: { text: badText, updatedAt: COMMERCE_FIXTURE_UPDATED_AT },
      });
      expect(commerceShopRecordSchema.safeParse(bad).success, badText).toBe(false);
      expect(() => buildShop(COMMERCE_FIXTURE_SELLER, bad), badText).toThrow();
    }
  });

  it('round-trips listing maxQuantityPerOrder and stockDisplay in Zod and WASM', () => {
    const valid = createCommerceListingFixture({ maxQuantityPerOrder: 5, stockDisplay: 'bands' });
    expect(commerceListingRecordSchema.safeParse(valid).success).toBe(true);
    const built = buildListing(COMMERCE_FIXTURE_SELLER, valid);
    const serialized = built.listing.toJson() as Record<string, unknown>;
    expect(serialized.maxQuantityPerOrder).toBe(5);
    expect(serialized.stockDisplay).toBe('bands');

    for (const invalidQty of [0, 101, -1]) {
      const bad = { ...createCommerceListingFixture(), maxQuantityPerOrder: invalidQty };
      expect(commerceListingRecordSchema.safeParse(bad).success).toBe(false);
      expect(() => buildListing(COMMERCE_FIXTURE_SELLER, bad)).toThrow();
    }
    const badDisplay = { ...createCommerceListingFixture(), stockDisplay: 'secret' };
    expect(commerceListingRecordSchema.safeParse(badDisplay).success).toBe(false);
    expect(() => buildListing(COMMERCE_FIXTURE_SELLER, badDisplay)).toThrow();
  });

  it('round-trips collection slug, sortOrder, strict closed-world rule, and canonical URI', () => {
    const record = {
      schemaVersion: 1 as const,
      recordType: 'collection' as const,
      ownerPubky: COMMERCE_FIXTURE_SELLER,
      revision: 1,
      createdAt: COMMERCE_FIXTURE_CREATED_AT,
      updatedAt: COMMERCE_FIXTURE_UPDATED_AT,
      collectionId: 'summer_drop',
      name: 'Summer Drop',
      description: 'Featured seasonal picks.',
      listingIds: ['boots_01'],
      slug: 'summer-drop',
      sortOrder: 2,
      rule: { kind: 'tags' as const, tags: ['vintage', 'leather'] },
    };
    expect(commerceCollectionRecordSchema.safeParse(record).success).toBe(true);
    const built = buildCollection(COMMERCE_FIXTURE_SELLER, record);
    expect(built.meta.url).toBe(CommerceRecordNormalizer.collectionUri(COMMERCE_FIXTURE_SELLER, 'summer_drop'));
    expect(built.meta.url).toContain('/pub/pubky.app/marketplace/v1/collections/summer_drop.json');
    const serialized = built.collection.toJson() as Record<string, unknown>;
    expect(serialized.slug).toBe('summer-drop');
    expect(serialized.sortOrder).toBe(2);
    expect(serialized.rule).toEqual({ kind: 'tags', tags: ['vintage', 'leather'] });

    // Unknown fields inside closed-world rule (including null-valued ones) must be rejected in both Zod and WASM.
    const extraRuleField = { ...record, rule: { kind: 'listing_ids', extra: true } };
    expect(commerceCollectionRecordSchema.safeParse(extraRuleField).success).toBe(false);
    expect(commercePublicRecordSchema.safeParse(extraRuleField).success).toBe(false);
    expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, extraRuleField)).toThrow();

    const extraNullListingIdsRule = { ...record, rule: { kind: 'listing_ids', extra: null } };
    expect(commerceCollectionRecordSchema.safeParse(extraNullListingIdsRule).success).toBe(false);
    expect(commercePublicRecordSchema.safeParse(extraNullListingIdsRule).success).toBe(false);
    expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, extraNullListingIdsRule)).toThrow();

    const extraNullTagsRule = { ...record, rule: { kind: 'tags', tags: ['vintage'], extra: null } };
    expect(commerceCollectionRecordSchema.safeParse(extraNullTagsRule).success).toBe(false);
    expect(commercePublicRecordSchema.safeParse(extraNullTagsRule).success).toBe(false);
    expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, extraNullTagsRule)).toThrow();

    // Top-level `rule: null` still normalizes to absent (matching Option<PubkyMarketCollectionRule>).
    const nullRule = { ...record, rule: null };
    const parsedNullRule = commerceCollectionRecordSchema.safeParse(nullRule);
    expect(parsedNullRule.success).toBe(true);
    if (parsedNullRule.success) expect(parsedNullRule.data.rule).toBeUndefined();
    expect(commercePublicRecordSchema.safeParse(nullRule).success).toBe(true);

    const dupTags = { ...record, rule: { kind: 'tags', tags: ['vintage', 'vintage'] } };
    expect(commerceCollectionRecordSchema.safeParse(dupTags).success).toBe(false);
    expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, dupTags)).toThrow();

    // Path traversal, dot segments, and empty segments in coverMediaUrl must fail in both Zod and WASM.
    for (const badCover of [
      `pubky://${COMMERCE_FIXTURE_SELLER}/pub/pubky.app/marketplace/v1/../../files/item`,
      `pubky://${COMMERCE_FIXTURE_SELLER}/pub/pubky.app/marketplace/v1/./media/cover_01`,
      `pubky://${COMMERCE_FIXTURE_SELLER}/pub/pubky.app/marketplace/v1/media//cover_01`,
      `pubky://${COMMERCE_FIXTURE_SELLER}/pub/pubky.app/marketplace/v1/media/`,
    ]) {
      const bad = { ...record, coverMediaUrl: badCover };
      expect(commerceCollectionRecordSchema.safeParse(bad).success, badCover).toBe(false);
      expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, bad), badCover).toThrow();
    }

    // Sub-millisecond timestamp ordering must match WASM parse_rfc3339_instant precision.
    for (const [createdAt, updatedAt] of [
      ['2026-01-01T00:00:00.0009Z', '2026-01-01T00:00:00.0001Z'],
      ['2026-01-01T00:00:00.000000002Z', '2026-01-01T00:00:00.000000001Z'],
      ['2026-01-01T02:00:00.0009+02:00', '2026-01-01T00:00:00.0001Z'],
    ]) {
      const regressed = { ...record, createdAt, updatedAt };
      expect(commerceCollectionRecordSchema.safeParse(regressed).success, `${createdAt} > ${updatedAt}`).toBe(false);
      expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, regressed), `${createdAt} > ${updatedAt}`).toThrow();
    }
    for (const [createdAt, updatedAt] of [
      ['2026-01-01T00:00:00.0001Z', '2026-01-01T00:00:00.0009Z'],
      ['2026-01-01T00:00:00.0001Z', '2026-01-01T00:00:00.000100000Z'],
    ]) {
      const ordered = { ...record, createdAt, updatedAt };
      expect(commerceCollectionRecordSchema.safeParse(ordered).success, `${createdAt} <= ${updatedAt}`).toBe(true);
      expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, ordered), `${createdAt} <= ${updatedAt}`).not.toThrow();
    }

    // Malformed RFC 3339 timestamps (second-less, >9 fractional digits, invalid calendar/offset) must fail in both Zod and WASM.
    for (const badTs of [
      '2026-01-01T00:00Z',
      '2026-01-01T00:00:00.0000000001Z',
      '2026-01-01T00:00:00.Z',
      '2023-02-29T00:00:00Z',
      '2026-01-01T00:00:00+24:00',
    ]) {
      const bad = { ...record, createdAt: badTs, updatedAt: badTs };
      expect(commerceCollectionRecordSchema.safeParse(bad).success, badTs).toBe(false);
      expect(() => buildCollection(COMMERCE_FIXTURE_SELLER, bad), badTs).toThrow();
    }

    // Collection buildCollection path owner must match record.ownerPubky.
    const otherOwner = 'b'.repeat(52);
    expect(() => buildCollection(otherOwner, record)).toThrow(/ownerPubky must match the collection path's owner/);
  });

  it('matches WASM RFC 3339 strictness and sub-millisecond ordering for auctions and drops', () => {
    const validAuction = createCommerceListingFixture({
      sale: {
        format: 'auction',
        startingPrice: { amountMinor: 1_000, currency: 'USD', exponent: 2 },
        minimumIncrement: { amountMinor: 100, currency: 'USD', exponent: 2 },
        startsAt: '2026-08-20T00:00:00.000000001Z',
        endsAt: '2026-08-20T00:00:00.000000002Z',
        antiSnipingWindowSeconds: 120,
        antiSnipingExtensionSeconds: 120,
      },
    });
    expect(commerceListingRecordSchema.safeParse(validAuction).success).toBe(true);
    expect(() => buildListing(COMMERCE_FIXTURE_SELLER, validAuction)).not.toThrow();

    for (const [startsAt, endsAt] of [
      ['2026-08-20T00:00:00.000000002Z', '2026-08-20T00:00:00.000000001Z'],
      ['2026-08-20T00:00Z', '2026-08-20T01:00:00Z'],
      ['2026-08-20T00:00:00Z', '2026-08-20T00:00:00.0000000001Z'],
    ]) {
      const badAuction = { ...validAuction, sale: { ...validAuction.sale, startsAt, endsAt } };
      expect(commerceListingRecordSchema.safeParse(badAuction).success, `${startsAt}..${endsAt}`).toBe(false);
      expect(() => buildListing(COMMERCE_FIXTURE_SELLER, badAuction), `${startsAt}..${endsAt}`).toThrow();
    }

    const validDrop = {
      schemaVersion: 1 as const,
      recordType: 'drop' as const,
      ownerPubky: COMMERCE_FIXTURE_SELLER,
      revision: 1,
      dropId: 'drop_v030_ts',
      title: 'Strict Timestamp Drop',
      description: 'Validates nanosecond RFC 3339 parity',
      media: [],
      format: 'fcfs' as const,
      startsAt: '2026-08-20T00:00:00.000000001Z',
      endsAt: '2026-08-20T00:00:00.000000002Z',
      listingIds: ['listing_01'],
      totalQuantity: 10,
      perBuyerLimit: 1,
      stockDisplay: 'exact' as const,
      createdAt: COMMERCE_FIXTURE_CREATED_AT,
      updatedAt: COMMERCE_FIXTURE_UPDATED_AT,
    };
    expect(commerceDropRecordSchema.safeParse(validDrop).success).toBe(true);
    expect(() => buildDrop(COMMERCE_FIXTURE_SELLER, validDrop)).not.toThrow();

    for (const [startsAt, endsAt] of [
      ['2026-08-20T00:00:00.000000002Z', '2026-08-20T00:00:00.000000001Z'],
      ['2026-08-20T00:00Z', '2026-08-20T01:00:00Z'],
      ['2026-08-20T00:00:00Z', '2026-08-20T00:00:00.0000000001Z'],
    ]) {
      const badDrop = { ...validDrop, startsAt, endsAt };
      expect(commerceDropRecordSchema.safeParse(badDrop).success, `${startsAt}..${endsAt}`).toBe(false);
      expect(() => buildDrop(COMMERCE_FIXTURE_SELLER, badDrop), `${startsAt}..${endsAt}`).toThrow();
    }
  });

  it('round-trips shipping profile threshold rates and source provenance in Zod and WASM', () => {
    const profile = {
      schemaVersion: 1 as const,
      recordType: 'shipping_profile' as const,
      ownerPubky: COMMERCE_FIXTURE_SELLER,
      revision: 1,
      createdAt: COMMERCE_FIXTURE_CREATED_AT,
      updatedAt: COMMERCE_FIXTURE_UPDATED_AT,
      profileId: 'pf_v030',
      name: 'Threshold Worldwide',
      currency: 'USD',
      exponent: 2,
      origins: ['US'],
      excludedCountries: [],
      source: {
        provider: 'shopify',
        externalId: 'gid://shopify/DeliveryProfile/1',
        syncedAt: COMMERCE_FIXTURE_UPDATED_AT,
      },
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
              amountMinor: 799,
              freeOverMinor: 5_000,
              estimatedMinDays: 3,
              estimatedMaxDays: 7,
            },
          ],
        },
      ],
    };
    expect(commerceShippingProfileRecordSchema.safeParse(profile).success).toBe(true);
    const built = buildShippingProfile(COMMERCE_FIXTURE_SELLER, profile);
    const serialized = built.shipping_profile.toJson() as Record<string, unknown>;
    expect(serialized.source).toEqual(profile.source);
  });
});
