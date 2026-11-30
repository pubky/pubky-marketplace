'use client';

import { type ReactNode, useEffect, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  ExternalLink,
  FileWarning,
  KeyRound,
  LoaderCircle,
  WalletCards,
  X,
} from 'lucide-react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/atoms/Collapsible/Collapsible';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { secondarySelectClasses } from '@/atoms/Select/Select.variants';
import { Typography } from '@/atoms/Typography/Typography';
import {
  type CommerceAdapterMode,
  getPaykitServerApi,
  isDurableCommerceMode,
  isLocksPaykitCommerceMode,
} from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useBuyerPaykitWallet } from '@/hooks/useBuyerPaykitWallet/useBuyerPaykitWallet';
import { useMarketplaceLocksPayment } from '@/hooks/useMarketplaceLocksPayment/useMarketplaceLocksPayment';
import { useMarketplaceOrderPayment } from '@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment';
import {
  type SellerPaymentConfirmationForm,
  type SellerPaymentConfirmationSubmission,
  type SellerPaymentResolutionForm,
  type SellerPaymentResolutionSubmission,
  useMarketplaceSellerPaymentReviewForm,
} from '@/hooks/useMarketplaceSellerPaymentReview/useMarketplaceSellerPaymentReviewForm';
import { useNowMs } from '@/hooks/useNowMs/useNowMs';
import {
  BITCOIN_PAYMENT_EXPIRY_COPY,
  BITCOIN_WALLET_SENT_HELP_COPY,
  bitcoinPaidConfirmation,
  buyerBitcoinReviewCopy,
  buyerBitcoinWalletCopy,
  holdCountdownCopy,
  PAYMENT_SEEN_HOLD_COPY,
  PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
  PAYMENT_UPSTREAM_INCONSISTENT_SELLER_COPY,
  SELLER_CONFIRMED_BEFORE_CHAIN_BUYER_COPY,
  SELLER_CONFIRMED_BEFORE_CHAIN_SELLER_COPY,
  sellerBitcoinConfirmPrompt,
  sellerConfirmsByCopy,
} from '@/libs/commerce/bitcoin-buyer-status';
import { bitcoinPaymentCodeCheckoutNote } from '@/libs/commerce/bitcoin-payment-code';
import {
  approveInBitkitCopy,
  buyerPayByDeadline,
  CHECKOUT_HOLD_COPY,
  formatOrderInstant,
  holderBoundCopy,
  holderUnboundCopy,
  isBuyerCancelledUnpaid,
  isHoldExpiredNoLateMoney,
  isLateCompletionOrder,
  isRefundRequiredPayment,
  refundRequiredCopyForRole,
  UNBOUND_BACK_CANCEL_REASON,
} from '@/libs/commerce/checkout-hold';
import { isAbandonedReviewOrder } from '@/libs/commerce/checkout-phase';
import { hasInstantDigitalLines } from '@/libs/commerce/digital';
import { MARKETPLACE_FAILURE_MESSAGES } from '@/libs/commerce/failure-messages';
import { PAYPAL_CHECKOUT_URL_REFUSED_COPY, trustedFiatCheckoutUrl } from '@/libs/commerce/fiat-checkout-url';
import { formatCommerceMoney } from '@/libs/commerce/format';
import {
  LOCKS_ADMISSION_COPY,
  locksAdmissionFailureCopy,
  locksTerminalReasonCopy,
} from '@/libs/commerce/locks-lifecycle';
import { buyerVisiblePaymentStatus } from '@/libs/commerce/locks-payment';
import type { CommerceDigitalLock } from '@/libs/commerce/marketplace-records';
import { PAYKIT_OUTAGE_COPY } from '@/libs/commerce/paykit-rail';
import {
  followsBitcoinFlow,
  isPaykitOrder,
  isUnobservedPaykitOrder,
  isUnverifiedUpstreamPayment,
  mayPayInBitcoin,
  observedPaymentRail,
  orderMayPayInUsdt,
  orderOfferedAssets,
  paykitAssetsLabel,
  paykitAwaitingBody,
  paykitAwaitingTitle,
  STAGING_USDT_FUNDS_NOTE,
  unboundOrderMayPayInUsdt,
} from '@/libs/commerce/paykit-rail';
import {
  BITCOIN_WALLET_FORK_REQUIRED_COPY,
  BITCOIN_WALLET_FORK_REQUIRED_TITLE,
  BITCOIN_WALLET_UNSUPPORTED_TITLE,
  BITCOIN_WALLET_UNVERIFIED_TITLE,
  bitcoinWalletUnsupportedBody,
  bitcoinWalletUnverifiedBody,
} from '@/libs/commerce/paykit-wallet';
import { formatUsdt } from '@/libs/commerce/payment-options';
import { formatBitcoinAmount } from '@/libs/commerce/pricing';
import { buildMarketplaceOrderAggregateId } from '@/libs/commerce/transaction-commands';
import {
  PAYKIT_USDT_FINALITY_EXPECTATION_COPY,
  USDT_BUYER_PHASE_COPY,
  USDT_FINALITY_EXPECTATION_COPY,
  USDT_FUNDS_HINT,
  USDT_SELLER_REVIEW_COPY,
  USDT_WALLET_HINT,
  usdtAmountLabel,
  usdtFulfilmentWaitsForFinality,
  usdtPhaseCopy,
  usdtSellerReviewCopy,
} from '@/libs/commerce/usdt-buyer-status';
import { paymentReviewRail } from '@/libs/commerce/usdt-payment-review';
import { getDeployEnv } from '@/libs/runtime-config/runtime-config';
import { cn } from '@/libs/utils/utils';
import { BitkitDownloads } from '@/molecules/BitkitDownloads/BitkitDownloads';
import { MarketplacePaymentStatusLabels } from '@/molecules/Marketplace/MarketplacePaymentStatusBadge';
import { PaykitOutageNotice } from '@/molecules/Marketplace/PaykitOutageNotice';
import {
  PAYKIT_AWAITING_STALL_AFTER_MS,
  PaykitSellerContactStep,
} from '@/molecules/Marketplace/PaykitSellerContactStep';
import { SETTINGS_SECTION_CONTENT_CLASSNAME } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';
import { MarketplaceAuctionDeliveryAddress } from './MarketplaceAuctionDeliveryAddress';
import { MarketplaceBitcoinAmountBreakdown } from './MarketplaceBitcoinAmountBreakdown';
import { MarketplaceBuyerBitkitConnectDialog } from './MarketplaceBuyerBitkitConnectDialog';
import { SellerUsdtResolutionReview } from './MarketplaceUsdtPaymentReview';
import { MarketplaceUsdtPaymentSummary } from './MarketplaceUsdtPaymentSummary';

const GENERIC_MANUAL_REVIEW_COPY =
  'A verified event arrived outside the normal flow (for example after the payment window expired), so the seller must resolve this order manually. No funds are held by this marketplace.';

// A failed delivery state can be wrong when the service crashed near the deadline after the
// request reached the wallet, so this copy never asserts that it was not received. paykit-server
// marks a failed delivery permanently and never re-sends it, so the next step is a new checkout. The buyer's own
// hold keeps the item until the checkout is cancelled or the window ends, hence "cancel this checkout" first.
const PAYKIT_DELIVERY_FAILED_COPY =
  "We couldn't confirm your wallet got the payment request. Check Bitkit for it; if it's not there, add the seller as a contact in Bitkit, cancel this checkout, then check out again.";

// The same request can still sit unpaid in Bitkit after the window ended, and paying it then needs
// a manual reconciliation or a refund, so the elapsed state says not to (as the Locks rail does).
const PAYKIT_DELIVERY_ELAPSED_COPY =
  "We couldn't confirm your wallet got the payment request before the payment window ended. If you find it in Bitkit, don't pay it. This checkout has ended; check out again.";

function parseListingAggregateId(aggregateId: string): { sellerPubky: string; listingId: string } | null {
  if (!aggregateId.startsWith('listing:')) return null;
  const rest = aggregateId.slice('listing:'.length);
  if (rest.length < 54 || rest[52] !== '_') return null;
  return { sellerPubky: rest.slice(0, 52), listingId: rest.slice(53) };
}

