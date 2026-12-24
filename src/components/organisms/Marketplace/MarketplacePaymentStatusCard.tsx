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
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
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
  isLocksPaymentAvailable,
  sellsLocksItems,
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
  bitcoinPaidConfirmation,
  buyerBitcoinReviewCopy,
  buyerBitcoinWalletCopy,
  holdCountdownCopy,
  sellerBitcoinConfirmPrompt,
  sellerConfirmsByCopy,
} from '@/libs/commerce/bitcoin-buyer-status';
import { hasBitcoinPaymentCode } from '@/libs/commerce/bitcoin-payment-code';
import {
  approveInBitkitCopy,
  buyerPayByDeadline,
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
import { trustedFiatCheckoutUrl } from '@/libs/commerce/fiat-checkout-url';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { locksAdmissionFailureCopy, locksTerminalReasonCopy } from '@/libs/commerce/locks-lifecycle';
import { buyerVisiblePaymentStatus } from '@/libs/commerce/locks-payment';
import type { CommerceDigitalLock } from '@/libs/commerce/marketplace-records';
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
  unboundOrderMayPayInUsdt,
} from '@/libs/commerce/paykit-rail';
import { bitcoinWalletUnsupportedBody, bitcoinWalletUnverifiedBody } from '@/libs/commerce/paykit-wallet';
import { formatUsdt } from '@/libs/commerce/payment-options';
import { formatBitcoinAmount } from '@/libs/commerce/pricing';
import { buildMarketplaceOrderAggregateId } from '@/libs/commerce/transaction-commands';
import {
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

// A failed delivery state can be wrong when the service crashed near the deadline after the
// request reached the wallet, so this copy never asserts that it was not received. paykit-server
// marks a failed delivery permanently and never re-sends it, so the next step is a new checkout. The buyer's own
// hold keeps the item until the checkout is cancelled or the window ends, hence "cancel this checkout" first.

// The same request can still sit unpaid in Bitkit after the window ended, and paying it then needs
// a manual reconciliation or a refund, so the elapsed state says not to (as the Locks rail does).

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
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const paymentMessage = useTranslations();
  const flow = useTranslations('CommerceFlow');
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isSandbox = adapterMode === 'sandbox';
  const isStaging = getDeployEnv() === 'staging';
  const isLocksPaykit = isLocksPaykitCommerceMode(adapterMode);
  const isLocksPayment = payment?.adapter === 'locks';
  const locksAvailable = isLocksPaymentAvailable(adapterMode);
  const locksSoldHere = sellsLocksItems(adapterMode);
  // Separate Locks-flow identification from Lock Server availability:
  // already-bound Locks orders always identify as Locks orders so `!locksAvailable`
  // surfaces the unavailable alert in every durable mode, and unbound orders inspect
  // `digitalLock` whenever upstream Locks, missing `PUBKY_RUNTIME_LOCKS_URL`, or a
  // Locks-off store (`!locksSoldHere`) applies so locked orders fail closed instead
  // of binding PayPal/Paykit.
  const locksFlowEligible =
    isLocksPayment ||
    (!order.paymentMethod &&
      ((isLocksPaykit && (getPaykitServerApi() === 'upstream' || !locksAvailable)) || !locksSoldHere));
  const digitalLockCheckNeeded = locksFlowEligible && order.lines.length > 0;
  const [digitalLockState, setDigitalLockState] = useState<{
    orderId: string;
    status: 'idle' | 'loading' | 'resolved' | 'error';
    lock: CommerceDigitalLock | null;
  }>(() => ({
    orderId: order.id,
    status: digitalLockCheckNeeded ? 'loading' : 'idle',
    lock: null,
  }));
  const [digitalLockRetryToken, setDigitalLockRetryToken] = useState(0);
  const [buyerConnection, setBuyerConnection] = useState<{
    owner: string;
    orderId: string;
    open: boolean;
  } | null>(null);

  // The digital lock lives on the seller-signed listing record (cached
  // locally when the buyer browsed it; fetched from the seller's homeserver
  // otherwise). Only orders eligible for the Locks flow check this metadata;
  // already-bound non-Locks orders (PayPal/Paykit) always keep their method flow.
  useEffect(() => {
    if (!digitalLockCheckNeeded) {
      setDigitalLockState({ orderId: order.id, status: 'idle', lock: null });
      return;
    }
    let active = true;
    const load = async () => {
      let hadUnresolvedListing = false;
      for (const line of order.lines) {
        const parsed = parseListingAggregateId(line.listingAggregateId);
        if (!parsed) continue;
        try {
          const record = await CommerceController.getOrFetchListingIfFound(parsed.sellerPubky, parsed.listingId);
          if (!record) {
            hadUnresolvedListing = true;
            continue;
          }
          if (record.digitalLock) {
            if (active) setDigitalLockState({ orderId: order.id, status: 'resolved', lock: record.digitalLock });
            return;
          }
        } catch {
          hadUnresolvedListing = true;
        }
      }
      if (active) {
        setDigitalLockState({ orderId: order.id, status: hadUnresolvedListing ? 'error' : 'resolved', lock: null });
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [digitalLockCheckNeeded, order.id, order.lines, digitalLockRetryToken]);

  const digitalLockLoading =
    digitalLockCheckNeeded &&
    (digitalLockState.orderId !== order.id ||
      digitalLockState.status === 'idle' ||
      digitalLockState.status === 'loading');
  const digitalLockError =
    digitalLockCheckNeeded && digitalLockState.orderId === order.id && digitalLockState.status === 'error';
  const digitalLock = locksFlowEligible && digitalLockState.orderId === order.id ? digitalLockState.lock : null;
  const isLocksOrder = isLocksPayment || (locksFlowEligible && Boolean(digitalLock));

  const retryDigitalLockLoad = () => {
    setDigitalLockState({ orderId: order.id, status: 'loading', lock: null });
    setDigitalLockRetryToken((count) => count + 1);
  };

  const locks = useMarketplaceLocksPayment({
    order,
    payment,
    digitalLock,
    isBuyer: isBuyer && isLocksPaykit && locksFlowEligible,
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
  // durable modes goes through the seller-configured payment methods once
  // Locks metadata has been checked cleanly.
  const usesMethodFlow =
    isDurable && isAwaiting && !isLocksPayment && !digitalLock && !digitalLockLoading && !digitalLockError;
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
  const showPaymentCode = hasBitcoinPaymentCode(getPaykitServerApi());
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
        showExact={
          isBuyer && isAwaiting && buyerBitcoinWalletCopy(order, payment, tStatus).kind === 'pay' && !paykitOffersUsdt
        }
        explainCode={isBuyer}
      />
      <MarketplaceUsdtPaymentSummary order={order} payment={payment} isBuyer={isBuyer} />
      {showStagingNotice && !isSandbox && isBuyer && isAwaiting && isStaging && (
        <Typography
          as="p"
          role="note"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-notice-foreground"
        >
          {stagingUsdtPossible
            ? productText('stagingEnvironmentBitcoinPaymentsUseTestFundsUsdtIs')
            : ui('stagingEnvironmentTestRailsNoRealFundsMove')}
        </Typography>
      )}
      {paidBitcoin?.sellerConfirmed && !paidBitcoin.onChain && (
        <Typography
          as="p"
          className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground"
          data-testid="bitcoin-seller-confirmed-before-chain"
        >
          {isBuyer
            ? productText('theSellerConfirmedTheyReceivedYourPaymentBeforeThe')
            : productText('youConfirmedThisPaymentBeforeTheMarketplaceSawAn')}
        </Typography>
      )}
      {visibleStatus === 'confirmed' && order.fiatVerification === 'gateway-notified' && (
        <Typography
          as="p"
          data-testid="paypal-verified-explanation"
          className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground"
        >
          {ui('thisPaymentWasConfirmedAutomaticallyByAVerified')}
        </Typography>
      )}
      {visibleStatus === 'confirmed' && order.fiatVerification === 'seller-attested' && (
        <Typography as="p" className="min-w-0 text-sm break-words whitespace-normal text-muted-foreground">
          {ui('thisPaymentWasConfirmedByTheSellerReporting')}
        </Typography>
      )}

      {lateCompletion && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {isBuyer
            ? productText('yourPaymentArrivedAfterTheHoldWindowTheItem')
            : productText('aLatePaymentCompletedThisOrderTheItemIs')}
        </Typography>
      )}
      {refundRequired && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {refundRequiredCopyForRole(isBuyer, rail ?? order.paymentMethod, tStatus)}
        </Typography>
      )}

      {visibleStatus === 'expired' && locksTerminalReason && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="locks-terminal-reason">
          {locksTerminalReasonCopy(locksTerminalReason, paymentMessage)}
        </Typography>
      )}
      {visibleStatus === 'expired' && !locksTerminalReason && !reviewAbandoned && isBuyerCancelledUnpaid(order) && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="buyer-cancelled-note">
          {isBuyer
            ? productText('youCancelledThisCheckoutBeforePayingAPaymentThat')
            : productText('theBuyerCancelledThisCheckoutBeforePaying')}
        </Typography>
      )}
      {visibleStatus === 'expired' && order.gatewayPaymentSeenAt && !order.receiptId && (
        <PaypalSeenButUnconfirmed order={order} isBuyer={isBuyer} methodPayment={methodPayment} />
      )}
      {abandonedReview && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="payment-review-abandoned">
          {abandonedReviewCopy(order, payment, isBuyer, paymentMessage)}
        </Typography>
      )}
      {visibleStatus === 'expired' &&
        !locksTerminalReason &&
        !isBuyerCancelledUnpaid(order) &&
        !(order.gatewayPaymentSeenAt && !order.receiptId) &&
        !reviewAbandoned && (
          <Typography as="p" className="text-sm text-muted-foreground">
            {expiredNoLateMoney
              ? productText('paymentWindowElapsedTheItemIsAvailableAgain')
              : ui('theMarketplacePaymentWindowElapsedBeforeAVerified')}
          </Typography>
        )}
      {visibleStatus === 'expired' && expiredNoLateMoney && !reviewAbandoned && isBuyer && isPaykitRail && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="bitcoin-pending-payment-note">
          {productText('ifAPaymentIsStillPendingInBitkitAnother')}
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
            {productText('weCouldnTConfirmYourWalletGotThePayment')}
          </Typography>
        )}
      {visibleStatus === 'manual_review' && !refundRequired && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="payment-manual-review-copy">
          {payment.reviewReason === 'upstream_inconsistent'
            ? isBuyer
              ? productText('thePaymentProviderReportedAnInconsistentPaymentStatusThe')
              : rail === 'usdt'
                ? productText('thePaymentProviderReportedAnInconsistentStateForThis')
                : productText('thePaymentProviderReportedAnInconsistentPaymentStatusCheck')
            : isBuyer && rail === 'bitcoin'
              ? buyerBitcoinReviewCopy(order, payment, tStatus)
              : isBuyer && rail === 'usdt'
                ? usdtPhaseCopy(paymentMessage, order, payment, true)
                : ((!isBuyer && rail === 'usdt' ? usdtSellerReviewCopy(paymentMessage, payment) : null) ??
                  productText('aVerifiedEventArrivedOutsideTheNormalFlowFor'))}
        </Typography>
      )}

      {isDurable &&
        isSeller &&
        (mayPayInBitcoin(order) || rail === 'usdt') &&
        payment.adapter === 'paykit' &&
        order.paykitRequestState === 'awaiting_seller_confirmation' && (
          <SellerBitcoinConfirmationReview
            prompt={
              rail === 'usdt'
                ? sellerUsdtConfirmPrompt(order, paymentMessage, locale)
                : sellerBitcoinConfirmPrompt(order, tStatus, locale)
            }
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
            title={rail === null ? ui('resolvePaymentReview') : undefined}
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
              {ui('simulateDetected')}
            </Button>
          )}
          {(payment.state === 'awaiting_entitlement' || payment.state === 'detected') && (
            <Button size="sm" className="rounded-full" onClick={() => void advancePayment(payment, 'confirmed', 1)}>
              <CheckCircle2 className="size-4" />
              {ui('simulateConfirmation')}
            </Button>
          )}
          {payment.state === 'detected' && (
            <Typography as="p" className="self-center text-xs text-muted-foreground">
              {ui('simulatedDetectionARealDeploymentNeverShowsUnconfirmed')}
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
              {ui('loadingTheSellerSPaymentMethods')}
            </div>
          ) : methodPayment.availableMethods.length === 0 ? (
            <>
              {methodPayment.paykitOutage ? (
                <PaykitOutageNotice audience="buyer" surface="order-paykit-outage" />
              ) : (
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('theSellerHasNotSetUpAnyPayment')}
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
                {ui('cancelCheckout')}
              </Button>
            </>
          ) : (
            <>
              {methodPayment.bitcoinOfferUnavailable && (
                <Typography as="p" aria-live="polite" className="text-sm text-muted-foreground">
                  {methodPayment.paykitOutage
                    ? `${productText('paykitIsTemporarilyUnreachableRetrying')} ${productText('paykitReturnsOnItsOwnPaypalIsUnaffected')}`
                    : productText('bitcoinIsTemporarilyUnavailableOtherPaymentMethodsAreUnaffected')}
                </Typography>
              )}
              {paykitBindOffered && showPaymentCode && (
                <Typography as="p" className="text-xs text-muted-foreground" data-testid="bitcoin-payment-code-note">
                  {paymentMessage('CommerceFlow.bitcoinCodeNote')}
                </Typography>
              )}
              {methodPayment.deliveryAddress && (
                <MarketplaceAuctionDeliveryAddress
                  delivery={methodPayment.deliveryAddress}
                  disabled={methodPayment.pendingAction !== null}
                />
              )}
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('chooseAPaymentMethodToContinue')} {holderUnboundCopy(order.holdExpiresAt, tStatus, locale)}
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
                    {ui('continueWithPaykit')}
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
                    {ui('continueWithPaypal')}
                  </Button>
                )}
              </div>
              {methodPayment.availableMethods.includes('paykit') && (
                <Typography as="p" className="text-xs text-muted-foreground" data-testid="order-payment-paykit-hint">
                  {ui('paykitPayInBitkitWith')} {paykitAssetsLabel(methodPayment.paykitAssets)}.
                </Typography>
              )}
              {bitcoinWalletChecking && (
                <Typography as="p" aria-live="polite" className="text-xs text-muted-foreground">
                  {ui('checkingYourBitkitWallet')}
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
                      ? ui('connectBitkitToPayWithPaykit')
                      : productText('aCompatibleBitkitWalletIsRequired')}
                  </Typography>
                  {supportsBuyerConnectionGuide && <BitkitDownloads compact />}
                  <Typography as="p" className="text-sm text-muted-foreground">
                    {supportsBuyerConnectionGuide
                      ? ui('useYourMarketplacePubkyInBitkitToReceive')
                      : productText('bitcoinCheckoutDoesNotSupportBitkit26Or')}
                  </Typography>
                  <div className="flex flex-wrap gap-2">
                    {supportsBuyerConnectionGuide && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={!currentUserPubky}
                        onClick={() => checkBuyerConnection(true)}
                      >
                        {ui('connectBitkit')}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="secondary" onClick={() => checkBuyerConnection(false)}>
                      {ui('checkConnection')}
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
                    {productText('bitcoinCheckoutDoesNotSupportBitkit26Yet')}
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
                    {productText('couldnTVerifyYourBitcoinWallet')}
                  </Typography>
                  <Typography as="p" className="text-xs text-muted-foreground">
                    {bitcoinWalletUnverifiedBody(
                      methodPayment.availableMethods.includes('paypal'),
                      getPaykitServerApi(),
                      flow,
                    )}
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
                        {ui('checking')}
                      </>
                    ) : (
                      ui('checkConnection')
                    )}
                  </Button>
                </div>
              )}
              {methodPayment.pendingAction === 'bind' && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />
                  {ui('settingUpThePayment')}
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
                {ui('cancelCheckout')}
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
          {!order.gatewayPaymentSeenAt && formatOrderInstant(order.holdExpiresAt, locale) && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('payBy')} {formatOrderInstant(order.holdExpiresAt, locale)} {ui('toKeepYourReservation')}
            </Typography>
          )}
          {order.gatewayPaymentSeenAt ? (
            <div className="grid gap-1" role="status" data-testid="paypal-payment-seen-buyer">
              <Typography as="p" className="text-sm font-semibold">
                {ui('paypalReportedYourPayment')}
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {productText('theSellerChecksTheirPaypalAccountAndConfirmsReceipt')}
                {formatOrderInstant(order.holdExpiresAt, locale)
                  ? ui('yourItemStaysReservedUntilValue1', {
                      value1: String(formatOrderInstant(order.holdExpiresAt, locale)),
                    })
                  : ''}
              </Typography>
              {checkoutActions}
            </div>
          ) : order.paymentReportedAt ? (
            <div className="grid gap-1" role="status">
              <Typography as="p" className="text-sm font-semibold">
                {ui('paymentReported')}
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {order.paymentConfirmation === 'seller'
                  ? ui('waitingForTheSellerToConfirmReceiptYou')
                  : ui('waitingForPaypalOrTheSellerToConfirm')}
              </Typography>
              {order.fiatTransactionRef && (
                <Typography as="p" className="text-sm break-all text-muted-foreground">
                  {ui('transactionId')} {order.fiatTransactionRef}
                </Typography>
              )}
              {checkoutActions}
            </div>
          ) : (
            <>
              <div className="grid gap-3">
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('completeYourPaymentInPaypalThisPageUpdates')}
                </Typography>
                <div className="flex flex-wrap items-center gap-3">
                  {paypalCheckoutUrl ? (
                    <Button asChild className="w-fit rounded-full">
                      <a href={paypalCheckoutUrl} target="_blank" rel="noopener noreferrer">
                        <Banknote className="size-4" aria-hidden="true" />
                        {ui('continueToPaypal')}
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
                      {productText('paypalCheckoutCanTOpenThePaymentLinkFor')}
                    </Typography>
                  )}
                  {checkoutActions}
                </div>
              </div>
              <Collapsible className="grid gap-3 border-t border-border pt-4">
                <CollapsibleTrigger className="group flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
                  {ui('alreadyPaid')}
                  <ChevronDown
                    className="size-4 transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-4">
                  <Typography as="p" className="max-w-2xl text-sm text-muted-foreground">
                    {ui('ifYourPaymentHasnTAppearedHereSend')}
                  </Typography>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="grid w-full gap-2 sm:max-w-sm">
                      <Label htmlFor={`paypal-transaction-${order.id}`}>{ui('paypalTransactionIdOptional')}</Label>
                      <Input
                        id={`paypal-transaction-${order.id}`}
                        theme="dashed"
                        value={paypalTransactionRef}
                        onChange={(event) => setPaypalTransactionRef(event.target.value)}
                        placeholder={ui('enterTransactionId')}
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
                      {ui('reportPayment')}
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

      {locksFlowEligible && isBuyer && isAwaiting && !isLocksPayment && digitalLockLoading && (
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          data-testid="order-payment-locks-loading"
        >
          <LoaderCircle className="size-4 animate-spin" />
          {ui('checkingListingPaymentDetails')}
        </div>
      )}
      {locksFlowEligible && isBuyer && isAwaiting && !isLocksPayment && digitalLockError && (
        <div
          role="alert"
          className="grid gap-2 rounded-xl border bg-card/60 p-4"
          data-testid="order-payment-locks-load-error"
        >
          <Typography as="p" className="text-sm font-medium">
            {ui('couldnTLoadListingPaymentDetails')}
          </Typography>
          <Typography as="p" className="text-xs text-muted-foreground">
            {ui('paymentOptionsArePausedUntilTheListingMetadata')}
          </Typography>
          <Button
            size="sm"
            variant="secondary"
            className="w-fit rounded-full"
            data-testid="order-payment-locks-retry"
            onClick={retryDigitalLockLoad}
          >
            {ui('tryAgain')}
          </Button>
        </div>
      )}

      {isLocksOrder && isBuyer && !locksAvailable && (isAwaiting || visibleStatus === 'confirmed') && (
        <Typography
          as="p"
          role="alert"
          className="flex items-center gap-2 text-sm text-muted-foreground"
          data-testid="order-payment-locks-unavailable"
        >
          <FileWarning className="size-4 shrink-0" />
          {productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn')}
        </Typography>
      )}

      {locksFlowEligible && locksAvailable && isBuyer && isAwaiting && digitalLock && !locks.correlation && (
        <div className="grid gap-2">
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('paykitDeliversTheBitcoinPaymentRequestPrivatelyTo')}
          </Typography>
          <Button className="w-fit rounded-full" disabled={locks.isStarting} onClick={() => void locks.start()}>
            {locks.isStarting ? <LoaderCircle className="size-4 animate-spin" /> : <WalletCards className="size-4" />}
            {ui('requestPaymentInYourWallet')}
          </Button>
        </div>
      )}
      {locksFlowEligible &&
        locksAvailable &&
        isBuyer &&
        isAwaiting &&
        digitalLock &&
        locks.correlation &&
        !locks.correlation.registered && (
          <div className="grid gap-2">
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('thePaymentRequestDidnTFinishRegisteringWith')}
            </Typography>
            <Button
              variant="secondary"
              className="w-fit rounded-full"
              disabled={locks.isStarting}
              onClick={() => void locks.start()}
            >
              {ui('retryRegistration')}
            </Button>
          </div>
        )}
      {locksFlowEligible &&
        locksAvailable &&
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
            {locksAdmissionFailureCopy(locks.admission.failure, paymentMessage)}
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
                  {productText('readerWalletSetupNeeded')}
                </Typography>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {productText('finishSettingUpBitkitOrAnotherPaykitWalletFor')}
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
                  {productText('stillWaitingOnThePaymentRequest')}
                </Typography>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {productText('thisIsTakingLongerThanExpectedThisPageKeeps')}
                </Typography>
                <Button variant="secondary" size="sm" className="w-fit rounded-full" onClick={locks.resumePolling}>
                  {productText('checkAgain')}
                </Button>
              </div>
            ) : (
              <div key="locks-sent" className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                {ui('paymentRequestSentCheckYourWalletForThe')}
              </div>
            )}
          </div>
        ))}

      {/* Digital delivery after server-side confirmation. */}
      {locksFlowEligible && locksAvailable && isBuyer && visibleStatus === 'confirmed' && locks.correlation && (
        <div className="grid gap-2 rounded-md bg-brand/10 p-3">
          <div className="flex items-center gap-2 text-sm text-brand">
            <KeyRound className="size-4" />
            {ui('digitalDeliveryIsReadyAShortLivedLocks')}
          </div>
          {locks.delivery ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <CheckCircle2 className="size-4 text-brand" />
              <span>
                {locks.delivery.fileName} · {locks.delivery.byteSize} {ui('bytesIntegrityVerified')}
              </span>
              <Button asChild size="sm" variant="secondary" className="rounded-full">
                <a href={locks.delivery.objectUrl} download={locks.delivery.fileName}>
                  <Download className="size-4" />
                  {ui('saveFile')}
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
              {ui('unlockContent')}
            </Button>
          )}
        </div>
      )}

      {locksFlowEligible && locksAvailable && locks.error && (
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
        buyerBitcoinWalletCopy(order, payment, tStatus).kind === 'pay' && (
          <Collapsible className="grid gap-3">
            <CollapsibleTrigger className="group flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
              {ui('needHelp')}
              <ChevronDown
                className="size-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Typography as="p" className="text-xs text-muted-foreground">
                {productText('afterYouPayThisPageUpdatesAutomaticallyLetAny')}
              </Typography>
            </CollapsibleContent>
          </Collapsible>
        )}
    </div>
  );
}

