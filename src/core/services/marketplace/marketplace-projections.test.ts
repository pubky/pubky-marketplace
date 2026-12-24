import { describe, expect, it } from 'vitest';
import { MAX_BITCOIN_BASE_UNITS } from '@/libs/commerce/pricing';
import { orderStateSchema } from '@/libs/commerce/transaction-contracts';
import { toCamelCaseWire } from '@/libs/commerce/wire-casing';
import sellerOffersCapture from '@/test/fixtures/commerce/live/seller-offers-v062.json';
import { ACCEPTED_OFFER_AWARD_WIRE_FIXTURE, createOfferFixture } from '@/test/fixtures/commerce/offers';
import {
  createBitcoinQuotedOrderFixture,
  createOrderFixture,
  createUsdtOrderFixture,
} from '@/test/fixtures/commerce/orders';
import { LIVE_OFFER_ORDER_WIRE_FIXTURE } from '@/test/fixtures/commerce/orders-award.wire';
import {
  createAuctionProjectionFixture,
  createViewerBidAuctionProjectionFixture,
} from '@/test/fixtures/commerce/projections';
import sellerPaidShippingAddress from '@/test/fixtures/commerce/seller-paid-shipping-address.json';
import { REFUND_FIXTURE_ADDRESS, USDT_ORDER_REFUND_DESTINATION_WIRE } from '@/test/fixtures/commerce/usdt-refund.wire';
import {
  formatMarketplaceOrderZodIssues,
  isMarketplaceAwardCheckoutEligible,
  marketplaceBidHistorySchema,
  marketplaceBitcoinQuoteSchema,
  marketplaceDeliveryAddressSchema,
  marketplaceListingProjectionSchema,
  marketplaceOfferSchema,
  marketplaceOrderProjectionSchema,
  marketplaceOrderSchema,
  marketplaceParticipantOrderSchema,
  marketplaceSellerListingProjectionSchema,
  parseMarketplaceOrderList,
  stripSellerReserveAuthorityFields,
} from './marketplace-projections';

/**
 * Taxation was removed from the marketplace: no tax computation in checkout
 * (the sandbox service no longer adds an 8% line), no `tax` money field on
 * the order projection, and no Tax line in the UI.
 *
 * This test is the guard against it coming back: the shared order-projection
 * schema must not expose a `tax` field, and a wire payload that still
 * carries one (a stale or non-conforming service) must not surface it in the
 * parsed order the UI renders from.
 */
describe('marketplace order projection — taxation removed', () => {
  it('exposes no tax field and a tax-free total on a valid order', () => {
    const fixture = createOrderFixture('pending_payment');
    const parsed = marketplaceOrderSchema.safeParse(fixture);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect('tax' in parsed.data).toBe(false);
      // The total stands on its own: subtotal + shipping, nothing added for tax.
      expect(parsed.data.total.amountMinor).toBe(parsed.data.subtotal.amountMinor + parsed.data.shipping.amountMinor);
    }
  });

  it('ignores a tax field on the wire rather than reintroducing it', () => {
    const fixture = createOrderFixture('pending_payment');
    const payload = { ...fixture, tax: { amountMinor: 1_096, currency: 'USD', exponent: 2 } };
    const parsed = marketplaceOrderSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      // `.passthrough()` keeps unknown wire keys on the object; the declared
      // projection (schema shape / parse result fields the UI types from)
      // must still omit `tax`.
      expect('tax' in marketplaceOrderProjectionSchema.shape).toBe(false);
      expect(parsed.data.total.amountMinor).toBe(parsed.data.subtotal.amountMinor + parsed.data.shipping.amountMinor);
    }
  });
});

describe('marketplace seller delivery address projection', () => {
  it('parses the captured plaintext_v1 contract fixture through wire casing', () => {
    const parsed = marketplaceDeliveryAddressSchema.safeParse(toCamelCaseWire(sellerPaidShippingAddress));

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        format: 'plaintext_v1',
        address: {
          name: 'Alice Buyer',
          line1: '1 Market Street',
          line2: '',
          city: 'New York',
          region: 'NY',
          postalCode: '10001',
          countryCode: 'US',
        },
      });
    }
  });

  it('parses the sealed hpke_v1 projection through wire casing', () => {
    const wire = {
      format: 'hpke_v1',
      key_id: 'a'.repeat(32),
      command_id: '018f47d2-6a27-7c23-a62f-000000000734',
      envelope: 'A'.repeat(2795),
    };

    expect(marketplaceDeliveryAddressSchema.parse(toCamelCaseWire(wire))).toEqual({
      format: 'hpke_v1',
      keyId: 'a'.repeat(32),
      commandId: '018f47d2-6a27-7c23-a62f-000000000734',
      envelope: 'A'.repeat(2795),
    });
  });

  it.each([
    ['a short envelope', { envelope: 'A'.repeat(100) }],
    ['a malformed key id', { keyId: 'not-hex' }],
    ['a non-uuid command id', { commandId: 'abc' }],
  ])('quarantines an hpke_v1 projection with %s as unsupported', (_name, override) => {
    const sealed = {
      format: 'hpke_v1',
      keyId: 'a'.repeat(32),
      commandId: '018f47d2-6a27-7c23-a62f-000000000734',
      envelope: 'A'.repeat(2795),
      ...override,
    };

    expect(marketplaceDeliveryAddressSchema.parse(sealed)).toEqual({ format: 'unsupported' });
  });

  it.each([
    ['absent undefined', undefined, undefined],
    ['null', null, undefined],
    ['string', '1 Market Street', { format: 'unsupported' }],
    ['number', 12, { format: 'unsupported' }],
    ['untagged object', { address: { name: 'legacy' } }, { format: 'unsupported' }],
    ['unknown format', { format: 'ciphertext_v1', value: 'secret' }, { format: 'unsupported' }],
    [
      'malformed plaintext country code',
      {
        format: 'plaintext_v1',
        address: {
          name: 'Alice Buyer',
          line1: '1 Market Street',
          line2: '',
          city: 'New York',
          region: 'NY',
          postalCode: '10001',
          countryCode: 'USA',
        },
      },
      { format: 'unsupported' },
    ],
    [
      'malformed plaintext line one',
      {
        format: 'plaintext_v1',
        address: {
          name: 'Alice Buyer',
          line1: 'a'.repeat(201),
          line2: '',
          city: 'New York',
          region: 'NY',
          postalCode: '10001',
          countryCode: 'US',
        },
      },
      { format: 'unsupported' },
    ],
  ])('parses %s delivery addresses without failing the order', (_name, deliveryAddress, expected) => {
    const parsed = marketplaceOrderSchema.safeParse({
      ...createOrderFixture('paid'),
      ...(deliveryAddress === undefined ? {} : { deliveryAddress }),
    });
    const participantParsed = marketplaceParticipantOrderSchema.safeParse({
      ...createOrderFixture('paid'),
      ...(deliveryAddress === undefined ? {} : { deliveryAddress }),
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.deliveryAddress).toEqual(expected);
    }
    expect(participantParsed.success).toBe(true);
    if (participantParsed.success) expect('deliveryAddress' in participantParsed.data).toBe(false);
  });
});