/**
 * Truthful payment status for one order. Renders only the buyer-visible
 * states; never claims settlement detail the upstream contract keeps
 * internal; never advances a payment itself — in `locks-paykit` mode the
 * buyer's only actions are creating the payment request (proof bundle +
 * `payment.register_locks`) and, after server-side confirmation, unlocking
 * the purchased digital content.
 */
export function MarketplacePaymentStatusCard({
  order,
  payment,
  isBuyer,
  adapterMode,
  advancePayment,
  onPaymentChanged,
  showStagingNotice = true,
  showStatusLabels = true,
  checkoutActions,
  confirmedStatusInOrderLabels = false,
  className,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment | null;
  isBuyer: boolean;
  adapterMode: CommerceAdapterMode;
  advancePayment: (
    payment: MarketplacePayment,
    target: 'detected' | 'confirmed' | 'expired' | 'manual_review',
    confirmations: number,
  ) => Promise<boolean>;
  onPaymentChanged: () => void | Promise<void>;
  showStagingNotice?: boolean;
  /** Hide when the parent already renders the shared payment labels. */
  showStatusLabels?: boolean;
  checkoutActions?: ReactNode;
  /** The order renders the confirmed labels above; keep any payment details unboxed. */
  confirmedStatusInOrderLabels?: boolean;
  className?: string;
}) {
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isSandbox = adapterMode === 'sandbox';
  const isStaging = getDeployEnv() === 'staging';
  const isLocksPaykit = isLocksPaykitCommerceMode(adapterMode);
  const [digitalLock, setDigitalLock] = useState<CommerceDigitalLock | null>(null);
  const [buyerConnection, setBuyerConnection] = useState<{
    owner: string;
    orderId: string;
    open: boolean;
  } | null>(null);

  // The digital lock lives on the seller-signed listing record (cached
  // locally when the buyer browsed it; fetched from the seller's homeserver
  // otherwise). Without it there is nothing to pay through Locks.
  useEffect(() => {
    if (!isLocksPaykit) return;
    let active = true;
    const load = async () => {
      for (const line of order.lines) {
        const parsed = parseListingAggregateId(line.listingAggregateId);
        if (!parsed) continue;
        try {
          const record = await CommerceController.getOrFetchListingIfFound(parsed.sellerPubky, parsed.listingId);
          if (record?.digitalLock) {
            if (active) setDigitalLock(record.digitalLock);
            return;
          }
        } catch {
          // An unreachable listing record just means no Locks flow is offered.
        }
      }
      if (active) setDigitalLock(null);
    };
    void load();
    return () => {
      active = false;
    };
  }, [isLocksPaykit, order.lines]);

  const locks = useMarketplaceLocksPayment({
    order,
    payment,
    digitalLock,
    isBuyer,
    onPaymentChanged,
  });

  const isDurable = isDurableCommerceMode(adapterMode);
  const isTerminal = ['completed', 'cancelled', 'refunded_external', 'refunded_partial', 'closed'].includes(
    order.state,
  );
  const isSeller = currentUserPubky !== null && currentUserPubky === order.sellerPubky;
  const visibleStatus = payment ? buyerVisiblePaymentStatus(payment.state) : null;
  const isAwaiting = visibleStatus === 'awaiting_entitlement' && !isTerminal;
  // Digital Locks orders keep the Locks/Paykit flow; everything else in the
  // durable modes goes through the seller-configured payment methods.
  const usesMethodFlow = isDurable && isAwaiting && !digitalLock;
  const methodPayment = useMarketplaceOrderPayment({
    order,
    enabled: usesMethodFlow && isBuyer,
    onPaymentChanged,
  });
  const paykitBindOffered =
    usesMethodFlow && isBuyer && !order.paymentMethod && (methodPayment.availableMethods?.includes('paykit') ?? false);
  // An unbound order pays on the assets its picker offers, not yet on its own.
  const stagingUsdtPossible =
    orderMayPayInUsdt(order) ||
    (usesMethodFlow &&
      unboundOrderMayPayInUsdt(order, methodPayment.availableMethods === null ? null : methodPayment.paykitAssets));
  const buyerConnectionRequested =
    paykitBindOffered && buyerConnection?.owner === currentUserPubky && buyerConnection?.orderId === order.id;
  const supportsBuyerConnectionGuide = getPaykitServerApi() === 'upstream';
  const paymentCodeNote = bitcoinPaymentCodeCheckoutNote(getPaykitServerApi());
  const buyerConnectionOpen =
    supportsBuyerConnectionGuide && buyerConnectionRequested && Boolean(buyerConnection?.open);
  const buyerWallet = useBuyerPaykitWallet(currentUserPubky, paykitBindOffered, buyerConnectionOpen);
  const buyerConnectionRequired = buyerConnectionRequested && buyerWallet.state !== 'payable';
  const bitcoinWalletMissing = paykitBindOffered && buyerWallet.state === 'not_payable';
  const bitcoinWalletUnsupported = paykitBindOffered && buyerWallet.state === 'unsupported';
  const bitcoinWalletUnverified =
    paykitBindOffered &&
    (buyerWallet.state === 'unverified' || (buyerConnectionRequested && buyerWallet.state === 'unknown'));
  const bitcoinWalletChecking = paykitBindOffered && buyerWallet.state === 'checking';

  useEffect(() => {
    setBuyerConnection((connection) => {
      if (!connection || connection.owner !== currentUserPubky || connection.orderId !== order.id) return null;
      if (!paykitBindOffered && connection.open) return { ...connection, open: false };
      return connection;
    });
  }, [paykitBindOffered, currentUserPubky, order.id]);

  const checkBuyerConnection = (open: boolean) => {
    if (!currentUserPubky || !paykitBindOffered) return;
    setBuyerConnection({ owner: currentUserPubky, orderId: order.id, open });
    buyerWallet.recheck();
  };
  const reviewRail = paymentReviewRail(order);
  // A digital order's instant lines are released in the same step as the seller's confirmation.
  const releasesOnConfirm = hasInstantDigitalLines(order);
  const sellerReview = useMarketplaceSellerPaymentReviewForm(order.id, onPaymentChanged, reviewRail, releasesOnConfirm);
  const [paypalTransactionRef, setPaypalTransactionRef] = useState('');
  const [isReleasingHold, setIsReleasingHold] = useState(false);
  const [releaseHoldError, setReleaseHoldError] = useState<string | null>(null);
  const lateCompletion = isLateCompletionOrder(order);
  const refundRequired = isRefundRequiredPayment(payment);
  const expiredNoLateMoney = isHoldExpiredNoLateMoney(order, payment);
  // A closed review has its own outcome, even when payment was never verified.
  const reviewAbandoned = payment?.state === 'expired' && payment.resolutionOutcome === 'abandoned';
  const abandonedReview = isAbandonedReviewOrder(order, payment) && !order.externalRefund;
  const locksTerminalReason =
    isLocksPaykit && isBuyer && payment?.adapter === 'locks' && locks.admission?.kind === 'expired'
      ? locks.admission.reason
      : null;

  const releaseUnboundHold = async () => {
    setReleaseHoldError(null);
    setIsReleasingHold(true);
    try {
      const response = await CommerceController.executeMarketplaceCommand({
        version: 1,
        commandId: crypto.randomUUID(),
        aggregateId: buildMarketplaceOrderAggregateId(order.id),
        expectedRevision: order.revision,
        issuedAt: new Date().toISOString(),
        kind: 'order.cancel_request',
        payload: { orderId: order.id, reason: UNBOUND_BACK_CANCEL_REASON },
      });
      if (!response.ok) {
        setReleaseHoldError(MARKETPLACE_FAILURE_MESSAGES.orderChanged);
        return;
      }
      await onPaymentChanged();
    } catch {
      setReleaseHoldError(MARKETPLACE_FAILURE_MESSAGES.orderChanged);
    } finally {
      setIsReleasingHold(false);
    }
  };

  if (!payment || visibleStatus === null) return null;

  const paidBitcoin = bitcoinPaidConfirmation(order, payment);
  const paykitOffersUsdt = isUnobservedPaykitOrder(order) && orderOfferedAssets(order).includes('USDT');
  const isPaykitRail = isPaykitOrder(order);
  const rail = observedPaymentRail(order);
  const hasBuyerBitcoinProgress = usesMethodFlow && isBuyer && (rail === 'bitcoin' || followsBitcoinFlow(order));
  const paypalCheckoutUrl = trustedFiatCheckoutUrl(order.fiatCheckoutUrl);

  const statusInLabels = confirmedStatusInOrderLabels && visibleStatus === 'confirmed';

  const statusCard = (
    <div
      className={cn(
        statusInLabels ? 'grid min-w-0 gap-4 empty:hidden' : [SETTINGS_SECTION_CONTENT_CLASSNAME, 'gap-4'],
        !showStatusLabels && 'empty:hidden',
        statusInLabels && className,
      )}
      data-surface={statusInLabels ? 'marketplace-payment-details' : 'marketplace-payment-status-card'}
    >
      {buyerConnectionOpen && currentUserPubky && (
        <MarketplaceBuyerBitkitConnectDialog
          open
          buyerPubky={currentUserPubky}
          state={buyerWallet.state}
          canPayWithPaypal={methodPayment.availableMethods?.includes('paypal') ?? false}
          onOpenChange={(open) => setBuyerConnection({ owner: currentUserPubky, orderId: order.id, open })}
          onRecheck={() => buyerWallet.recheck()}
        />
      )}
      {showStatusLabels && !statusInLabels && (
        <div className="flex flex-wrap items-center gap-2">
          <MarketplacePaymentStatusLabels order={order} payment={payment} isBuyer={isBuyer} isSandbox={isSandbox} />
        </div>
      )}
      <MarketplaceBitcoinAmountBreakdown
        order={order}
        showExact={isBuyer && isAwaiting && buyerBitcoinWalletCopy(order, payment).kind === 'pay' && !paykitOffersUsdt}
        explainCode={isBuyer}
      />
      <MarketplaceUsdtPaymentSummary order={order} payment={payment} isBuyer={isBuyer} />
      {showStagingNotice && !isSandbox && isBuyer && isAwaiting && isStaging && (
        <Typography
          as="p"
          role="note"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-notice-foreground"
        >
          {stagingUsdtPossible ? STAGING_USDT_FUNDS_NOTE : 'Staging environment — test rails, no real funds move'}
        </Typography>
      )}
      {paidBitcoin?.sellerConfirmed && !paidBitcoin.onChain && (
        <Typography
          as="p"
          className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground"
          data-testid="bitcoin-seller-confirmed-before-chain"
        >
          {isBuyer ? SELLER_CONFIRMED_BEFORE_CHAIN_BUYER_COPY : SELLER_CONFIRMED_BEFORE_CHAIN_SELLER_COPY}
        </Typography>
      )}
      {visibleStatus === 'confirmed' && order.fiatVerification === 'gateway-notified' && (
        <Typography
          as="p"
          data-testid="paypal-verified-explanation"
          className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground"
        >
          This payment was confirmed automatically by a verified notification from PayPal&rsquo;s servers, matched
          against the seller&rsquo;s configured PayPal address and the exact order total.
        </Typography>
      )}
      {visibleStatus === 'confirmed' && order.fiatVerification === 'seller-attested' && (
        <Typography as="p" className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground">
          This payment was confirmed by the seller reporting receipt in their own PayPal account — not by automatic
          verification. The confirmation is the seller&rsquo;s attestation.
        </Typography>
      )}

      {lateCompletion && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {isBuyer ? CHECKOUT_HOLD_COPY.lateCompleteBuyer : CHECKOUT_HOLD_COPY.lateCompleteSeller}
        </Typography>
      )}
      {refundRequired && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {refundRequiredCopyForRole(isBuyer, rail ?? order.paymentMethod)}
        </Typography>
      )}

      {visibleStatus === 'expired' && locksTerminalReason && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="locks-terminal-reason">
          {locksTerminalReasonCopy(locksTerminalReason)}
        </Typography>
      )}
      {visibleStatus === 'expired' && !locksTerminalReason && !reviewAbandoned && isBuyerCancelledUnpaid(order) && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="buyer-cancelled-note">
          {isBuyer ? CHECKOUT_HOLD_COPY.cancelledByBuyer : CHECKOUT_HOLD_COPY.cancelledByBuyerSeller}
        </Typography>
      )}
      {visibleStatus === 'expired' && order.gatewayPaymentSeenAt && !order.receiptId && (
        <PaypalSeenButUnconfirmed order={order} isBuyer={isBuyer} methodPayment={methodPayment} />
      )}
      {abandonedReview && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="payment-review-abandoned">
          {abandonedReviewCopy(order, payment, isBuyer)}
        </Typography>
      )}
      {visibleStatus === 'expired' &&
        !locksTerminalReason &&
        !isBuyerCancelledUnpaid(order) &&
        !(order.gatewayPaymentSeenAt && !order.receiptId) &&
        !reviewAbandoned && (
          <Typography as="p" className="text-sm text-muted-foreground">
            {expiredNoLateMoney
              ? CHECKOUT_HOLD_COPY.expiredNoLateMoney
              : 'The marketplace payment window elapsed before a verified payment arrived, so this checkout was not completed. A payment verified after expiry is reconciled manually — never silently applied or discarded.'}
          </Typography>
        )}
      {visibleStatus === 'expired' && expiredNoLateMoney && !reviewAbandoned && isBuyer && isPaykitRail && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="bitcoin-pending-payment-note">
          {CHECKOUT_HOLD_COPY.pendingBitcoinPaymentBuyer}
        </Typography>
      )}
      {visibleStatus === 'expired' &&
        isBuyer &&
        isPaykitRail &&
        !reviewAbandoned &&
        order.paykitDeliveryState !== 'delivered' &&
        !isBuyerCancelledUnpaid(order) && (
          <Typography
            as="p"
            role="alert"
            className="text-sm text-warning-foreground"
            data-testid="paykit-delivery-failed"
          >
            {PAYKIT_DELIVERY_ELAPSED_COPY}
          </Typography>
        )}
      {visibleStatus === 'manual_review' && !refundRequired && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="payment-manual-review-copy">
          {payment.reviewReason === 'upstream_inconsistent'
            ? isBuyer
              ? PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY
              : rail === 'usdt'
                ? USDT_SELLER_REVIEW_COPY.upstream_inconsistent
                : PAYMENT_UPSTREAM_INCONSISTENT_SELLER_COPY
            : isBuyer && rail === 'bitcoin'
              ? buyerBitcoinReviewCopy(order, payment)
              : isBuyer && rail === 'usdt'
                ? usdtPhaseCopy(order, payment, true)
                : ((!isBuyer && rail === 'usdt' ? usdtSellerReviewCopy(payment) : null) ?? GENERIC_MANUAL_REVIEW_COPY)}
        </Typography>
      )}

      {isDurable &&
        isSeller &&
        (mayPayInBitcoin(order) || rail === 'usdt') &&
        payment.adapter === 'paykit' &&
        order.paykitRequestState === 'awaiting_seller_confirmation' && (
          <SellerBitcoinConfirmationReview
            prompt={rail === 'usdt' ? sellerUsdtConfirmPrompt(order) : sellerBitcoinConfirmPrompt(order)}
            observation={order.paykitObservation ?? null}
            deadline={order.paykitSellerConfirmationDeadline}
            releasesDigital={releasesOnConfirm}
            form={sellerReview.confirmForm}
            isSubmitting={sellerReview.isSubmitting}
            error={sellerReview.error}
            onConfirm={() => void sellerReview.submitConfirm()}
          />
        )}

      {isDurable &&
        isSeller &&
        mayPayInBitcoin(order) &&
        payment.adapter === 'paykit' &&
        payment.state === 'manual_review' && (
          <SellerBitcoinResolutionReview
            title={rail === null ? 'Resolve payment review' : undefined}
            observation={order.paykitObservation ?? null}
            enteredAt={payment.manualReviewEnteredAt}
            form={sellerReview.resolveForm}
            isSubmitting={sellerReview.isSubmitting}
            error={sellerReview.error}
            allowPaid={!refundRequired}
            onResolve={() => void sellerReview.submitResolve()}
          />
        )}

      {isDurable &&
        isSeller &&
        reviewRail === 'usdt' &&
        payment.adapter === 'paykit' &&
        payment.state === 'manual_review' && (
          <SellerUsdtResolutionReview
            order={order}
            enteredAt={payment.manualReviewEnteredAt}
            form={sellerReview.resolveForm}
            isSubmitting={sellerReview.isSubmitting}
            error={sellerReview.error}
            allowPaid={!refundRequired}
            onResolve={() => void sellerReview.submitResolve()}
          />
        )}

      {/* Sandbox-only simulated detail, always under the visible sandbox label. */}
      {isSandbox && isBuyer && payment.state !== 'confirmed' && (
        <div className="flex flex-wrap gap-2">
          {payment.state === 'awaiting_entitlement' && (
            <Button
              variant="secondary"
              size="sm"
              className="rounded-full"
              onClick={() => void advancePayment(payment, 'detected', 0)}
            >
              <Clock3 className="size-4" />
              Simulate detected
            </Button>
          )}
          {(payment.state === 'awaiting_entitlement' || payment.state === 'detected') && (
            <Button size="sm" className="rounded-full" onClick={() => void advancePayment(payment, 'confirmed', 1)}>
              <CheckCircle2 className="size-4" />
              Simulate confirmation
            </Button>
          )}
          {payment.state === 'detected' && (
            <Typography as="p" className="self-center text-xs text-muted-foreground">
              Simulated detection — a real deployment never shows unconfirmed detection as payment.
            </Typography>
          )}
        </div>
      )}

      {/* Seller-configured payment methods: the buyer picks a rail. */}
      {usesMethodFlow && isBuyer && !order.paymentMethod && (
        <div className="grid gap-2">
          {methodPayment.configError ? (
            <Typography as="p" role="alert" className="text-sm text-warning-foreground">
              {methodPayment.configError}
            </Typography>
          ) : methodPayment.availableMethods === null ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />
              Loading the seller&rsquo;s payment methods…
            </div>
          ) : methodPayment.availableMethods.length === 0 ? (
            <>
              {methodPayment.paykitOutage ? (
                <PaykitOutageNotice audience="buyer" surface="order-paykit-outage" />
              ) : (
                <Typography as="p" className="text-sm text-muted-foreground">
                  The seller has not set up any payment methods yet, so this checkout cannot be paid right now. Message
                  the seller — once they configure a method in their payment settings, it appears here.
                </Typography>
              )}
              <Button
                size="sm"
                variant="destructive-soft"
                className="w-full rounded-full"
                disabled={isReleasingHold}
                onClick={() => void releaseUnboundHold()}
              >
                {isReleasingHold ? <LoaderCircle className="size-4 animate-spin" /> : <X className="size-4" />}
                Cancel checkout
              </Button>
            </>
          ) : (
            <>
              {methodPayment.bitcoinOfferUnavailable && (
                <Typography as="p" aria-live="polite" className="text-sm text-muted-foreground">
                  {methodPayment.paykitOutage
                    ? `${PAYKIT_OUTAGE_COPY.title} ${PAYKIT_OUTAGE_COPY.buyerOthers}`
                    : MARKETPLACE_FAILURE_MESSAGES.bitcoinOfferUnavailable}
                </Typography>
              )}
              {paykitBindOffered && paymentCodeNote && (
                <Typography as="p" className="text-xs text-muted-foreground" data-testid="bitcoin-payment-code-note">
                  {paymentCodeNote}
                </Typography>
              )}
              {methodPayment.deliveryAddress && (
                <MarketplaceAuctionDeliveryAddress
                  delivery={methodPayment.deliveryAddress}
                  disabled={methodPayment.pendingAction !== null}
                />
              )}
              <Typography as="p" className="text-sm text-muted-foreground">
                Choose a payment method to continue. {holderUnboundCopy(order.holdExpiresAt)}
              </Typography>
              <div className="flex flex-wrap gap-2">
                {methodPayment.availableMethods.includes('paykit') && (
                  <Button
                    size="sm"
                    className="rounded-full"
                    disabled={
                      methodPayment.pendingAction !== null ||
                      methodPayment.paykitOutage ||
                      buyerWallet.state === 'idle' ||
                      bitcoinWalletMissing ||
                      buyerConnectionRequired ||
                      bitcoinWalletChecking ||
                      bitcoinWalletUnsupported ||
                      bitcoinWalletUnverified
                    }
                    data-testid="order-payment-method-paykit"
                    onClick={() => void methodPayment.bind('paykit')}
                  >
                    <WalletCards className="size-4" />
                    Continue with Paykit
                  </Button>
                )}
                {methodPayment.availableMethods.includes('paypal') && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="rounded-full"
                    disabled={methodPayment.pendingAction !== null}
                    onClick={() => void methodPayment.bind('paypal')}
                  >
                    <Banknote className="size-4" />
                    Continue with PayPal
                  </Button>
                )}
              </div>
              {methodPayment.availableMethods.includes('paykit') && (
                <Typography as="p" className="text-xs text-muted-foreground" data-testid="order-payment-paykit-hint">
                  Paykit: pay in Bitkit with {paykitAssetsLabel(methodPayment.paykitAssets)}.
                </Typography>
              )}
              {bitcoinWalletChecking && (
                <Typography as="p" aria-live="polite" className="text-xs text-muted-foreground">
                  Checking your Bitkit wallet…
                </Typography>
              )}
              {bitcoinWalletMissing && (
                <div
                  role="alert"
                  className="grid gap-4 rounded-md border bg-card/60 p-6"
                  data-testid="order-payment-bitkit-required"
                >
                  <Typography as="p" className="text-sm font-medium">
                    {supportsBuyerConnectionGuide
                      ? 'Connect Bitkit to pay with Paykit'
                      : BITCOIN_WALLET_FORK_REQUIRED_TITLE}
                  </Typography>
                  {supportsBuyerConnectionGuide && <BitkitDownloads compact />}
                  <Typography as="p" className="text-sm text-muted-foreground">
                    {supportsBuyerConnectionGuide
                      ? 'Use your marketplace pubky in Bitkit to receive a payment request.'
                      : BITCOIN_WALLET_FORK_REQUIRED_COPY}
                  </Typography>
                  <div className="flex flex-wrap gap-2">
                    {supportsBuyerConnectionGuide && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={!currentUserPubky}
                        onClick={() => checkBuyerConnection(true)}
                      >
                        Connect Bitkit
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="secondary" onClick={() => checkBuyerConnection(false)}>
                      Check connection
                    </Button>
                  </div>
                </div>
              )}
              {bitcoinWalletUnsupported && (
                <div
                  role="alert"
                  className="grid gap-1 rounded-xl border bg-card/60 p-4"
                  data-testid="order-payment-bitkit-unsupported"
                >
                  <Typography as="p" className="text-sm font-medium">
                    {BITCOIN_WALLET_UNSUPPORTED_TITLE}
                  </Typography>
                  <Typography as="p" className="text-xs text-muted-foreground">
                    {bitcoinWalletUnsupportedBody(methodPayment.availableMethods.includes('paypal'))}
                  </Typography>
                </div>
              )}
              {bitcoinWalletUnverified && (
                <div
                  role="alert"
                  className="grid gap-2 rounded-xl border bg-card/60 p-4"
                  data-testid="order-payment-bitkit-unverified"
                >
                  <Typography as="p" className="text-sm font-medium">
                    {BITCOIN_WALLET_UNVERIFIED_TITLE}
                  </Typography>
                  <Typography as="p" className="text-xs text-muted-foreground">
                    {bitcoinWalletUnverifiedBody(methodPayment.availableMethods.includes('paypal'))}
                  </Typography>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="w-fit rounded-full"
                    data-testid="order-payment-bitkit-unverified-recheck"
                    disabled={buyerWallet.pending}
                    onClick={() => buyerWallet.recheck({ keepVerdict: true })}
                  >
                    {buyerWallet.pending ? (
                      <>
                        <LoaderCircle className="size-4 animate-spin" />
                        Checking…
                      </>
                    ) : (
                      'Check connection'
                    )}
                  </Button>
                </div>
              )}
              {methodPayment.pendingAction === 'bind' && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />
                  Setting up the payment…
                </div>
              )}
              <Button
                size="sm"
                variant="destructive-soft"
                className="mt-2 w-full rounded-full"
                disabled={isReleasingHold || methodPayment.pendingAction !== null}
                onClick={() => void releaseUnboundHold()}
              >
                {isReleasingHold ? <LoaderCircle className="size-4 animate-spin" /> : <X className="size-4" />}
                Cancel checkout
              </Button>
              {releaseHoldError && (
                <Typography as="p" role="alert" className="text-sm text-warning-foreground">
                  {releaseHoldError}
                </Typography>
              )}
            </>
          )}
        </div>
      )}

      {/* Bound Paykit: neutral until a rail is seen, since the buyer picks Bitcoin or USDT in Bitkit. */}
      {usesMethodFlow && isBuyer && isUnobservedPaykitOrder(order) && !followsBitcoinFlow(order) && (
        <BuyerPaykitPaymentProgress order={order} checkoutActions={checkoutActions} />
      )}

      {/* Bound bitcoin: the wallet instructions stay up only until the payment is seen. */}
      {hasBuyerBitcoinProgress && (
        <BuyerBitcoinPaymentProgress order={order} payment={payment} checkoutActions={checkoutActions} />
      )}

      {/* Bound USDT: the request waits in the buyer's Paykit wallet until it is
          paid. A transfer waiting for the seller is paid: the summary says so. */}
      {usesMethodFlow &&
        isBuyer &&
        rail === 'usdt' &&
        (order.paykitRequestState === 'awaiting_seller_confirmation' ? (
          <BuyerUsdtSellerWindow order={order} />
        ) : (
          <BuyerUsdtPaymentProgress order={order} checkoutActions={checkoutActions} />
        ))}

      {/* Bound paypal: hosted checkout; PayPal's verified notification pays
          the order automatically. The buyer report + seller confirmation
          remain as the fallback when no notification arrives. */}
      {usesMethodFlow && isBuyer && order.paymentMethod === 'paypal' && order.fiatCheckoutUrl && (
        <div className="grid gap-4">
          {!order.gatewayPaymentSeenAt && formatOrderInstant(order.holdExpiresAt) && (
            <Typography as="p" className="text-sm text-muted-foreground">
              Pay by {formatOrderInstant(order.holdExpiresAt)} to keep your reservation.
            </Typography>
          )}
          {order.gatewayPaymentSeenAt ? (
            <div className="grid gap-1" role="status" data-testid="paypal-payment-seen-buyer">
              <Typography as="p" className="text-sm font-semibold">
                PayPal reported your payment
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {PAYPAL_SEEN_BUYER_COPY}
                {formatOrderInstant(order.holdExpiresAt)
                  ? ` Your item stays reserved until ${formatOrderInstant(order.holdExpiresAt)}.`
                  : ''}
              </Typography>
              {checkoutActions}
            </div>
          ) : order.paymentReportedAt ? (
            <div className="grid gap-1" role="status">
              <Typography as="p" className="text-sm font-semibold">
                Payment reported
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {order.paymentConfirmation === 'seller'
                  ? 'Waiting for the seller to confirm receipt. You don\u2019t need to pay again.'
                  : 'Waiting for PayPal or the seller to confirm receipt. You don\u2019t need to pay again.'}
              </Typography>
              {order.fiatTransactionRef && (
                <Typography as="p" className="text-sm break-all text-muted-foreground">
                  Transaction ID: {order.fiatTransactionRef}
                </Typography>
              )}
              {checkoutActions}
            </div>
          ) : (
            <>
              <div className="grid gap-3">
                <Typography as="p" className="text-sm text-muted-foreground">
                  Complete your payment in PayPal. This page updates when your payment is confirmed.
                </Typography>
                <div className="flex flex-wrap items-center gap-3">
                  {paypalCheckoutUrl ? (
                    <Button asChild className="w-fit rounded-full">
                      <a href={paypalCheckoutUrl} target="_blank" rel="noopener noreferrer">
                        <Banknote className="size-4" aria-hidden="true" />
                        Continue to PayPal
                        <ExternalLink className="size-4" aria-hidden="true" />
                      </a>
                    </Button>
                  ) : (
                    <Typography
                      as="p"
                      role="alert"
                      className="text-sm text-warning-foreground"
                      data-testid="paypal-checkout-url-refused"
                    >
                      {PAYPAL_CHECKOUT_URL_REFUSED_COPY}
                    </Typography>
                  )}
                  {checkoutActions}
                </div>
              </div>
              <Collapsible className="grid gap-3 border-t border-border pt-4">
                <CollapsibleTrigger className="group flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
                  Already paid?
                  <ChevronDown
                    className="size-4 transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-4">
                  <Typography as="p" className="max-w-2xl text-sm text-muted-foreground">
                    If your payment hasn&rsquo;t appeared here, send a payment report. The seller will check their
                    PayPal account before confirming receipt.
                  </Typography>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="grid w-full gap-2 sm:max-w-sm">
                      <Label htmlFor={`paypal-transaction-${order.id}`}>PayPal transaction ID (optional)</Label>
                      <Input
                        id={`paypal-transaction-${order.id}`}
                        theme="dashed"
                        value={paypalTransactionRef}
                        onChange={(event) => setPaypalTransactionRef(event.target.value)}
                        placeholder="Enter transaction ID"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      className="w-fit shrink-0 rounded-full"
                      disabled={methodPayment.pendingAction !== null}
                      onClick={() => void methodPayment.markPaid(paypalTransactionRef)}
                    >
                      {methodPayment.pendingAction === 'mark-paid' ? (
                        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                      ) : null}
                      Report payment
                    </Button>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </>
          )}
        </div>
      )}

      {/* Seller side: the PayPal receipt confirmation is what pays the order. */}
      {usesMethodFlow && !isBuyer && order.paymentMethod === 'paypal' && (
        <SellerPaypalConfirmation order={order} methodPayment={methodPayment} />
      )}

      {isLocksPaykit && isBuyer && isAwaiting && digitalLock && !locks.correlation && (
        <div className="grid gap-2">
          <Typography as="p" className="text-sm text-muted-foreground">
            Paykit delivers the Bitcoin payment request privately to your wallet. This app never holds wallet keys and
            never confirms a payment itself — the marketplace verifies the Locks entitlement server-side.
          </Typography>
          <Button className="w-fit rounded-full" disabled={locks.isStarting} onClick={() => void locks.start()}>
            {locks.isStarting ? <LoaderCircle className="size-4 animate-spin" /> : <WalletCards className="size-4" />}
            Request payment in your wallet
          </Button>
        </div>
      )}
      {isLocksPaykit && isBuyer && isAwaiting && digitalLock && locks.correlation && !locks.correlation.registered && (
        <div className="grid gap-2">
          <Typography as="p" className="text-sm text-muted-foreground">
            The payment request didn&rsquo;t finish registering with the marketplace. Retry — the same request is
            reused, so nothing is charged twice.
          </Typography>
          <Button
            variant="secondary"
            className="w-fit rounded-full"
            disabled={locks.isStarting}
            onClick={() => void locks.start()}
          >
            Retry registration
          </Button>
        </div>
      )}
      {isLocksPaykit &&
        isBuyer &&
        isAwaiting &&
        locks.correlation?.registered &&
        (locks.admission?.kind === 'failed' ? (
          <Typography
            as="p"
            role="alert"
            className="flex items-center gap-2 text-sm text-warning-foreground"
            data-testid="locks-admission-failed"
          >
            <FileWarning className="size-4 shrink-0" />
            {locksAdmissionFailureCopy(locks.admission.failure)}
          </Typography>
        ) : (
          <div className="grid gap-2">
            {locks.admission?.kind === 'in_flight' && locks.admission.readerWalletSetupNeeded && (
              <div
                role="status"
                className="grid gap-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
                data-testid="locks-reader-wallet-setup"
              >
                <Typography as="p" className="text-sm font-semibold">
                  {LOCKS_ADMISSION_COPY.walletSetupTitle}
                </Typography>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {LOCKS_ADMISSION_COPY.walletSetupBody}
                </Typography>
              </div>
            )}
            {/* The two branches are keyed so React replaces the element rather than its text nodes, which a
                page translator may already have detached (the old translated line would stay on screen). */}
            {locks.admission?.kind === 'in_flight' && locks.admission.stalled ? (
              <div
                key="locks-stalled"
                role="status"
                className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
                data-testid="locks-admission-stalled"
              >
                <Typography as="p" className="text-sm font-semibold">
                  {LOCKS_ADMISSION_COPY.stalledTitle}
                </Typography>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {LOCKS_ADMISSION_COPY.stalledBody}
                </Typography>
                <Button variant="secondary" size="sm" className="w-fit rounded-full" onClick={locks.resumePolling}>
                  {LOCKS_ADMISSION_COPY.stalledAction}
                </Button>
              </div>
            ) : (
              <div key="locks-sent" className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                Payment request sent. Check your wallet for the private Paykit request; this page updates once the
                marketplace independently verifies the payment.
              </div>
            )}
          </div>
        ))}

      {/* Digital delivery after server-side confirmation. */}
      {isLocksPaykit && isBuyer && visibleStatus === 'confirmed' && locks.correlation && (
        <div className="grid gap-2 rounded-md bg-brand/10 p-3">
          <div className="flex items-center gap-2 text-sm text-brand">
            <KeyRound className="size-4" />
            Digital delivery is ready: a short-lived Locks access credential unlocks the purchased content.
          </div>
          {locks.delivery ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <CheckCircle2 className="size-4 text-brand" />
              <span>
                {locks.delivery.fileName} · {locks.delivery.byteSize} bytes · integrity verified
              </span>
              <Button asChild size="sm" variant="secondary" className="rounded-full">
                <a href={locks.delivery.objectUrl} download={locks.delivery.fileName}>
                  <Download className="size-4" />
                  Save file
                </a>
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              className="w-fit rounded-full"
              disabled={locks.isUnlocking}
              onClick={() => void locks.unlock()}
            >
              {locks.isUnlocking ? <LoaderCircle className="size-4 animate-spin" /> : null}
              Unlock content
            </Button>
          )}
        </div>
      )}

      {locks.error && (
        <Typography as="p" role="alert" className="flex items-center gap-2 text-sm text-warning-foreground">
          <FileWarning className="size-4" />
          {locks.error}
        </Typography>
      )}
    </div>
  );

  if (statusInLabels) return statusCard;

  return (
    <div className={cn('grid min-w-0 gap-4', !showStatusLabels && '[&:has(>_:only-child:empty)]:hidden', className)}>
      {statusCard}
      {hasBuyerBitcoinProgress &&
        order.paykitDeliveryState !== 'failed' &&
        buyerBitcoinWalletCopy(order, payment).kind === 'pay' && (
          <Collapsible className="grid gap-3">
            <CollapsibleTrigger className="group flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
              Need help?
              <ChevronDown
                className="size-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Typography as="p" className="text-xs text-muted-foreground">
                {BITCOIN_WALLET_SENT_HELP_COPY}
              </Typography>
            </CollapsibleContent>
          </Collapsible>
        )}
    </div>
  );
}

