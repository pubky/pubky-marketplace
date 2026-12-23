import {
  bitcoinPaymentBreakdown,
  type BitcoinPaymentOrder,
  formatBitcoinAwareMoney,
  satoshiCount,
} from '@/libs/commerce/bitcoin-payment-code';
import {
  buyerPayByDeadline,
  CHECKOUT_HOLD_COPY,
  formatHoldDeadline,
  PAYMENT_WINDOW_ELAPSED_REASON,
} from '@/libs/commerce/checkout-hold';
import { buyerCheckoutStateLabel, formatRemainingHMmSs, formatRemainingMmSs } from '@/libs/commerce/checkout-phase';
import { mayPayInBitcoin, observedPaymentRail } from '@/libs/commerce/paykit-rail';
import type { PaymentMethodKind } from '@/libs/commerce/payment-methods';
import type { CommerceMoney } from '@/libs/commerce/transaction-contracts';
import type messages from '../../../messages/en-US.json';

export type BitcoinText = (
  key: keyof typeof messages.BitcoinStatus,
  values?: Record<string, string | number>,
) => string;

/** Buyer-facing label once a Bitcoin payment has been seen. */
export const PAYMENT_SEEN_LABEL = 'Payment seen';

export const PAYMENT_SEEN_WAITING_COPY = "Payment seen — waiting for confirmation. You don't need to do anything else.";

/** Badge once the payment is confirmed on-chain but the order is not yet paid. */
export const PAYMENT_CONFIRMED_ON_CHAIN_LABEL = 'Confirmed on-chain';

/** A seen payment extends the hold to the 24-hour seller-confirmation window. */
export const PAYMENT_SEEN_HOLD_COPY =
  'Your payment was seen, so the item is held for you for up to 24 hours while the seller confirms it.';

export const PAYMENT_CONFIRMED_ON_CHAIN_COPY = 'Payment confirmed on-chain.';

/** A confirmed payment whose order does not say who or what confirmed it. */
export const PAYMENT_CONFIRMED_COPY = 'Payment confirmed';

/** Badge once the seller has confirmed receipt. It says nothing about the chain. */
export const PAYMENT_SELLER_CONFIRMED_LABEL = 'Seller confirmed payment';

export const SELLER_CONFIRMED_PAYMENT_COPY = 'Seller confirmed payment.';

export const SELLER_CONFIRMED_ON_CHAIN_COPY = 'Seller confirmed payment. Confirmed on-chain.';

export const SELLER_CONFIRMED_BEFORE_CHAIN_BUYER_COPY =
  'The seller confirmed they received your payment before the marketplace saw an on-chain confirmation. Your wallet shows when the transaction confirms.';

export const SELLER_CONFIRMED_BEFORE_CHAIN_SELLER_COPY =
  'You confirmed this payment before the marketplace saw an on-chain confirmation.';

export const PAYMENT_CONFIRMED_REVIEW_COPY = 'Payment confirmed on-chain. The seller is reviewing it.';

export const PAYMENT_RECEIVED_REVIEW_COPY = 'Payment received — the seller is reviewing it.';

/** For a review reason this version does not know: it proves no receipt. */
export const PAYMENT_UNKNOWN_REVIEW_COPY = 'The seller is reviewing this payment.';

/** For a Locks payment in review: the service can't tell whether it paid for this order. */
export const PAYMENT_LOCKS_REVIEW_COPY = 'Under manual review';

export const PAYMENT_AMOUNT_MISMATCH_REVIEW_COPY =
  'Payment confirmed on-chain. The amount does not match, so the seller is reviewing it.';

export const PAYMENT_AMOUNT_MISMATCH_UNCONFIRMED_COPY = 'The amount does not match. The seller is reviewing it.';

export const PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY =
  'The payment provider reported an inconsistent payment status. The seller will check their wallet to see whether your payment arrived.';

export const PAYMENT_UPSTREAM_INCONSISTENT_SELLER_COPY =
  'The payment provider reported an inconsistent payment status. Check your wallet and use the review form to record the outcome. No funds are held by this marketplace.';