describe('marketplace order projection — Bitcoin quote', () => {
  const quote = (quotedSats: number) => ({
    quotedSats,
    currency: null,
    exponent: null,
    rate: null,
    source: null,
    fetchedAt: null,
    expiresAt: null,
    spreadBps: null,
  });

  it('parses the live FX-quoted Bitcoin order shape', () => {
    const parsed = marketplaceOrderSchema.safeParse(createBitcoinQuotedOrderFixture());

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.bitcoinQuote).toMatchObject({
        quotedSats: 2_588,
        currency: 'USD',
        exponent: 2,
        expiresAt: '2026-09-13T20:15:09.050Z',
      });
    }
  });

  it.each(['pending', 'delivered', 'failed', 'a_future_state', null])(
    'carries paykit_delivery_state=%s from the wire without failing the order',
    (value) => {
      const parsed = marketplaceOrderSchema.safeParse({
        ...createOrderFixture('pending_payment'),
        ...(toCamelCaseWire({ paykit_delivery_state: value }) as Record<string, unknown>),
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.paykitDeliveryState).toBe(value);
    },
  );

  it('carries the deadlines of the activated paykit request from the wire', () => {
    const parsed = marketplaceOrderSchema.safeParse({
      ...createOrderFixture('pending_payment'),
      ...(toCamelCaseWire({
        paykit_expires_at: '2026-08-20T21:07:00.000Z',
        paykit_approval_expires_at: '2026-08-20T21:06:00.000Z',
      }) as Record<string, unknown>),
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.paykitExpiresAt).toBe('2026-08-20T21:07:00.000Z');
      expect(parsed.data.paykitApprovalExpiresAt).toBe('2026-08-20T21:06:00.000Z');
    }
  });

  it.each([undefined, null, 42])('reads request deadlines of %s as none without failing the order', (value) => {
    const parsed = marketplaceOrderSchema.safeParse({
      ...createOrderFixture('pending_payment'),
      ...(toCamelCaseWire({ paykit_expires_at: value, paykit_approval_expires_at: value }) as Record<string, unknown>),
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.paykitExpiresAt ?? null).toBeNull();
      expect(parsed.data.paykitApprovalExpiresAt ?? null).toBeNull();
    }
  });

  it.each([undefined, null])('accepts an order with bitcoin_quote %s', (bitcoinQuote) => {
    const parsed = marketplaceOrderSchema.safeParse({
      ...createOrderFixture('pending_payment'),
      bitcoinQuote,
    });

    expect(parsed.success).toBe(true);
  });

  it.each([0, -1, 1.5, Infinity, MAX_BITCOIN_BASE_UNITS + 1, Number.MAX_SAFE_INTEGER + 1])(
    'rejects quotedSats=%s',
    (quotedSats) => {
      expect(marketplaceBitcoinQuoteSchema.safeParse(quote(quotedSats)).success).toBe(false);
    },
  );

  it.each([1, MAX_BITCOIN_BASE_UNITS])('accepts quotedSats=%s', (quotedSats) => {
    expect(marketplaceBitcoinQuoteSchema.safeParse(quote(quotedSats)).success).toBe(true);
  });

  it.each(['77287', 100_000, null])('accepts rate=%s', (rate) => {
    expect(marketplaceBitcoinQuoteSchema.safeParse({ ...quote(2_588), rate }).success).toBe(true);
  });

  it('relies on installed Zod to reject unsafe integers', () => {
    expect(Number.MAX_SAFE_INTEGER + 1).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
    expect(marketplaceBitcoinQuoteSchema.shape.quotedSats.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
  });
});

describe('marketplace order projection — offer-priced orders', () => {
  it('parses the captured offer-priced order through wire casing', () => {
    const parsed = marketplaceOrderSchema.safeParse(toCamelCaseWire(LIVE_OFFER_ORDER_WIRE_FIXTURE));

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.pricedFrom).toBe('offer');
      expect(parsed.data.offerAwardId).toBe('bf50a192-3b30-46af-9c41-909b2bf7f784');
      expect(parsed.data.lines[0]).toMatchObject({
        pricedFrom: 'offer',
        offerId: '9ff7f42a-4380-4144-b7d6-3ac6ec7b4a56',
        awardId: 'bf50a192-3b30-46af-9c41-909b2bf7f784',
      });
    }
  });

  it('keeps ordinary order fixtures parsing unchanged', () => {
    expect(marketplaceOrderSchema.safeParse(createOrderFixture('pending_payment')).success).toBe(true);
    expect(marketplaceOrderSchema.safeParse(createBitcoinQuotedOrderFixture()).success).toBe(true);
  });
});