function PaykitDeliveryFailed({ sellerPubky, checkoutActions }: { sellerPubky: string; checkoutActions?: ReactNode }) {
  return (
    <div className="grid w-full justify-items-start gap-3">
      <Typography as="p" role="alert" className="text-sm text-warning-foreground" data-testid="paykit-delivery-failed">
        {PAYKIT_DELIVERY_FAILED_COPY}
      </Typography>
      <PaykitSellerContactStep sellerPubky={sellerPubky} />
      {checkoutActions}
    </div>
  );
}

function BuyerBitcoinPaymentProgress({
  order,
  payment,
  checkoutActions,
}: {
  order: MarketplaceOrder;
  payment: MarketplacePayment;
  checkoutActions?: ReactNode;
}) {
  const progress = buyerBitcoinWalletCopy(order, payment);
  const paymentDeadline = formatOrderInstant(buyerPayByDeadline(order));
  const requestSent = order.paykitDeliveryState === 'delivered';
  const confirmDeadline = order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt;
  const nowMs = useNowMs(progress.kind === 'seen');
  const countdown = holdCountdownCopy(confirmDeadline, nowMs);
  // Manual review and refund copy are rendered by the card paragraphs above.
  if (progress.kind === 'refund' || progress.kind === 'review') return null;
  if (progress.kind === 'seen') {
    const awaitingSeller =
      order.paykitRequestState === 'detected' || order.paykitRequestState === 'awaiting_seller_confirmation';
    return (
      <div className="grid gap-2" data-testid="bitcoin-payment-seen">
        {awaitingSeller && (
          <>
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="bitcoin-seller-confirms-by">
              {sellerConfirmsByCopy(confirmDeadline)}
              {countdown ? (
                <>
                  {' '}
                  <span className="font-medium text-foreground tabular-nums" data-testid="bitcoin-hold-countdown">
                    {countdown}
                  </span>
                </>
              ) : null}
            </Typography>
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="bitcoin-seen-hold-copy">
              {PAYMENT_SEEN_HOLD_COPY}
            </Typography>
          </>
        )}
        <Typography as="p" className="text-sm text-muted-foreground">
          {progress.text}
        </Typography>
      </div>
    );
  }
  const deliveryMessage =
    requestSent && paymentDeadline
      ? `Payment request sent. Open Bitkit to approve and pay by ${paymentDeadline}.`
      : `${progress.text}${paymentDeadline ? ` Pay by ${paymentDeadline}.` : ''}`;
  return (
    <div className="grid gap-2">
      {order.paykitDeliveryState === 'failed' ? (
        <PaykitDeliveryFailed key="delivery-failed" sellerPubky={order.sellerPubky} checkoutActions={checkoutActions} />
      ) : (
        <div
          key={deliveryMessage}
          className="flex items-center gap-2 text-sm text-foreground"
          data-testid="paykit-delivery-status"
        >
          <LoaderCircle className="size-4 animate-spin" />
          {deliveryMessage}
        </div>
      )}
      {!requestSent && order.paykitDeliveryState !== 'failed' && (
        <PaykitSellerContactStep sellerPubky={order.sellerPubky} />
      )}
      {order.paykitDeliveryState !== 'failed' && checkoutActions}
      {paymentDeadline && (
        <Typography as="p" className="text-xs text-muted-foreground">
          {BITCOIN_PAYMENT_EXPIRY_COPY}
        </Typography>
      )}
      {order.paykitDeliveryState === 'failed' && paymentDeadline && (
        <Typography as="p" className="text-xs text-muted-foreground">
          Pay by {paymentDeadline}.
        </Typography>
      )}
    </div>
  );
}