export const PAYMENT_CONFIRMED_WAITING_SELLER_COPY =
  'Payment confirmed on-chain. Waiting for the seller to confirm they received it.';

/**
 * Paykit's `delivered` means the request was published for the buyer's
 * wallet, not that the wallet accepted it, so the copy says "sent".
 * Contact handoff copy lives in `PaykitSellerContactStep`.
 */
export const BITCOIN_WALLET_SENT_COPY = 'Payment request sent. Open Bitkit to approve and pay.';

export const BITCOIN_WALLET_SENT_HELP_COPY =
  'After you pay, this page updates automatically. Let any pending payment finish, or resolve it in your wallet, before ordering again.';

export const BITCOIN_PAYMENT_EXPIRY_COPY = 'If the payment window ends, the item returns to stock.';

export const BITCOIN_WALLET_WAITING_COPY = 'Waiting for Bitkit. Keep Bitkit open to receive the payment request.';

const SEEN_REQUEST_STATES = new Set(['detected', 'awaiting_seller_confirmation', 'confirmed']);

type BitcoinStatusOrder = {
  cancellationReason?: string | null;
  paymentMethod?: PaymentMethodKind | null;
  paymentAsset?: string | null;
  paymentConfirmation?: 'seller' | 'automatic' | null;
  paykitRequestState?: string | null;
  paykitDeliveryState?: string | null;
  holdExpiresAt?: string | null;
  paykitExpiresAt?: string | null;
  auctionAggregateId?: string | null;
  paykitSellerConfirmationDeadline?: string | null;
  subtotal?: CommerceMoney;
  shipping?: CommerceMoney;
  total?: CommerceMoney;
  merchandiseTotal?: CommerceMoney | null;
  bitcoinPayable?: CommerceMoney | null;
  paykitTotalSats?: number | null;
  bitcoinQuote?: { quotedSats: number | null } | null;
};

type BitcoinStatusPayment = {
  adapter?: string | null;
  state?: string | null;
  reviewReason?: string | null;
  confirmations?: number | null;
  resolutionOutcome?: string | null;
} | null;

export type BitcoinBuyerStatusRow = {
  id: string;
  /** How the service reaches this projection. Not a buyer field. */
  enteredFrom: string;
  paykitRequestState: 'preparing' | 'pending' | 'detected' | 'confirmed' | 'awaiting_seller_confirmation';
  paymentState: 'awaiting_entitlement' | 'detected' | 'confirmed' | 'expired' | 'manual_review';
  reviewReason:
    | 'late_settlement'
    | 'refund_required'
    | 'amount_mismatch'
    | 'unpinned_legacy'
    | 'upstream_inconsistent'
    | null;
  confirmations: number;
  confirmationExists: boolean;
  progress: string;
  wallet: string;
  /** After a payment is seen, pay-again labels are false. */
  forbidsPayLabels: boolean;
};

const SELLER_CONFIRMS_BY = 'Seller confirms by Sep 29, 2026, 10:56 AM UTC.';
const CONFIRMED_SELLER_DEADLINE = `${PAYMENT_CONFIRMED_ON_CHAIN_COPY} ${SELLER_CONFIRMS_BY}`;

/**
 * Buyer-visible Bitcoin states. A confirmation exists when the payment records
 * at least one confirmation, or when a manual review on a `confirmed` request
 * carries a reason the service stamps only from Paykit's confirmed
 * observation (the canary whose `payment.confirmations` stayed 0 was
 * `late_settlement`). A paid order follows {@link bitcoinPaidConfirmation}.
 * A manual review that has none of those says the payment was received, not
 * confirmed.
 */