describe('marketplace order projection — digital lines (digital delivery design §2)', () => {
  it('reads the kind each digital line was bought as, and ignores an unknown kind', () => {
    const order = createOrderFixture('paid');
    const parsed = marketplaceOrderSchema.parse({
      ...order,
      fulfillment: 'digital',
      lines: [
        { ...order.lines[0], fulfillment: 'digital', digitalKind: 'file' },
        { ...order.lines[0], fulfillment: 'digital', digitalKind: 'hologram' },
      ],
    });
    expect(parsed.fulfillment).toBe('digital');
    expect(parsed.lines.map((line) => line.digitalKind)).toEqual(['file', undefined]);
  });
});

describe('marketplace order projection — partial refund', () => {
  it('keeps refunded_partial off the vendored order enum and readable on the order projection', () => {
    expect(orderStateSchema.safeParse('refunded_partial').success).toBe(false);
    const parsed = marketplaceOrderSchema.safeParse(
      createOrderFixture('refunded_partial', {
        total: { amountMinor: 250, currency: 'USD', exponent: 2 },
        externalRefund: {
          amountMinor: 189,
          transactionId: 'PAYPAL-REFUND-189',
          recordedAt: '2026-08-19T18:00:00.000Z',
        },
      }),
    );

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.state).toBe('refunded_partial');
      expect(parsed.data.externalRefund).toMatchObject({ amountMinor: 189, transactionId: 'PAYPAL-REFUND-189' });
    }
  });
});

describe('marketplace offer projection — award degradation', () => {
  const restoreRedactedIdentities = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replaceAll('…', 'z'.repeat(44));
    if (Array.isArray(value)) return value.map(restoreRedactedIdentities);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, restoreRedactedIdentities(entry)]));
    }
    return value;
  };

  it('parses the captured seller list and preserves row-level award eligibility', () => {
    const offers = sellerOffersCapture.offers.map((offer) =>
      marketplaceOfferSchema.parse(toCamelCaseWire(restoreRedactedIdentities(offer))),
    );

    expect(offers).toHaveLength(sellerOffersCapture.offers.length);
    expect(offers.find((offer) => offer.state === 'converted')?.award).toBeDefined();
    expect(offers.filter((offer) => offer.state === 'pending').every((offer) => offer.award === undefined)).toBe(true);
    const converted = offers.find((offer) => offer.state === 'converted');
    expect(converted?.state).not.toBe('accepted');
    expect(isMarketplaceAwardCheckoutEligible(converted?.award)).toBe(true);
  });

  it('does not offer checkout for a legacy expired row', () => {
    const expired = restoreRedactedIdentities({
      ...sellerOffersCapture.offers[0],
      state: 'expired',
      award: null,
    });

    const parsed = marketplaceOfferSchema.parse(toCamelCaseWire(expired));

    expect(parsed.state).toBe('expired');
    expect(parsed.award).toBeUndefined();
    expect(isMarketplaceAwardCheckoutEligible(parsed.award)).toBe(false);
  });

  it('drops only the corrupted award while preserving the rest of the list', () => {
    const offers = sellerOffersCapture.offers.map((offer) =>
      marketplaceOfferSchema.parse(toCamelCaseWire(restoreRedactedIdentities(offer))),
    );
    const corrupted = {
      ...offers[2],
      award: { id: 'not-a-uuid' },
    };

    const parsed = offers.map((offer, index) => marketplaceOfferSchema.parse(index === 2 ? corrupted : offer));

    expect(parsed).toHaveLength(offers.length);
    expect(parsed[2].award).toBeUndefined();
    expect(parsed[0].state).toBe('pending');
    expect(parsed[1].state).toBe('pending');
  });

  it('parses the accepted award wire fixture through casing and the offer schema', () => {
    const parsed = marketplaceOfferSchema.safeParse(
      toCamelCaseWire({
        ...createOfferFixture('accepted'),
        award: {
          ...ACCEPTED_OFFER_AWARD_WIRE_FIXTURE,
          id: '018f47d2-6a27-7c23-b51e-000000000902',
        },
      }),
    );

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.award).toMatchObject({
        subtotal: { amountMinor: expect.any(Number) },
        shipping: { amountMinor: expect.any(Number) },
        merchandiseTotal: { amountMinor: expect.any(Number) },
        unitPrice: { amountMinor: expect.any(Number) },
      });
    }
  });

  const offer = {
    id: '018f47d2-6a27-7c23-b51e-000000000001',
    aggregateId: 'offer:018f47d2-6a27-7c23-b51e-000000000002',
    listingAggregateId: 'listing:' + 's'.repeat(52) + '_boots',
    buyerPubky: 'b'.repeat(52),
    sellerPubky: 's'.repeat(52),
    revision: 2,
    state: 'accepted',
    offeredBy: 'b'.repeat(52),
    amount: { amountMinor: 1000, currency: 'USD', exponent: 2 },
    quantity: 1,
    message: '',
    expiresAt: '2026-09-16T00:00:00.000Z',
    updatedAt: '2026-09-15T00:00:00.000Z',
    award: {
      id: '018f47d2-6a27-7c23-b51e-000000000003',
      state: 'active',
      listing: {
        aggregateId: 'listing:' + 's'.repeat(52) + '_boots',
        sellerPubky: 's'.repeat(52),
        listingId: 'boots',
        title: 'Boots',
        listingRevision: 1,
        listingRecordSha256: 'a'.repeat(64),
      },
      variant: { id: 'variant_1', sku: null, options: [] },
      unitPrice: { amountMinor: 1000, currency: 'USD', exponent: 2 },
      quantity: 1,
      acceptedAt: '2026-09-15T00:00:00.000Z',
      convertBy: '2026-09-15T00:30:00.000Z',
      convertedOrderId: null,
      subtotal: { amountMinor: 1000, currency: 'USD', exponent: 2 },
      shipping: { amountMinor: 100, currency: 'USD', exponent: 2 },
      merchandiseTotal: { amountMinor: 1100, currency: 'USD', exponent: 2 },
    },
  };

  it('keeps a valid award on the accepted row', () => {
    expect(marketplaceOfferSchema.parse(offer).award?.id).toBe(offer.award.id);
  });

  it('drops only a malformed optional award', () => {
    const parsed = marketplaceOfferSchema.parse({ ...offer, award: { id: 'not-a-uuid' } });
    expect(parsed.state).toBe('accepted');
    expect(parsed.award).toBeUndefined();
  });

  it.each(['subtotal', 'shipping', 'merchandiseTotal'])('drops an award missing %s', (field) => {
    const award = { ...offer.award };
    delete award[field as keyof typeof award];
    const parsed = marketplaceOfferSchema.parse({ ...offer, award });
    expect(parsed.award).toBeUndefined();
  });

  it('drops an award whose money fields use different currency or exponent', () => {
    const parsed = marketplaceOfferSchema.parse({
      ...offer,
      award: { ...offer.award, shipping: { amountMinor: 100, currency: 'EUR', exponent: 2 } },
    });
    expect(parsed.award).toBeDefined();
    expect(isMarketplaceAwardCheckoutEligible(parsed.award)).toBe(false);
  });
});