function BuyerPaykitPaymentProgress({
  order,
  checkoutActions,
}: {
  order: MarketplaceOrder;
  checkoutActions?: ReactNode;
}) {
  const assets = orderOfferedAssets(order);
  const offersUsdt = assets.includes('USDT');
  const deliveryFailed = order.paykitDeliveryState === 'failed';
  const [stalledOrderId, setStalledOrderId] = useState<string | null>(null);
  const isStalled = !deliveryFailed && stalledOrderId === order.id;

  useEffect(() => {
    if (deliveryFailed) return;
    const timer = window.setTimeout(() => {
      setStalledOrderId(order.id);
    }, PAYKIT_AWAITING_STALL_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [deliveryFailed, order.id]);

  return (
    <div className="grid gap-3" data-testid="paykit-payment-awaiting">
      <Typography as="p" className="text-sm text-muted-foreground">
        {holderBoundCopy(buyerPayByDeadline(order))}
      </Typography>
      {deliveryFailed ? (
        <PaykitDeliveryFailed key="delivery-failed" sellerPubky={order.sellerPubky} checkoutActions={checkoutActions} />
      ) : (
        <>
          <div className="grid gap-1" data-testid="paykit-awaiting-status">
            <div className="flex items-center gap-2 text-sm font-medium">
              <LoaderCircle className="size-4 animate-spin" />
              {paykitAwaitingTitle(assets)}
            </div>
            <Typography as="p" className="text-sm text-muted-foreground">
              {paykitAwaitingBody(assets)}
            </Typography>
            <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-accept-by">
              {approveInBitkitCopy(order)}
            </Typography>
          </div>
          <PaykitSellerContactStep sellerPubky={order.sellerPubky} stalled={isStalled} />
          {checkoutActions}
        </>
      )}
      {offersUsdt && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-usdt-wallet-hint">
          {USDT_WALLET_HINT} {USDT_FUNDS_HINT}
        </Typography>
      )}
      {offersUsdt && usdtFulfilmentWaitsForFinality([order.fulfillment]) && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-usdt-finality-note">
          {PAYKIT_USDT_FINALITY_EXPECTATION_COPY}
        </Typography>
      )}
    </div>
  );
}

