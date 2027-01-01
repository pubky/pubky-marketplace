/** Exact Shop copy for exclusive checkout holds (issue #50). */
import type { BitcoinText } from '@/libs/commerce/bitcoin-buyer-status';
import { observedPaymentRail } from '@/libs/commerce/paykit-rail';
import type { PaykitServerApi } from '@/libs/runtime-config/runtime-config.schema';
import { formatDateTime } from '@/libs/utils/dateTime';

export const PAYMENT_WINDOW_ELAPSED_REASON = 'payment window elapsed';

/** The reasons the service cancels an unpaid checkout on its own, never the buyer (workers.rs). */
export const SYSTEM_LAPSE_REASONS: ReadonlySet<string> = new Set([
  PAYMENT_WINDOW_ELAPSED_REASON,
  'checkout idle elapsed',
]);

/**
 * Every cancellation reason the service writes itself rather than taking from
 * the buyer: the lapses above, a seller closing a payment after manual review,
 * and a payment it had to refuse (`bitcoin_review.rs`, `workers.rs`).
 */
export const SERVICE_CANCEL_REASONS: ReadonlySet<string> = new Set([
  ...SYSTEM_LAPSE_REASONS,
  'closed after manual review',
  'digital delivery unavailable at payment',
  'seller annual limit reached',
]);

/**
 * Whether an unpaid order was cancelled other than by a lapse the service
 * applied (Pay by, an idle checkout): the badge then reads "Order cancelled".
 * An order with no reason keeps reading as an elapsed window (#359).
 */
export function isCancelledNotLapsed(order: { state: string; cancellationReason?: string | null }): boolean {
  return (
    order.state === 'cancelled' &&
    Boolean(order.cancellationReason) &&
    !SYSTEM_LAPSE_REASONS.has(order.cancellationReason ?? '')
  );
}

/** Whether the buyer cancelled the order: a reason they gave, not one the service wrote. */
export function isBuyerCancelledUnpaid(order: { state: string; cancellationReason?: string | null }): boolean {
  return isCancelledNotLapsed(order) && !SERVICE_CANCEL_REASONS.has(order.cancellationReason ?? '');
}

export const UNBOUND_BACK_CANCEL_REASON = 'Released hold before choosing a payment method.';

export const CHECKOUT_HOLD_COPY = {
  listingReserved:
    'Another buyer is currently paying for this item. If payment does not complete, it will become available again.',
  heldForYouCta: 'Held for you · view your order',
  heldForYouOfferCta: 'Held for you · continue checkout',
  heldWhileAnotherPays: 'Held while another buyer pays',
  holdOwnerCheckPrompt: 'Is this your hold? Approve purchases to check.',
  expiredNoLateMoney: 'Payment window elapsed. The item is available again.',
  cancelledByBuyer:
    'You cancelled this checkout before paying. A payment that still arrives is reconciled manually, never silently applied or discarded.',
  cancelledByBuyerSeller: 'The buyer cancelled this checkout before paying.',
  pendingBitcoinPaymentBuyer:
    'If a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again.',
  lateCompleteBuyer:
    'Your payment arrived after the hold window. The item was still available, so this order is now paid.',
  lateCompleteSeller: 'A late payment completed this order. The item is sold.',
  refundRequiredBuyer:
    'Your payment arrived after another buyer took this item. This order cannot be completed. The seller must return your funds.',
  refundRequiredBitcoinSeller:
    'Return the observed bitcoin to the buyer. This marketplace cannot reverse Bitcoin. Message the buyer for a return address, send the transaction, then record it as an external refund.',
  refundRequiredUsdtSeller:
    'Return the received USDT to the buyer. This marketplace cannot reverse an Arbitrum transfer. Send it from Bitkit, then record the refund.',
  refundRequiredPaypalSeller:
    'Refund this PayPal payment from your PayPal account. This marketplace cannot refund PayPal. Then record the refund.',
} as const;

/** An exact local timestamp including the day. Holds can run 24 hours. */
export function formatOrderInstant(value: string | null | undefined, locale?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatDateTime(date, { locale });
}

export function formatHoldDeadline(holdExpiresAt: string | null | undefined, locale?: string): string | null {
  return formatOrderInstant(holdExpiresAt, locale);
}

type PayByOrder = {
  createdAt?: string | null;
  holdExpiresAt?: string | null;
  paykitExpiresAt?: string | null;
  paykitApprovalExpiresAt?: string | null;
  paykitRequestState?: string | null;
  auctionAggregateId?: string | null;
};