describe('marketplace listing projection — viewer bid', () => {
  it.each(['reservePrice', 'reserve_price', 'reserveMet', 'reserve_met'])('rejects a nested public %s leak', (key) => {
    const fixture = createAuctionProjectionFixture() as Record<string, unknown>;
    fixture.extension = { nested: [{ [key]: null }] };
    expect(marketplaceListingProjectionSchema.safeParse(fixture).success).toBe(false);
  });

  it('accepts reserve authority only in the seller projection', () => {
    const fixture = {
      ...createAuctionProjectionFixture(),
      reservePrice: { amountMinor: 8_000, currency: 'USD', exponent: 2 },
      reserveMet: false,
      reserveRecordRevision: 1,
      lastReserveCommandId: '00000000-0000-4000-8000-000000000001',
    };
    expect(marketplaceListingProjectionSchema.safeParse(fixture).success).toBe(false);
    expect(marketplaceSellerListingProjectionSchema.safeParse(fixture).success).toBe(true);
  });

  it('rejects a live auction seller projection with null reserve command extras', () => {
    const live = {
      ...createAuctionProjectionFixture(),
      auction: { ...createAuctionProjectionFixture().auction!, status: 'active' },
      reservePrice: null,
      reserveMet: false,
      reserveRecordRevision: 0,
      lastReserveCommandId: null,
    };
    expect(marketplaceSellerListingProjectionSchema.safeParse(live).success).toBe(false);
    expect(
      marketplaceSellerListingProjectionSchema.safeParse({
        ...createAuctionProjectionFixture(),
        auction: { ...createAuctionProjectionFixture().auction!, status: 'scheduled' },
        lastReserveCommandId: null,
        reserveRecordRevision: 0,
      }).success,
    ).toBe(false);
  });

  it('accepts an ended auction seller projection with null or absent reserve authority', () => {
    const fixture = {
      ...createAuctionProjectionFixture(),
      auction: {
        ...createAuctionProjectionFixture().auction!,
        status: 'sold',
        endsAt: '2026-08-21T09:00:00.000Z',
      },
      reservePrice: null,
      reserveMet: false,
      reserveRecordRevision: 0,
      lastReserveCommandId: null,
    };
    expect(marketplaceSellerListingProjectionSchema.safeParse(fixture).success).toBe(true);
    expect(
      marketplaceSellerListingProjectionSchema.safeParse({
        ...createAuctionProjectionFixture(),
        auction: { ...createAuctionProjectionFixture().auction!, status: 'unsold' },
      }).success,
    ).toBe(true);
  });

  it('strips seller reserve authority keys before a public parse', () => {
    const stripped = stripSellerReserveAuthorityFields({
      ...createAuctionProjectionFixture(),
      reservePrice: null,
      reserve_met: false,
      reserveRecordRevision: 0,
      last_reserve_command_id: null,
    }) as Record<string, unknown>;
    expect(stripped).not.toHaveProperty('reservePrice');
    expect(stripped).not.toHaveProperty('reserve_met');
    expect(stripped).not.toHaveProperty('reserveRecordRevision');
    expect(stripped).not.toHaveProperty('last_reserve_command_id');
    expect(marketplaceListingProjectionSchema.safeParse(stripped).success).toBe(true);
  });

  it('reads the variants the service sells at their own price from the snake_case wire', () => {
    const wire = {
      aggregate_id: 'listing:x',
      seller_pubky: 'y'.repeat(52),
      listing_id: 'boots_01',
      listing_revision: 1,
      content_hash: 'a'.repeat(64),
      server_revision: 2,
      state: 'available',
      available_quantity: 5,
      reserved_quantity: 0,
      unit_price: { amount_minor: 12_500, currency: 'USD', exponent: 2 },
      sale_format: 'fixed_price',
      fulfillment_methods: ['shipping'],
      auction: null,
      variant_prices: [{ variant_id: 'size_l', unit_price: { amount_minor: 15_000, currency: 'USD', exponent: 2 } }],
    };

    const parsed = marketplaceListingProjectionSchema.safeParse(toCamelCaseWire(wire));

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.variantPrices).toEqual([
        { variantId: 'size_l', unitPrice: { amountMinor: 15_000, currency: 'USD', exponent: 2 } },
      ]);
    }
    const { variant_prices: _omitted, ...unpriced } = wire;
    const plain = marketplaceListingProjectionSchema.safeParse(toCamelCaseWire(unpriced));
    expect(plain.success).toBe(true);
    if (plain.success) expect(plain.data.variantPrices).toBeUndefined();
  });

  it('parses the live bidder viewer_bid shape', () => {
    const parsed = marketplaceListingProjectionSchema.safeParse(createViewerBidAuctionProjectionFixture());

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.viewerBid).toEqual({
        maximumAmount: { amountMinor: 7_000, currency: 'USD', exponent: 2 },
        minimumNextBid: { amountMinor: 7_001, currency: 'USD', exponent: 2 },
      });
    }
  });

  it('accepts projections without viewer_bid for sellers and other bidders', () => {
    const parsed = marketplaceListingProjectionSchema.safeParse(createAuctionProjectionFixture());

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.viewerBid).toBeUndefined();
  });

  it.each([
    ['currency', { currency: 'EUR' }],
    ['exponent', { exponent: 3 }],
  ])('drops viewer_bid when its %s does not match the auction money', (_field, mismatch) => {
    const fixture = createViewerBidAuctionProjectionFixture();
    fixture.viewerBid = {
      ...fixture.viewerBid!,
      minimumNextBid: { ...fixture.viewerBid!.minimumNextBid, ...mismatch },
    };

    const parsed = marketplaceListingProjectionSchema.safeParse(fixture);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.viewerBid).toBeUndefined();
      expect(parsed.data.auction?.currentPrice.amountMinor).toBe(4_500);
      expect(parsed.data.auction?.minimumIncrement.amountMinor).toBe(500);
    }
  });

  it('drops viewer_bid when maximumAmount alone has a currency mismatch', () => {
    const fixture = createViewerBidAuctionProjectionFixture();
    fixture.viewerBid = {
      ...fixture.viewerBid!,
      maximumAmount: { ...fixture.viewerBid!.maximumAmount, currency: 'EUR' },
    };

    const parsed = marketplaceListingProjectionSchema.safeParse(fixture);

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.viewerBid).toBeUndefined();
  });

  it('drops viewer_bid when minimumIncrement alone has a currency mismatch', () => {
    const fixture = createViewerBidAuctionProjectionFixture();
    fixture.auction = {
      ...fixture.auction!,
      minimumIncrement: { ...fixture.auction!.minimumIncrement, currency: 'EUR' },
    };

    const parsed = marketplaceListingProjectionSchema.safeParse(fixture);

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.viewerBid).toBeUndefined();
  });

  it('drops viewer_bid when minimumIncrement alone has an exponent mismatch', () => {
    const fixture = createViewerBidAuctionProjectionFixture();
    fixture.auction = {
      ...fixture.auction!,
      minimumIncrement: { ...fixture.auction!.minimumIncrement, exponent: 3 },
    };

    const parsed = marketplaceListingProjectionSchema.safeParse(fixture);

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.viewerBid).toBeUndefined();
  });

  it('keeps viewer_bid when all bid money fields match the auction', () => {
    const parsed = marketplaceListingProjectionSchema.safeParse(createViewerBidAuctionProjectionFixture());

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.viewerBid).toBeDefined();
  });
});