/** A USDT transfer waiting for the seller: when they confirm by, and that the item is held meanwhile. */
function BuyerUsdtSellerWindow({ order }: { order: MarketplaceOrder }) {
  const confirmDeadline = order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt;
  const nowMs = useNowMs(true);
  const countdown = holdCountdownCopy(confirmDeadline, nowMs);
  return (
    <div className="grid gap-2" data-testid="usdt-payment-seen">
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="usdt-seller-confirms-by">
        {sellerConfirmsByCopy(confirmDeadline)}
        {countdown ? (
          <>
            {' '}
            <span className="font-medium text-foreground tabular-nums" data-testid="usdt-hold-countdown">
              {countdown}
            </span>
          </>
        ) : null}
      </Typography>
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="usdt-seen-hold-copy">
        {PAYMENT_SEEN_HOLD_COPY}
      </Typography>
    </div>
  );
}

/** The closure reason does not establish whether the buyer paid. */
function abandonedReviewCopy(order: MarketplaceOrder, payment: MarketplacePayment, isBuyer: boolean): string {
  const basis = payment.resolutionBasis;
  const closed =
    basis === 'seller_unresponsive'
      ? 'its review closed after seven days without the seller\u2019s decision'
      : basis === 'seller_attestation'
        ? 'the seller closed its review without completing the order'
        : 'its review was closed without completing the order';
  if (isUnverifiedUpstreamPayment(order, payment)) {
    return `The provider could not confirm a payment before ${closed}. Check your wallet for a transfer for this order.`;
  }
  return isBuyer
    ? `Your payment arrived, but ${closed}, so the order was cancelled. The seller owes it back to you.`
    : `The buyer\u2019s payment arrived, but ${closed}, so the order was cancelled. Return it to the buyer and record the refund.`;
}