export const BITCOIN_BUYER_STATUS_TABLE: readonly BitcoinBuyerStatusRow[] = [
  {
    id: 'unpaid-preparing',
    enteredFrom: 'checkout bind, request still preparing',
    paykitRequestState: 'preparing',
    paymentState: 'awaiting_entitlement',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: 'Awaiting payment · Item reserved · 5:00',
    wallet: BITCOIN_WALLET_SENT_COPY,
    forbidsPayLabels: false,
  },
  {
    id: 'unpaid-pending',
    enteredFrom: 'request delivered, payment not yet seen',
    paykitRequestState: 'pending',
    paymentState: 'awaiting_entitlement',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: 'Awaiting payment · Item reserved · 5:00',
    wallet: BITCOIN_WALLET_SENT_COPY,
    forbidsPayLabels: false,
  },
  {
    id: 'seen-detected',
    enteredFrom: 'exclusive detection, payment still awaiting_entitlement',
    paykitRequestState: 'detected',
    paymentState: 'awaiting_entitlement',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: SELLER_CONFIRMS_BY,
    wallet: PAYMENT_SEEN_WAITING_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'seen-awaiting-seller',
    enteredFrom: 'shared_manual sighting at 0 confirmations',
    paykitRequestState: 'awaiting_seller_confirmation',
    paymentState: 'awaiting_entitlement',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: SELLER_CONFIRMS_BY,
    wallet: PAYMENT_SEEN_WAITING_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'seen-awaiting-seller-confirmed-on-chain',
    enteredFrom: 'seller window still open after a chain confirmation',
    paykitRequestState: 'awaiting_seller_confirmation',
    paymentState: 'awaiting_entitlement',
    reviewReason: null,
    confirmations: 1,
    confirmationExists: true,
    progress: CONFIRMED_SELLER_DEADLINE,
    wallet: PAYMENT_CONFIRMED_WAITING_SELLER_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'paid-seller-confirmed-on-chain',
    enteredFrom: 'seller confirmed after a chain confirmation',
    paykitRequestState: 'confirmed',
    paymentState: 'confirmed',
    reviewReason: null,
    confirmations: 1,
    confirmationExists: true,
    progress: SELLER_CONFIRMED_ON_CHAIN_COPY,
    wallet: SELLER_CONFIRMED_ON_CHAIN_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'paid-seller-confirmed-unconfirmed',
    enteredFrom: 'seller confirmed at 0 confirmations (canary c62d186d)',
    paykitRequestState: 'confirmed',
    paymentState: 'confirmed',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: SELLER_CONFIRMED_PAYMENT_COPY,
    wallet: SELLER_CONFIRMED_PAYMENT_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-late-settlement',
    enteredFrom: 'Paykit Confirmed with late_settlement (canary 131a7457)',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: 'late_settlement',
    confirmations: 0,
    confirmationExists: true,
    progress: PAYMENT_CONFIRMED_REVIEW_COPY,
    wallet: PAYMENT_CONFIRMED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-amount-mismatch',
    enteredFrom: 'Paykit Confirmed whose amount did not match',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: 'amount_mismatch',
    confirmations: 0,
    confirmationExists: true,
    progress: PAYMENT_AMOUNT_MISMATCH_REVIEW_COPY,
    wallet: PAYMENT_AMOUNT_MISMATCH_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-refund-required',
    enteredFrom: 'confirmed payment the order can no longer accept',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: 'refund_required',
    confirmations: 0,
    confirmationExists: true,
    progress: CHECKOUT_HOLD_COPY.refundRequiredBuyer,
    wallet: CHECKOUT_HOLD_COPY.refundRequiredBuyer,
    forbidsPayLabels: true,
  },
  {
    id: 'review-unpinned-legacy',
    enteredFrom: 'projected reason unpinned_legacy on a confirmed request',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: 'unpinned_legacy',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-seller-window-elapsed',
    enteredFrom: 'seller-confirmation window elapsed at 0 confirmations; request marked confirmed',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-seller-window-elapsed-on-chain',
    enteredFrom: 'seller-confirmation window elapsed after a chain confirmation',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: null,
    confirmations: 1,
    confirmationExists: true,
    progress: PAYMENT_CONFIRMED_REVIEW_COPY,
    wallet: PAYMENT_CONFIRMED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-from-awaiting-entitlement',
    enteredFrom: 'manual_review from awaiting_entitlement, request still pending',
    paykitRequestState: 'pending',
    paymentState: 'manual_review',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-from-detected',
    enteredFrom: 'manual_review from detected, no chain confirmation',
    paykitRequestState: 'detected',
    paymentState: 'manual_review',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-from-expired',
    enteredFrom: 'manual_review from expired without a confirmed request',
    paykitRequestState: 'pending',
    paymentState: 'manual_review',
    reviewReason: null,
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-late-settlement-unconfirmed',
    enteredFrom: 'late_settlement while the request is still unconfirmed',
    paykitRequestState: 'pending',
    paymentState: 'manual_review',
    reviewReason: 'late_settlement',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-amount-mismatch-unconfirmed',
    enteredFrom: 'amount_mismatch without a confirmation',
    paykitRequestState: 'detected',
    paymentState: 'manual_review',
    reviewReason: 'amount_mismatch',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_AMOUNT_MISMATCH_UNCONFIRMED_COPY,
    wallet: PAYMENT_AMOUNT_MISMATCH_UNCONFIRMED_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-unpinned-legacy-unconfirmed',
    enteredFrom: 'unpinned_legacy without a confirmation',
    paykitRequestState: 'pending',
    paymentState: 'manual_review',
    reviewReason: 'unpinned_legacy',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_RECEIVED_REVIEW_COPY,
    wallet: PAYMENT_RECEIVED_REVIEW_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-upstream-inconsistent',
    enteredFrom: 'upstream_inconsistent when Paykit reports a broken payment lifecycle',
    paykitRequestState: 'pending',
    paymentState: 'manual_review',
    reviewReason: 'upstream_inconsistent',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
    wallet: PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
    forbidsPayLabels: true,
  },
  {
    id: 'review-upstream-inconsistent-confirmed-request',
    enteredFrom: 'upstream_inconsistent on a confirmed request with no chain confirmation',
    paykitRequestState: 'confirmed',
    paymentState: 'manual_review',
    reviewReason: 'upstream_inconsistent',
    confirmations: 0,
    confirmationExists: false,
    progress: PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
    wallet: PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
    forbidsPayLabels: true,
  },
];