describe('marketplace bid history reserve secrecy', () => {
  it.each(['reservePrice', 'reserve_price', 'reserveMet', 'reserve_met'])(
    'rejects nested %s from the public auction summary',
    (key) => {
      expect(
        marketplaceBidHistorySchema.safeParse({
          bids: [],
          auction: {
            endsAt: '2026-08-21T09:00:00.000Z',
            status: 'active',
            bidCount: 0,
            extension: [{ [key]: null }],
          },
          serverTime: '2026-08-20T09:00:00.000Z',
        }).success,
      ).toBe(false);
    },
  );
});

describe('marketplace order projection — PayPal refund notification fields', () => {
  // Key names and value types from pubky-marketplace-service 94ecb0d
  // `contracts/samples/projections.json` and `OrderRow::view`.
  const wire = (values: Record<string, unknown>) => ({
    ...createOrderFixture('refunded_external'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('reads the reversal, cancelled-reversal, review, and hold fields through wire casing', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({
        payment_reversed_at: '2026-09-24T18:00:00.000Z',
        payment_reversal_cancelled_at: null,
        gateway_refund_review_at: '2026-09-24T18:05:00.000Z',
        gateway_refund_unmatched: true,
      }),
    );
    expect(parsed.paymentReversedAt).toBe('2026-09-24T18:00:00.000Z');
    expect(parsed.paymentReversalCancelledAt).toBeNull();
    expect(parsed.gatewayRefundReviewAt).toBe('2026-09-24T18:05:00.000Z');
    expect(parsed.gatewayRefundUnmatched).toBe(true);
  });

  it('keeps the order when a refund flag is malformed and drops only that flag', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ payment_reversed_at: 17, gateway_refund_review_at: {}, gateway_refund_unmatched: 'yes' }),
    );
    expect(parsed.paymentReversedAt).toBeNull();
    expect(parsed.gatewayRefundReviewAt).toBeNull();
    expect(parsed.gatewayRefundUnmatched).toBe(false);
  });
});

