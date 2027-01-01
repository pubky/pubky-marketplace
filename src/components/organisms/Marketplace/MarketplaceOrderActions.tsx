'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useWatch } from 'react-hook-form';
import type { AwaitingReleaseReview } from '@/application/commerce/commerce';
import { Button } from '@/atoms/Button/Button';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import { trustedMarketplaceAttestorAt } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useMarketplaceOrderAction } from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction';
import type { MarketplaceOrderActionData } from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction.types';
import {
  buyerReviewFormValues,
  paypalRefundedMinor,
} from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction.types';
import { usePickupOrderActions } from '@/hooks/usePickupOrderActions/usePickupOrderActions';
import { reviewAttestationIssuedAt } from '@/libs/commerce/attestation';
import { bitcoinRefundReceivedSats, orderRefundEntry, orderReturnEntry } from '@/libs/commerce/bitcoin-payment-code';
import { OTHER_CARRIER_ID } from '@/libs/commerce/carriers';
import { isPaymentGone } from '@/libs/commerce/checkout-hold';
import { isInstantDigitalDeliveryKind } from '@/libs/commerce/digital';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { orderReturnClosure } from '@/libs/commerce/order-returns';
import {
  buyerSellerRatings,
  orderReviewListings,
  pendingReviewMessage,
  reviewListingAggregateId,
  reviewsOfReviewer,
  reviewWindowClosesAtMs,
  unreviewedListings,
} from '@/libs/commerce/order-reviews';
import {
  buyerCancelOffered,
  isUnverifiedUpstreamPayment,
  observedPaymentRail,
  paykitCheckoutCancellable,
} from '@/libs/commerce/paykit-rail';
import { formatUsdt } from '@/libs/commerce/payment-options';
import { formatBitcoinAmount } from '@/libs/commerce/pricing';
import { isUsdtFulfilmentBlocked } from '@/libs/commerce/usdt-buyer-status';
import { formatUsdtRefundAmount, isUsdtRefundOrder } from '@/libs/commerce/usdt-refund';
import { cn } from '@/libs/utils/utils';
import type { CommerceReviewModelSchema } from '@/models/commerce/commerce.schema';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { ArbiscanLookupLink } from '@/molecules/Marketplace/ArbiscanLookupLink';
import { MarketplaceCarrierSelect } from '@/molecules/Marketplace/MarketplaceCarrierSelect';
import { MarketplaceStarRatingInput } from '@/molecules/MarketplaceStarRatingInput/MarketplaceStarRatingInput';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceBitcoinAmountBreakdown } from '@/organisms/Marketplace/MarketplaceBitcoinAmountBreakdown';
import { MarketplacePackingSlipDialog } from '@/organisms/Marketplace/MarketplacePackingSlipDialog';
import { MarketplacePickupRevealDialog } from '@/organisms/Marketplace/MarketplacePickupRevealDialog';
import { MarketplaceReviewFields } from '@/organisms/Marketplace/MarketplaceReviewFields';
import { MarketplaceReviewRemovalCheck } from '@/organisms/Marketplace/MarketplaceReviewRemovalCheck';
import { MarketplaceShippingLabelDialog } from '@/organisms/Marketplace/MarketplaceShippingLabelDialog';
import { MarketplaceTrackingDialog } from '@/organisms/Marketplace/MarketplaceTrackingDialog';
import { parseMajorAmountToMinor } from '@/pipes/money/money.parse';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

// Paykit cannot withdraw a request Bitkit already shows, so it stays payable after the cancel.