function BuyerUsdtPaymentProgress({
  order,
  checkoutActions,
}: {
  order: MarketplaceOrder;
  checkoutActions?: ReactNode;
}) {
  return (
    <div className="grid gap-2" data-testid="usdt-payment-awaiting">
      <Typography as="p" className="text-sm text-muted-foreground">
        {holderBoundCopy(buyerPayByDeadline(order))}
      </Typography>
      {order.paykitDeliveryState !== 'failed' && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-accept-by">
          {approveInBitkitCopy(order)}
        </Typography>
      )}
      {order.paykitDeliveryState === 'failed' ? (
        <PaykitDeliveryFailed key="delivery-failed" sellerPubky={order.sellerPubky} checkoutActions={checkoutActions} />
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="usdt-awaiting-status">
          <LoaderCircle className="size-4 animate-spin" />
          {USDT_BUYER_PHASE_COPY.awaiting}
        </div>
      )}
      {order.paykitDeliveryState !== 'failed' && checkoutActions}
      <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-wallet-hint">
        {USDT_WALLET_HINT} {USDT_FUNDS_HINT}
      </Typography>
      {usdtFulfilmentWaitsForFinality([order.fulfillment]) && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-finality-note">
          {USDT_FINALITY_EXPECTATION_COPY}
        </Typography>
      )}
    </div>
  );
}