function isBitcoinOrder(order: BitcoinStatusOrder): boolean {
  // A USDT payment also rides Paykit and may carry a request state; it is never a Bitcoin order.
  const rail = observedPaymentRail(order);
  if (rail === 'usdt') return false;
  return rail === 'bitcoin' || order.paykitRequestState != null;
}

/** A chain confirmation the buyer projection actually records. */
export function bitcoinConfirmationExists(order: BitcoinStatusOrder, payment: BitcoinStatusPayment): boolean {
  if ((payment?.confirmations ?? 0) > 0) return true;
  // A review resolved as Refunded ends `confirmed` too, which says nothing about the chain.
  if (payment?.resolutionOutcome === 'refunded') return false;
  if (payment?.state === 'confirmed') return bitcoinPaidConfirmation(order, payment)?.onChain ?? true;
  return (
    order.paykitRequestState === 'confirmed' &&
    payment?.state === 'manual_review' &&
    isChainObservationReviewReason(payment.reviewReason)
  );
}

/**
 * Review reasons the service stamps only from Paykit's confirmed (on-chain)
 * observation. A review with no reason can come from the 24-hour
 * seller-window reaper, which marks the request `confirmed` with no chain
 * fact; `unpinned_legacy` has no writer; and `upstream_inconsistent` comes
 * from an inconsistent provider status with no settlement assumed — so none
 * of those count.
 */
function isChainObservationReviewReason(reason: string | null | undefined): boolean {
  return reason === 'late_settlement' || reason === 'amount_mismatch' || reason === 'refund_required';
}

export type BitcoinPaidConfirmation = {
  /** The seller attested receipt: a confirm, or a resolve with outcome `paid`. */
  sellerConfirmed: boolean;
  /** The marketplace recorded an on-chain confirmation. */
  onChain: boolean;
};

