import { z } from 'zod';
import { DELIVERY_ENVELOPE_BYTES, DELIVERY_KEY_ID_PATTERN } from '@/libs/commerce/delivery-envelope-format';
import {
  marketplaceDigitalDeliveryKindSchema,
  marketplaceListingDigitalDeliveryFieldSchema,
} from '@/libs/commerce/digital';
import { sellerPaymentObservationSchema } from '@/libs/commerce/marketplace-payment-review';
import { findForbiddenPublicReserveKey } from '@/libs/commerce/marketplace-records';
import { PAYMENT_METHOD_KINDS, paymentAssetFieldsShape } from '@/libs/commerce/payment-options';
import { marketplaceFulfillmentMethodSchema, marketplaceFulfillmentMethodsSchema } from '@/libs/commerce/pickup';
import { MAX_BITCOIN_BASE_UNITS } from '@/libs/commerce/pricing';
import {
  commercePubkySchema,
  dropStateSchema,
  listingStateSchema,
  orderStateSchema,
  PARTIAL_REFUND_ORDER_STATE,
  refundUnitSchema,
} from '@/libs/commerce/transaction-contracts';
import { refundDestinationFieldsShape } from '@/libs/commerce/usdt-refund';
import { usdtSettlementFieldsShape } from '@/libs/commerce/usdt-settlement-contract';
import { ServerErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import type { MarketplaceOrderDiagnostic } from './marketplace-order-diagnostics';

/**
 * Read-projection schemas shared by BOTH marketplace transports.
 *
 * The sandbox prototype and the durable Rust transaction service now serve
 * the same projection shapes (the durable service's `queries.rs` was written
 * against these), so the schemas live here rather than in either transport
 * module. Divergences between the two services are deliberate and encoded as
 * optional fields with a comment naming which side omits them.
 *
 * Sandbox-only projections with NO durable counterpart (conversations,
 * notification preferences, attachment metadata) stay in `marketplace.ts`
 * next to the sandbox transport that owns them.
 */

export const marketplaceMoneySchema = z.object({
  amountMinor: z.number().int(),
  currency: z.string(),
  exponent: z.number().int(),
});

/**
 * One size of a variant-tracked listing, as the service projects it. The key
 * is absent on a listing that sells one variant.
 */
const marketplaceProjectedVariantSchema = z
  .object({
    variantId: z.string().min(1),
    availableQuantity: z.number().int().nonnegative().optional(),
    soldOut: z.boolean(),
    // The seller's store sells this size without a stock count; absent when counted.
    madeToOrder: z.boolean().optional(),
  })
  .passthrough();

const marketplaceListingProjectionBaseSchema = z
  .object({
    aggregateId: z.string(),
    sellerPubky: commercePubkySchema,
    listingId: z.string(),
    listingRevision: z.number().int().positive(),
    contentHash: z.string(),
    serverRevision: z.number().int().positive(),
    state: z.enum(['available', 'reserved', 'sold']),
    availableQuantity: z.number().int().nonnegative(),
    reservedQuantity: z.number().int().nonnegative(),
    // True while a size is made to order (the store sells it without a count):
    // the listing never sells out there and its zero quantity is not a count.
    madeToOrder: z.boolean().optional(),
    variants: z.array(marketplaceProjectedVariantSchema).optional(),
    // The variants the service sells at their own price (`priceOverride`),
    // absent when every variant sells at `unitPrice`.
    variantPrices: z
      .array(z.object({ variantId: z.string().min(1), unitPrice: marketplaceMoneySchema }).passthrough())
      .optional(),
    unitPrice: marketplaceMoneySchema,
    shipping: marketplaceMoneySchema.optional(),
    saleFormat: z.enum(['fixed_price', 'auction']),
    // The fulfillment methods the listing publishes (local pickup design
    // §A1), served by both backends. Defaults to shipping-only for rows
    // registered before the field existed — the service's own default.
    fulfillmentMethods: marketplaceFulfillmentMethodsSchema,
    // Digital delivery facts (kind, file type and size) — null until the
    // seller sets delivery, and absent from services predating it.
    digitalDelivery: marketplaceListingDigitalDeliveryFieldSchema.optional(),
    auction: z
      .object({
        startsAt: z.string(),
        endsAt: z.string(),
        status: z.string().optional(),
        minimumIncrement: marketplaceMoneySchema,
        currentPrice: marketplaceMoneySchema,
        leaderPubky: commercePubkySchema.nullable(),
        bidCount: z.number().int().nonnegative(),
      })
      .passthrough()
      .nullable(),
    // Present only for the authenticated bidder who owns the proxy maximum.
    // The seller, other bidders, non-bidders, and anonymous reads omit it.
    viewerBid: z
      .object({
        maximumAmount: marketplaceMoneySchema,
        minimumNextBid: marketplaceMoneySchema,
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const normalizeViewerBid = (input: unknown): unknown => {
  if (!input || typeof input !== 'object') return input;
  const record = input as Record<string, unknown>;
  const viewerBid = record.viewerBid;
  const auction = record.auction;
  if (!viewerBid || typeof viewerBid !== 'object' || !auction || typeof auction !== 'object') return input;

  const bid = viewerBid as Record<string, unknown>;
  const auctionRecord = auction as Record<string, unknown>;
  const currentPrice = auctionRecord.currentPrice;
  const minimumIncrement = auctionRecord.minimumIncrement;
  const maximumAmount = bid.maximumAmount;
  const minimumNextBid = bid.minimumNextBid;
  if (
    !currentPrice ||
    typeof currentPrice !== 'object' ||
    !minimumIncrement ||
    typeof minimumIncrement !== 'object' ||
    !maximumAmount ||
    typeof maximumAmount !== 'object' ||
    !minimumNextBid ||
    typeof minimumNextBid !== 'object'
  ) {
    return input;
  }

  const moneyMatches = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    left.currency === right.currency && left.exponent === right.exponent;
  const current = currentPrice as Record<string, unknown>;
  const increment = minimumIncrement as Record<string, unknown>;
  if (
    moneyMatches(maximumAmount as Record<string, unknown>, current) &&
    moneyMatches(maximumAmount as Record<string, unknown>, increment) &&
    moneyMatches(minimumNextBid as Record<string, unknown>, current) &&
    moneyMatches(minimumNextBid as Record<string, unknown>, increment)
  ) {
    return input;
  }

  const withoutViewerBid = { ...record };
  delete withoutViewerBid.viewerBid;
  return withoutViewerBid;
};

const reserveFreeProjectionInputSchema = z.unknown().superRefine((input, context) => {
  const forbiddenKey = findForbiddenPublicReserveKey(input);
  if (forbiddenKey) {
    context.addIssue({
      code: 'custom',
      message: `Non-seller listing projection cannot contain ${forbiddenKey}`,
    });
  }
});

export const marketplaceListingProjectionSchema = z.preprocess(
  normalizeViewerBid,
  reserveFreeProjectionInputSchema.pipe(marketplaceListingProjectionBaseSchema),
);

/**
 * Seller-only reserve authority keys. Ended auctions and listings that never
 * wrote a reserve still include these as null/0/absent; they must never leak
 * into the public listing projection (`.passthrough()` would otherwise keep them).
 */
export const MARKETPLACE_SELLER_RESERVE_AUTHORITY_KEYS = [
  'reservePrice',
  'reserve_price',
  'reserveMet',
  'reserve_met',
  'reserveRecordRevision',
  'reserve_record_revision',
  'lastReserveCommandId',
  'last_reserve_command_id',
] as const;

const sellerReserveAuthorityKeys = new Set<string>(MARKETPLACE_SELLER_RESERVE_AUTHORITY_KEYS);

export function listingHasSellerReserveAuthority(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  return MARKETPLACE_SELLER_RESERVE_AUTHORITY_KEYS.some((key) => key in record);
}

export function stripSellerReserveAuthorityFields(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(stripSellerReserveAuthorityFields);
  if (input === null || typeof input !== 'object') return input;
  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>)
      .filter(([key]) => !sellerReserveAuthorityKeys.has(key))
      .map(([key, value]) => [key, stripSellerReserveAuthorityFields(value)]),
  );
}

/** Service sold/unsold/cancelled plus the Shop's `ended` label on listing projections. */
export const ENDED_AUCTION_PROJECTION_STATUSES = ['sold', 'unsold', 'cancelled', 'ended'] as const;

export function isEndedAuctionProjectionStatus(status: unknown): boolean {
  return typeof status === 'string' && (ENDED_AUCTION_PROJECTION_STATUSES as readonly string[]).includes(status);
}

const marketplaceSellerListingProjectionObjectSchema = marketplaceListingProjectionBaseSchema
  .extend({
    reservePrice: marketplaceMoneySchema.nullable().optional(),
    reserveMet: z.boolean().optional(),
    reserveRecordRevision: z.number().int().nonnegative().nullable().optional(),
    lastReserveCommandId: z.uuid().nullable().optional(),
  })
  .passthrough()
  .superRefine((value, context) => {
    const status = value.auction && typeof value.auction === 'object' ? value.auction.status : undefined;
    if (isEndedAuctionProjectionStatus(status)) return;
    if (typeof value.reserveMet !== 'boolean') {
      context.addIssue({
        code: 'custom',
        path: ['reserveMet'],
        message: 'Live seller listing projections require reserveMet',
      });
    }
    if (value.reserveRecordRevision == null || value.reserveRecordRevision < 1) {
      context.addIssue({
        code: 'custom',
        path: ['reserveRecordRevision'],
        message: 'Live seller listing projections require a positive reserveRecordRevision',
      });
    }
    if (value.lastReserveCommandId == null) {
      context.addIssue({
        code: 'custom',
        path: ['lastReserveCommandId'],
        message: 'Live seller listing projections require lastReserveCommandId',
      });
    }
  });

export const marketplaceSellerListingProjectionSchema = z.preprocess(
  normalizeViewerBid,
  marketplaceSellerListingProjectionObjectSchema,
);

/**
 * The auction's public bid history: the VISIBLE price progression only.
 * Proxy maximums stay secret forever on the service; bids recorded before
 * the visible price existed carry `visibleAmount: null` rather than an
 * invented figure. `serverTime` corrects the end-of-auction countdown —
 * auctions run exclusively on the service clock.
 */
/**
 * `GET /v1/sellers/{pubky}/annual-limit` (legal launch plan C4). `enabled` is false while the
 * service's EU fence is off. Everyone sees `limitReached`; the counters and the
 * re-confirmation state are only served to the seller themself.
 */
export const marketplaceSellerAnnualLimitSchema = z.object({
  enabled: z.boolean(),
  year: z.number().int().optional(),
  limitReached: z.boolean().optional(),
  residentInEu: z.boolean().optional(),
  salesLimit: z.number().int().optional(),
  eurLimitCents: z.number().int().optional(),
  sales: z.number().int().optional(),
  eurCents: z.number().int().optional(),
  euBuyerSales: z.number().int().optional(),
  euBuyerEurCents: z.number().int().optional(),
  reconfirmationRequired: z.boolean().optional(),
});

export type MarketplaceSellerAnnualLimit = z.infer<typeof marketplaceSellerAnnualLimitSchema>;

export const marketplaceBidHistorySchema = z.object({
  bids: z.array(
    z.object({
      sequence: z.number().int().positive(),
      bidderPubky: commercePubkySchema,
      visibleAmount: marketplaceMoneySchema.nullable(),
      createdAt: z.string(),
    }),
  ),
  auction: reserveFreeProjectionInputSchema
    .pipe(
      z
        .object({
          endsAt: z.string(),
          status: z.enum(['scheduled', 'active', 'sold', 'unsold', 'cancelled']),
          bidCount: z.number().int().nonnegative(),
        })
        .passthrough(),
    )
    .nullable(),
  serverTime: z.string(),
});

export type MarketplaceBidHistory = z.infer<typeof marketplaceBidHistorySchema>;

/**
 * Why a `bitcoin_manual_review` notification was sent (`notifications.review_reason`,
 * migration 0047). NULL on every other type. An unknown value is dropped so a
 * future reason cannot quarantine a row the Shop already understands.
 */
export const marketplaceNotificationReviewReasonSchema = z.enum([
  'late_settlement',
  'amount_mismatch',
  'used_elsewhere',
  'confirmation_failed',
  'seller_confirmation_window_elapsed',
  'seller_response_overdue',
]);

/**
 * The statement of reasons on a `moderation_decision` notification
 * (pubky/pubky-marketplace-service `docs/moderation-decisions.md`), sent to
 * the owner of the restricted listing, shop or review only.
 */
export const marketplaceModerationDecisionSchema = z
  .object({
    id: z.uuid(),
    restriction: z.enum(['listing_removed', 'shop_suspended', 'review_text_hidden', 'review_excluded']),
    targetUri: z.string().min(1),
    territorialScope: z.string().min(1),
    endsAt: z.iso.datetime({ offset: true }).nullable(),
    decidedAt: z.iso.datetime({ offset: true }),
    basis: z.enum(['notice', 'own_initiative']),
    facts: z.string().min(1),
    automatedDetection: z.boolean(),
    automatedDecision: z.boolean(),
    automatedMeans: z.string().min(1).nullable(),
    ground: z.enum(['illegal_content', 'terms']),
    groundReference: z.string().min(1),
    explanation: z.string().min(1),
  })
  // The service describes automated means exactly when they were used; a
  // statement that says otherwise would misstate how it was decided.
  .refine(
    (decision) => (decision.automatedDetection || decision.automatedDecision) === (decision.automatedMeans !== null),
    { message: 'automatedMeans must be present exactly when automated means were used' },
  );

export type MarketplaceModerationDecision = z.infer<typeof marketplaceModerationDecisionSchema>;

export const marketplaceNotificationSchema = z
  .object({
    id: z.uuid(),
    // Absent from the durable service: delivered notifications are immutable
    // outbox rows, not revisioned aggregates. The sandbox models them with a
    // revision, so this stays optional rather than required.
    revision: z.number().int().positive().optional(),
    recipientPubky: commercePubkySchema,
    actorPubky: z.union([commercePubkySchema, z.literal('system'), z.literal('paypal-ipn')]),
    type: z.enum([
      'message_received',
      'offer_received',
      'offer_countered',
      'offer_accepted',
      'offer_rejected',
      'outbid',
      'auction_won',
      'auction_ended',
      'order_created',
      // Hold-at-pay: stock is reserved when the buyer binds a method, before
      // PayPal (or any rail) confirms. Shop #86 checkout emits this between
      // checkout started and payment confirmed.
      'payment_method_bound',
      'fiat_payment_reported',
      'payment_confirmed',
      'bitcoin_manual_review',
      'bitcoin_payment_seen',
      // Seller-confirmed payment: a USDT transfer arrived, or PayPal reported
      // a payment, and waits for the seller's confirmation.
      'usdt_payment_seen',
      'paypal_payment_seen',
      // A paid order's instant digital lines were released while email or
      // message lines are still to come (the buyer's notice).
      'digital_released',
      'bitcoin_prepare_voided',
      'order_cancelled',
      'order_shipped',
      'tracking_updated',
      'order_delivery_assumed',
      'order_delivered',
      'order_completed',
      'return_updated',
      'refund_recorded',
      // USDT (S6): the buyer confirmed where a refund should go. Only the seller
      // receives it, and only for USDT orders.
      'refund_destination_confirmed',
      'review_received',
      // Double-blind reviews: the counterparty reviewed first; both reviewers
      // are told when the pair completes or the window ends.
      'review_waiting',
      'review_released',
      // Local pickup (Wave 7, §A3/§A6): details edited or cleared on a paid
      // order (buyer-facing), and the seller arming pickup readiness.
      'pickup_details_updated',
      'pickup_details_cleared',
      'pickup_ready',
      // The buyer-protection exit (§A3): the terminal cancel rode the
      // distinct `order.cancelled_terms_change` event, never `order.cancelled`,
      // so the reputation worker excludes it — the notification says why.
      'order_cancelled_terms_change',
      'payment_refund_required',
      'drop_sold_out',
      // A verified PayPal `Canceled_Reversal`: the disputed money went back
      // to the seller, and a fully reversed order returned to its prior state.
      'payment_reversal_cancelled',
      // A moderator restricted the recipient's listing, shop or review; the
      // statement of reasons rides on `moderationDecision`.
      'moderation_decision',
    ]),
    aggregateId: z.string(),
    // Optional monetary context (ADR-0019 §8: present only where the
    // recipient already sees the figure in a role-scoped projection — the
    // offer amount on offer notifications, the auction's visible price on
    // outbid/auction_won/auction_ended). Null on service rows delivered
    // before amounts existed and absent from sandbox notifications.
    amount: marketplaceMoneySchema.nullish(),
    createdAt: z.iso.datetime({ offset: true }),
    readAt: z.string().nullable(),
    // The fulfillment of the order a notification is about (`shipping`,
    // `pickup`, `digital`), sent only to a party to that order. Absent from
    // the sandbox and from services that predate it; kept as a string so a
    // new method never makes a row unreadable.
    orderFulfillment: z.string().nullish(),
    // Present on `bitcoin_manual_review`. Null on every other type, including
    // `bitcoin_payment_seen`. An unknown reason becomes null rather than
    // failing the row.
    reviewReason: marketplaceNotificationReviewReasonSchema.nullable().optional().catch(null),
    // Present on `moderation_decision`, null on every other type. A statement
    // this build cannot read becomes null; the row still renders and points
    // to the appeal route.
    moderationDecision: marketplaceModerationDecisionSchema.nullable().optional().catch(null),
  })
  .passthrough();

const marketplaceOfferProjectionSchema = z
  .object({
    id: z.uuid(),
    aggregateId: z.string(),
    listingAggregateId: z.string(),
    buyerPubky: commercePubkySchema,
    sellerPubky: commercePubkySchema,
    revision: z.number().int().positive(),
    state: z.enum(['pending', 'countered', 'accepted', 'rejected', 'withdrawn', 'expired', 'converted']),
    offeredBy: commercePubkySchema,
    amount: marketplaceMoneySchema,
    quantity: z.number().int().positive(),
    message: z.string(),
    expiresAt: z.string(),
    updatedAt: z.string(),
    award: z
      .object({
        id: z.uuid(),
        state: z.enum(['active', 'converted', 'expired']),
        listing: z
          .object({
            aggregateId: z.string(),
            sellerPubky: commercePubkySchema,
            listingId: z.string(),
            title: z.string(),
            listingRevision: z.number().int().positive(),
            listingRecordSha256: z.string(),
          })
          .passthrough(),
        variant: z
          .object({
            id: z.string(),
            sku: z.string().nullable(),
            options: z.array(z.object({ name: z.string(), value: z.string() })),
          })
          .passthrough(),
        unitPrice: marketplaceMoneySchema,
        quantity: z.number().int().positive(),
        acceptedAt: z.string(),
        convertBy: z.string(),
        convertedOrderId: z.uuid().nullable(),
        subtotal: marketplaceMoneySchema,
        shipping: marketplaceMoneySchema,
        merchandiseTotal: marketplaceMoneySchema,
        // The methods the accepted snapshot published — the only ones award
        // checkout may settle with. Services that predate it are shipping-only.
        fulfillmentMethods: z
          .array(z.enum(['shipping', 'pickup']))
          .min(1)
          .max(2)
          .default(['shipping']),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const marketplaceOfferSchema = z.preprocess((input) => {
  if (!input || typeof input !== 'object') return input;
  const record = input as Record<string, unknown>;
  const award = record.award;
  if (award === undefined || marketplaceOfferProjectionSchema.shape.award!.safeParse(award).success) {
    return input;
  }
  const withoutAward = { ...record };
  delete withoutAward.award;
  return withoutAward;
}, marketplaceOfferProjectionSchema);

export function isMarketplaceAwardCheckoutEligible(
  award: MarketplaceOfferAward | null | undefined,
): award is MarketplaceOfferAward {
  if (!award?.subtotal || !award.shipping || !award.merchandiseTotal) return false;
  const { currency, exponent } = award.unitPrice;
  return [award.subtotal, award.shipping, award.merchandiseTotal].every(
    (money) => money.currency === currency && money.exponent === exponent,
  );
}

/**
 * Why a payment waits in review. A reason this version does not know reads as
 * `unknown`: the order opens and still waits for the seller's decision, and
 * nothing claims to know what happened to the money.
 */
const marketplacePaymentReviewReasonSchema = z
  .enum([
    'late_settlement',
    'refund_required',
    'amount_mismatch',
    'unpinned_legacy',
    'upstream_inconsistent',
    'used_elsewhere',
    'unknown',
  ])
  .catch('unknown');

export const marketplacePaymentSchema = z
  .object({
    id: z.uuid(),
    orderId: z.uuid(),
    buyerPubky: commercePubkySchema,
    sellerPubky: commercePubkySchema,
    revision: z.number().int().positive(),
    // `locks` after `payment.register_locks`: the payment permanently refuses
    // sandbox advancement and only the service's independent Locks
    // verification can confirm it. Binding a payment method rewrites the
    // adapter to the bound rail: `paykit` (physical bitcoin via the seller's
    // claimed watch-only account) or `paypal` (seller-attested). `stripe` is
    // kept only so a payment row written before Stripe was removed still
    // parses; the Shop never binds it.
    adapter: z.enum(['sandbox', 'locks', 'paykit', 'stripe', 'paypal']),
    state: z.enum(['awaiting_entitlement', 'detected', 'confirmed', 'expired', 'manual_review']),
    confirmations: z.number().int().min(0).max(6),
    manualReviewEnteredAt: z.string().nullable().optional(),
    resolutionBasis: z.string().nullable().optional(),
    resolutionOutcome: z.enum(['paid', 'refunded', 'abandoned']).nullable().optional(),
    resolvedAt: z.string().nullable().optional(),
    // Withheld by the durable service: a bundle id is bearer material, so
    // ADR-0019 section 8 keeps it out of read projections. The sandbox still
    // sends it, hence optional rather than removed.
    locksBundleId: z.uuid().optional(),
    reviewReason: marketplacePaymentReviewReasonSchema.nullable().optional(),
    amount: marketplaceMoneySchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();

export const marketplaceBitcoinQuoteSchema = z
  .object({
    quotedSats: z.number().int().positive().max(MAX_BITCOIN_BASE_UNITS).nullable(),
    currency: z.string().nullable(),
    exponent: z.number().int().nullable(),
    rate: z.union([z.string(), z.number().finite()]).nullable(),
    source: z.string().nullable(),
    fetchedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    spreadBps: z.number().int().nonnegative().nullable(),
    // The Blocktank ticker `rate` belongs to (`BTCEUR`: listing-currency units
    // per bitcoin). Present once a quote exists on a service that names it.
    pair: z.string().nullish(),
  })
  .passthrough();

/**
 * How a non-USD fiat price was converted to the USD cents its payment request
 * was denominated in, fixed at bind from one Blocktank snapshot. `from` is the
 * price of record in the listing currency, `to` the USD cents charged, `rate`
 * the cross rate (`EURUSD`: USD per one listing-currency unit) and `usdRate`
 * and `currencyRate` the two `BTC<CCY>` tickers it comes from. Present only on
 * non-USD fiat orders. PROVISIONAL: pinned from the service's
 * `usd_conversion_view`, not yet released.
 */
export const marketplaceFxConversionSchema = z
  .object({
    pair: z.string(),
    // Informational (12 places); the service sends null when it cannot render it.
    rate: z.union([z.string(), z.number().finite()]).nullable(),
    usdRate: z.union([z.string(), z.number().finite()]),
    currencyRate: z.union([z.string(), z.number().finite()]),
    source: z.string(),
    fetchedAt: z.string(),
    from: marketplaceMoneySchema,
    to: marketplaceMoneySchema,
  })
  .passthrough();

const marketplaceDeliveryAddressValueSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200),
    city: z.string().trim().min(1).max(100),
    region: z.string().trim().max(100),
    postalCode: z.string().trim().min(1).max(32),
    countryCode: z.string().regex(/^[A-Z]{2}$/),
  })
  .strict();

const marketplaceDeliveryAddressPlaintextSchema = z.object({
  format: z.literal('plaintext_v1'),
  address: marketplaceDeliveryAddressValueSchema,
});

const marketplaceDeliveryAddressSealedSchema = z.object({
  format: z.literal('hpke_v1'),
  keyId: z.string().regex(DELIVERY_KEY_ID_PATTERN),
  commandId: z.uuid(),
  envelope: z.string().length(Math.ceil((DELIVERY_ENVELOPE_BYTES * 4) / 3)),
});

const marketplaceDeliveryAddressUnsupportedSchema = z.object({
  format: z.literal('unsupported'),
});

/**
 * Seller-only delivery address projection. Unknown and legacy untagged
 * values are quarantined as `unsupported` so an order remains readable while
 * the client never renders an unrecognized address format.
 */
export const marketplaceDeliveryAddressSchema = z.preprocess(
  (input) => {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== 'object') return { format: 'unsupported' };
    const record = input as Record<string, unknown>;
    return record.format === 'plaintext_v1' || record.format === 'hpke_v1' ? input : { format: 'unsupported' };
  },
  z
    .discriminatedUnion('format', [
      marketplaceDeliveryAddressPlaintextSchema,
      marketplaceDeliveryAddressSealedSchema,
      marketplaceDeliveryAddressUnsupportedSchema,
    ])
    .optional()
    .catch({ format: 'unsupported' }),
);

export const marketplaceOrderProjectionSchema = z
  .object({
    id: z.uuid(),
    buyerPubky: commercePubkySchema,
    sellerPubky: commercePubkySchema,
    revision: z.number().int().positive(),
    // `refunded_partial` is accepted ahead of the service artifact. Today's
    // `refund.record_external` still returns `refunded_external` and stores
    // the recorded amount on `externalRefund`.
    state: z.union([orderStateSchema, z.literal(PARTIAL_REFUND_ORDER_STATE)]),
    lines: z.array(
      z.object({
        listingAggregateId: z.string(),
        listingRevision: z.number().int().positive(),
        // Offer-priced lines from the durable service do not currently carry
        // the listing content hash; ordinary historical lines still do.
        contentHash: z.string().optional(),
        title: z.string(),
        quantity: z.number().int().positive(),
        unitPrice: marketplaceMoneySchema,
        subtotal: marketplaceMoneySchema,
        pricedFrom: z.string().optional(),
        offerId: z.uuid().optional(),
        awardId: z.uuid().optional(),
        // The buyer's variant snapshot from checkout, echoed for fulfillment
        // display. Absent on orders placed before the field existed.
        variantId: z.string().optional(),
        variantOptions: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
        // The line's fulfillment kind (§A2). Absent on order lines placed
        // before Wave 7 — they read as shipped lines.
        fulfillment: marketplaceFulfillmentMethodSchema.optional(),
        // The delivery kind a digital line was bought as (digital delivery
        // design §2). Tolerant: an unknown kind reads as absent, never
        // failing the order.
        digitalKind: marketplaceDigitalDeliveryKindSchema.optional().catch(undefined),
        // The pickup-details version pinned at payment (§A3). An absent key
        // reads as "no terms version pinned" (shipped lines and pre-Wave 7 rows).
        versionAtPayment: z.number().int().positive().optional(),
      }),
    ),
    subtotal: marketplaceMoneySchema,
    shipping: marketplaceMoneySchema,
    total: marketplaceMoneySchema,
    pricedFrom: z.string().optional(),
    offerAwardId: z.uuid().nullable().optional(),
    paymentId: z.uuid(),
    receiptId: z.uuid().nullable(),
    holdExpiresAt: z.string().nullable().optional(),
    holdSource: z.enum(['checkout', 'locks', 'bind', 'sandbox', 'drop_claim']).nullable().optional(),
    // How this order reaches the buyer (§A2): exactly one fulfillment kind,
    // required on the service — one order per (seller, fulfillment). Orders
    // served by backends predating Wave 7 read as shipped orders.
    fulfillment: marketplaceFulfillmentMethodSchema.default('shipping'),
    // Durable service only: the first successful buyer reveal stamped the
    // bounded withdrawal window (§A3); null until then, absent on the sandbox.
    firstRevealedAt: z.string().nullable().optional(),
    // Durable service only (§A3): "meeting point updated since you ordered" —
    // the current details version exceeds a line's version_at_payment, or the
    // details were cleared. The reveal itself keeps serving the pinned snapshot.
    pickupTermsChanged: z.boolean().optional(),
    cancellationReason: z.string().nullable().optional(),
    deliveryAssumed: z.boolean().optional().default(false),
    // The seller's periods frozen on the order when its payment started;
    // null when the seller left one unset (the service default applies).
    deliveryAssumeDays: z.number().int().positive().nullish(),
    autoCompleteDays: z.number().int().positive().nullish(),
    // The listing's return policy frozen on the order when its payment
    // started; null when none was captured (the service then takes any return).
    returnPolicy: z
      .object({ acceptsReturns: z.boolean(), returnWindowDays: z.number().int().positive().nullable() })
      .nullish()
      .catch(null),
    nextActor: z
      .enum(['buyer', 'seller', 'none'])
      .nullable()
      .optional()
      .transform((value) => value ?? 'none'),
    // Embedded only by the durable service's order reads ("each order with
    // its payment projection"); the sandbox serves payments from a separate
    // endpoint instead.
    payment: marketplacePaymentSchema.optional(),
    shipment: z
      .object({
        carrier: z.string(),
        // Absent on the wire until the seller adds one; read as an empty
        // string so every consumer tests one shape (`hasTrackingNumber`).
        trackingNumber: z
          .string()
          .nullish()
          .transform((value) => value ?? ''),
        state: z.enum(['shipped', 'delivered']),
        shippedAt: z.string(),
        deliveredAt: z.string().nullable(),
      })
      .nullable()
      .optional(),
    returnRequest: z
      .object({
        state: z.enum(['requested', 'approved', 'received', 'refunded']),
        reason: z.string(),
        requestedAmountMinor: z.number().int().positive(),
        // Where `return.cancel` sends the order back to; absent on older returns.
        requestedFrom: z.enum(['delivered', 'completed']).optional().catch(undefined),
        requestedAt: z.string(),
        updatedAt: z.string(),
      })
      .nullable()
      .optional(),
    externalRefund: z
      .object({
        amountMinor: z.number().int().positive(),
        transactionId: z.string(),
        recordedAt: z.string(),
        // USDT millionths Arbitrum shows reaching the refund address, when the service checked it.
        receivedUnits: z.number().int().nonnegative().nullish().catch(null),
        // The unit `amountMinor` is in; absent on a record from a service that names none.
        amountUnit: refundUnitSchema.optional().catch(undefined),
      })
      .nullable()
      .optional(),
    // Every participant's: whether `externalRefund` reaches what was paid, in
    // its unit. Null when it cannot be read against that; absent from a
    // service that predates it.
    externalRefundFull: z.boolean().nullish().catch(undefined),
    // PayPal refund notifications (service 94ecb0d). Display-only flags: a
    // malformed value drops the line for that order, never the order.
    paymentReversedAt: z.string().nullish().catch(null),
    paymentReversalCancelledAt: z.string().nullish().catch(null),
    gatewayRefundReviewAt: z.string().nullish().catch(null),
    gatewayRefundUnmatched: z.boolean().optional().catch(false),
    reviews: z
      .array(
        z.object({
          id: z.uuid(),
          reviewerPubky: commercePubkySchema,
          subjectPubky: commercePubkySchema,
          /** The listing a buyer's item review rates; absent on orders read from a service without per-item reviews. */
          listingAggregateId: z.string().optional(),
          rating: z.number().int().min(1).max(5),
          text: z.string(),
          /** The buyer's per-order seller ratings, on every item review of the order; null when unrated. */
          shipping: z.number().int().min(1).max(5).nullish(),
          communication: z.number().int().min(1).max(5).nullish(),
          createdAt: z.string(),
          updatedAt: z.string().optional(),
          // Only the author's own view carries it, and only when set (`review.withdraw`).
          // Absent on an older service and on every other viewer's rows: not removed.
          publicRemoved: z.boolean().optional().catch(undefined),
        }),
      )
      .optional(),
    // Seller-configurable payment method surface (durable service only;
    // absent on sandbox orders and on durable orders predating the feature).
    // `paymentMethod` stays null until the buyer binds one — one-shot per
    // order. `fiatCheckoutUrl` is the service-built checkout URL snapshot
    // taken at binding (the PayPal web-accept URL with the order id in
    // `custom`).
    // `usdt` is accepted so a service with USDT on never breaks the order page;
    // nothing renders it until the flag-gated USDT surfaces exist.
    // `stripe` is the one removed value still read, as unbound, so an order
    // bound before Stripe was removed keeps loading; any other unknown value
    // still fails the parse.
    paymentMethod: z.preprocess(
      (value) => (value === 'stripe' ? null : value),
      z.enum(PAYMENT_METHOD_KINDS).nullable().optional(),
    ),
    // Asset-bearing payment attempt (USDT orders only; null/absent for
    // Bitcoin and PayPal). Display-only and tolerant.
    ...paymentAssetFieldsShape,
    // Finality of a USDT payment (`pending | final | reverted`): gates physical
    // fulfilment only. One pinned contract in `usdt-settlement-contract.ts`.
    ...usdtSettlementFieldsShape,
    // Participant-only USDT refund address (S6) and the buyer's paying
    // address when the service knows it. Tolerant and display-only.
    ...refundDestinationFieldsShape,
    fiatCheckoutUrl: z.string().nullable().optional(),
    // How the bound fiat rail is verified: PayPal is `gateway-notified` when
    // a postback-verified IPN from PayPal's servers paid the order
    // automatically, or `seller-attested` as the fallback (buyer reports,
    // seller confirms). Deliberately visible to both parties. `processor`
    // (Stripe) is the one removed value still read, as absent.
    fiatVerification: z.preprocess(
      (value) => (value === 'processor' ? null : value),
      z.enum(['gateway-notified', 'seller-attested']).nullable().optional(),
    ),
    paymentReportedAt: z.string().nullable().optional(),
    fiatTransactionRef: z.string().nullable().optional(),
    // Who marks the order paid, frozen at its payment start: `seller` when
    // only the seller's confirmation pays it, `automatic` when a matching
    // Paykit report or PayPal notification does. Absent on older services.
    paymentConfirmation: z.enum(['seller', 'automatic']).nullish().catch(null),
    // When PayPal reported a matching payment the seller has yet to confirm.
    gatewayPaymentSeenAt: z.string().nullish().catch(null),
    // Who releases a paid digital order's instant lines, frozen at payment:
    // `seller` while they wait for the seller's release, `payment` when the
    // payment released them. Absent on older services and older orders.
    digitalRelease: z.enum(['seller', 'payment']).nullish().catch(null),
    digitalReleasedAt: z.string().nullish().catch(null),
    // FX-quoted Bitcoin orders carry the service's exact settlement amount.
    // Older orders and non-FX orders may omit this projection entirely.
    bitcoinQuote: marketplaceBitcoinQuoteSchema.nullable().optional(),
    // Non-USD fiat orders: the conversion to the USD cents actually charged.
    // A malformed object is dropped so it cannot fail the order.
    fxConversion: marketplaceFxConversionSchema.nullish().catch(undefined),
    // Physical-bitcoin orders: the Paykit payment-request reference and the
    // worker-observed request state. The enum is intentionally closed to the
    // service CHECK constraint.
    paykitRequestReference: z.string().nullable().optional(),
    paykitRequestState: z
      .enum(['preparing', 'pending', 'detected', 'confirmed', 'awaiting_seller_confirmation'])
      .nullable()
      .optional(),
    // Whether the Paykit payment request reached the buyer's wallet
    // (`pending`, `waiting_for_buyer` until the buyer adds the seller,
    // `delivered`, `failed`; null before the first poll). Typed
    // as a string so a new service value never fails the order parse.
    paykitDeliveryState: z.string().nullable().optional(),
    // Seller-only evidence. The service omits these keys from buyer and
    // system projections; nullable/optional preserves that distinction.
    paykitObservation: sellerPaymentObservationSchema.nullable().optional(),
    paykitSellerConfirmationEnteredAt: z.string().nullable().optional(),
    paykitSellerConfirmationDeadline: z.string().nullable().optional(),
    paykitTotalSats: z.number().int().nonnegative().nullable().optional(),
    // Seller-only: what a refund is entered in and capped at (the sats a
    // Bitcoin order received, the USDT paid, or the order total). Absent on
    // buyer views and from a service that predates it; a malformed value
    // reads as absent.
    refundCap: z
      .object({
        amountMinor: z.number().int().nonnegative(),
        unit: refundUnitSchema,
        exponent: z.number().int().nonnegative(),
      })
      .nullish()
      .catch(undefined),
    // The activated Paykit request's deadline: the wallet's own "pay by".
    // Null until the request is activated (an upstream auction bind starts
    // from the reservation-based hold). Tolerant: a malformed value reads as
    // absent so the hold deadline still shows.
    paykitExpiresAt: z.string().nullish().catch(null),
    // When Bitkit stops taking the approval of that request, shortly before its
    // deadline. Absent from a service that predates it and null on a fork
    // order; tolerant like the deadline.
    paykitApprovalExpiresAt: z.string().nullish().catch(null),
    // Merchandise before the per-invoice amount code, and the exact bitcoin
    // amount the buyer pays. A malformed value is dropped so one bad money
    // object cannot fail the order.
    merchandiseTotal: marketplaceMoneySchema.nullish().catch(undefined),
    bitcoinPayable: marketplaceMoneySchema.nullish().catch(undefined),
    /**
     * Seller-only: the sealed address (`hpke_v1`) while the order is
     * paid/processing and shipping. `plaintext_v1` appears only on orders
     * placed before sealing shipped and is purged when the order ends.
     */
    deliveryAddress: marketplaceDeliveryAddressSchema.optional(),
    // Drop orders (ADR 0026): the bound drop aggregate and, once paid, the
    // gapless edition number assigned inside the exactly-once confirmation.
    dropAggregateId: z.string().nullable().optional(),
    // An auction winner's order is created at close, with no delivery
    // address yet; true until the winner sends one with the payment method.
    auctionAggregateId: z.string().nullable().optional(),
    shippingAddressRequired: z.boolean().optional(),
    edition: z.number().int().min(1).nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();

/**
 * While a double-blind window runs, the counterparty's review reaches an
 * order view only as `{ role, submitted: true }`: a fact, not a review. It
 * has no reviewer, rating or text, so it is dropped here and nothing
 * downstream can render, count or match it as a review.
 */
function withoutSubmittedReviewStubs(record: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(record.reviews)) return record;
  const readable = record.reviews.filter(
    (entry) =>
      !(
        entry !== null &&
        typeof entry === 'object' &&
        (entry as Record<string, unknown>).submitted === true &&
        !('rating' in entry)
      ),
  );
  return readable.length === record.reviews.length ? record : { ...record, reviews: readable };
}

function normalizeOrderInput(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input;
  const record = withoutSubmittedReviewStubs(input as Record<string, unknown>);
  const bitcoinQuote = record.bitcoinQuote;
  if (
    bitcoinQuote === undefined ||
    bitcoinQuote === null ||
    marketplaceBitcoinQuoteSchema.safeParse(bitcoinQuote).success
  ) {
    return record;
  }
  const withoutBitcoinQuote = { ...record };
  delete withoutBitcoinQuote.bitcoinQuote;
  return withoutBitcoinQuote;
}

export const marketplaceOrderSchema = z.preprocess(normalizeOrderInput, marketplaceOrderProjectionSchema);

/**
 * Participant-list orders deliberately exclude the seller-only delivery
 * address. `.strip()` drops an accidentally disclosed wire field while
 * preserving the rest of a valid list so a server regression cannot spread
 * the address into list consumers.
 */
export const marketplaceParticipantOrderProjectionSchema = marketplaceOrderProjectionSchema
  .omit({ deliveryAddress: true })
  .strip();

export const marketplaceParticipantOrderSchema = z.preprocess(
  normalizeOrderInput,
  marketplaceParticipantOrderProjectionSchema,
);

/**
 * The PUBLIC drop projection (`GET /v0/drops/{seller}/{dropId}`, ADR 0026):
 * the transaction service's authoritative drop state, with stock redaction
 * applied SERVER-side per the seller's `stockDisplay` policy — `exact`
 * carries `remaining`, `bands` carries `remainingBand`, `hidden` carries
 * neither. `serverTime` is the service clock the client corrects
 * countdowns from. Never render `live`/`sold out` from any other source.
 */
export const marketplacePublicDropSchema = z
  .object({
    sellerPubky: commercePubkySchema,
    dropId: z.string().min(1),
    aggregateId: z.string().min(1),
    state: dropStateSchema,
    format: z.literal('fcfs'),
    startsAt: z.string(),
    endsAt: z.string().nullable().optional(),
    stockDisplay: z.enum(['exact', 'bands', 'hidden']),
    totalQuantity: z.number().int().positive(),
    perBuyerLimit: z.number().int().positive(),
    remaining: z.number().int().min(0).nullable().optional(),
    remainingBand: z.enum(['plenty', 'low', 'last_few']).nullable().optional(),
    revision: z.number().int().positive(),
    serverTime: z.string(),
  })
  .passthrough();

/**
 * The seller's own full-detail drop read (`GET /v1/drops/{aggregateId}`).
 * The service sends the exact count as `remaining_quantity` on this read
 * (`remaining` is the public read's redacted field); it is exposed as
 * `remaining` so both reads share one shape. A read without it fails closed.
 */
export const marketplaceSellerDropSchema = z.preprocess(
  (input) => {
    if (!input || typeof input !== 'object') return input;
    const record = input as Record<string, unknown>;
    if (record.remainingQuantity === undefined) return input;
    return { ...record, remaining: record.remainingQuantity };
  },
  marketplacePublicDropSchema
    .extend({
      remaining: z.number().int().min(0),
      paidQuantity: z.number().int().min(0),
      buyerCount: z.number().int().min(0),
      listingIds: z.array(z.string().min(1)).optional(),
    })
    .passthrough(),
);

/** The buyer's ready-check read (`GET /v1/drops/{aggregateId}/me`). */
export const marketplaceDropReadyCheckSchema = z
  .object({
    purchased: z.number().int().min(0),
    perBuyerLimit: z.number().int().positive(),
    remainingAllowance: z.number().int().min(0),
  })
  .passthrough();

export const marketplaceReceiptSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  paymentId: z.uuid(),
  issuerPubky: commercePubkySchema,
  recipientPubky: commercePubkySchema,
  total: marketplaceMoneySchema,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  issuedAt: z.string(),
});

/**
 * `GET /v0/listings/{seller}/{listing}/availability` is public and answers
 * the listing's stock state, the service clock and, for a variant-tracked
 * listing, which sizes are sold out (never a quantity). It is the
 * only hold signal a viewer without a marketplace session can read.
 */
export const marketplacePublicListingAvailabilitySchema = z.object({
  aggregateId: z.string(),
  state: listingStateSchema,
  serverTime: z.string(),
  madeToOrder: z.boolean().optional(),
  // Per size, only for a variant-tracked listing, and without quantities by design.
  variants: z
    .array(z.object({ variantId: z.string().min(1), soldOut: z.boolean(), madeToOrder: z.boolean().optional() }))
    .optional(),
});

export type MarketplacePublicListingAvailability = z.infer<typeof marketplacePublicListingAvailabilitySchema>;
export type MarketplaceListingProjection = z.infer<typeof marketplaceListingProjectionSchema>;
export type MarketplaceSellerListingProjection = z.infer<typeof marketplaceSellerListingProjectionSchema>;
export type MarketplaceNotification = z.infer<typeof marketplaceNotificationSchema> & { kind?: never };
export type MarketplaceUnrecognizedNotification = {
  kind: 'unrecognized';
  id: string;
  index: number;
  type: string;
  createdAt: string;
};
export type MarketplaceNotificationEntry = MarketplaceNotification | MarketplaceUnrecognizedNotification;

export function isRecognizedMarketplaceNotification(
  entry: MarketplaceNotificationEntry,
): entry is MarketplaceNotification {
  return !('kind' in entry);
}
export type MarketplaceOffer = z.infer<typeof marketplaceOfferSchema>;
export type MarketplaceOfferAward = z.infer<typeof marketplaceOfferProjectionSchema>['award'];
export type MarketplaceOrder = z.infer<typeof marketplaceOrderSchema>;
export type MarketplaceParticipantOrder = z.infer<typeof marketplaceParticipantOrderSchema>;
export type MarketplacePublicDrop = z.infer<typeof marketplacePublicDropSchema>;
export type MarketplaceSellerDrop = z.infer<typeof marketplaceSellerDropSchema>;
export type MarketplaceDropReadyCheck = z.infer<typeof marketplaceDropReadyCheckSchema>;
export type MarketplacePayment = z.infer<typeof marketplacePaymentSchema>;
export type MarketplaceReceipt = z.infer<typeof marketplaceReceiptSchema>;

interface MarketplaceOrderParseIssue {
  path: string;
  message: string;
}

export interface MarketplaceOrderParseError {
  kind: 'parse_error';
  index: number;
  orderId: string | null;
  issues: MarketplaceOrderParseIssue[];
}

export interface MarketplaceOrderListResult {
  orders: MarketplaceParticipantOrder[];
  parseErrors: MarketplaceOrderParseError[];
}

const MARKETPLACE_ORDER_PARSE_ID_MAX_LENGTH = 64;
const MARKETPLACE_ORDER_PARSE_VALUE_MAX_LENGTH = 64;
const MARKETPLACE_ORDER_PARSE_MAX_ISSUES = 5;

function formatZodIssuePath(root: string, path: readonly PropertyKey[]): string {
  let formatted = root;
  for (const segment of path) {
    if (typeof segment === 'number') {
      formatted = formatted ? `${formatted}[${segment}]` : `[${segment}]`;
    } else {
      const key = String(segment);
      formatted = formatted ? `${formatted}.${key}` : key;
    }
  }
  return formatted || '(root)';
}

function readSafeValueAtPath(
  raw: unknown,
  path: readonly PropertyKey[],
): { found: true; value: unknown } | { found: false } {
  // Never echo values under deliveryAddress (restricted personal data).
  if (path.some((segment) => String(segment) === 'deliveryAddress')) return { found: false };
  let current: unknown = raw;
  for (const segment of path) {
    if (current === null || current === undefined || typeof current !== 'object') return { found: false };
    if (typeof segment === 'number') {
      if (!Array.isArray(current) || segment < 0 || segment >= current.length) return { found: false };
      current = current[segment];
    } else {
      const key = String(segment);
      if (!Object.prototype.hasOwnProperty.call(current, key)) return { found: false };
      current = (current as Record<string, unknown>)[key];
    }
  }
  return { found: true, value: current };
}

function formatBoundedScalar(value: unknown): string | null {
  if (typeof value === 'string') {
    const bounded =
      value.length > MARKETPLACE_ORDER_PARSE_VALUE_MAX_LENGTH
        ? `${value.slice(0, MARKETPLACE_ORDER_PARSE_VALUE_MAX_LENGTH)}…`
        : value;
    return JSON.stringify(bounded);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return String(value);
  }
  return null;
}

export function formatMarketplaceOrderZodIssues(
  issues: readonly z.core.$ZodIssue[],
  raw: unknown,
  root: string,
): MarketplaceOrderParseIssue[] {
  const formatted: MarketplaceOrderParseIssue[] = [];
  const visible = issues.slice(0, MARKETPLACE_ORDER_PARSE_MAX_ISSUES);
  for (const issue of visible) {
    const path = formatZodIssuePath(root, issue.path);
    let message = issue.message;
    if (issue.code === 'invalid_value') {
      const received = readSafeValueAtPath(raw, issue.path);
      const scalar = received.found ? formatBoundedScalar(received.value) : null;
      if (scalar !== null) {
        message = `invalid value ${scalar} (${issue.message})`;
      }
    }
    formatted.push({ path, message });
  }
  const remaining = issues.length - visible.length;
  if (remaining > 0) {
    formatted.push({
      path: root || '(root)',
      message: `…and ${remaining} more issue${remaining === 1 ? '' : 's'}`,
    });
  }
  return formatted;
}

/** Order schemas use fixed object fields and array indices. Messages or received values may contain private wire data. */
export function marketplaceOrderDiagnosticIssues(issues: readonly z.core.$ZodIssue[], root: string): string[] {
  return issues
    .slice(0, MARKETPLACE_ORDER_PARSE_MAX_ISSUES)
    .map((issue) => `${formatZodIssuePath(root, issue.path)}: ${issue.code}`);
}

export function parseMarketplaceOrderList(
  raw: unknown,
  reportInvalidOrders?: (errors: readonly MarketplaceOrderDiagnostic[]) => void,
): MarketplaceOrderListResult {
  const envelope = z.object({ orders: z.array(z.unknown()) }).safeParse(raw);
  if (!envelope.success) {
    throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned invalid orders.', {
      service: ErrorService.Marketplace,
      operation: 'getOrders',
      context: {
        parseIssues: marketplaceOrderDiagnosticIssues(envelope.error.issues, ''),
      },
    });
  }

  const orders: MarketplaceParticipantOrder[] = [];
  const parseErrors: MarketplaceOrderParseError[] = [];
  const diagnostics: MarketplaceOrderDiagnostic[] = [];

  for (let index = 0; index < envelope.data.orders.length; index += 1) {
    const row = envelope.data.orders[index];
    const parsed = marketplaceParticipantOrderSchema.safeParse(row);
    if (parsed.success) {
      orders.push(parsed.data);
      continue;
    }

    const candidate = typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : null;
    const rawId = candidate && typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const orderId = rawId.length > 0 ? rawId.slice(0, MARKETPLACE_ORDER_PARSE_ID_MAX_LENGTH) : null;
    const issues = formatMarketplaceOrderZodIssues(parsed.error.issues, row, `orders[${index}]`);
    if (reportInvalidOrders) {
      diagnostics.push({ orderId, issues: marketplaceOrderDiagnosticIssues(parsed.error.issues, '') });
    }
    parseErrors.push({
      kind: 'parse_error',
      index,
      orderId,
      issues,
    });
  }

  if (diagnostics.length > 0) reportInvalidOrders?.(diagnostics);

  return { orders, parseErrors };
}

export const MARKETPLACE_NOTIFICATION_TYPE_MAX_LENGTH = 64;
const SAFE_QUARANTINE_TIMESTAMP = new Date(0).toISOString();

export function parseMarketplaceNotificationEntries(
  raw: unknown,
  reportInvalidTypes?: (invalidTypes: readonly string[]) => void,
): MarketplaceNotificationEntry[] {
  const envelope = z.object({ notifications: z.array(z.unknown()) }).safeParse(raw);
  if (!envelope.success) {
    throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Marketplace returned invalid notifications.', {
      service: ErrorService.Marketplace,
      operation: 'getNotifications',
    });
  }

  const invalidTypes = new Set<string>();
  const entries = envelope.data.notifications.map((row, index): MarketplaceNotificationEntry => {
    const parsed = marketplaceNotificationSchema.safeParse(row);
    if (parsed.success) return parsed.data;

    const candidate = typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : {};
    const type =
      typeof candidate.type === 'string'
        ? candidate.type.slice(0, MARKETPLACE_NOTIFICATION_TYPE_MAX_LENGTH)
        : '<unknown>';
    const createdAt =
      typeof candidate.createdAt === 'string' &&
      marketplaceNotificationSchema.shape.createdAt.safeParse(candidate.createdAt).success
        ? candidate.createdAt
        : SAFE_QUARANTINE_TIMESTAMP;
    const id =
      typeof candidate.id === 'string'
        ? candidate.id.slice(0, MARKETPLACE_NOTIFICATION_TYPE_MAX_LENGTH)
        : String(index);
    invalidTypes.add(type);
    return { kind: 'unrecognized', id, index, type, createdAt };
  });

  if (invalidTypes.size > 0) reportInvalidTypes?.([...invalidTypes].sort());

  return entries;
}
