'use client';

import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { orderRefundEntry, orderReturnEntry } from '@/libs/commerce/bitcoin-payment-code';
import { buyerSellerRatings, reviewListingAggregateId, reviewsOfReviewer } from '@/libs/commerce/order-reviews';
import { resolveTrackingCarrierName } from '@/libs/commerce/order-tracking';
import { orderCommandPayloadIssues } from '@/libs/commerce/transaction-commands';
import { isUsdtRefundOrder, normalizeArbitrumTxHash } from '@/libs/commerce/usdt-refund';
import { Logger } from '@/libs/logger/logger';
import { toast } from '@/molecules/Toaster/toast';
import { parseMajorAmountToMinor } from '@/pipes/money/money.parse';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';
import {
  formatOrderMajor,
  type MarketplaceOrderActionData,
  marketplaceOrderActionDefaults,
  marketplaceOrderActionSchemaFor,
  paypalRefundedMinor,
  type ReviewItemDraft,
} from './useMarketplaceOrderAction.types';

export function useMarketplaceOrderAction(
  order: MarketplaceOrder,
  actOnOrder: (order: MarketplaceOrder, kind: string, payload: Record<string, unknown>) => Promise<boolean>,
) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useMarketplaceOrderAction');
  const refundedMinor = paypalRefundedMinor(order);
  const refundEntry = orderRefundEntry(order);
  const returnEntry = orderReturnEntry(order);
  const isUsdt = isUsdtRefundOrder(order);
  const rail = isUsdt
    ? 'usdt'
    : order.paymentMethod === 'paypal'
      ? 'paypal'
      : order.refundCap?.unit === 'sat'
        ? 'bitcoin'
        : 'other';
  const form = useForm<MarketplaceOrderActionData>({
    resolver: useLocalizedFormResolver(marketplaceOrderActionSchemaFor(refundEntry, returnEntry, refundedMinor, rail)),
    defaultValues: marketplaceOrderActionDefaults,
    mode: 'onChange',
  });

  const setAction = (
    action: MarketplaceOrderActionData['action'],
    overrides: Partial<MarketplaceOrderActionData> = {},
  ) => {
    form.reset({
      ...marketplaceOrderActionDefaults,
      action,
      amount:
        action === 'refund'
          ? formatOrderMajor({
              amountMinor: Math.max(0, refundEntry.amountMinor - refundedMinor),
              exponent: refundEntry.exponent,
            })
          : formatOrderMajor(returnEntry),
      ...overrides,
    });
  };

  // A payload the Shop's own command contract refuses never leaves the
  // client, and `actOnOrder` would only toast a generic failure: the dialog
  // says so itself.
  const send = async (kind: string, payload: Record<string, unknown>) => {
    const issues = orderCommandPayloadIssues(kind, order.id, payload);
    if (!issues) return await actOnOrder(order, kind, payload);
    Logger.error('[useMarketplaceOrderAction] The Shop refused its own order command', { kind, issues });
    form.setError('root', { message: productText('thisCouldNotBeSentTheShopRefusedThe') });
    return false;
  };

  const submit = async (): Promise<boolean> => {
    let succeeded = false;
    await form.handleSubmit(async (data) => {
      switch (data.action) {
        case 'cancel':
          succeeded = await send('order.cancel_request', { reason: data.reason });
          break;
        case 'ship':
          // The service's `carrier` field is a structured free string; the
          // curated select writes the registry's canonical display name into
          // it (resolvable back to a tracking link on the buyer side), and
          // "Other" passes the seller's own carrier name through verbatim, or
          // `Other` when none was given. The tracking number is optional: a
          // blank one is left out and added later with
          // `fulfillment.update_tracking`.
          succeeded = await send('fulfillment.ship', {
            carrier: resolveTrackingCarrierName(data.carrierChoice, data.carrier),
            ...(data.trackingNumber ? { trackingNumber: data.trackingNumber } : {}),
          });
          break;
        case 'return': {
          const amountMinor = parseMajorAmountToMinor(data.amount, returnEntry.exponent);
          if (amountMinor === null) break;
          succeeded = await send('return.request', {
            reason: data.reason,
            requestedAmountMinor: amountMinor,
          });
          break;
        }
        case 'refund': {
          const amountMinor = parseMajorAmountToMinor(data.amount, refundEntry.exponent);
          if (amountMinor === null) break;
          // The record replaces PayPal's running sum, so it carries the
          // recorded total, never below what PayPal already refunded.
          succeeded = await send('refund.record_external', {
            amountMinor: refundedMinor + amountMinor,
            transactionId: isUsdt ? normalizeArbitrumTxHash(data.transactionId) : data.transactionId,
            // Named only from the cap the service projected: one that predates
            // the unit refuses a payload field it does not know.
            ...(order.refundCap ? { amountUnit: order.refundCap.unit } : {}),
          });
          break;
        }
        case 'review':
          if (data.reviewItems.length > 0) {
            succeeded = await send('review.create', {
              items: reviewItemTerms(data.reviewItems),
              ...sellerRatingTerms(data),
              // D2 both-sides consent: this is only half the gate — the
              // service includes a band only when the seller also consented.
              allowAmountBand: data.allowAmountBand,
            });
            break;
          }
          succeeded = await send('review.create', {
            rating: Number(data.rating),
            text: data.text,
            allowAmountBand: data.allowAmountBand,
          });
          break;
        case 'review_edit': {
          // Durable service only (24h edit window). `actOnOrder` sources
          // `expected_revision` from the loaded order. A revision conflict
          // re-reads the order and succeeds when that review is already there.
          if (data.reviewItems.length === 0) {
            succeeded = await send('review.update', {
              rating: Number(data.rating),
              text: data.text,
            });
            break;
          }
          // Only the listings whose stars or text changed are sent, so an
          // edit revises only those records. The service takes seller
          // ratings with at least one item, so a seller-only change sends the
          // first, unchanged.
          const own = reviewsOfReviewer(order, order.buyerPubky);
          const changed = data.reviewItems.filter((item) => {
            const current = own.find(
              (review) => reviewListingAggregateId(order, review) === `listing:${order.sellerPubky}_${item.listingId}`,
            );
            return current === undefined || current.rating !== Number(item.rating) || current.text !== item.text;
          });
          const rated = buyerSellerRatings(order);
          const seller = sellerRatingTerms(data);
          const sellerChanged =
            seller.seller !== undefined &&
            (rated?.shipping !== seller.seller.shipping || rated?.communication !== seller.seller.communication);
          if (changed.length === 0 && !sellerChanged) {
            toast({ variant: 'info', description: ui('nothingChangedInYourReview') });
            succeeded = true;
            break;
          }
          succeeded = await send('review.update', {
            items: reviewItemTerms(changed.length > 0 ? changed : data.reviewItems.slice(0, 1)),
            ...(sellerChanged ? seller : {}),
          });
          break;
        }
      }
    })();
    return succeeded;
  };

  return { form, setAction, submit };
}

function reviewItemTerms(items: ReviewItemDraft[]) {
  return items.map(({ listingId, rating, text }) => ({ listingId, rating: Number(rating), text }));
}

/** The seller ratings of a review form: both or neither (the schema refuses one alone). */
function sellerRatingTerms(data: MarketplaceOrderActionData) {
  return data.sellerShipping === ''
    ? {}
    : { seller: { shipping: Number(data.sellerShipping), communication: Number(data.sellerCommunication) } };
}
