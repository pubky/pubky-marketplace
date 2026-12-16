import { REVIEW_NOTIFICATION_COPY } from '@/config/commerce-copy';
import { formatBitcoinAwareMoney } from '@/libs/commerce/bitcoin-payment-code';
import type { MarketplaceNotification } from '@/services/marketplace/marketplace';
import {
  bitcoinNotificationCopy,
  DIGITAL_DELIVERED_COPY,
  type DigitalDeliveryNotice,
  marketplaceNotificationKey,
} from '@/services/marketplace/marketplace-activity-copy';

type MarketplaceNotificationActionInput = {
  type: MarketplaceNotification['type'];
  amount?: { amountMinor: number; currency: string; exponent: number };
  digitalDelivery?: DigitalDeliveryNotice;
  reviewReason?: string | null;
};

/**
 * Action text rendered after the actor's username, mirroring the social
 * rows' "<username> <action>" grammar. Phrasing stays mechanical — it only
 * claims what the notification type itself asserts. When the payload
 * carries an amount (the §8-permitted monetary context the recipient
 * already sees in a projection), it is appended through
 * `formatBitcoinAwareMoney`, so bitcoin renders per BIP-177 (₿ + grouped base
 * units, never "sats"). Exhaustive: adding a notification type fails
 * compilation.
 */
export function getMarketplaceNotificationActionText(
  notification: MarketplaceNotificationActionInput,
  translate?: (key: string, values?: { money: string }) => string,
  locale?: string,
): string {
  const key = marketplaceNotificationKey(notification.type, notification.digitalDelivery, notification.reviewReason);
  if (notification.type === 'order_delivered' && notification.digitalDelivery) {
    return translate ? translate(key) : DIGITAL_DELIVERED_COPY[notification.digitalDelivery].action;
  }
  const bitcoin = bitcoinNotificationCopy(notification);
  if (bitcoin) return translate ? translate(key) : bitcoin.action;
  const base = translate ? translate(key) : getBaseActionText(notification.type);
  if (!notification.amount) return base;
  const money = formatBitcoinAwareMoney(notification.amount, locale);
  switch (notification.type) {
    case 'offer_received':
      return translate ? translate(key + '_amount', { money }) : `sent you an offer of ${money}`;
    case 'offer_countered':
      return translate ? translate(key + '_amount', { money }) : `countered an offer at ${money}`;
    case 'offer_accepted':
      return translate ? translate(key + '_amount', { money }) : `accepted an offer of ${money}`;
    case 'offer_rejected':
      return translate ? translate(key + '_amount', { money }) : `declined an offer of ${money}`;
    case 'outbid':
      return translate ? translate(key + '_amount', { money }) : `outbid you in an auction — now at ${money}`;
    case 'auction_won':
      return translate ? translate(key + '_amount', { money }) : `closed an auction you won at ${money}`;
    case 'auction_ended':
      return translate ? translate(key + '_amount', { money }) : `ended an auction at ${money}`;
    default:
      // Other types never carry amounts today; if one ever does, render the
      // mechanical base text rather than inventing phrasing for it.
      return base;
  }
}

function getBaseActionText(type: MarketplaceNotification['type']): string {
  switch (type) {
    case 'message_received':
      return 'sent you a market message';
    case 'offer_received':
      return 'sent you an offer';
    case 'offer_countered':
      return 'countered an offer';
    case 'offer_accepted':
      return 'accepted an offer';
    case 'offer_rejected':
      return 'declined an offer';
    case 'outbid':
      return 'outbid you in an auction';
    case 'auction_won':
      return 'closed an auction you won';
    case 'auction_ended':
      return 'ended an auction';
    case 'order_created':
      return 'started checkout';
    case 'payment_method_bound':
      return 'connected a payment method';
    case 'fiat_payment_reported':
      return 'reported a payment';
    case 'payment_confirmed':
      return 'confirmed payment for an order';
    case 'bitcoin_manual_review':
      return 'flagged a bitcoin payment for a decision';
    case 'bitcoin_payment_seen':
      return 'saw a Bitcoin payment waiting for your confirmation';
    case 'usdt_payment_seen':
      return 'saw a USDT payment waiting for your confirmation';
    case 'paypal_payment_seen':
      return 'reported a PayPal payment waiting for your confirmation';
    case 'digital_released':
      return 'released your purchase';
    case 'bitcoin_prepare_voided':
      return 'expired a bitcoin payment';
    case 'order_cancelled':
      return 'updated an order cancellation';
    case 'order_cancelled_terms_change':
      return 'cancelled because the seller changed the pickup terms';
    case 'order_shipped':
      return 'shipped your order';
    case 'tracking_updated':
      return 'updated the tracking for your order';
    case 'order_delivery_assumed':
      return 'marked an order delivered automatically';
    case 'order_delivered':
      return 'confirmed delivery of an order';
    case 'order_completed':
      return 'completed an order';
    case 'return_updated':
      return 'updated a return';
    case 'refund_recorded':
      return 'recorded a refund';
    case 'refund_destination_confirmed':
      return 'confirmed a USDT refund address for an order';
    case 'review_received':
      return 'left you a review';
    case 'review_waiting':
      return REVIEW_NOTIFICATION_COPY.waiting.action;
    case 'review_released':
      return REVIEW_NOTIFICATION_COPY.released.action;
    case 'pickup_details_updated':
      return 'updated the pickup details';
    case 'pickup_details_cleared':
      return 'removed the pickup details';
    case 'pickup_ready':
      return 'marked your order ready for pickup';
    case 'payment_refund_required':
      return 'requires a refund for a late payment';
    case 'drop_sold_out':
      return 'sold out a drop';
    case 'payment_reversal_cancelled':
      return 'restored a disputed payment';
    case 'moderation_decision':
      return 'sent you a moderation decision';
    default: {
      const exhaustiveCheck: never = type;
      return exhaustiveCheck;
    }
  }
}
