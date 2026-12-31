import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Badge } from '@/atoms/Badge/Badge';
import { bitcoinPaidConfirmation, bitcoinSeenBadgeLabel } from '@/libs/commerce/bitcoin-buyer-status';
import { isCancelledNotLapsed, isPaymentGone, isRefundRecorded } from '@/libs/commerce/checkout-hold';
import { type BuyerVisiblePaymentStatus, buyerVisiblePaymentStatus } from '@/libs/commerce/locks-payment';
import { isPaykitOrder, observedPaymentRail, PAYMENT_RAIL_BADGE } from '@/libs/commerce/paykit-rail';
import { type UsdtSettlementPhase, usdtSettlementPhase } from '@/libs/commerce/usdt-buyer-status';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

const BUYER_VISIBLE_STATUS_LABELS: Record<BuyerVisiblePaymentStatus, 'awaiting' | 'confirmed' | 'expired' | 'manual'> =
  {
    awaiting_entitlement: 'awaiting',
    confirmed: 'confirmed',
    expired: 'expired',
    manual_review: 'manual',
  };

const USDT_BADGE_KEYS: Record<Exclude<UsdtSettlementPhase, 'awaiting'>, string> = {
  seen: 'ProductCopy.paymentSeen',
  received: 'PaymentDetails.badge_received',
  final: 'BitcoinStatus.confirmed',
  rechecking: 'PaymentDetails.badge_rechecking',
  review: 'BitcoinStatus.manual',
  abandoned: 'PaymentDetails.badge_abandoned',
  refunded: 'ReviewDetails.refunded',
};

export function MarketplacePaymentStatusBadge({
  order,
  payment,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment;
}) {
  const paymentMessage = useTranslations();
  const ui = useTranslations('MarketplacePaymentStatusBadge');
  const tStatus = useTranslations('BitcoinStatus');
  const visibleStatus = buyerVisiblePaymentStatus(payment.state);
  const isTerminal = ['completed', 'cancelled', 'refunded_external', 'refunded_partial', 'closed'].includes(
    order.state,
  );
  const seenBadge =
    visibleStatus === 'awaiting_entitlement' && !isTerminal ? bitcoinSeenBadgeLabel(order, payment, tStatus) : null;
  const paidBitcoin = bitcoinPaidConfirmation(order, payment);
  const paidBitcoinBadge = paidBitcoin?.sellerConfirmed
    ? tStatus('sellerBadge')
    : paidBitcoin?.onChain
      ? tStatus('chainBadge')
      : null;
  const usdtPhase = usdtSettlementPhase(order, payment);
  const usdtBadge = usdtPhase !== null && usdtPhase !== 'awaiting' ? paymentMessage(USDT_BADGE_KEYS[usdtPhase]) : null;
  // A review resolved as Refunded ends `confirmed` too, on every rail. Once a refund is recorded, nobody waits for
  // the re-check of a reorged USDT payment.
  const refundedBadge =
    payment.resolutionOutcome === 'refunded' || (usdtPhase === 'rechecking' && isRefundRecorded(order))
      ? paymentMessage('ReviewDetails.refunded')
      : null;
  // A reorged USDT payment stays paid but is not settled, so it never wears the confirmed check.
  const settled = visibleStatus === 'confirmed' && usdtPhase !== 'rechecking' && refundedBadge === null;
  // A cancel expires the payment too: a stated reason other than a lapse the service
  // applied (Pay by, an idle checkout) reads as cancelled; an order with no reason
  // keeps the expired window it always showed (#359).
  const buyerCancelledUnpaid = visibleStatus === 'expired' && isCancelledNotLapsed(order);
  const visibleStatusLabel =
    refundedBadge ??
    seenBadge ??
    paidBitcoinBadge ??
    usdtBadge ??
    (isTerminal && (visibleStatus === 'awaiting_entitlement' || buyerCancelledUnpaid)
      ? order.state === 'cancelled'
        ? ui('orderCancelled')
        : ui('notPaid')
      : tStatus(BUYER_VISIBLE_STATUS_LABELS[visibleStatus]));

  return (
    <Badge variant={settled ? 'default' : 'outline'}>
      {settled && <Check aria-hidden="true" />}
      {visibleStatusLabel}
    </Badge>
  );
}

/** Payment labels can share an order's status row without duplicating its details panel. */
export function MarketplacePaymentStatusLabels({
  order,
  payment,
  isBuyer,
  isSandbox = false,
  statusHint,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment;
  isBuyer: boolean;
  isSandbox?: boolean;
  statusHint?: ReactNode;
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplacePaymentStatusBadge');
  const visibleStatus = buyerVisiblePaymentStatus(payment.state);
  const paidBitcoin = bitcoinPaidConfirmation(order, payment);
  // "Refund due" would ask the seller for money the watcher no longer sees.
  const noRefundBadge = !isBuyer && isPaymentGone(order) && usdtSettlementPhase(order, payment) === 'abandoned';
  return (
    <>
      {!noRefundBadge && <MarketplacePaymentStatusBadge order={order} payment={payment} />}
      {statusHint}
      {paidBitcoin?.sellerConfirmed && paidBitcoin.onChain && (
        <Badge variant="outline" data-testid="bitcoin-on-chain-badge">
          {productText('confirmedOnChain')}
        </Badge>
      )}
      {payment.adapter === 'locks' && <Badge variant="outline">{ui('locksPaykit')}</Badge>}
      {isPaykitOrder(order) && (
        <Badge variant="outline">{PAYMENT_RAIL_BADGE[observedPaymentRail(order) ?? 'paykit']}</Badge>
      )}
      {isBuyer &&
        visibleStatus === 'awaiting_entitlement' &&
        order.state === 'pending_payment' &&
        order.paymentMethod === 'paypal' && <Badge variant="outline">{ui('itemReserved')}</Badge>}
      {order.paymentMethod === 'paypal' && <Badge variant="outline">{ui('paypal')}</Badge>}
      {/* How a fiat rail is verified stays on the order: a gateway-notified
            PayPal payment was confirmed by PayPal's own notification;
            seller-attested is the seller saying so. */}
      {order.fiatVerification === 'gateway-notified' && (!isBuyer || visibleStatus === 'confirmed') && (
        <Badge variant="outline">{isBuyer ? ui('confirmedByPaypal') : ui('paypalVerified')}</Badge>
      )}
      {order.fiatVerification === 'seller-attested' && (!isBuyer || visibleStatus === 'confirmed') && (
        <Badge variant="outline">{isBuyer ? ui('confirmedBySeller') : ui('sellerAttested')}</Badge>
      )}
      {isSandbox && <Badge variant="outline">{ui('sandboxSimulatedPaymentNoRealFunds')}</Badge>}
    </>
  );
}