/**
 * How a paid Bitcoin order was settled. A seller confirm also sets
 * `paykitRequestState: confirmed`, so that state is not chain evidence here.
 * Late money that completes an expired order and a resolved review with a
 * chain-observation reason both start from Paykit's confirmed observation.
 * An automatic order credits its seller only for a review they resolved. A
 * recorded confirmation credits the chain; without one the order is just paid,
 * because an older service stored no count when a payment settled by itself.
 * Any other paid order was confirmed by its seller: a creator
 * is `shared_manual` unless it claims through `bitkit_watch_only_v1`, which
 * no Shop or service path sends.
 * A review resolved as Refunded also ends `confirmed`, but it didn't pay the order.
 */
export function bitcoinPaidConfirmation(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment,
): BitcoinPaidConfirmation | null {
  if (observedPaymentRail(order) !== 'bitcoin' || payment?.state !== 'confirmed') return null;
  if (payment.resolutionOutcome === 'refunded') return null;
  const resolvedPaid = payment.resolutionOutcome === 'paid';
  const lateCompleted = !resolvedPaid && order.cancellationReason === PAYMENT_WINDOW_ELAPSED_REASON;
  const reviewedChainObservation = resolvedPaid && isChainObservationReviewReason(payment.reviewReason);
  const confirmationRecorded = (payment.confirmations ?? 0) > 0;
  const sellerUnknown = !resolvedPaid && order.paymentConfirmation === 'automatic';
  return {
    sellerConfirmed: !lateCompleted && !sellerUnknown,
    onChain: lateCompleted || reviewedChainObservation || confirmationRecorded,
  };
}

export function bitcoinPaidConfirmationCopy(paid: BitcoinPaidConfirmation, t?: BitcoinText): string {
  if (!paid.sellerConfirmed) {
    return paid.onChain
      ? (t?.('confirmedChain') ?? PAYMENT_CONFIRMED_ON_CHAIN_COPY)
      : (t?.('confirmed') ?? PAYMENT_CONFIRMED_COPY);
  }
  return paid.onChain
    ? (t?.('sellerChain') ?? SELLER_CONFIRMED_ON_CHAIN_COPY)
    : (t?.('sellerConfirmed') ?? SELLER_CONFIRMED_PAYMENT_COPY);
}

/**
 * A seen payment pays the order only once the seller confirms it. `awaiting_seller_confirmation` always means that, also
 * on an automatic order whose seller chose to confirm Bitcoin payments. A payment that is only `detected` pays an
 * automatic order by itself once it is in a block.
 */
export function seenPaymentWaitsForSeller(order: BitcoinStatusOrder): boolean {
  if (order.paykitRequestState === 'awaiting_seller_confirmation') return true;
  return order.paykitRequestState === 'detected' && order.paymentConfirmation !== 'automatic';
}

/** The service has observed the payment. The buyer must not be told to pay again. */
export function bitcoinPaymentHasBeenSeen(order: BitcoinStatusOrder, payment: BitcoinStatusPayment = null): boolean {
  if (!isBitcoinOrder(order)) return false;
  if (order.paykitRequestState != null && SEEN_REQUEST_STATES.has(order.paykitRequestState)) return true;
  if (payment?.state === 'detected' || payment?.state === 'confirmed' || payment?.state === 'manual_review') {
    return true;
  }
  return (payment?.confirmations ?? 0) > 0;
}

export function sellerConfirmsByCopy(deadline: string | null | undefined, t?: BitcoinText, locale?: string): string {
  const formatted = formatHoldDeadline(deadline, locale);
  return formatted
    ? (t?.('sellerDeadline', { time: formatted }) ?? `Seller confirms by ${formatted}.`)
    : (t?.('seen') ?? PAYMENT_SEEN_LABEL);
}