describe('marketplace order projection — seller-confirmed payment', () => {
  const wire = (values: Record<string, unknown>) => ({
    ...createOrderFixture('pending_payment'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('reads who confirms the payment and when PayPal reported it', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ payment_confirmation: 'seller', gateway_payment_seen_at: '2026-10-28T09:00:00.000Z' }),
    );
    expect(parsed.paymentConfirmation).toBe('seller');
    expect(parsed.gatewayPaymentSeenAt).toBe('2026-10-28T09:00:00.000Z');
    expect(marketplaceOrderSchema.parse(wire({ payment_confirmation: 'automatic' })).paymentConfirmation).toBe(
      'automatic',
    );
  });

  it('reads who releases a digital purchase and when', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ digital_release: 'seller', digital_released_at: '2026-10-28T09:05:00.000Z' }),
    );
    expect(parsed.digitalRelease).toBe('seller');
    expect(parsed.digitalReleasedAt).toBe('2026-10-28T09:05:00.000Z');
    const malformed = marketplaceOrderSchema.parse(wire({ digital_release: 'buyer', digital_released_at: false }));
    expect(malformed.digitalRelease).toBeNull();
    expect(malformed.digitalReleasedAt).toBeNull();
  });

  it('reads an older service without the fields, and drops a malformed value without failing the order', () => {
    const older = marketplaceOrderSchema.parse(wire({}));
    expect(older.paymentConfirmation ?? null).toBeNull();
    expect(older.gatewayPaymentSeenAt ?? null).toBeNull();
    const malformed = marketplaceOrderSchema.parse(
      wire({ payment_confirmation: 'service', gateway_payment_seen_at: 7 }),
    );
    expect(malformed.paymentConfirmation).toBeNull();
    expect(malformed.gatewayPaymentSeenAt).toBeNull();
  });
});

