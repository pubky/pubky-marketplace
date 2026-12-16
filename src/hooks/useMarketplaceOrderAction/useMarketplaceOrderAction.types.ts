import { z } from 'zod';
import { COMMERCE_REVIEW_TEXT_MAX_CHARS } from '@/config/commerce';
import { CARRIER_CHOICE_COPY, carrierChoiceFieldSchema, NO_CARRIER_CHOICE } from '@/libs/commerce/carrier-choice';
import { codePointLength, trimmedText } from '@/libs/commerce/code-point-text';
import {
  buyerSellerRatings,
  orderReviewListings,
  type OrderReviewSource,
  reviewListingAggregateId,
  reviewsOfReviewer,
  unreviewedListings,
} from '@/libs/commerce/order-reviews';
import { isArbitrumTxHash, USDT_REFUND_VALIDATION } from '@/libs/commerce/usdt-refund';
import { minorToMajorString, parseMajorAmountToMinor } from '@/pipes/money/money.parse';

const REVIEW_STARS = /^[1-5]$/;

/** One listing of the order in the buyer's review: stars are required, text is optional. */
const reviewItemDraftSchema = z.object({
  listingId: z.string(),
  title: z.string(),
  rating: z.string().trim(),
  text: trimmedText({ max: COMMERCE_REVIEW_TEXT_MAX_CHARS, message: 'Use 5,000 characters or fewer.' }),
});

export type ReviewItemDraft = z.infer<typeof reviewItemDraftSchema>;

export const marketplaceOrderActionSchema = z
  .object({
    action: z.enum(['cancel', 'ship', 'return', 'refund', 'review', 'review_edit']),
    reason: trimmedText({ max: 2_000, message: 'Use 2,000 characters or fewer.' }),
    /** Curated carrier id from the registry, or `other` with a free-text name below; required to ship, with no default. */
    carrierChoice: carrierChoiceFieldSchema,
    carrier: trimmedText({ max: 100, message: 'Use 100 characters or fewer.' }),
    trackingNumber: trimmedText({ max: 200, message: 'Use 200 characters or fewer.' }),
    amount: z.string().trim(),
    transactionId: trimmedText({ max: 200, message: 'Use 200 characters or fewer.' }),
    /** The v1 rating and text a seller gives the buyer (and any review while `reviewItems` is empty). */
    rating: z.string().trim(),
    text: trimmedText({ max: COMMERCE_REVIEW_TEXT_MAX_CHARS, message: 'Use 5,000 characters or fewer.' }),
    /** The buyer's per-listing reviews (per-item terms); empty for the v1 review. */
    reviewItems: z.array(reviewItemDraftSchema),
    /** The buyer's optional seller ratings; both or neither, empty meaning unrated. */
    sellerShipping: z.string().trim(),
    sellerCommunication: z.string().trim(),
    /**
     * Buyer-side amount-band opt-in (ratified D2): rendered only when the
     * seller's standing consent allows bands at all; the attestation carries
     * a band only when both sides agreed.
     */
    allowAmountBand: z.boolean(),
  })
  .superRefine((data, context) => {
    if (['cancel', 'return'].includes(data.action) && !data.reason) {
      context.addIssue({ code: 'custom', path: ['reason'], message: 'Reason is required.' });
    }
    // The service's own limits: 500 characters for a cancellation, 1,000 for a return.
    const reasonMax = data.action === 'cancel' ? 500 : data.action === 'return' ? 1_000 : null;
    if (reasonMax !== null && codePointLength(data.reason) > reasonMax) {
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: `Keep the reason to ${reasonMax.toLocaleString('en-US')} characters.`,
      });
    }
    if (data.action === 'ship' && data.carrierChoice === NO_CARRIER_CHOICE) {
      context.addIssue({ code: 'custom', path: ['carrierChoice'], message: CARRIER_CHOICE_COPY.required });
    }
    if (data.action === 'refund') {
      // Up to six decimals here (USDT millionths); `marketplaceOrderActionSchemaFor` caps them at the order's units.
      if (!/^\d+(?:\.\d{1,6})?$/.test(data.amount)) {
        context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter a valid refund amount.' });
      }
    }
    if (!['review', 'review_edit'].includes(data.action)) return;
    if (data.reviewItems.length === 0) {
      if (!REVIEW_STARS.test(data.rating)) {
        context.addIssue({ code: 'custom', path: ['rating'], message: 'Choose a rating.' });
      }
      if (!data.text) {
        context.addIssue({ code: 'custom', path: ['text'], message: 'Review text is required.' });
      }
      return;
    }
    data.reviewItems.forEach((item, index) => {
      if (!REVIEW_STARS.test(item.rating)) {
        context.addIssue({ code: 'custom', path: ['reviewItems', index, 'rating'], message: 'Choose a rating.' });
      }
    });
    const sellerRated = data.sellerShipping !== '' || data.sellerCommunication !== '';
    if (sellerRated && (!REVIEW_STARS.test(data.sellerShipping) || !REVIEW_STARS.test(data.sellerCommunication))) {
      context.addIssue({
        code: 'custom',
        path: ['sellerCommunication'],
        message: 'Rate both shipping and communication, or leave both blank.',
      });
    }
  });

export type MarketplaceOrderActionData = z.infer<typeof marketplaceOrderActionSchema>;

/**
 * What the refund dialog is capped against, in the units the refund is
 * recorded in: the sats received for a Bitcoin order, the USDT received for a
 * USDT order, else the order total. The service stores one partial refund when
 * `1 <= amount_minor <= cap`.
 */