/** The seller's confirm button on a digital order: the confirmation also releases the purchase. */
const CONFIRM_AND_RELEASE_LABEL = 'Confirm payment and release';

const PAYPAL_SEEN_BUYER_COPY =
  'The seller checks their PayPal account and confirms receipt, then your order is paid. You don\u2019t need to pay again.';

/** The amount a Paykit observation saw, on the rail it saw it: Bitcoin in sats, USDT in USDT. */
function observedAmountFact(observation: NonNullable<MarketplaceOrder['paykitObservation']>): string | null {
  if (observation.asset === 'USDT') {
    if (observation.observedUnits == null) return null;
    const units = Number(observation.observedUnits);
    return Number.isSafeInteger(units) && units >= 0 ? formatUsdt(units) : null;
  }
  return observation.observedSats == null ? null : formatBitcoinAmount(observation.observedSats);
}

function sellerUsdtConfirmPrompt(order: MarketplaceOrder): string {
  const amount = usdtAmountLabel(order);
  return amount ? `Confirm you received ${amount}` : 'Confirm you received this USDT payment';
}

/**
 * A seller-confirmed PayPal order whose seller did not confirm the payment
 * PayPal reported before the seller window ended, so the checkout expired.
 * The money is with the seller: the buyer is told to ask them, and the seller
 * can still confirm it (the service applies it as a late payment) or refund
 * it in PayPal. Nothing is offered once PayPal reports it refunded or reversed.
 */
function PaypalSeenButUnconfirmed({
  order,
  isBuyer,
  methodPayment,
}: {
  order: MarketplaceOrder;
  isBuyer: boolean;
  methodPayment: ReturnType<typeof useMarketplaceOrderPayment>;
}) {
  const takenBack = Boolean(order.externalRefund || order.paymentReversedAt);
  if (isBuyer) {
    return (
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="paypal-seen-expired-buyer">
        {takenBack
          ? 'This checkout ended and PayPal reports your payment refunded or reversed.'
          : 'This checkout ended before the seller confirmed the payment PayPal reported. Message the seller: they can still confirm it, or refund you in PayPal.'}
      </Typography>
    );
  }
  return (
    <div className="grid gap-2" data-testid="paypal-seen-expired-seller">
      <Typography as="p" className="text-sm text-muted-foreground">
        {takenBack
          ? 'This checkout ended and PayPal reports the payment refunded or reversed.'
          : 'This checkout ended before you confirmed the payment PayPal reported. If it is in your PayPal account, confirm it now, or refund the buyer in PayPal.'}
      </Typography>
      {!takenBack && (
        <Button
          size="sm"
          className="w-fit rounded-full"
          disabled={methodPayment.pendingAction !== null}
          onClick={() => void methodPayment.confirmReceived()}
        >
          {methodPayment.pendingAction === 'confirm' ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <CheckCircle2 className="size-4" />
          )}
          {hasInstantDigitalLines(order) ? CONFIRM_AND_RELEASE_LABEL : 'Confirm payment received'}
        </Button>
      )}
    </div>
  );
}

/**
 * The seller's PayPal step. On a seller-confirmed order PayPal's verified
 * notification only tells the seller; their confirmation pays the order. On an
 * automatic order the notification pays it, and the seller confirms only a
 * payment the buyer reported without one.
 */