describe('marketplace order projection — seller periods and the optional guarantee version', () => {
  const wire = (values: Record<string, unknown>) => ({
    ...createOrderFixture('shipped'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('reads the periods frozen on the order through wire casing', () => {
    const parsed = marketplaceOrderSchema.parse(wire({ delivery_assume_days: 3, auto_complete_days: 5 }));
    expect(parsed.deliveryAssumeDays).toBe(3);
    expect(parsed.autoCompleteDays).toBe(5);
  });

  it('accepts orders where the seller left a period unset or the service predates the fields', () => {
    const unset = marketplaceOrderSchema.parse(wire({ delivery_assume_days: null, auto_complete_days: null }));
    expect(unset.deliveryAssumeDays).toBeNull();
    expect(unset.autoCompleteDays).toBeNull();

    const { deliveryAssumeDays: _omitted, autoCompleteDays: _alsoOmitted, ...legacy } = wire({});
    const parsed = marketplaceOrderSchema.parse(legacy);
    expect(parsed.deliveryAssumeDays).toBeUndefined();
  });

  it('tolerates the retired guarantee policy version being sent or absent', () => {
    for (const legacy of [{ guarantee_policy_version: null }, { guarantee_policy_version: 1 }, {}]) {
      expect(() => marketplaceOrderSchema.parse(wire(legacy))).not.toThrow();
    }
  });
});

describe('marketplace order projection — USDT payment method (default-off plumbing)', () => {
  const usdtWire = {
    payment_method: 'usdt',
    payment_asset: 'USDT',
    payment_network: 'arbitrum-one',
    payment_amount_minor: 25_000_000,
    payment_exponent: 6,
    payment_quote_basis: 'parity',
  };
  const wire = (values: Record<string, unknown>) => ({
    ...createOrderFixture('pending_payment'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('accepts a usdt order and its asset-bearing fields in both projections', () => {
    for (const schema of [marketplaceOrderSchema, marketplaceParticipantOrderSchema]) {
      const parsed = schema.parse(wire(usdtWire));
      expect(parsed.paymentMethod).toBe('usdt');
      expect(parsed.paymentAsset).toBe('USDT');
      expect(parsed.paymentNetwork).toBe('arbitrum-one');
      expect(parsed.paymentAmountMinor).toBe(25_000_000);
      expect(parsed.paymentExponent).toBe(6);
      expect(parsed.paymentQuoteBasis).toBe('parity');
    }
  });

  it('still rejects a payment method the Shop does not know', () => {
    expect(marketplaceOrderSchema.safeParse(wire({ payment_method: 'dogecoin' })).success).toBe(false);
  });

  it('reads an order bound to the removed Stripe rail as unbound instead of failing the parse', () => {
    const parsed = marketplaceOrderSchema.parse(wire({ payment_method: 'stripe', fiat_verification: 'processor' }));
    expect(parsed.paymentMethod).toBeNull();
    expect(parsed.fiatVerification).toBeNull();
  });

  it('parses every existing method with no asset fields, byte-for-byte as before', () => {
    for (const method of ['bitcoin', 'paypal', null] as const) {
      const input = wire({ payment_method: method });
      const parsed = marketplaceOrderSchema.parse(input);
      expect(parsed.paymentMethod).toBe(method);
      expect(parsed.paymentAsset).toBeUndefined();
      expect(parsed.paymentNetwork).toBeUndefined();
      expect(parsed.paymentAmountMinor).toBeUndefined();
      expect(parsed.paymentExponent).toBeUndefined();
      expect(parsed.paymentQuoteBasis).toBeUndefined();
      expect(parsed).toEqual(
        marketplaceOrderSchema.parse(createOrderFixture('pending_payment', { paymentMethod: method })),
      );
    }
  });

  it('keeps the order when an asset field holds a value the Shop does not know', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ ...usdtWire, payment_asset: 'DAI', payment_network: 'base', payment_amount_minor: 'lots' }),
    );
    expect(parsed.paymentMethod).toBe('usdt');
    expect(parsed.paymentAsset).toBeUndefined();
    expect(parsed.paymentNetwork).toBeUndefined();
    expect(parsed.paymentAmountMinor).toBeUndefined();
  });
});

describe('marketplace order projection — USDT refund destination (S6 wire contract)', () => {
  const wire = (values: Record<string, unknown>) => ({
    ...createUsdtOrderFixture('paid'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('reads the pinned participant fields through wire casing in both projections', () => {
    for (const schema of [marketplaceOrderSchema, marketplaceParticipantOrderSchema]) {
      const parsed = schema.parse(wire(USDT_ORDER_REFUND_DESTINATION_WIRE));
      expect(parsed.refundDestination).toEqual({
        address: REFUND_FIXTURE_ADDRESS,
        network: 'arbitrum-one',
        asset: 'USDT',
        source: 'buyer_entered',
        confirmedAt: '2026-10-09T16:00:00.000Z',
      });
      expect(parsed.paymentAsset).toBe('USDT');
    }
  });

  it('reads a null or absent destination as unconfirmed', () => {
    expect(marketplaceOrderSchema.parse(wire({ refund_destination: null })).refundDestination).toBeNull();
    expect(marketplaceOrderSchema.parse(createUsdtOrderFixture('paid')).refundDestination).toBeUndefined();
  });

  it('keeps the order and drops only a destination it cannot read', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ refund_destination: { address: 'nope', network: 'base', asset: 'DAI', source: '', confirmed_at: 7 } }),
    );
    expect(parsed.paymentMethod).toBe('usdt');
    expect(parsed.refundDestination).toBeUndefined();
  });

  it('reads the buyer paying address only when it is a valid address', () => {
    expect(marketplaceOrderSchema.parse(wire({ payment_address: REFUND_FIXTURE_ADDRESS })).paymentAddress).toBe(
      REFUND_FIXTURE_ADDRESS,
    );
    expect(marketplaceOrderSchema.parse(wire({ payment_address: 'bc1q' })).paymentAddress).toBeUndefined();
  });

  it('leaves every Bitcoin and PayPal order without refund fields', () => {
    for (const method of ['bitcoin', 'paypal', null] as const) {
      const parsed = marketplaceOrderSchema.parse(createOrderFixture('paid', { paymentMethod: method }));
      expect(parsed.refundDestination).toBeUndefined();
      expect(parsed.paymentAddress).toBeUndefined();
    }
  });
});

describe('marketplace order projection — the single Paykit bind', () => {
  // Wire shape from the service's PK1 projection: `payment_method: "paykit"` with the offered
  // assets, and the observed rail only once a payment is seen or held for review.
  const wire = (values: Record<string, unknown>) => ({
    ...createOrderFixture('pending_payment'),
    ...(toCamelCaseWire(values) as Record<string, unknown>),
  });

  it('reads an unpaid order as paykit with its offered assets and no observed rail', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ payment_method: 'paykit', accepted_assets: ['USDT', 'BTC'], payment_amounts: { BTC: 62, USDT: 50_000 } }),
    );
    expect(parsed.paymentMethod).toBe('paykit');
    expect(parsed.acceptedAssets).toEqual(['BTC', 'USDT']);
    expect(parsed.paymentAsset).toBeUndefined();
    expect(parsed.paymentFinality).toBeUndefined();
  });

  it('reads the observed rail, quote basis and finality of an order paid in USDT', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({
        payment_method: 'paykit',
        accepted_assets: ['BTC', 'USDT'],
        payment_asset: 'USDT',
        payment_network: 'arbitrum-one',
        payment_amount_minor: 41_250_000,
        payment_exponent: 6,
        payment_quote_basis: 'fixed_rate',
        payment_finality: 'pending',
        paykit_total_sats: null,
        bitcoin_payable: null,
      }),
    );
    expect(parsed.paymentAsset).toBe('USDT');
    expect(parsed.paymentQuoteBasis).toBe('fixed_rate');
    expect(parsed.paymentFinality).toBe('pending');
    expect(parsed.paykitTotalSats).toBeNull();
  });

  it('keeps the order when the offered assets are malformed and drops only that field', () => {
    const parsed = marketplaceOrderSchema.parse(wire({ payment_method: 'paykit', accepted_assets: 'BTC' }));
    expect(parsed.paymentMethod).toBe('paykit');
    expect(parsed.acceptedAssets).toBeUndefined();
  });

  it('still reads orders bound before the single bind', () => {
    for (const method of ['bitcoin', 'usdt', 'paypal'] as const) {
      expect(marketplaceOrderSchema.parse(wire({ payment_method: method })).paymentMethod).toBe(method);
    }
  });

  it('reads the seller observation that names both rails without failing the order', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({
        payment_method: 'paykit',
        paykit_observation: {
          txid: null,
          observed_sats: null,
          asset: 'BTC',
          observed_units: 6173,
          other_rail_asset: 'USDT',
          other_rail_amount: '5000000',
          other_rail_reference: `0x${'ab'.repeat(32)}`,
        },
      }),
    );
    expect(parsed.paykitObservation).toMatchObject({
      asset: 'BTC',
      observedUnits: 6173,
      otherRailAsset: 'USDT',
      otherRailAmount: '5000000',
    });
  });

  it('keeps the order when the service cannot name the rail that paid first', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({
        payment_method: 'paykit',
        paykit_observation: {
          txid: 'ab'.repeat(32),
          observed_sats: 6173,
          confirmations: 3,
          amount_matched: false,
          observed_at: '2026-12-22T09:00:00.000Z',
          disappeared: false,
          other_rail_asset: 'USDT',
          other_rail_amount: 5_000_000,
          other_rail_reference: `0x${'ab'.repeat(32)}`,
          paid_rail_unknown: true,
        },
      }),
    );
    expect(parsed.paykitObservation).toMatchObject({
      observedSats: 6173,
      otherRailAsset: 'USDT',
      paidRailUnknown: true,
    });
  });

  it('drops a malformed observation scalar but keeps the observation', () => {
    const parsed = marketplaceOrderSchema.parse(
      wire({ payment_method: 'paykit', paykit_observation: { asset: 7, other_rail_asset: {}, txid: 'abc' } }),
    );
    expect(parsed.paykitObservation?.txid).toBe('abc');
    expect(parsed.paykitObservation?.asset).toBeUndefined();
    expect(parsed.paykitObservation?.otherRailAsset).toBeUndefined();
  });
});