/**
 * The deadline the buyer is told to pay by. An auction winner's order starts
 * from the reservation-based hold; once Paykit activates the request, the
 * request's own deadline is the wallet's real one, so that is shown instead.
 * Every other order keeps the hold deadline.
 */
export function buyerPayByDeadline(order: PayByOrder): string | null {
  const requestDeadline = order.paykitExpiresAt;
  const activated = Boolean(order.paykitRequestState) && order.paykitRequestState !== 'preparing';
  if (order.auctionAggregateId && activated && requestDeadline && formatHoldDeadline(requestDeadline)) {
    return requestDeadline;
  }
  return order.holdExpiresAt ?? null;
}

export const APPROVE_IN_BITKIT_FALLBACK_COPY =
  'Approve in Bitkit soon: Bitkit expires a request you have not approved before the payment window ends.';

/**
 * The fork's midpoint stays at or after activation only while the buyer bound
 * the request within one payment window of creating the order, so the span from
 * creation to the deadline is at most two windows. Past twice the Shop's
 * 30-minute Bitcoin window (`BITCOIN_PAYMENT_WINDOW_SECONDS`), the request was
 * bound late (a re-bind, a long hold) and the line names no time.
 */
const MAX_TIMED_APPROVAL_SPAN_MS = 60 * 60 * 1000;

/** The margin a hold can run past its Paykit deadline (pubky-marketplace-service #150). */
const HOLD_SKEW_MARGIN_MS = 60 * 1000;

/**
 * How long before its payment deadline paykit-server v0.2 ends a request's
 * proposal. A payment window under two minutes keeps half of itself instead.
 */
const PROPOSAL_END_MARGIN_MS = 60 * 1000;

/** The end of the approval that the order itself carries, or NaN. */
const orderApprovalEnd = (order: PayByOrder): number => Date.parse(order.paykitApprovalExpiresAt ?? '');

/**
 * The latest instant the buyer can approve the request in Bitkit, or null when
 * the Shop names none. Bitkit expires a request the buyer has not approved at
 * its `proposal_expires_at` (issue #358), which an active `upstream` order
 * carries as `paykitApprovalExpiresAt`. For any other order, and from a service
 * that does not send it, the Shop works it out:
 *  - `upstream` sets it to a minute before the payment deadline, or to half
 *    the payment window when that is under two minutes. The order does not
 *    carry the window, but it is at least as long as the time left: while two
 *    minutes are left the margin is a minute, and after that the order gets no
 *    time. The order has the deadline (`paykitExpiresAt`) once the request is
 *    active. Until then it has only the hold from the bind, which can end up
 *    to 15 minutes later, so it gets no time either.
 *  - `fork` sets it to the payment deadline itself. This takes the midpoint of
 *    order creation and that deadline (or its hold, less the hold's 60 s
 *    margin), which is earlier than it has to be and never later than the
 *    wallet's own. Once it has passed, the order gets no time, as Bitkit may
 *    still take the approval.
 *
 * An auction order is created at close and may activate much later, so it gets
 * no such time, as does any order bound long after creation.
 */
export function approveInBitkitDeadline(order: PayByOrder, api: PaykitServerApi, nowMs: number): string | null {
  const approvalEnd = orderApprovalEnd(order);
  if (Number.isFinite(approvalEnd)) return new Date(approvalEnd).toISOString();
  if (order.auctionAggregateId) return null;
  const created = order.createdAt ? new Date(order.createdAt).getTime() : NaN;
  const deadline = order.paykitExpiresAt
    ? new Date(order.paykitExpiresAt).getTime()
    : api === 'fork' && order.holdExpiresAt
      ? new Date(order.holdExpiresAt).getTime() - HOLD_SKEW_MARGIN_MS
      : NaN;
  if (!Number.isFinite(created) || !Number.isFinite(deadline) || deadline <= created) return null;
  if (deadline - created > MAX_TIMED_APPROVAL_SPAN_MS) return null;
  if (api === 'fork') {
    const midpoint = created + (deadline - created) / 2;
    return midpoint > nowMs ? new Date(midpoint).toISOString() : null;
  }
  if (deadline - nowMs < 2 * PROPOSAL_END_MARGIN_MS) return null;
  return new Date(deadline - PROPOSAL_END_MARGIN_MS).toISOString();
}

