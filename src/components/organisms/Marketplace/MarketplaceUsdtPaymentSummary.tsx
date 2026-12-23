import { useLocale, useTranslations } from 'next-intl';
import { Typography } from '@/atoms/Typography/Typography';
import { useNowMs } from '@/hooks/useNowMs/useNowMs';
import { isApprovalInBitkitOver, isRefundRecorded } from '@/libs/commerce/checkout-hold';
import {
  usdtAmountLabel,
  usdtPaidAsLine,
  usdtPhaseCopy,
  usdtReceivedLine,
  usdtSettlementPhase,
} from '@/libs/commerce/usdt-buyer-status';
import { cn } from '@/libs/utils/utils';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

/**
 * What a USDT order is worth and where it stands, for the viewing party: the
 * exact USDT due while unpaid, which is just the order total once the payment
 * deadline has passed, "$25.00, paid as 25.000000 USDT" once paid, the
 * network, and the received / final / re-checking sentence, which goes once a
 * refund is recorded. Renders nothing for an order that is not a USDT order,
 * so Bitcoin and PayPal surfaces are unchanged. It reads the order as the
 * service sent it and is never gated on the flag: an existing USDT order
 * always displays.
 */
export function MarketplaceUsdtPaymentSummary({
  order,
  payment,
  isBuyer,
  className,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment | null;
  isBuyer: boolean;
  className?: string;
}) {
  const paymentCopy = { text: useTranslations(), locale: useLocale() };
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceUsdtPaymentSummary');
  const phase = usdtSettlementPhase(order, payment);
  const awaiting = phase === 'awaiting';
  const nowMs = useNowMs(awaiting && isBuyer);
  if (phase === null) return null;
  const amount = usdtAmountLabel(order, paymentCopy.locale);
  const unpaidAmount = awaiting && isBuyer ? amount : null;
  const deadlinePassed = isApprovalInBitkitOver(order, nowMs);
  // Money never applied to the order is shown as what arrived, never as the quote.
  const unapplied = phase === 'review' || phase === 'abandoned' || phase === 'refunded';
  const paidAs = unapplied ? usdtReceivedLine(paymentCopy, order) : usdtPaidAsLine(paymentCopy, order);
  const copy = usdtPhaseCopy(paymentCopy.text, order, payment, isBuyer);
  // A recorded refund ends the order, so where the paid money stands no longer decides anything for either party.
  const isPaidThenRefunded = phase !== 'refunded' && isRefundRecorded(order);
  // The buyer's awaiting sentence rides the status card's progress line; review copy rides its review paragraph.
  const showCopy = phase !== 'review' && !isPaidThenRefunded && (!awaiting || !isBuyer);

  return (
    <div className={cn('grid gap-1', className)} data-testid="usdt-payment-summary">
      {unpaidAmount && !deadlinePassed ? (
        <Typography as="p" className="text-lg font-semibold text-brand" data-testid="usdt-amount-due">
          {ui('payExactly')} {unpaidAmount}
        </Typography>
      ) : null}
      {unpaidAmount && deadlinePassed ? (
        <Typography as="p" className="text-sm font-medium" data-testid="usdt-order-total">
          {productText('orderTotal')} {unpaidAmount}
        </Typography>
      ) : null}
      {!awaiting && paidAs ? (
        <Typography as="p" className="text-sm font-medium" data-testid="usdt-paid-as">
          {paidAs}
        </Typography>
      ) : null}
      {amount ? (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-network">
          {productText('usdt0OnArbitrumOne')}
        </Typography>
      ) : null}
      {showCopy && copy ? (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="usdt-phase-copy">
          {copy}
        </Typography>
      ) : null}
      {phase === 'rechecking' && !isPaidThenRefunded && !isBuyer ? (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="usdt-recheck-next-step">
          {productText('ifThePaymentDoesnTComeBackCheckBitkit')}
        </Typography>
      ) : null}
    </div>
  );
}
