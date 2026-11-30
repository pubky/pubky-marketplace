'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Controller, useWatch } from 'react-hook-form';
import type { AwaitingReleaseReview } from '@/application/commerce/commerce';
import { Button } from '@/atoms/Button/Button';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Typography } from '@/atoms/Typography/Typography';
import { trustedMarketplaceAttestorAt } from '@/config/commerce';
import { REVIEW_PENDING_COPY, REVIEW_REMOVAL_COPY } from '@/config/commerce-copy';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useMarketplaceOrderAction } from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction';
import type { MarketplaceOrderActionData } from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction.types';
import {
  buyerReviewFormValues,
  majorToMinor,
  paypalRefundedMinor,
} from '@/hooks/useMarketplaceOrderAction/useMarketplaceOrderAction.types';
import { usePickupOrderActions } from '@/hooks/usePickupOrderActions/usePickupOrderActions';
import { reviewAttestationIssuedAt } from '@/libs/commerce/attestation';
import { bitcoinRefundReceivedNote, orderRefundEntry, orderReturnEntry } from '@/libs/commerce/bitcoin-payment-code';
import { OTHER_CARRIER_ID } from '@/libs/commerce/carriers';
import { DIGITAL_ORDER_COPY, DIGITAL_SELLER_COPY, isInstantDigitalDeliveryKind } from '@/libs/commerce/digital';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { ORDER_RETURN_COPY, orderReturnClosure } from '@/libs/commerce/order-returns';
import {
  buyerSellerRatings,
  formatReviewDate,
  orderReviewListings,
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
import { isUsdtFulfilmentBlocked, PAYMENT_NOT_FINAL_COPY } from '@/libs/commerce/usdt-buyer-status';
import { formatUsdtRefundAmount, isUsdtRefundOrder, USDT_REFUND_COPY } from '@/libs/commerce/usdt-refund';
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
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';

// Paykit cannot withdraw a request Bitkit already shows, so it stays payable after the cancel.
const PAYKIT_CANCEL_UNPAID_REQUEST_COPY =
  "The payment request may stay in Bitkit after you cancel. Don't pay it: a late payment still buys the item if it's available, otherwise the seller must refund it.";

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
  const unverifiedUpstreamPayment = isUnverifiedUpstreamPayment(order, payment);
  const canRecordRefund =
    !isBuyer &&
    !(payment?.state === 'manual_review' && unverifiedUpstreamPayment) &&
    (['return_received', 'cancelled'].includes(order.state) ||
      (order.fulfillment === 'digital' && ['delivered', 'completed'].includes(order.state)));
  const refundedMinor = paypalRefundedMinor(order);
  const refundEntry = orderRefundEntry(order);
  const returnEntry = orderReturnEntry(order);
  const bitcoinReceivedNote = bitcoinRefundReceivedNote(order);
  const isPaypal = order.paymentMethod === 'paypal';
  const isUsdt = isUsdtRefundOrder(order);
  // A USDT refund goes to the address the buyer confirmed; the service refuses
  // a record without one, so the seller is asked to wait rather than to fail.
  const usdtRefundAddress = isUsdt ? (order.refundDestination?.address ?? null) : null;
  const awaitingUsdtRefundAddress = isUsdt && canRecordRefund && usdtRefundAddress === null;
  const refundAmountValue = useWatch({ control: action.form.control, name: 'amount' });
  const usdtRefundAmount =
    isUsdt &&
    actionType === 'refund' &&
    new RegExp(`^\\d+(?:\\.\\d{1,${Math.max(refundEntry.exponent, 1)}})?$`).test(refundAmountValue)
      ? formatUsdtRefundAmount(order, majorToMinor(refundAmountValue, refundEntry.exponent))
      : null;
  const amountLabel = `Amount (${(actionType === 'refund' ? refundEntry : returnEntry).unitLabel})`;
  const refundedMoney =
    refundEntry.unitLabel === '₿'
      ? formatBitcoinAmount(refundedMinor)
      : refundEntry.unitLabel === 'USDT'
        ? formatUsdt(refundedMinor)
        : formatCommerceMoney({ ...order.total, amountMinor: refundedMinor });
  const refundCapMoney =
    refundEntry.unitLabel === '₿'
      ? formatBitcoinAmount(refundEntry.amountMinor)
      : refundEntry.unitLabel === 'USDT'
        ? formatUsdt(refundEntry.amountMinor)
        : formatCommerceMoney({ ...order.total, amountMinor: refundEntry.amountMinor });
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
          title: order.state === 'pending_payment' ? 'Checkout cancelled' : 'Order cancelled',
        });
        setOpen(false);
      } else if (outcome === 'cancel_requested') {
        toast({
          variant: 'info',
          title: 'Cancellation requested',
        });
        setOpen(false);
      }
      return;
    }
    if (await action.submit()) {
      if (actionType === 'refund' && isDigital) {
        toast({ variant: 'info', title: DIGITAL_SELLER_COPY.refundNote });
      }
      if (actionType === 'cancel') {
        // An unpaid checkout is cancelled at once; a paid order waits for the seller (#348).
        toast(
          order.state === 'pending_payment'
            ? { title: 'Checkout cancelled' }
            : { variant: 'info', title: 'Cancellation requested' },
        );
      }
      setOpen(false);
    }
  };

  // A cancel refused because a payment was seen re-reads the order; when that
  // takes the cancel away while its dialog is open, the dialog closes too
  // (#347). Only the change closes it: another dialog on an order that was
  // never cancellable stays open.
  const cancelWasOffered = useRef(cancelOffered);
  useEffect(() => {
    if (cancelWasOffered.current && !cancelOffered && open && action.form.getValues('action') === 'cancel') {
      setOpen(false);
    }
    cancelWasOffered.current = cancelOffered;
  }, [cancelOffered, open, action.form]);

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
            Confirm handover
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
            Mark ready for pickup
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
              Mark shipped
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
            Confirm delivery
          </Button>
        )}
        {returnable && returnClosure === null && (
          <Button size="default" variant="secondary" className="rounded-full" onClick={() => begin('return')}>
            Request return
          </Button>
        )}
        {!isBuyer && order.state === 'cancel_requested' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'order.cancel_approve', {})}
          >
            Approve cancellation
          </Button>
        )}
        {!isBuyer && order.state === 'return_requested' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'return.approve', {})}
          >
            Approve return
          </Button>
        )}
        {!isBuyer && order.state === 'return_approved' && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            onClick={() => void actOnOrder(order, 'return.receive', {})}
          >
            Mark return received
          </Button>
        )}
        {canRecordRefund && (
          <Button
            size="default"
            className="rounded-full sm:order-last"
            disabled={awaitingUsdtRefundAddress}
            onClick={() => begin('refund')}
          >
            Record refund
          </Button>
        )}
        {reviewable && ownReview === undefined && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            onClick={() => begin('review', perItemReview ? buyerReviewFormValues(order, 'review') : undefined)}
          >
            Leave review
          </Button>
        )}
        {canReviewMoreItems && (
          <Button
            size="default"
            variant="secondary"
            className="rounded-full"
            onClick={() => begin('review', buyerReviewFormValues(order, 'review'))}
          >
            Review more items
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
            Edit review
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
            {order.state === 'pending_payment' ? 'Cancel checkout' : 'Cancel order'}
          </Button>
        )}
      </div>
      {!isBuyer &&
        fulfilmentBlocked &&
        !isDigital &&
        (isPickup ? ['paid', 'ready_for_pickup'] : ['paid', 'processing']).includes(order.state) && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="usdt-payment-not-final">
            {PAYMENT_NOT_FINAL_COPY}
          </p>
        )}
      {!isBuyer &&
        isDigital &&
        order.state === 'cancel_requested' &&
        order.lines.some(
          (line) => line.digitalKind !== undefined && isInstantDigitalDeliveryKind(line.digitalKind),
        ) && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="digital-opened-stay-sold">
            {DIGITAL_SELLER_COPY.openedStaySold}
          </p>
        )}
      {isBuyer && isDigital && ['delivered', 'completed'].includes(order.state) && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="digital-no-return-note">
          {DIGITAL_ORDER_COPY.noReturn}
        </p>
      )}
      {returnable && returnClosure !== null && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="return-closed-note">
          {returnClosure === 'final_sale' ? ORDER_RETURN_COPY.finalSale : ORDER_RETURN_COPY.windowClosed}
        </p>
      )}
      {!isBuyer && order.state === 'return_approved' && order.fulfillment === 'pickup' && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="mark-return-received-hint">
          Press when the buyer has brought it back
        </p>
      )}
      {awaitingUsdtRefundAddress && !unverifiedUpstreamPayment && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="usdt-refund-address-hint">
          {USDT_REFUND_COPY.sellerWaiting}
        </p>
      )}
      {canRecordRefund && isPaypal && refundedMinor === 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="paypal-refund-hint">
          Refund the buyer in PayPal first, then record it here
        </p>
      )}
      {canRecordRefund && isPaypal && refundedMinor > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="paypal-partial-refund-hint">
          PayPal refunded {refundedMoney} of {refundCapMoney}. Record the rest to close this order.
        </p>
      )}
      {canRecordRefund && !isPaypal && refundedMinor > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="partial-refund-hint">
          Recorded {refundedMoney} of {refundCapMoney}. Record the rest to close this order.
        </p>
      )}

      {ownReview && (
        <div className="mt-2 grid gap-1 text-xs text-muted-foreground" data-testid="own-review-status">
          {awaitingRelease !== null && !allOwnReviewsRemoved && (
            <p data-testid="own-review-pending">
              {REVIEW_PENDING_COPY.publishesWhen(
                isBuyer ? 'buyer' : 'seller',
                awaitingRelease.releaseAt === null ? null : formatReviewDate(awaitingRelease.releaseAt),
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
                    {review.publicRemoved === true ? REVIEW_REMOVAL_COPY.removedStatus : reviewRecordStatus(record)}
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
            <DialogTitle>{actionTitle(actionType, order.state)}</DialogTitle>
          </DialogHeader>
          {actionType === 'cancel' && (
            <Typography as="p" className="text-sm text-muted-foreground">
              Cancelling moves no money. If you already paid, the refund is arranged with the seller and recorded as
              external evidence. Cancellation requests may need seller approval before the order is cancelled.
            </Typography>
          )}
          {isUnpaidCancellation && paykitCheckoutCancellable(order) && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="paykit-cancel-unpaid-request">
              {PAYKIT_CANCEL_UNPAID_REQUEST_COPY}
            </Typography>
          )}
          {['cancel', 'return'].includes(actionType) && (
            <ControlledTextareaField
              name="reason"
              control={action.form.control}
              label="Reason"
              placeholder="Describe what happened"
            />
          )}
          {actionType === 'ship' && (
            <>
              <MarketplaceCarrierSelect control={action.form.control} name="carrierChoice" id="ship-carrier-select" />
              {carrierChoice === OTHER_CARRIER_ID && (
                <ControlledInputField name="carrier" control={action.form.control} label="Carrier name" />
              )}
              <ControlledInputField
                name="trackingNumber"
                control={action.form.control}
                label="Tracking number (optional)"
              />
            </>
          )}
          {actionType === 'refund' && isPaypal && refundedMinor > 0 && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-paypal-already">
              PayPal already refunded {refundedMoney}. Enter what you refunded outside PayPal, or 0 to close the order
              at the PayPal amount.
            </Typography>
          )}
          {actionType === 'refund' && <MarketplaceBitcoinAmountBreakdown order={order} />}
          {actionType === 'refund' && bitcoinReceivedNote && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-bitcoin-received">
              {bitcoinReceivedNote}
            </Typography>
          )}
          {(actionType === 'return' || (actionType === 'refund' && (refundedMinor === 0 || !isPaypal))) && (
            <ControlledInputField name="amount" control={action.form.control} label={amountLabel} />
          )}
          {actionType === 'refund' && isPaypal && refundedMinor > 0 && (
            <ControlledInputField
              name="amount"
              control={action.form.control}
              label={`Refunded outside PayPal (${order.total.currency})`}
            />
          )}
          {actionType === 'refund' && usdtRefundAddress && (
            <div className="grid gap-1" data-testid="refund-usdt-destination">
              <Typography as="p" className="text-sm text-muted-foreground">
                {USDT_REFUND_COPY.recordHint}
              </Typography>
              <Typography as="p" className="font-mono text-sm break-all" data-sentry-mask>
                {usdtRefundAddress}
              </Typography>
              <ArbiscanLookupLink kind="address" value={usdtRefundAddress} />
              {usdtRefundAmount && (
                <Typography as="p" className="text-sm text-muted-foreground">
                  Amount to send: {usdtRefundAmount}
                </Typography>
              )}
              <Typography as="p" className="text-sm text-muted-foreground" data-testid="refund-usdt-fee-hint">
                {USDT_REFUND_COPY.feeHint}
              </Typography>
            </div>
          )}
          {actionType === 'refund' && (
            <ControlledInputField
              name="transactionId"
              control={action.form.control}
              label={externalRefundReferenceLabel(observedPaymentRail(order) ?? order.paymentMethod)}
              placeholder={isUsdt ? '0x…' : undefined}
            />
          )}
          {['review', 'review_edit'].includes(actionType) && (
            <>
              {reviewItemCount > 0 ? (
                <MarketplaceReviewFields
                  form={action.form}
                  showSellerRatings={actionType === 'review_edit' || !sellerRatingsGiven}
                  sellerRatingsNote="Your shipping and communication ratings for the seller stay as you gave them."
                />
              ) : (
                <>
                  <Controller
                    name="rating"
                    control={action.form.control}
                    render={({ field }) => <MarketplaceStarRatingInput value={field.value} onChange={field.onChange} />}
                  />
                  <ControlledTextareaField name="text" control={action.form.control} label="Review" />
                </>
              )}
              <p className="text-xs text-muted-foreground" data-testid="review-disclosure">
                {isBuyer
                  ? perItemReview
                    ? `${REVIEW_DISCLOSURE_COPY.buyer} ${REVIEW_DISCLOSURE_COPY.buyerPriceRange}`
                    : REVIEW_DISCLOSURE_COPY.buyer
                  : REVIEW_DISCLOSURE_COPY.seller}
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
                  label="Include an approximate price range"
                  description="Your review's purchase attestation will carry a coarse order-of-magnitude band (never the exact amount), and it becomes public with your review. This seller has allowed it; it is included only if you opt in too."
                />
              )}
            />
          )}
          {actionType === 'review' && isBuyer && sellerBandConsent === false && (
            <p className="text-xs text-muted-foreground">
              This seller has not enabled price-range sharing, so your review&apos;s attestation will not carry an
              amount band.
            </p>
          )}
          {action.form.formState.errors.root?.message && (
            <Typography as="p" role="alert" className="text-sm text-destructive" data-testid="order-action-unsent">
              {action.form.formState.errors.root.message}
            </Typography>
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              className="rounded-full"
              onClick={submit}
              disabled={isPickup && actionType === 'cancel' && pickup.isActing}
            >
              Confirm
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
            <DialogTitle>Confirm the handover</DialogTitle>
          </DialogHeader>
          {termsBlocked ? (
            <Typography as="p" role="alert" className="text-sm text-muted-foreground">
              You changed the pickup terms after this order was paid. Until the buyer has seen the change, only the
              buyer can confirm the handover — this keeps their instant-cancel exit open.
            </Typography>
          ) : (
            <Typography as="p" className="text-sm text-muted-foreground">
              {isBuyer
                ? 'Only confirm once the item is in your hands.'
                : 'Confirm only once the buyer has left with the item. A handover you confirm yourself counts toward your reputation only once the order completes without a dispute — the buyer\u2019s confirm counts right away.'}
            </Typography>
          )}
          <DialogFooter>
            <Button variant="secondary" className="rounded-full" onClick={() => setHandoverOpen(false)}>
              {termsBlocked ? 'Close' : 'Not yet'}
            </Button>
            {!termsBlocked && (
              <Button className="rounded-full" disabled={pickup.isActing} onClick={() => void confirmHandover()}>
                Confirm handover
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const REVIEW_DISCLOSURE_COPY = {
  buyer: 'Your review is public, tied to your Pubky, and shows you bought this item.',
  buyerPriceRange: 'The price range of each item you review becomes public too.',
  seller: 'Your review is public, tied to your Pubky, and shows this buyer ordered from you.',
} as const;

/**
 * The truthful publication/verification state of the user's own review.
 * "Verified" means exactly: the published record embeds a purchase
 * attestation whose Ed25519 signature verifies against its issuer pubky,
 * whose claims bind to this record, and whose issuer is an attestor this
 * client trusts — the same rule as the public review labels.
 */
function reviewRecordStatus(record: CommerceReviewModelSchema | null): string {
  if (record === null) {
    return 'Your review is saved. Its publication status will appear shortly.';
  }
  if (record.sync_status === 'pending') {
    return 'Your review is saved. Publication is pending and will retry automatically.';
  }
  if (record.attestation_verified && record.attestation_iss !== null) {
    const attestor = `${record.attestation_iss.slice(0, 8)}…`;
    const issuedAt = reviewAttestationIssuedAt(record.record);
    const trustedAttestor = issuedAt === null ? null : trustedMarketplaceAttestorAt(record.attestation_iss, issuedAt);
    return trustedAttestor !== null
      ? `Verified purchase · ${trustedAttestor.label} — your published review embeds a purchase attestation signed by attestor ${attestor}.`
      : `Your published review embeds a valid purchase attestation, but its signer (${attestor}) is not an attestor this app recognizes.`;
  }
  return 'Your review record is published, but its embedded attestation did not verify.';
}

function externalRefundReferenceLabel(paymentMethod: MarketplaceOrder['paymentMethod']): string {
  switch (paymentMethod) {
    case 'bitcoin':
      return 'External Bitcoin transaction reference';
    case 'paypal':
      return 'PayPal refund transaction id';
    case 'usdt':
      return USDT_REFUND_COPY.referenceLabel;
    default:
      return 'External payment reference';
  }
}

function actionTitle(action: MarketplaceOrderActionData['action'], orderState?: string): string {
  switch (action) {
    case 'cancel':
      return orderState === 'pending_payment' ? 'Cancel checkout' : 'Cancel order';
    case 'ship':
      return 'Mark as shipped';
    case 'return':
      return 'Request a return';
    case 'refund':
      return 'Record refund';
    case 'review':
      return 'Leave a review';
    case 'review_edit':
      return 'Edit your review';
  }
}