/** `H:MM:SS left` until the deadline, or null with no deadline or once it has passed. */
export function holdCountdownCopy(
  deadline: string | null | undefined,
  nowMs = Date.now(),
  t?: BitcoinText,
): string | null {
  if (!deadline) return null;
  const expires = Date.parse(deadline);
  if (!Number.isFinite(expires) || expires <= nowMs) return null;
  const remaining = formatRemainingHMmSs(deadline, nowMs);
  return remaining ? (t?.('timeLeft', { time: remaining }) ?? `${remaining} left`) : null;
}

/** "Seller confirms by <time>." with the live countdown appended while the window is open. */
export function sellerConfirmsByWithCountdown(
  deadline: string | null | undefined,
  nowMs = Date.now(),
  t?: BitcoinText,
  locale?: string,
): string {
  const base = sellerConfirmsByCopy(deadline, t, locale);
  const countdown = holdCountdownCopy(deadline, nowMs, t);
  return countdown ? `${base} ${countdown}` : base;
}

/** Buyer badge for a Bitcoin payment the service has seen. Null before it is seen. */
export function bitcoinSeenBadgeLabel(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment = null,
  t?: BitcoinText,
): string | null {
  if (!bitcoinPaymentHasBeenSeen(order, payment)) return null;
  return bitcoinConfirmationExists(order, payment)
    ? (t?.('chainBadge') ?? PAYMENT_CONFIRMED_ON_CHAIN_LABEL)
    : (t?.('seen') ?? PAYMENT_SEEN_LABEL);
}

/** Manual-review sentence. Null when the payment is not in review. */
export function buyerBitcoinReviewCopy(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment,
  t?: BitcoinText,
): string | null {
  if (payment?.state !== 'manual_review') return null;
  if (payment.reviewReason === 'refund_required') return t?.('refundBuyer') ?? CHECKOUT_HOLD_COPY.refundRequiredBuyer;
  if (payment.reviewReason === 'upstream_inconsistent')
    return t?.('inconsistent') ?? PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY;
  const confirmed = bitcoinConfirmationExists(order, payment);
  if (payment.reviewReason === 'amount_mismatch') {
    return confirmed
      ? (t?.('amountMismatchChain') ?? PAYMENT_AMOUNT_MISMATCH_REVIEW_COPY)
      : (t?.('amountMismatch') ?? PAYMENT_AMOUNT_MISMATCH_UNCONFIRMED_COPY);
  }
  if (confirmed) return t?.('reviewChain') ?? PAYMENT_CONFIRMED_REVIEW_COPY;
  if (payment.adapter === 'locks') return t?.('manual') ?? PAYMENT_LOCKS_REVIEW_COPY;
  if (payment.reviewReason === 'unknown') return t?.('reviewUnknown') ?? PAYMENT_UNKNOWN_REVIEW_COPY;
  return t?.('reviewReceived') ?? PAYMENT_RECEIVED_REVIEW_COPY;
}

/**
 * Checkout and order-list line for a buyer still in pending payment.
 * A seen payment, or one in review on any rail, never uses the pay-by countdown.
 * USDT has its own review sentences (`usdtPhaseCopy`).
 */
export function buyerCheckoutProgressCopy(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment = null,
  nowMs = Date.now(),
  t?: BitcoinText,
  locale?: string,
): string {
  const review = buyerBitcoinReviewCopy(order, payment, t);
  if (review) return review;
  if (isBitcoinOrder(order)) {
    if (seenPaymentWaitsForSeller(order)) {
      const deadline = sellerConfirmsByWithCountdown(
        order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt,
        nowMs,
        t,
        locale,
      );
      if (bitcoinConfirmationExists(order, payment)) {
        return !formatHoldDeadline(order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt, locale)
          ? (t?.('confirmedChain') ?? PAYMENT_CONFIRMED_ON_CHAIN_COPY)
          : `${t?.('confirmedChain') ?? PAYMENT_CONFIRMED_ON_CHAIN_COPY} ${deadline}`;
      }
      return deadline;
    }
    if (bitcoinPaymentHasBeenSeen(order, payment)) {
      const paid = bitcoinPaidConfirmation(order, payment);
      if (paid) return bitcoinPaidConfirmationCopy(paid, t);
      return bitcoinConfirmationExists(order, payment)
        ? (t?.('confirmedChain') ?? PAYMENT_CONFIRMED_ON_CHAIN_COPY)
        : (t?.('seen') ?? PAYMENT_SEEN_LABEL);
    }
  }
  const label = buyerCheckoutBadgeLabel(order, payment, t);
  const remaining = order.paymentMethod ? formatRemainingMmSs(buyerPayByDeadline(order), nowMs) : null;
  return remaining ? `${label} · ${remaining}` : label;
}