export type MarketplaceRefundCap = {
  amountMinor: number;
  exponent: number;
};

export function formatOrderMajor(total: MarketplaceRefundCap): string {
  return minorToMajorString(total.amountMinor, total.exponent);
}

/**
 * A return request uses the merchandise total in the order's units. The service's refund cap can use a different asset.
 * The entered amount is what has not been recorded yet: the whole refund,
 * or what was refunded outside PayPal after PayPal refunds (`refundedMinor`).
 * The recorded total, `refundedMinor` plus the entry, must be positive and
 * at most the cap.
 */
export function marketplaceOrderActionSchemaFor(
  refundCap: MarketplaceRefundCap,
  returnCap: MarketplaceRefundCap,
  refundedMinor = 0,
  rail: 'paypal' | 'usdt' | 'bitcoin' | 'other' = 'other',
) {
  return marketplaceOrderActionSchema.superRefine((data, context) => {
    if (data.action === 'return') {
      const amountMinor = parseMajorAmountToMinor(data.amount, returnCap.exponent);
      if (amountMinor === null || amountMinor <= 0) {
        context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter a valid amount for the return.' });
      } else if (amountMinor > returnCap.amountMinor) {
        context.addIssue({
          code: 'custom',
          path: ['amount'],
          message: 'The requested amount exceeds the order total.',
        });
      }
    }
    if (data.action !== 'refund') return;
    // A USDT refund is recorded with the Arbitrum transaction hash, which the
    // service checks as `0x` + 64 hex; any other rail takes free evidence.
    if (rail === 'usdt') {
      if (!isArbitrumTxHash(data.transactionId)) {
        context.addIssue({
          code: 'custom',
          path: ['transactionId'],
          message: USDT_REFUND_VALIDATION.referenceRequired,
        });
      }
    } else if (codePointLength(data.transactionId) < 8) {
      context.addIssue({ code: 'custom', path: ['transactionId'], message: 'Transaction evidence is required.' });
    }
    if (!/^\d+(?:\.\d{1,6})?$/.test(data.amount)) return;
    if (refundCap.exponent === 0 && data.amount.includes('.')) {
      context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter a whole number.' });
      return;
    }
    const amountMinor = parseMajorAmountToMinor(data.amount, refundCap.exponent);
    if (amountMinor === null || (refundedMinor === 0 && amountMinor === 0)) {
      context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter a valid refund amount.' });
      return;
    }
    if (amountMinor > refundCap.amountMinor - refundedMinor) {
      context.addIssue({
        code: 'custom',
        path: ['amount'],
        message:
          rail === 'usdt'
            ? 'Enter a refund up to the USDT received.'
            : refundedMinor === 0
              ? rail === 'bitcoin'
                ? 'Enter a refund up to the bitcoin received.'
                : 'Enter a refund up to the order total.'
              : rail === 'paypal'
                ? 'Enter a refund up to the amount PayPal has not refunded.'
                : 'Enter a refund up to the amount not yet recorded.',
      });
    }
  });
}

/**
 * What PayPal refund notifications already recorded on an order the seller
 * can still record a refund on. A seller's own record always moves the order
 * to `refunded_external`, so an `externalRefund` on `return_received` or
 * `cancelled` is PayPal's running sum.
 */
export function paypalRefundedMinor(order: { externalRefund?: { amountMinor: number } | null }): number {
  return order.externalRefund?.amountMinor ?? 0;
}

export const marketplaceOrderActionDefaults: MarketplaceOrderActionData = {
  action: 'cancel',
  reason: '',
  carrierChoice: NO_CARRIER_CHOICE,
  carrier: '',
  trackingNumber: '',
  amount: '',
  transactionId: '',
  rating: '5',
  text: '',
  reviewItems: [],
  sellerShipping: '',
  sellerCommunication: '',
  allowAmountBand: false,
};

/** Stars a listing starts at in the review dialog. */
export const REVIEW_DEFAULT_RATING = '5';

/**
 * The buyer's review dialog, as form overrides. A new review lists the
 * listings not reviewed yet; an edit lists the reviewed ones with their
 * stars and text, and the seller ratings already given. When the order
 * already carries seller ratings, a review that only adds listings leaves
 * them alone (the service copies them onto the new records), so the
 * dialog does not ask again.
 */
export function buyerReviewFormValues(
  order: OrderReviewSource,
  mode: 'review' | 'review_edit',
): Pick<MarketplaceOrderActionData, 'reviewItems' | 'sellerShipping' | 'sellerCommunication'> {
  const rated = buyerSellerRatings(order);
  if (mode === 'review') {
    return {
      reviewItems: unreviewedListings(order).map(({ listingId, title }) => ({
        listingId,
        title,
        rating: REVIEW_DEFAULT_RATING,
        text: '',
      })),
      sellerShipping: '',
      sellerCommunication: '',
    };
  }
  const own = reviewsOfReviewer(order, order.buyerPubky);
  return {
    reviewItems: orderReviewListings(order).flatMap(({ listingAggregateId, listingId, title }) => {
      const review = own.find((candidate) => reviewListingAggregateId(order, candidate) === listingAggregateId);
      return review === undefined ? [] : [{ listingId, title, rating: String(review.rating), text: review.text }];
    }),
    sellerShipping: rated === null ? '' : String(rated.shipping),
    sellerCommunication: rated === null ? '' : String(rated.communication),
  };
}