function usePaykitAwaitingStalled(order: MarketplaceOrder, enabled: boolean): boolean {
  const createdMs = Date.parse(order.createdAt);
  const trackStall = enabled && Number.isFinite(createdMs);
  const nowMs = useNowMs(trackStall);
  return trackStall && nowMs - createdMs >= PAYKIT_AWAITING_STALL_AFTER_MS;
}

function PaykitDeliveryFailed({ sellerPubky, checkoutActions }: { sellerPubky: string; checkoutActions?: ReactNode }) {
  const productText = useTranslations('ProductCopy');
  return (
    <div className="grid w-full justify-items-start gap-3">
      <Typography as="p" role="alert" className="text-sm text-warning-foreground" data-testid="paykit-delivery-failed">
        {productText('weCouldnTConfirmYourWalletGotThePayment2')}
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
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const progress = buyerBitcoinWalletCopy(order, payment, tStatus);
  const paymentDeadline = formatOrderInstant(buyerPayByDeadline(order), locale);
  const requestSent = order.paykitDeliveryState === 'delivered';
  const deliveryFailed = order.paykitDeliveryState === 'failed';
  const confirmDeadline = order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt;
  const awaitingPayment = progress.kind !== 'refund' && progress.kind !== 'review' && progress.kind !== 'seen';
  const createdMs = Date.parse(order.createdAt);
  const trackStall = awaitingPayment && !deliveryFailed && Number.isFinite(createdMs);
  const nowMs = useNowMs(progress.kind === 'seen' || trackStall);
  const isStalled = trackStall && nowMs - createdMs >= PAYKIT_AWAITING_STALL_AFTER_MS;
  const countdown = holdCountdownCopy(confirmDeadline, nowMs, tStatus);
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
              {sellerConfirmsByCopy(confirmDeadline, tStatus, locale)}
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
              {productText('yourPaymentWasSeenSoTheItemIsHeld')}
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
      ? ui('paymentRequestSentOpenBitkitToApproveAnd', { paymentDeadline: String(paymentDeadline) })
      : `${progress.text}${paymentDeadline ? ` ${tStatus('payDeadline', { time: paymentDeadline })}` : ''}`;
  return (
    <div className="grid gap-2">
      {deliveryFailed ? (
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
      {!deliveryFailed && <PaykitSellerContactStep sellerPubky={order.sellerPubky} stalled={isStalled} />}
      {!deliveryFailed && checkoutActions}
      {paymentDeadline && (
        <Typography as="p" className="text-xs text-muted-foreground">
          {productText('ifThePaymentWindowEndsTheItemReturnsTo')}
        </Typography>
      )}
      {deliveryFailed && paymentDeadline && (
        <Typography as="p" className="text-xs text-muted-foreground">
          {ui('payBy')} {paymentDeadline}.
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
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const assets = orderOfferedAssets(order);
  const offersUsdt = assets.includes('USDT');
  const deliveryFailed = order.paykitDeliveryState === 'failed';
  const isStalled = usePaykitAwaitingStalled(order, !deliveryFailed);

  return (
    <div className="grid gap-3" data-testid="paykit-payment-awaiting">
      <Typography as="p" className="text-sm text-muted-foreground">
        {holderBoundCopy(buyerPayByDeadline(order), tStatus, locale)}
      </Typography>
      {deliveryFailed ? (
        <PaykitDeliveryFailed key="delivery-failed" sellerPubky={order.sellerPubky} checkoutActions={checkoutActions} />
      ) : (
        <>
          <div className="grid gap-1" data-testid="paykit-awaiting-status">
            <div className="flex items-center gap-2 text-sm font-medium">
              <LoaderCircle className="size-4 animate-spin" />
              {paykitAwaitingTitle(assets, tStatus, locale)}
            </div>
            <Typography as="p" className="text-sm text-muted-foreground">
              {paykitAwaitingBody(assets, tStatus, locale)}
            </Typography>
            <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-accept-by">
              {approveInBitkitCopy(order, tStatus, locale)}
            </Typography>
          </div>
          <PaykitSellerContactStep sellerPubky={order.sellerPubky} stalled={isStalled} />
          {checkoutActions}
        </>
      )}
      {offersUsdt && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-usdt-wallet-hint">
          {productText('payWithABitkitVersionThatSupportsUsdt')} {productText('ifYourWalletCanTCoverTheAmountPlus')}
        </Typography>
      )}
      {offersUsdt && usdtFulfilmentWaitsForFinality([order.fulfillment]) && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="paykit-usdt-finality-note">
          {productText('ifYouPayInUsdtTheSellerShipsOnce')}
        </Typography>
      )}
    </div>
  );
}

/** A USDT transfer waiting for the seller: when they confirm by, and that the item is held meanwhile. */
function BuyerUsdtSellerWindow({ order }: { order: MarketplaceOrder }) {
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const confirmDeadline = order.paykitSellerConfirmationDeadline ?? order.holdExpiresAt;
  const nowMs = useNowMs(true);
  const countdown = holdCountdownCopy(confirmDeadline, nowMs, tStatus);
  return (
    <div className="grid gap-2" data-testid="usdt-payment-seen">
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="usdt-seller-confirms-by">
        {sellerConfirmsByCopy(confirmDeadline, tStatus, locale)}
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
        {productText('yourPaymentWasSeenSoTheItemIsHeld')}
      </Typography>
    </div>
  );
}

/** The closure reason does not establish whether the buyer paid. */
function abandonedReviewCopy(
  order: MarketplaceOrder,
  payment: MarketplacePayment,
  isBuyer: boolean,
  text: ReturnType<typeof useTranslations>,
): string {
  const key = isUnverifiedUpstreamPayment(order, payment)
    ? 'PaymentDetails.abandonedUnverified'
    : isBuyer
      ? 'PaymentDetails.abandonedBuyer'
      : 'PaymentDetails.abandonedSeller';
  return text(key, { basis: payment.resolutionBasis ?? 'other' });
}

function BuyerUsdtPaymentProgress({
  order,
  checkoutActions,
}: {
  order: MarketplaceOrder;
  checkoutActions?: ReactNode;
}) {
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const paymentDetails = useTranslations('PaymentDetails');
  const productText = useTranslations('ProductCopy');
  const deliveryFailed = order.paykitDeliveryState === 'failed';
  const isStalled = usePaykitAwaitingStalled(order, !deliveryFailed);
  return (
    <div className="grid gap-2" data-testid="usdt-payment-awaiting">
      <Typography as="p" className="text-sm text-muted-foreground">
        {holderBoundCopy(buyerPayByDeadline(order), tStatus, locale)}
      </Typography>
      {!deliveryFailed && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-accept-by">
          {approveInBitkitCopy(order, tStatus, locale)}
        </Typography>
      )}
      {deliveryFailed ? (
        <PaykitDeliveryFailed key="delivery-failed" sellerPubky={order.sellerPubky} checkoutActions={checkoutActions} />
      ) : (
        <>
          <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="usdt-awaiting-status">
            <LoaderCircle className="size-4 animate-spin" />
            {paymentDetails('buyer_awaiting')}
          </div>
          <PaykitSellerContactStep sellerPubky={order.sellerPubky} stalled={isStalled} />
          {checkoutActions}
        </>
      )}
      <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-wallet-hint">
        {productText('payWithABitkitVersionThatSupportsUsdt')} {productText('ifYourWalletCanTCoverTheAmountPlus')}
      </Typography>
      {usdtFulfilmentWaitsForFinality([order.fulfillment]) && (
        <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-finality-note">
          {productText('theSellerShipsOnceArbitrumFinalizesYourPaymentUsually')}
        </Typography>
      )}
    </div>
  );
}

/** The seller's confirm button on a digital order: the confirmation also releases the purchase. */

/** The amount a Paykit observation saw, on the rail it saw it: Bitcoin in sats, USDT in USDT. */
function observedAmountFact(
  observation: NonNullable<MarketplaceOrder['paykitObservation']>,
  locale: string,
): string | null {
  if (observation.asset === 'USDT') {
    if (observation.observedUnits == null) return null;
    const units = Number(observation.observedUnits);
    return Number.isSafeInteger(units) && units >= 0 ? formatUsdt(units, { locale }) : null;
  }
  return observation.observedSats == null ? null : formatBitcoinAmount(observation.observedSats, locale);
}

function sellerUsdtConfirmPrompt(
  order: MarketplaceOrder,
  text: ReturnType<typeof useTranslations>,
  locale: string,
): string {
  const amount = usdtAmountLabel(order, locale);
  return amount ? text('BitcoinStatus.confirmAmount', { amount }) : text('PaymentDetails.confirmUsdt');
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
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const takenBack = Boolean(order.externalRefund || order.paymentReversedAt);
  if (isBuyer) {
    return (
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="paypal-seen-expired-buyer">
        {takenBack
          ? ui('thisCheckoutEndedAndPaypalReportsYourPayment')
          : ui('thisCheckoutEndedBeforeTheSellerConfirmedThe')}
      </Typography>
    );
  }
  return (
    <div className="grid gap-2" data-testid="paypal-seen-expired-seller">
      <Typography as="p" className="text-sm text-muted-foreground">
        {takenBack
          ? ui('thisCheckoutEndedAndPaypalReportsThePayment')
          : ui('thisCheckoutEndedBeforeYouConfirmedThePayment')}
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
          {hasInstantDigitalLines(order) ? productText('confirmPaymentAndRelease') : ui('confirmPaymentReceived')}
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
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const sellerConfirms = order.paymentConfirmation === 'seller';
  const reference = order.fiatTransactionRef
    ? ` (${ui('transactionReference', { reference: order.fiatTransactionRef })})`
    : '';
  const prompt = order.gatewayPaymentSeenAt
    ? ui('paypalReportedAmount', { amount: formatCommerceMoney(order.total, displayLocale), reference })
    : order.paymentReportedAt
      ? ui('buyerReportedPaypal', { reference })
      : null;
  if (!prompt) {
    return (
      <Typography as="p" className="text-sm text-muted-foreground" data-testid="seller-paypal-awaiting">
        {sellerConfirms ? ui('awaitingTheBuyerSPaypalPaymentWhenPaypal') : ui('awaitingTheBuyerSPaypalPaymentPaypalS')}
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
        {hasInstantDigitalLines(order) ? productText('confirmPaymentAndRelease') : ui('confirmPaymentReceived')}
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
  const tStatus = useTranslations('BitcoinStatus');
  const locale = useLocale();
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const nowMs = useNowMs(formatOrderInstant(deadline, locale) !== null);
  const countdown = holdCountdownCopy(deadline, nowMs, tStatus);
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
        {ui('confirmTheseServiceObservedFactsBeforeAttestingThat')}
      </Typography>
      {observation && (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <ReviewFact label={ui('transactionId2')} value={observation.txid} />
          <ReviewFact label={ui('observedAmount')} value={observedAmountFact(observation, locale)} />
          <ReviewFact label={ui('confirmations')} value={observation.confirmations} />
          <ReviewFact label={ui('amountMatched')} value={observation.amountMatched} />
          <ReviewFact label={ui('paymentDisappeared')} value={observation.disappeared} />
          <ReviewFact label={ui('observedAt')} value={formatOrderInstant(observation.observedAt, locale)} />
          <div data-testid="seller-bitcoin-confirm-deadline">
            <dt className="text-muted-foreground">{ui('confirmBy')}</dt>
            <dd className="break-words">
              {formatOrderInstant(deadline, locale) ?? ui('notProvided')}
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
            {ui('sellerNoteOptional')}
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
        {releasesDigital ? productText('confirmPaymentAndRelease') : ui('confirmPaymentReceived')}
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
  const ui = useTranslations('MarketplacePaymentStatusCard');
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
        {ui('thisPaymentIsHeldForManualReviewChoose')}
      </Typography>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <ReviewFact label={ui('manualReviewEntered')} value={enteredAt ?? ui('notProvided')} />
        {observation?.otherRailAsset ? (
          <>
            <ReviewFact label={ui('alsoPaidIn')} value={observation.otherRailAsset} />
            <ReviewFact label={ui('amountPaidThere')} value={observation.otherRailAmount} />
            <ReviewFact label={ui('referenceThere')} value={observation.otherRailReference} />
          </>
        ) : null}
      </dl>
      <label className="grid gap-1 text-sm" htmlFor="bitcoin-resolution-outcome">
        {ui('outcome')}
        <Controller
          control={form.control}
          name="outcome"
          render={({ field }) => (
            <select {...field} id="bitcoin-resolution-outcome" className={`${secondarySelectClasses()} w-full`}>
              {allowPaid && <option value="paid">{ui('paid')}</option>}
              <option value="refunded">{ui('refunded')}</option>
              <option value="abandoned">{ui('abandoned')}</option>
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
              {ui('externalRefundReferenceRequired')}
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
            {ui('reasonOptional')}
            <Input theme="dashed" {...field} id="bitcoin-resolution-reason" maxLength={500} />
            {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
          </label>
        )}
      />
      {outcome === 'refunded' && !validRefundReference && (
        <Typography id="bitcoin-resolution-reference-error" role="alert" className="text-sm text-warning-foreground">
          {ui('enterAPrintableAsciiRefundReferenceFrom1')}
        </Typography>
      )}
      {error && (
        <Typography id="bitcoin-resolution-error" role="alert" className="text-sm text-warning-foreground">
          {error}
        </Typography>
      )}
      <Button className="w-fit rounded-full" disabled={!canResolve} onClick={onResolve}>
        {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
        {ui('resolvePayment')}
      </Button>
    </section>
  );
}

function ReviewFact({ label, value }: { label: string; value: string | number | boolean | null | undefined }) {
  const ui = useTranslations('MarketplacePaymentStatusCard');
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all">
        {typeof value === 'boolean' ? ui(value ? 'yes' : 'no') : (value ?? ui('notProvided'))}
      </dd>
    </div>
  );
}