export function buyerCheckoutBadgeLabel(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment = null,
  t?: BitcoinText,
): string {
  if (bitcoinPaymentHasBeenSeen(order, payment)) return t?.('seen') ?? PAYMENT_SEEN_LABEL;
  return t?.(order.paymentMethod ? 'reserved' : 'inProgress') ?? buyerCheckoutStateLabel(order);
}

/** Wallet instructions only while the request is still unpaid. */
export function buyerBitcoinWalletCopy(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment,
  t?: BitcoinText,
):
  | { kind: 'pay'; text: string }
  | { kind: 'seen'; text: string }
  | { kind: 'review'; text: string }
  | { kind: 'refund'; text: string } {
  const review = buyerBitcoinReviewCopy(order, payment, t);
  if (review) {
    return payment?.reviewReason === 'refund_required'
      ? { kind: 'refund', text: review }
      : { kind: 'review', text: review };
  }
  if (seenPaymentWaitsForSeller(order)) {
    return {
      kind: 'seen',
      text: bitcoinConfirmationExists(order, payment)
        ? (t?.('waitSellerChain') ?? PAYMENT_CONFIRMED_WAITING_SELLER_COPY)
        : (t?.('waitSeen') ?? PAYMENT_SEEN_WAITING_COPY),
    };
  }
  if (bitcoinPaymentHasBeenSeen(order, payment)) {
    const paid = bitcoinPaidConfirmation(order, payment);
    if (paid) return { kind: 'seen', text: bitcoinPaidConfirmationCopy(paid, t) };
    return {
      kind: 'seen',
      text: bitcoinConfirmationExists(order, payment)
        ? (t?.('confirmedChain') ?? PAYMENT_CONFIRMED_ON_CHAIN_COPY)
        : (t?.('waitSeen') ?? PAYMENT_SEEN_WAITING_COPY),
    };
  }
  return {
    kind: 'pay',
    text:
      order.paykitDeliveryState === 'delivered'
        ? (t?.('sent') ?? BITCOIN_WALLET_SENT_COPY)
        : (t?.('walletWait') ?? BITCOIN_WALLET_WAITING_COPY),
  };
}

export function sellerBitcoinConfirmPrompt(order: BitcoinStatusOrder, t?: BitcoinText, locale?: string): string {
  const payable = payableMoney(order);
  if (!payable) return t?.('confirmBitcoin') ?? 'Confirm you received this Bitcoin payment';
  const amount = formatBitcoinAwareMoney(payable, locale);
  return t?.('confirmAmount', { amount }) ?? `Confirm you received ${amount}`;
}

export function sellerBitcoinDecision(
  order: BitcoinStatusOrder,
  payment: BitcoinStatusPayment,
): 'confirm' | 'resolve' | null {
  // A single-bind Paykit order in review with no rail observed (a payment on both rails) is resolved here too.
  if (!mayPayInBitcoin(order)) return null;
  if (payment?.state === 'manual_review') return 'resolve';
  if (order.paykitRequestState === 'awaiting_seller_confirmation') return 'confirm';
  return null;
}

function payableMoney(order: BitcoinStatusOrder): CommerceMoney | null {
  if (order.subtotal && order.shipping) {
    const breakdown = bitcoinPaymentBreakdown(order as BitcoinPaymentOrder);
    if (breakdown) return breakdown.payable;
  }
  if (order.total && satoshiCount(order.total) !== null) return order.total;
  return null;
}