/**
 * Bitkit takes no approval of the request any more, although one given in time
 * can still pay while the hold lasts. An order without the end of the approval
 * asks for it until the request's payment deadline, up to a minute longer than
 * `upstream` takes it (see {@link approveInBitkitDeadline}).
 */
export function isApprovalInBitkitOver(order: PayByOrder, nowMs: number): boolean {
  const approvalEnd = orderApprovalEnd(order);
  if (Number.isFinite(approvalEnd)) return nowMs >= approvalEnd;
  const deadline = Date.parse(order.paykitExpiresAt ?? '');
  return deadline > Date.parse(order.createdAt ?? '') && nowMs >= deadline;
}

/**
 * The page asks the buyer of a Paykit or USDT order for no payment any more: Bitkit takes no approval, or the item's
 * hold has ended. The hold decides when the order carries neither the request's deadline nor the end of its approval.
 */
export function isPaykitPaymentTimeOver(order: PayByOrder, nowMs: number): boolean {
  return isApprovalInBitkitOver(order, nowMs) || nowMs >= Date.parse(order.holdExpiresAt ?? '');
}

export function approveInBitkitCopy(
  order: PayByOrder,
  api: PaykitServerApi,
  nowMs: number,
  t?: BitcoinText,
  locale?: string,
): string {
  const time = formatOrderInstant(approveInBitkitDeadline(order, api, nowMs), locale);
  if (t) return time ? t('approveTimed', { time }) : t('approveSoon');
  return time ? `Approve in Bitkit by ${time}.` : APPROVE_IN_BITKIT_FALLBACK_COPY;
}

/**
 * The approval in Bitkit ends at a known time and the item is held for longer, until the time {@link buyerPayByDeadline}
 * names. That time can instead be an auction winner's payment deadline, which says nothing about the hold.
 */
export function approvalEndsBeforeHold(order: PayByOrder, api: PaykitServerApi, nowMs: number): boolean {
  if (!order.holdExpiresAt || buyerPayByDeadline(order) !== order.holdExpiresAt) return false;
  return Date.parse(approveInBitkitDeadline(order, api, nowMs) ?? '') < Date.parse(order.holdExpiresAt);
}

export function holderUnboundCopy(holdExpiresAt: string | null | undefined, t?: BitcoinText, locale?: string): string {
  const time = formatHoldDeadline(holdExpiresAt, locale);
  if (t) return time ? t('heldUntil', { time }) : t('heldOnStart');
  return time ? `The item is held for you until ${time}.` : 'The item is held for you once a payment starts.';
}

export function holderBoundCopy(holdExpiresAt: string | null | undefined, t?: BitcoinText, locale?: string): string {
  const time = formatHoldDeadline(holdExpiresAt, locale);
  if (t) return time ? t('payRestock', { time }) : t('restock');
  return time ? `Pay by ${time}. If the window ends, the item restocks.` : 'If the window ends, the item restocks.';
}

export function isLateCompletionOrder(order: { state: string; cancellationReason?: string | null }): boolean {
  return order.state === 'paid' && order.cancellationReason === PAYMENT_WINDOW_ELAPSED_REASON;
}

export function isRefundRequiredPayment(payment: { reviewReason?: string | null } | null | undefined): boolean {
  return payment?.reviewReason === 'refund_required';
}

/** The seller, or PayPal, recorded that money went back, in full or in part. */
export function isRefundRecorded(order: { state: string; externalRefund?: unknown }): boolean {
  return Boolean(order.externalRefund) || order.state === 'refunded_external';
}

type RefundableOrder = {
  state: string;
  paymentMethod?: string | null;
  total: { amountMinor: number };
  externalRefund?: { amountMinor: number } | null;
};

/**
 * Nothing is left to return. A refund the seller records ends the order,
 * whatever its amount. PayPal's own notifications add up on `externalRefund`
 * instead, and the order keeps its state until they reach the total.
 */
export function isRefundClosed(order: RefundableOrder): boolean {
  if (order.state === 'refunded_external' || order.state === 'refunded_partial') return true;
  if (!order.externalRefund) return false;
  return order.paymentMethod !== 'paypal' || order.externalRefund.amountMinor >= order.total.amountMinor;
}

/** The payment has to go back, in full or what a partial refund left. The reason itself stays after the refund. */
export function isRefundOutstanding(
  order: RefundableOrder,
  payment: { reviewReason?: string | null; resolutionOutcome?: string | null } | null | undefined,
): boolean {
  return isRefundRequiredPayment(payment) && payment?.resolutionOutcome !== 'refunded' && !isRefundClosed(order);
}