function SellerPaypalConfirmation({
  order,
  methodPayment,
}: {
  order: MarketplaceOrder;
  methodPayment: ReturnType<typeof useMarketplaceOrderPayment>;
}) {
  const sellerConfirms = order.paymentConfirmation === 'seller';
  const reference = order.fiatTransactionRef ? ` (ref ${order.fiatTransactionRef})` : '';
  const prompt = order.gatewayPaymentSeenAt
    ? `PayPal reported a payment of ${formatCommerceMoney(order.total)}${reference}. Check your PayPal account; confirming receipt marks this order paid.`
    : order.paymentReportedAt
      ? `The buyer reported a PayPal payment${reference}. Check your PayPal account; confirming receipt marks this order paid.`
      : null;
  if (!prompt) {
    return (
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="seller-paypal-awaiting">
        {sellerConfirms
          ? 'Awaiting the buyer\u2019s PayPal payment. When PayPal reports it, you confirm receipt here to mark the order paid.'
          : 'Awaiting the buyer\u2019s PayPal payment. PayPal\u2019s notification usually completes the order automatically; if the buyer reports the payment instead, you will be asked to confirm receipt.'}
      </Typography>
    );
  }
  return (
    <div className="grid gap-2" data-testid="seller-paypal-confirm">
      <Typography as="p" className="text-sm text-muted-foreground">
        {prompt}
      </Typography>
      <Button
        size="sm"
        className="w-fit rounded-full"
        disabled={methodPayment.pendingAction !== null}
        onClick={() => void methodPayment.confirmReceived()}
      >
        {methodPayment.pendingAction === 'confirm' ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : (
          <CheckCircle2 className="size-4" />
        )}
        {hasInstantDigitalLines(order) ? CONFIRM_AND_RELEASE_LABEL : 'Confirm payment received'}
      </Button>
    </div>
  );
}

function SellerBitcoinConfirmationReview({
  prompt,
  observation,
  deadline,
  releasesDigital,
  form,
  isSubmitting,
  error,
  onConfirm,
}: {
  prompt: string;
  observation: MarketplaceOrder['paykitObservation'] | null;
  deadline?: string | null;
  releasesDigital: boolean;
  form: UseFormReturn<SellerPaymentConfirmationForm, unknown, SellerPaymentConfirmationSubmission>;
  isSubmitting: boolean;
  error: string | null;
  onConfirm: () => void;
}) {
  const nowMs = useNowMs(formatOrderInstant(deadline) !== null);
  const countdown = holdCountdownCopy(deadline, nowMs);
  return (
    <section className="grid gap-3 rounded-md bg-amber-500/5 p-4" aria-labelledby="bitcoin-review-title">
      <Typography
        as="h3"
        id="bitcoin-review-title"
        className="font-semibold"
        data-testid="seller-bitcoin-confirm-prompt"
      >
        {prompt}
      </Typography>
      <Typography as="p" className="text-sm text-muted-foreground">
        Confirm these service-observed facts before attesting that you received the payment.
      </Typography>
      {observation && (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <ReviewFact label="Transaction ID" value={observation.txid} />
          <ReviewFact label="Observed amount" value={observedAmountFact(observation)} />
          <ReviewFact label="Confirmations" value={observation.confirmations} />
          <ReviewFact label="Amount matched" value={formatBooleanFact(observation.amountMatched)} />
          <ReviewFact label="Payment disappeared" value={formatBooleanFact(observation.disappeared)} />
          <ReviewFact label="Observed at" value={formatOrderInstant(observation.observedAt)} />
          <div data-testid="seller-bitcoin-confirm-deadline">
            <dt className="text-muted-foreground">Confirm by</dt>
            <dd className="break-words">
              {formatOrderInstant(deadline) ?? 'Not provided'}
              {countdown ? (
                <>
                  {' · '}
                  <span className="font-medium text-foreground tabular-nums">{countdown}</span>
                </>
              ) : null}
            </dd>
          </div>
        </dl>
      )}
      <Controller
        control={form.control}
        name="reason"
        render={({ field, fieldState }) => (
          <label className="grid gap-1 text-sm" htmlFor="bitcoin-confirm-reason">
            Seller note (optional)
            <Input
              theme="dashed"
              {...field}
              id="bitcoin-confirm-reason"
              maxLength={500}
              aria-describedby="bitcoin-confirm-error"
            />
            {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
          </label>
        )}
      />
      {error && (
        <Typography id="bitcoin-confirm-error" role="alert" className="text-sm text-warning-foreground">
          {error}
        </Typography>
      )}
      <Button className="w-fit rounded-full" disabled={isSubmitting} onClick={onConfirm}>
        {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
        {releasesDigital ? CONFIRM_AND_RELEASE_LABEL : 'Confirm payment received'}
      </Button>
    </section>
  );
}

function SellerBitcoinResolutionReview({
  title = 'Resolve Bitcoin payment review',
  observation = null,
  enteredAt,
  form,
  isSubmitting,
  error,
  onResolve,
  allowPaid = true,
}: {
  /** Neutral when no rail was observed on the order (a payment on both rails). */
  title?: string;
  /** Names the other rail when the buyer paid on both. */
  observation?: MarketplaceOrder['paykitObservation'] | null;
  enteredAt?: string | null;
  form: UseFormReturn<SellerPaymentResolutionForm, unknown, SellerPaymentResolutionSubmission>;
  isSubmitting: boolean;
  error: string | null;
  onResolve: () => void;
  allowPaid?: boolean;
}) {
  const outcome = form.watch('outcome');
  const refundReference = form.watch('externalRefundReference') ?? '';
  const validRefundReference = /^[\x20-\x7E]{1,64}$/.test(refundReference);
  const canResolve =
    !isSubmitting && (allowPaid || outcome !== 'paid') && (outcome !== 'refunded' || validRefundReference);
  return (
    <section className="grid gap-3 rounded-md bg-amber-500/5 p-4" aria-labelledby="bitcoin-resolution-title">
      <Typography
        as="h3"
        id="bitcoin-resolution-title"
        className="font-semibold"
        data-testid="seller-bitcoin-resolve-prompt"
      >
        {title}
      </Typography>
      <Typography as="p" className="text-sm text-muted-foreground">
        This payment is held for manual review. Choose the server-validated outcome; the marketplace remains the
        authority.
      </Typography>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <ReviewFact label="Manual review entered" value={enteredAt ?? 'Not provided'} />
        {observation?.otherRailAsset ? (
          <>
            <ReviewFact label="Also paid in" value={observation.otherRailAsset} />
            <ReviewFact label="Amount paid there" value={observation.otherRailAmount} />
            <ReviewFact label="Reference there" value={observation.otherRailReference} />
          </>
        ) : null}
      </dl>
      <label className="grid gap-1 text-sm" htmlFor="bitcoin-resolution-outcome">
        Outcome
        <Controller
          control={form.control}
          name="outcome"
          render={({ field }) => (
            <select {...field} id="bitcoin-resolution-outcome" className={`${secondarySelectClasses()} w-full`}>
              {allowPaid && <option value="paid">Paid</option>}
              <option value="refunded">Refunded</option>
              <option value="abandoned">Abandoned</option>
            </select>
          )}
        />
      </label>
      {outcome === 'refunded' && (
        <Controller
          control={form.control}
          name="externalRefundReference"
          render={({ field, fieldState }) => (
            <label className="grid gap-1 text-sm" htmlFor="bitcoin-refund-reference">
              External refund reference (required)
              <Input
                theme="dashed"
                {...field}
                id="bitcoin-refund-reference"
                maxLength={64}
                aria-describedby="bitcoin-resolution-reference-error bitcoin-resolution-error"
                aria-invalid={!validRefundReference}
                inputMode="text"
              />
              {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
            </label>
          )}
        />
      )}
      <Controller
        control={form.control}
        name="reason"
        render={({ field, fieldState }) => (
          <label className="grid gap-1 text-sm" htmlFor="bitcoin-resolution-reason">
            Reason (optional)
            <Input theme="dashed" {...field} id="bitcoin-resolution-reason" maxLength={500} />
            {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
          </label>
        )}
      />
      {outcome === 'refunded' && !validRefundReference && (
        <Typography id="bitcoin-resolution-reference-error" role="alert" className="text-sm text-warning-foreground">
          Enter a printable ASCII refund reference from 1 to 64 characters.
        </Typography>
      )}
      {error && (
        <Typography id="bitcoin-resolution-error" role="alert" className="text-sm text-warning-foreground">
          {error}
        </Typography>
      )}
      <Button className="w-fit rounded-full" disabled={!canResolve} onClick={onResolve}>
        {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
        Resolve payment
      </Button>
    </section>
  );
}

function ReviewFact({ label, value }: { label: string; value: string | number | boolean | null | undefined }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all">{value === null || value === undefined ? 'Not provided' : value}</dd>
    </div>
  );
}

function formatBooleanFact(value: boolean | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value ? 'Yes' : 'No';
}
