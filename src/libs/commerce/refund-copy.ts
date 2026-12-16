import {
  bitcoinPaymentBreakdown,
  type BitcoinPaymentOrder,
  formatBitcoinAwareMoney,
  satoshiCount,
} from '@/libs/commerce/bitcoin-payment-code';
import type { CommerceFlowContext } from '@/libs/commerce/flow-copy';
import { partialRefundLabel, satsRefundIsFull } from '@/libs/commerce/partial-refund';
import { formatBitcoinAmount } from '@/libs/commerce/pricing';
import type { CommerceMoney, RefundCap, RefundUnit } from '@/libs/commerce/transaction-contracts';
import {
  isUsdtRefundOrder,
  type RefundDestination,
  usdtRefundCap,
  usdtRefundCapMinor,
  usdtRefundRecordLine,
} from '@/libs/commerce/usdt-refund';

type RefundCopyOrder = {
  state: string;
  total: CommerceMoney;
  paymentMethod?: BitcoinPaymentOrder['paymentMethod'];
  paymentAsset?: string | null;
  paymentAmountMinor?: number | null;
  refundDestination?: RefundDestination | null;
  subtotal?: CommerceMoney;
  shipping?: CommerceMoney;
  merchandiseTotal?: CommerceMoney | null;
  bitcoinPayable?: CommerceMoney | null;
  paykitTotalSats?: number | null;
  bitcoinQuote?: BitcoinPaymentOrder['bitcoinQuote'];
  externalRefund?: { amountMinor: number; transactionId: string; amountUnit?: RefundUnit } | null;
  externalRefundFull?: boolean | null;
  refundCap?: RefundCap | null;
  paymentReversedAt?: string | null;
  paymentReversalCancelledAt?: string | null;
  gatewayRefundReviewAt?: string | null;
  gatewayRefundUnmatched?: boolean;
};

export const REFUND_ORDER_NOTICES = {
  reversed:
    'PayPal reversed this payment after a dispute or chargeback. This order updates if PayPal cancels the reversal.',
  reversalCancelled: 'PayPal cancelled the payment reversal and returned the money to the seller.',
  refundOnHold:
    'PayPal sent a refund notice for this order that does not match its payment. It is on hold and has not changed this order.',
  refundNeedsCheck:
    'PayPal reported a refund the Shop could not apply to this order automatically. Check it in PayPal.',
} as const;

export type RefundOrderNotice = keyof typeof REFUND_ORDER_NOTICES;

/** The order-card state pill for refunded orders. Null when the state is not refund-specific. */
export function refundStateLabel(copy: CommerceFlowContext, order: RefundCopyOrder): string | null {
  const partial = usdtRefundCap(order) ? null : partialRefundLabel(copy, order, usdtRefundCapMinor(order) ?? undefined);
  if (partial) return partial;
  if (order.state !== 'refunded_external') return null;
  if (isUsdtRefundOrder(order)) return copy.text('refundRecorded');
  return copy.text(order.paymentReversedAt ? 'paymentReversed' : 'refunded_external');
}

/** The refund amount and its reference, without claiming the Shop moved the money. */
export function refundRecordLine(copy: CommerceFlowContext, order: RefundCopyOrder): string | null {
  const refund = order.externalRefund;
  if (!refund) return null;
  const partial = partialRefundLabel(copy, order);
  if (isUsdtRefundOrder(order)) return usdtRefundRecordLine(copy, order);
  const breakdown = refundBreakdown(order);
  const equation = breakdown
    ? copy.text('bitcoinEquation', {
        items: formatBitcoinAwareMoney(breakdown.items, copy.locale),
        shipping: formatBitcoinAwareMoney(breakdown.shipping, copy.locale),
        code: formatBitcoinAwareMoney(breakdown.paymentCode, copy.locale),
        total: formatBitcoinAwareMoney(breakdown.payable, copy.locale),
      })
    : null;
  const reference = refund.transactionId;
  if (partial && equation) return copy.text('partialEquationRef', { partial, equation, reference });
  if (partial) return copy.text('partialRef', { partial, reference });
  if (refund.amountUnit !== 'sat') {
    return copy.text('fullRefund', {
      amount: equation ?? formatBitcoinAwareMoney(order.total, copy.locale),
      reference,
    });
  }
  // Not known to be partial, nor to be full: no claim either way.
  if (satsRefundIsFull(order) !== true) {
    return copy.text('amountRefund', { amount: formatBitcoinAmount(refund.amountMinor, copy.locale), reference });
  }
  // A refund in sats is the sats received, which an over- or underpaid order
  // holds apart from the payable its breakdown adds up to.
  const full =
    equation !== null && satoshiCount(breakdown?.payable) === refund.amountMinor
      ? equation
      : formatBitcoinAmount(refund.amountMinor, copy.locale);
  return copy.text('fullRefund', { amount: full, reference });
}

function refundBreakdown(order: RefundCopyOrder) {
  if (!order.subtotal || !order.shipping) return null;
  return bitcoinPaymentBreakdown({
    paymentMethod: order.paymentMethod,
    paymentAsset: order.paymentAsset,
    subtotal: order.subtotal,
    shipping: order.shipping,
    total: order.total,
    merchandiseTotal: order.merchandiseTotal,
    bitcoinPayable: order.bitcoinPayable,
    paykitTotalSats: order.paykitTotalSats,
    bitcoinQuote: order.bitcoinQuote,
  });
}

/** Plain lines for PayPal reversals and held refund notices, in display order. */
export function refundOrderNotices(order: RefundCopyOrder): RefundOrderNotice[] {
  const notices: RefundOrderNotice[] = [];
  if (order.paymentReversedAt) notices.push('reversed');
  else if (order.paymentReversalCancelledAt) notices.push('reversalCancelled');
  if (order.gatewayRefundUnmatched) notices.push('refundOnHold');
  if (order.gatewayRefundReviewAt) notices.push('refundNeedsCheck');
  return notices;
}

/** The revision-conflict toast, naming a refund or reversal that landed while the user acted. */
export function orderChangedMessage(
  text: CommerceFlowContext['text'],
  before: RefundCopyOrder,
  after: RefundCopyOrder | null | undefined,
): string {
  if (!after) return text('orderChanged');
  if (after.paymentReversedAt && !before.paymentReversedAt) return text('orderReversedMeanwhile');
  if (after.state === 'refunded_external' && before.state !== 'refunded_external') {
    return text('orderRefundedMeanwhile');
  }
  if ((after.externalRefund?.amountMinor ?? 0) > (before.externalRefund?.amountMinor ?? 0)) {
    return text('orderRefundRecordedMeanwhile');
  }
  return text('orderChanged');
}