export function MarketplaceOrderActions({
  order,
  payment = order.payment,
  isBuyer,
  canEditReview,
  actOnOrder,
  onChanged,
  cancelButtonSize = 'default',
  cancelFullWidth = false,
  messageAction,
}: {
  order: MarketplaceOrder;
  payment?: MarketplacePayment | null;
  isBuyer: boolean;
  cancelButtonSize?: 'sm' | 'default';
  /** The checkout gives its cancel the full width, under the pay instructions. */
  cancelFullWidth?: boolean;
  messageAction?: ReactNode;
  /**
   * `review.update` only exists on the durable service (the sandbox has no
   * review editing), so the edit affordance is withheld in sandbox mode
   * instead of failing after a click. Within the mode, the button further
   * requires the caller's own review to still be inside the service's
   * 24-hour edit window.
   */
  canEditReview: boolean;
  actOnOrder: (order: MarketplaceOrder, kind: string, payload: Record<string, unknown>) => Promise<boolean>;
  /** Reloads the timeline after a pickup-path command (the same refetch `actOnOrder` performs). */
  onChanged?: () => Promise<void> | void;
}) {
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const ui = useTranslations('MarketplaceOrderActions');
  const refundAddress = useTranslations('MarketplaceUsdtRefundAddress');
  const flow = useTranslations('CommerceFlow');
  const reloadOrders = onChanged ?? (() => undefined);
  const [open, setOpen] = useState(false);
  // Read once per mount (render must stay pure, so the clock is sampled in an
  // effect): the affordance freezes at page entry rather than vanishing
  // mid-view, and the service enforces the real boundary on submit anyway.
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    setNowMs(Date.now());
  }, []);
  const action = useMarketplaceOrderAction(order, actOnOrder);
  const actionType = useWatch({ control: action.form.control, name: 'action' });
  const isUnpaidCancellation = actionType === 'cancel' && order.state === 'pending_payment';
  const reviewItemCount = useWatch({ control: action.form.control, name: 'reviewItems' }).length;
  const carrierChoice = useWatch({ control: action.form.control, name: 'carrierChoice' });

  // Seller-side half of the D2 amount-band consent, read honestly from the
  // service when the buyer opens the review dialog: `true` renders the
  // opt-in, `false` renders the truthful "seller has not enabled" note, and
  // `null` (sandbox / read failed) renders nothing — never a dead checkbox.
  const [sellerBandConsent, setSellerBandConsent] = useState<boolean | null>(null);
  useEffect(() => {
    if (!open || actionType !== 'review' || !isBuyer) return;
    let active = true;
    CommerceController.getMarketplaceBandConsent(order.sellerPubky)
      .then((consent) => {
        if (active) setSellerBandConsent(consent);
      })
      .catch(() => {
        if (active) setSellerBandConsent(null);
      });
    return () => {
      active = false;
    };
  }, [open, actionType, isBuyer, order.sellerPubky]);

  // The local-first copies of the user's own published review records (one
  // per reviewed listing): their publication + attestation state backs the
  // verified-status lines below.
  const [ownReviewRecords, setOwnReviewRecords] = useState<CommerceReviewModelSchema[] | null>(null);
  const ownReviewerPubkyForRecord = isBuyer ? order.buyerPubky : order.sellerPubky;
  const hasOwnReview = order.reviews?.some(({ reviewerPubky }) => reviewerPubky === ownReviewerPubkyForRecord);
  const manualRemovals: (string | null)[] = useLiveQuery(
    () => (hasOwnReview ? CommerceController.getManualReviewRemovals(order) : []),
    [order.id, hasOwnReview, ownReviewerPubkyForRecord],
    [],
  );
  const ownReviewCount = reviewsOfReviewer(order, ownReviewerPubkyForRecord).length;
  useEffect(() => {
    if (!hasOwnReview) return;
    let active = true;
    CommerceController.getOwnMarketplaceOrderReviews(order)
      .then((records) => {
        if (active) setOwnReviewRecords(records);
      })
      .catch(() => {
        if (active) setOwnReviewRecords(null);
      });
    return () => {
      active = false;
    };
    // Full `order` is the hydrate input (listing identity, parties). The
    // living rows are keyed by id + revision; a new object of the same order
    // must not re-fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- order identity is id+revision
  }, [hasOwnReview, order.id, order.revision, ownReviewCount]);

  // The user's own review of this order while a double-blind window still
  // withholds it: held on this device until the service releases it.
  const [awaitingRelease, setAwaitingRelease] = useState<AwaitingReleaseReview | null>(null);
  useEffect(() => {
    if (!hasOwnReview) return;
    let active = true;
    CommerceController.getAwaitingReleaseOwnMarketplaceReviews()
      .then((held) => {
        if (active) setAwaitingRelease(held.find(({ orderId }) => orderId === order.id) ?? null);
      })
      .catch(() => {
        if (active) setAwaitingRelease(null);
      });
    return () => {
      active = false;
    };
  }, [hasOwnReview, order.id, order.revision]);

  const begin = (next: MarketplaceOrderActionData['action'], overrides?: Partial<MarketplaceOrderActionData>) => {
    action.setAction(next, overrides);
    setOpen(true);
  };

  const ownReviews = reviewsOfReviewer(order, ownReviewerPubkyForRecord);
  const ownReview = ownReviews[0];
  // The service keeps a withdrawn review on the order (only its author sees
  // it, flagged), so the order still shows the user reviewed it.
  const allOwnReviewsRemoved = ownReviews.length > 0 && ownReviews.every(({ publicRemoved }) => publicRemoved === true);
  // The service counts the window from the reviewer's first review of the
  // order. It refuses adding and editing only once `now` moves PAST that
  // plus the window, so `<=` here matches `>` there.
  const reviewWindowClosesAt = reviewWindowClosesAtMs(ownReviews);
  const isOwnReviewEditable = reviewWindowClosesAt !== null && nowMs !== null && nowMs <= reviewWindowClosesAt;
  // A buyer reviews each listing of the order on the durable service; the
  // sandbox, and a seller reviewing a buyer, keep the single v1 rating.
  const perItemReview = isBuyer && canEditReview;
  const reviewable = ['delivered', 'completed'].includes(order.state);
  const canReviewMoreItems =
    perItemReview &&
    reviewable &&
    ownReview !== undefined &&
    isOwnReviewEditable &&
    unreviewedListings(order).length > 0;
  const sellerRatingsGiven = isBuyer && buyerSellerRatings(order) !== null;

  // Local pickup (Wave 7, §A6): the pickup path has its own commands and its
  // own exits; shipped orders behave exactly as before.
  const isPickup = order.fulfillment === 'pickup';
  // A USDT payment is paid at verified inclusion but only final once Arbitrum
  // finalizes it; ship, mark ready and the pickup handover wait for that.
  const fulfilmentBlocked = isUsdtFulfilmentBlocked(order);
  // Digital orders are never shipped or returned (digital delivery design §6 E1–E4).
  const isDigital = order.fulfillment === 'digital';
  const cancelOffered = buyerCancelOffered(order);
  // The listing's frozen return policy: no return on a final sale, none after the window.
  const returnClosure = orderReturnClosure(order, nowMs);
  const returnable = isBuyer && !isDigital && ['delivered', 'completed'].includes(order.state) && !order.returnRequest;
  const pickup = usePickupOrderActions(order, reloadOrders);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [termsBlocked, setTermsBlocked] = useState(false);
  // `refund.record_external` is accepted from these states whether or not
  // PayPal already recorded partial refunds; the record must cover them.
  // Digital orders are refunded from delivered or completed too: there is no return to receive (§6 E9).
  // A Paykit payment in review is refunded through its resolve form: a record made here would end the
  // order and leave a review nobody can close. PayPal has no such form, so its record stays.
  const unverifiedUpstreamPayment = isUnverifiedUpstreamPayment(order, payment);
  const reviewAbandonedGone =
    payment?.state === 'expired' && payment.resolutionOutcome === 'abandoned' && isPaymentGone(order);
  const unverifiedRefund = unverifiedUpstreamPayment || reviewAbandonedGone;
  const canRecordRefund =
    !isBuyer &&
    !(payment?.state === 'manual_review' && payment.adapter === 'paykit') &&
    (['return_received', 'cancelled'].includes(order.state) ||
      (order.fulfillment === 'digital' && ['delivered', 'completed'].includes(order.state)));
  const refundedMinor = paypalRefundedMinor(order);
  const refundEntry = orderRefundEntry(order);
  const returnEntry = orderReturnEntry(order);
  const bitcoinReceived = bitcoinRefundReceivedSats(order);
  const isPaypal = order.paymentMethod === 'paypal';
  const isUsdt = isUsdtRefundOrder(order);
  // A USDT refund goes to the address the buyer confirmed; the service refuses
  // a record without one, so the seller is asked to wait rather than to fail.
  const usdtRefundAddress = isUsdt ? (order.refundDestination?.address ?? null) : null;
  const awaitingUsdtRefundAddress = isUsdt && canRecordRefund && usdtRefundAddress === null;
  const refundAmountValue = useWatch({ control: action.form.control, name: 'amount' });
  const refundAmountMinor =
    isUsdt && actionType === 'refund' ? parseMajorAmountToMinor(refundAmountValue, refundEntry.exponent) : null;
  const usdtRefundAmount =
    refundAmountMinor === null ? null : formatUsdtRefundAmount(order, refundAmountMinor, { locale: displayLocale });
  const amountLabel = ui('amountUnitlabel', {
    unitLabel: String((actionType === 'refund' ? refundEntry : returnEntry).unitLabel),
  });
  const refundedMoney =
    refundEntry.unitLabel === '₿'
      ? formatBitcoinAmount(refundedMinor, displayLocale)
      : refundEntry.unitLabel === 'USDT'
        ? formatUsdt(refundedMinor, { locale: displayLocale })
        : formatCommerceMoney({ ...order.total, amountMinor: refundedMinor }, displayLocale);
  const refundCapMoney =
    refundEntry.unitLabel === '₿'
      ? formatBitcoinAmount(refundEntry.amountMinor, displayLocale)
      : refundEntry.unitLabel === 'USDT'
        ? formatUsdt(refundEntry.amountMinor, { locale: displayLocale })
        : formatCommerceMoney({ ...order.total, amountMinor: refundEntry.amountMinor }, displayLocale);
  const canReveal =
    isBuyer &&
    isPickup &&
    order.receiptId !== null &&
    !['completed', 'cancelled', 'refunded_external', 'refunded_partial', 'closed'].includes(order.state);

  const submit = async () => {
    // Pickup cancellations keep the reason field but run the pickup-aware
    // flow: the service either cancels outright (unilateral exit) or
    // degrades to the ordinary cancel_requested, and each outcome gets its
    // own honest copy (§7.2).
    if (isPickup && actionType === 'cancel') {
      if (!(await action.form.trigger('reason'))) return;
      const outcome = await pickup.cancelOrder(action.form.getValues('reason'));
      if (outcome === 'cancelled') {
        // An unpaid pickup checkout reads like a shipping one (#348).
        toast({
          title: order.state === 'pending_payment' ? ui('checkoutCancelled') : ui('orderCancelled'),
        });
        setOpen(false);
      } else if (outcome === 'cancel_requested') {
        toast({
          variant: 'info',
          title: ui('cancellationRequested'),
        });
        setOpen(false);
      }
      return;
    }
    if (await action.submit()) {
      if (actionType === 'refund' && isDigital) {
        toast({ variant: 'info', title: productText('refundRecordedTheBuyerCanNoLongerDownloadAn') });
      }
      if (actionType === 'cancel') {
        // An unpaid checkout is cancelled at once; a paid order waits for the seller (#348).
        toast(
          order.state === 'pending_payment'
            ? { title: ui('checkoutCancelled') }
            : { variant: 'info', title: ui('cancellationRequested') },
        );
      }
      setOpen(false);
    }
  };

  // A cancel refused because a payment was seen re-reads the order; when that
  // takes the cancel away while its dialog is open, the dialog closes too
  // (#347), and so does the refund dialog once the payment goes to review.
  // Only the change closes it: another dialog on an order that was never
  // cancellable stays open.
  const wasOffered = useRef({ cancel: cancelOffered, refund: canRecordRefund });
  useEffect(() => {
    const dialog = action.form.getValues('action');
    const takenAway =
      (dialog === 'cancel' && wasOffered.current.cancel && !cancelOffered) ||
      (dialog === 'refund' && wasOffered.current.refund && !canRecordRefund);
    if (open && takenAway) setOpen(false);
    wasOffered.current = { cancel: cancelOffered, refund: canRecordRefund };
  }, [cancelOffered, canRecordRefund, open, action.form]);

  const wasUnverifiedRefund = useRef(unverifiedRefund);
  useEffect(() => {
    if (
      open &&
      action.form.getValues('action') === 'refund' &&
      unverifiedRefund &&
      !wasUnverifiedRefund.current &&
      !action.form.getFieldState('amount').isDirty
    ) {
      action.form.setValue('amount', '', { shouldDirty: false });
    }
    wasUnverifiedRefund.current = unverifiedRefund;
  }, [open, unverifiedRefund, action.form]);

  const confirmHandover = async () => {
    const outcome = await pickup.confirmHandover();
    if (outcome === 'confirmed') setHandoverOpen(false);
    if (outcome === 'terms_blocked') setTermsBlocked(true);
  };

  return (
    <>
      <div className="flex w-full flex-col gap-2 empty:hidden sm:w-auto sm:flex-row sm:flex-wrap">
        {canReveal && <MarketplacePickupRevealDialog order={order} />}
        {/* The handover confirm belongs to EITHER party — whoever is standing
            there with the item taps confirm (§A6). */}
        {isPickup && ['paid', 'ready_for_pickup'].includes(order.state) && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            disabled={pickup.isActing || fulfilmentBlocked}
            onClick={() => {
              setTermsBlocked(false);
              setHandoverOpen(true);
            }}
          >
            {ui('confirmHandover')}
          </Button>
        )}
        {!isBuyer && isPickup && order.state === 'paid' && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            disabled={pickup.isActing || fulfilmentBlocked}
            onClick={() => void pickup.markReady()}
          >
            {ui('markReadyForPickup')}
          </Button>
        )}
        {/* Pickup orders never ship: no tracking, no label (§A6). */}
        {!isBuyer && !isPickup && !isDigital && ['paid', 'processing'].includes(order.state) && (
          <>
            <Button
              size="default"
              className="rounded-full sm:order-last"
              disabled={fulfilmentBlocked}
              onClick={() => begin('ship')}
            >
              {ui('markShipped')}
            </Button>
            <MarketplaceShippingLabelDialog order={order} actOnOrder={actOnOrder} />
          </>
        )}
        {/* The print affordance is HIDDEN on pickup orders, not
            shown-with-note (§A5) — nothing about a pickup order needs paper.
            The dialog's note-only branch stays as the fallback for any mixed
            case that could still reach it. */}
        {!isBuyer &&
          !isPickup &&
          !isDigital &&
          ['paid', 'processing', 'shipped', 'delivered', 'completed'].includes(order.state) && (
            <MarketplacePackingSlipDialog order={order} />
          )}
        <MarketplaceTrackingDialog order={order} isBuyer={isBuyer} onChanged={reloadOrders} />
        {isBuyer && !isDigital && order.state === 'shipped' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'fulfillment.confirm_delivery', {})}
          >
            {ui('confirmDelivery')}
          </Button>
        )}
        {returnable && returnClosure === null && (
          <Button size="default" variant="secondary" className="rounded-full" onClick={() => begin('return')}>
            {ui('requestReturn')}
          </Button>
        )}
        {!isBuyer && order.state === 'cancel_requested' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'order.cancel_approve', {})}
          >
            {ui('approveCancellation')}
          </Button>
        )}
        {!isBuyer && order.state === 'return_requested' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'return.approve', {})}
          >
            {ui('approveReturn')}
          </Button>
        )}
        {!isBuyer && order.state === 'return_approved' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'return.receive', {})}
          >
            {ui('markReturnReceived')}
          </Button>
        )}
        {canRecordRefund && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            disabled={awaitingUsdtRefundAddress}
            onClick={() => begin('refund', unverifiedRefund ? { amount: '' } : undefined)}
          >
            {ui('recordRefund')}
          </Button>
        )}
        {reviewable && ownReview === undefined && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            onClick={() => begin('review', perItemReview ? buyerReviewFormValues(order, 'review') : undefined)}
          >
            {ui('leaveReview')}
          </Button>
        )}
        {canReviewMoreItems && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            onClick={() => begin('review', buyerReviewFormValues(order, 'review'))}
          >
            {ui('reviewMoreItems')}
          </Button>
        )}
        {canEditReview && ownReview && isOwnReviewEditable && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            onClick={() =>
              begin(
                'review_edit',
                perItemReview
                  ? buyerReviewFormValues(order, 'review_edit')
                  : { rating: String(ownReview.rating), text: ownReview.text },
              )
            }
          >
            {ui('editReview')}
          </Button>
        )}
        {messageAction}
        {/* Both engines support cancellation. Pickup orders also allow it
            while ready for pickup (§A6). Keep this exit after the other actions. */}
        {isBuyer && cancelOffered && (
          <Button
            size={cancelButtonSize}
            variant="destructive-soft"
            className={cn('rounded-full sm:order-first', cancelFullWidth && 'w-full')}
            onClick={() => begin('cancel')}
          >
            {order.state === 'pending_payment' ? ui('cancelCheckout') : ui('cancelOrder')}
          </Button>
        )}
      </div>
      {!isBuyer &&
        fulfilmentBlocked &&
        !isDigital &&
        (isPickup ? ['paid', 'ready_for_pickup'] : ['paid', 'processing']).includes(order.state) && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="usdt-payment-not-final">
            {productText('waitToShipThisUsdtPaymentIsnTFinal')}
          </p>
        )}
      {!isBuyer &&
        isDigital &&
        order.state === 'cancel_requested' &&
        order.lines.some(
          (line) => line.digitalKind !== undefined && isInstantDigitalDeliveryKind(line.digitalKind),
        ) && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="digital-opened-stay-sold">
            {productText('openedFilesStayCountedAsSold')}
          </p>
        )}
      {isBuyer && isDigital && ['delivered', 'completed'].includes(order.state) && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="digital-no-return-note">
          {productText('digitalPurchasesCanTBeReturnedMessageTheSeller')}
        </p>
      )}
      {returnable && returnClosure !== null && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="return-closed-note">
          {returnClosure === 'final_sale'
            ? productText('finalSaleTheSellerDoesnTAcceptReturnsOn')
            : productText('theReturnWindowForThisOrderHasClosed')}
        </p>
      )}
      {!isBuyer && order.state === 'return_approved' && order.fulfillment === 'pickup' && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="mark-return-received-hint">
          {ui('pressWhenTheBuyerHasBroughtItBack')}
        </p>
      )}
      {awaitingUsdtRefundAddress && !unverifiedRefund && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="usdt-refund-address-hint">
          {productText('askTheBuyerToConfirmARefundAddressFirst')}
        </p>
      )}
      {canRecordRefund && isPaypal && refundedMinor === 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="paypal-refund-hint">
          {ui('refundTheBuyerInPaypalFirstThenRecord')}
        </p>
      )}
      {canRecordRefund && isPaypal && refundedMinor > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="paypal-partial-refund-hint">
          {ui('paypalPartialRefund', { refunded: refundedMoney, total: refundCapMoney })}
        </p>
      )}
      {canRecordRefund && !isPaypal && refundedMinor > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="partial-refund-hint">
          {ui('recordedPartialRefund', { refunded: refundedMoney, total: refundCapMoney })}
        </p>
      )}

      {ownReview && (
        <div className="mt-2 grid gap-1 text-xs text-muted-foreground" data-testid="own-review-status">
          {awaitingRelease !== null && !allOwnReviewsRemoved && (
            <p data-testid="own-review-pending">
              {pendingReviewMessage(
                isBuyer ? 'buyer' : 'seller',
                awaitingRelease.releaseAt,
                {
                  locale: displayLocale,
                  text: flow,
                },
                'status',
              )}
            </p>
          )}
          {ownReviews
            .filter((review) => awaitingRelease === null || review.publicRemoved === true)
            .map((review) => {
              const aggregateId = reviewListingAggregateId(order, review);
              const listing = orderReviewListings(order).find(
                (candidate) => candidate.listingAggregateId === aggregateId,
              );
              const record =
                ownReviewRecords?.find((candidate) =>
                  listing === undefined ? ownReviews.length === 1 : candidate.record.listingId === listing.listingId,
                ) ?? null;
              const pendingRemoval =
                listing !== undefined && (manualRemovals.includes(listing.listingId) || manualRemovals.includes(null));
              return (
                <div key={aggregateId ?? review.createdAt}>
                  <p>
                    {ownReviews.length > 1 && listing ? `${listing.title}: ` : ''}
                    {review.publicRemoved === true
                      ? productText('youWithdrewYourReviewYourOrderStillShowsThat')
                      : reviewRecordStatus(record, ui)}
                  </p>
                  {listing && (review.publicRemoved === true || pendingRemoval) && (
                    <MarketplaceReviewRemovalCheck
                      key={`${order.id}:${order.revision}:${ownReviewerPubkyForRecord}`}
                      orderId={order.id}
                      listingId={listing.listingId}
                      pendingRemoval={pendingRemoval}
                    />
                  )}
                </div>
              );
            })}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className={cn(
            'w-full border-border bg-popover',
            isUnpaidCancellation ? 'sm:max-w-lg sm:rounded-b-xl' : 'max-w-lg',
          )}
          centered={!isUnpaidCancellation}
          avoidKeyboard
        >
          <DialogHeader>
            <DialogTitle>{ui(actionTitleKey(actionType, order.state))}</DialogTitle>
          </DialogHeader>
          {actionType === 'cancel' && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('cancellingMovesNoMoneyIfYouAlreadyPaid')}
            </Typography>
          )}
          {isUnpaidCancellation && paykitCheckoutCancellable(order) && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="paykit-cancel-unpaid-request">
              {productText('thePaymentRequestMayStayInBitkitAfterYou')}
            </Typography>
          )}
          {['cancel', 'return'].includes(actionType) && (
            <ControlledTextareaField
              name="reason"
              control={action.form.control}
              label={ui('reason')}
              placeholder={ui('describeWhatHappened')}
            />
          )}
          {actionType === 'ship' && (
            <>
              <MarketplaceCarrierSelect control={action.form.control} name="carrierChoice" id="ship-carrier-select" />
              {carrierChoice === OTHER_CARRIER_ID && (
                <ControlledInputField name="carrier" control={action.form.control} label={ui('carrierName')} />
              )}
              <ControlledInputField
                name="trackingNumber"
                control={action.form.control}
                label={ui('trackingNumberOptional')}
              />
            </>
          )}
          {actionType === 'refund' && isPaypal && refundedMinor > 0 && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-paypal-already">
              {ui('alreadyRefundedOnPaypal', { refunded: refundedMoney })}
            </Typography>
          )}
          {actionType === 'refund' && !unverifiedRefund && <MarketplaceBitcoinAmountBreakdown order={order} />}
          {actionType === 'refund' && !unverifiedRefund && bitcoinReceived !== null && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-bitcoin-received">
              {ui('bitcoinReceived', { amount: formatBitcoinAmount(bitcoinReceived, displayLocale) })}
            </Typography>
          )}
          {(actionType === 'return' || (actionType === 'refund' && (refundedMinor === 0 || !isPaypal))) && (
            <ControlledInputField decimal name="amount" control={action.form.control} label={amountLabel} />
          )}
          {actionType === 'refund' && isPaypal && refundedMinor > 0 && (
            <ControlledInputField
              decimal
              name="amount"
              control={action.form.control}
              label={ui('refundedOutsidePaypalCurrency', { currency: String(order.total.currency) })}
            />
          )}
          {actionType === 'refund' && usdtRefundAddress && (
            <div className="grid gap-1" data-testid="refund-usdt-destination">
              <Typography as="p" className="text-sm text-muted-foreground">
                {unverifiedRefund
                  ? refundAddress('sellerUnverifiedWithAddress')
                  : productText('sendTheRefundFromBitkitToThisAddressFirst')}
              </Typography>
              <Typography as="p" className="font-mono text-sm break-all" data-sentry-mask>
                {usdtRefundAddress}
              </Typography>
              <ArbiscanLookupLink kind="address" value={usdtRefundAddress} />
              {!unverifiedRefund && usdtRefundAmount && (
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('usdtAmountToSend', { amount: usdtRefundAmount })}
                </Typography>
              )}
              {!unverifiedRefund && (
                <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-usdt-fee-hint">
                  {productText('bitkitCanTakeTheNetworkFeeInUsdtKeep')}
                </Typography>
              )}
            </div>
          )}
          {actionType === 'refund' && (
            <ControlledInputField
              name="transactionId"
              control={action.form.control}
              label={refundAddress(externalRefundReferenceLabelKey(observedPaymentRail(order) ?? order.paymentMethod))}
              placeholder={isUsdt ? ui('0x') : undefined}
            />
          )}
          {['review', 'review_edit'].includes(actionType) && (
            <>
              {reviewItemCount > 0 ? (
                <MarketplaceReviewFields
                  form={action.form}
                  showSellerRatings={actionType === 'review_edit' || !sellerRatingsGiven}
                  sellerRatingsNote={ui('sellerRatingsUnchanged')}
                />
              ) : (
                <>
                  <Controller
                    name="rating"
                    control={action.form.control}
                    render={({ field }) => <MarketplaceStarRatingInput value={field.value} onChange={field.onChange} />}
                  />
                  <ControlledTextareaField name="text" control={action.form.control} label={ui('review')} />
                </>
              )}
              <p className="text-xs text-muted-foreground" data-testid="review-disclosure">
                {isBuyer
                  ? perItemReview
                    ? ui('buyerReviewWithPriceRanges')
                    : productText('yourReviewIsPublicTiedToYourPubkyAnd')
                  : productText('yourReviewIsPublicTiedToYourPubkyAnd2')}
              </p>
            </>
          )}
          {actionType === 'review' && isBuyer && sellerBandConsent === true && (
            <Controller
              name="allowAmountBand"
              control={action.form.control}
              render={({ field }) => (
                <Checkbox
                  checked={field.value}
                  onCheckedChange={(checked) => field.onChange(checked === true)}
                  label={ui('includeAnApproximatePriceRange')}
                  description={ui('yourReviewSPurchaseAttestationWillCarryA')}
                />
              )}
            />
          )}
          {actionType === 'review' && isBuyer && sellerBandConsent === false && (
            <p className="text-xs text-muted-foreground">{ui('thisSellerHasNotEnabledPriceRangeSharing')}</p>
          )}
          {action.form.formState.errors.root?.message && (
            <Typography as="p" role="alert" className="text-sm text-destructive" data-testid="order-action-unsent">
              {action.form.formState.errors.root.message}
            </Typography>
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
              {ui('cancel')}
            </Button>
            <Button
              className="rounded-full"
              onClick={submit}
              disabled={isPickup && actionType === 'cancel' && pickup.isActing}
            >
              {ui('confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* The pickup handover confirm (§A6). The review-hook copy names the
          risk before confirm; the seller-attested wording states the
          reputation asymmetry; a seller-actor confirm refused during an
          unresolved terms change gets the explanation, not an error toast. */}
      <Dialog open={handoverOpen} onOpenChange={setHandoverOpen}>
        <DialogContent className="w-full max-w-lg border-border bg-popover" centered avoidKeyboard>
          <DialogHeader>
            <DialogTitle>{ui('confirmTheHandover')}</DialogTitle>
          </DialogHeader>
          {termsBlocked ? (
            <Typography as="p" role="alert" className="text-sm text-muted-foreground">
              {ui('youChangedThePickupTermsAfterThisOrder')}
            </Typography>
          ) : (
            <Typography as="p" className="text-sm text-muted-foreground">
              {isBuyer ? ui('onlyConfirmOnceTheItemIsInYour') : ui('confirmOnlyOnceTheBuyerHasLeftWith')}
            </Typography>
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setHandoverOpen(false)}>
              {termsBlocked ? ui('close') : ui('notYet')}
            </Button>
            {!termsBlocked && (
              <Button className="rounded-full" disabled={pickup.isActing} onClick={() => void confirmHandover()}>
                {ui('confirmHandover')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The truthful publication/verification state of the user's own review.
 * "Verified" means exactly: the published record embeds a purchase
 * attestation whose Ed25519 signature verifies against its issuer pubky,
 * whose claims bind to this record, and whose issuer is an attestor this
 * client trusts — the same rule as the public review labels.
 */
function reviewRecordStatus(
  record: CommerceReviewModelSchema | null,
  text: ReturnType<typeof useTranslations>,
): string {
  if (record === null) {
    return text('reviewSaved');
  }
  if (record.sync_status === 'pending') {
    return text('reviewPendingPublication');
  }
  if (record.attestation_verified && record.attestation_iss !== null) {
    const attestor = `${record.attestation_iss.slice(0, 8)}…`;
    const issuedAt = reviewAttestationIssuedAt(record.record);
    const trustedAttestor = issuedAt === null ? null : trustedMarketplaceAttestorAt(record.attestation_iss, issuedAt);
    return trustedAttestor !== null
      ? text('reviewVerifiedPurchase', { label: trustedAttestor.label, attestor })
      : text('reviewUnrecognizedSigner', { attestor });
  }
  return text('reviewUnverified');
}

function externalRefundReferenceLabelKey(paymentMethod: MarketplaceOrder['paymentMethod']) {
  switch (paymentMethod) {
    case 'bitcoin':
      return 'bitcoinReference';
    case 'paypal':
      return 'paypalReference';
    case 'usdt':
      return 'referenceLabel';
    default:
      return 'externalReference';
  }
}

function actionTitleKey(action: MarketplaceOrderActionData['action'], orderState: MarketplaceOrder['state']) {
  switch (action) {
    case 'cancel':
      return orderState === 'pending_payment' ? 'cancelCheckout' : 'cancelOrder';
    case 'ship':
      return 'shipDialogTitle';
    case 'return':
      return 'returnDialogTitle';
    case 'review':
      return 'reviewDialogTitle';
    case 'review_edit':
      return 'editReviewDialogTitle';
    case 'refund':
      return 'recordRefund';
  }
}