export function isHoldExpiredNoLateMoney(
  order: { state: string; cancellationReason?: string | null; externalRefund?: unknown },
  payment: { state: string; reviewReason?: string | null; resolutionOutcome?: string | null } | null | undefined,
): boolean {
  return (
    (order.state === 'cancelled' || payment?.state === 'expired') &&
    order.cancellationReason === PAYMENT_WINDOW_ELAPSED_REASON &&
    // A payment in review waits for the seller, whatever the reason, and one whose review closed has its own outcome.
    payment?.state !== 'manual_review' &&
    payment?.resolutionOutcome !== 'abandoned' &&
    !isRefundRecorded(order) &&
    payment?.reviewReason !== 'refund_required' &&
    payment?.reviewReason !== 'upstream_inconsistent' &&
    payment?.reviewReason !== 'unknown' &&
    !isLateCompletionOrder(order)
  );
}

/**
 * The watcher no longer sees the payment, so nothing asks the seller to send its money back. USDT only: the service
 * keeps the mark current for no other rail, and a stale one must not hide a buyer's refund.
 */
export function isPaymentGone(order: {
  paymentMethod?: string | null;
  paymentAsset?: string | null;
  paykitObservation?: { disappeared?: boolean | null } | null;
}): boolean {
  return observedPaymentRail(order) === 'usdt' && order.paykitObservation?.disappeared === true;
}

export function refundRequiredSellerCopy(paymentMethod: string | null | undefined): string {
  if (paymentMethod === 'paypal') return CHECKOUT_HOLD_COPY.refundRequiredPaypalSeller;
  if (paymentMethod === 'usdt') return CHECKOUT_HOLD_COPY.refundRequiredUsdtSeller;
  return CHECKOUT_HOLD_COPY.refundRequiredBitcoinSeller;
}

export function refundRequiredCopyForRole(
  isBuyer: boolean,
  paymentMethod: string | null | undefined,
  t?: BitcoinText,
): string {
  if (t) {
    if (isBuyer) return t('refundBuyer');
    if (paymentMethod === 'paypal') return t('refundPaypal');
    return t(paymentMethod === 'usdt' ? 'refundUsdt' : 'refundBitcoin');
  }
  return isBuyer ? CHECKOUT_HOLD_COPY.refundRequiredBuyer : refundRequiredSellerCopy(paymentMethod);
}

type ViewerHoldOrderLine = {
  listingAggregateId: string;
};

type ViewerHoldOrder = {
  id: string;
  buyerPubky: string;
  state: string;
  lines: readonly ViewerHoldOrderLine[];
};

type ViewerHoldOrderView = {
  order: ViewerHoldOrder;
};

/**
 * Match a reserved listing to the viewer's own pending-payment order.
 * Compare `order.buyerPubky` to the authenticated pubky — never a session id.
 */
export function findViewerPendingHoldOrder(
  orders: readonly ViewerHoldOrderView[],
  listingAggregateId: string,
  viewerPubky: string | null | undefined,
): { orderId: string } | null {
  if (!viewerPubky) return null;
  for (const { order } of orders) {
    if (order.buyerPubky !== viewerPubky) continue;
    if (order.state !== 'pending_payment') continue;
    if (!order.lines.some((line) => line.listingAggregateId === listingAggregateId)) continue;
    return { orderId: order.id };
  }
  return null;
}

type ViewerAcceptedOffer = {
  id: string;
  state: string;
  buyerPubky: string;
  listingAggregateId: string;
  award?: { state: string } | null;
};

/**
 * Match a reserved listing to the viewer's accepted offer award.
 * Compare `offer.buyerPubky` to `MarketplaceSessionService.getActiveSession().pubky`.
 * A pending-payment order hold wins over this match.
 */
export function findViewerAcceptedOfferHold(
  offers: readonly ViewerAcceptedOffer[],
  listingAggregateId: string,
  sessionPubky: string | null | undefined,
): { offerId: string } | null {
  if (!sessionPubky) return null;
  for (const offer of offers) {
    if (offer.buyerPubky !== sessionPubky) continue;
    if (offer.state !== 'accepted') continue;
    if (offer.listingAggregateId !== listingAggregateId) continue;
    if (offer.award?.state !== 'active') continue;
    return { offerId: offer.id };
  }
  return null;
}