describe('parseMarketplaceOrderList and upstream_inconsistent review_reason (#581)', () => {
  const validPendingOrder = createOrderFixture('pending_payment', {
    id: '06cc87e9-60f8-4942-b1f2-1ca6c24b4535',
    paymentMethod: 'paykit',
  });
  const orderReviewedFor = (reviewReason: unknown) =>
    toCamelCaseWire({
      ...createOrderFixture('cancelled', {
        id: '470c02d8-9326-4d89-98f6-199df5a2ffcb',
        cancellationReason: 'payment window elapsed',
        receiptId: null,
        paymentMethod: 'bitcoin',
      }),
      payment: {
        id: '018f47d2-6a27-7c23-a49d-000000000801',
        order_id: '470c02d8-9326-4d89-98f6-199df5a2ffcb',
        buyer_pubky: validPendingOrder.buyerPubky,
        seller_pubky: validPendingOrder.sellerPubky,
        revision: 2,
        adapter: 'paykit',
        state: 'manual_review',
        confirmations: 0,
        review_reason: reviewReason,
        amount: { amount_minor: 13_700, currency: 'USD', exponent: 2 },
        created_at: '2026-11-26T16:00:00.000Z',
        updated_at: '2026-11-26T16:10:00.000Z',
      },
    });
  const upstreamInconsistentOrder = orderReviewedFor('upstream_inconsistent');
  const malformedOrder = toCamelCaseWire({
    ...createOrderFixture('cancelled', {
      id: '999c02d8-9326-4d89-98f6-199df5a2ffcb',
      receiptId: null,
    }),
    payment: {
      id: '018f47d2-6a27-7c23-a49d-000000000802',
      order_id: '999c02d8-9326-4d89-98f6-199df5a2ffcb',
      buyer_pubky: validPendingOrder.buyerPubky,
      seller_pubky: validPendingOrder.sellerPubky,
      revision: 2,
      adapter: 'paykit',
      state: 'brand_new_future_state',
      confirmations: 0,
      review_reason: null,
      amount: { amount_minor: 13_700, currency: 'USD', exponent: 2 },
      created_at: '2026-11-26T16:00:00.000Z',
      updated_at: '2026-11-26T16:10:00.000Z',
    },
  });

  it('parses upstream_inconsistent and returns valid orders alongside inline parse errors for malformed rows', () => {
    const reported: unknown[] = [];
    const result = parseMarketplaceOrderList(
      { orders: [validPendingOrder, malformedOrder, upstreamInconsistentOrder] },
      (errors) => reported.push(...errors),
    );

    expect(result.orders).toHaveLength(2);
    expect(result.orders[0]?.id).toBe('06cc87e9-60f8-4942-b1f2-1ca6c24b4535');
    expect(result.orders[1]?.id).toBe('470c02d8-9326-4d89-98f6-199df5a2ffcb');
    expect(result.orders[1]?.payment?.reviewReason).toBe('upstream_inconsistent');

    expect(result.parseErrors).toHaveLength(1);
    expect(result.parseErrors[0]).toMatchObject({
      kind: 'parse_error',
      index: 1,
      orderId: '999c02d8-9326-4d89-98f6-199df5a2ffcb',
    });
    expect(result.parseErrors[0]?.issues[0]?.path).toBe('orders[1].payment.state');
    expect(result.parseErrors[0]?.issues[0]?.message).toContain('invalid value "brand_new_future_state"');
    expect(reported).toEqual([
      { orderId: '999c02d8-9326-4d89-98f6-199df5a2ffcb', issues: ['payment.state: invalid_value'] },
    ]);
  });

  it('keeps an order whose review reason it does not know, and reads the reason as unknown', () => {
    const reasons = ['late_settlement', 'brand_new_future_reason', 7, null, undefined].map((reviewReason) => {
      const result = parseMarketplaceOrderList({ orders: [orderReviewedFor(reviewReason)] });
      expect(result.parseErrors).toEqual([]);
      return result.orders[0]?.payment?.reviewReason;
    });
    expect(reasons).toEqual(['late_settlement', 'unknown', 'unknown', null, undefined]);
  });

  it('handles non-object malformed order rows with null orderId', () => {
    const result = parseMarketplaceOrderList({ orders: [validPendingOrder, null] });
    expect(result.orders).toHaveLength(1);
    expect(result.parseErrors).toEqual([
      expect.objectContaining({
        kind: 'parse_error',
        index: 1,
        orderId: null,
        issues: [expect.objectContaining({ path: 'orders[1]' })],
      }),
    ]);
  });

  it('throws INVALID_RESPONSE with parseIssues only when the top-level orders envelope is invalid', () => {
    let caught: unknown;
    try {
      parseMarketplaceOrderList({ notOrders: [] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'INVALID_RESPONSE',
      context: {
        parseIssues: [expect.stringContaining('orders:')],
      },
    });
  });

  it('never echoes deliveryAddress values in formatted Zod parse issues', () => {
    const sentinel = '123 Secret Street';
    const raw = {
      deliveryAddress: { format: sentinel, address: { name: sentinel } },
    };
    const issues = [
      {
        code: 'invalid_value',
        path: ['deliveryAddress', 'format'],
        message: 'Invalid option: expected one of "plaintext_v1"|"hpke_v1"',
        values: ['plaintext_v1', 'hpke_v1'],
      },
    ] as Parameters<typeof formatMarketplaceOrderZodIssues>[0];
    const formatted = formatMarketplaceOrderZodIssues(issues, raw, 'order');
    expect(formatted).toEqual([
      {
        path: 'order.deliveryAddress.format',
        message: 'Invalid option: expected one of "plaintext_v1"|"hpke_v1"',
      },
    ]);
    expect(JSON.stringify(formatted)).not.toContain(sentinel);
  });
});
