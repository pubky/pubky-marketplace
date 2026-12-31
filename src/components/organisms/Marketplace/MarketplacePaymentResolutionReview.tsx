'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Input } from '@/atoms/Input/Input';
import { secondarySelectClasses } from '@/atoms/Select/Select.variants';
import { Typography } from '@/atoms/Typography/Typography';
import type {
  SellerPaymentResolutionForm,
  SellerPaymentResolutionSubmission,
} from '@/hooks/useMarketplaceSellerPaymentReview/useMarketplaceSellerPaymentReviewForm';
import { formatOrderInstant, isPaymentGone } from '@/libs/commerce/checkout-hold';
import { observedPaymentRail } from '@/libs/commerce/paykit-rail';
import {
  isUsdtResolutionReferenceInput,
  paymentReviewRail,
  usdtReviewRefundAddress,
  usdtReviewTotalLine,
} from '@/libs/commerce/usdt-payment-review';
import { ArbiscanLookupLink } from '@/molecules/Marketplace/ArbiscanLookupLink';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * The seller's manual-review resolution of a Paykit payment: the same form for
 * Bitcoin and USDT (same outcomes, same endpoint). A USDT payment adds what
 * only it has: the order total beside its parity USDT amount, and a refund
 * recorded with the Arbitrum transaction hash of the transfer the seller sent
 * from Bitkit to the address the buyer confirmed. The Shop never checks that
 * transfer, so the form says the refund is recorded by the seller.
 *
 * It follows the order's own asset, never the new-offer flag, so an existing
 * USDT order can always be resolved.
 */
export function SellerPaymentResolutionReview({
  order,
  bothRails,
  enteredAt,
  form,
  isSubmitting,
  error,
  onResolve,
  allowPaid = true,
  allowRefunded = true,
}: {
  order: MarketplaceOrder;
  /** Names both payments when the buyer paid on both rails. */
  bothRails?: ReactNode;
  enteredAt?: string | null;
  form: UseFormReturn<SellerPaymentResolutionForm, unknown, SellerPaymentResolutionSubmission>;
  isSubmitting: boolean;
  error: string | null;
  onResolve: () => void;
  allowPaid?: boolean;
  /** False when the service would refuse a refund: paid on both rails, and nobody knows which came first. */
  allowRefunded?: boolean;
}) {
  const ui = useTranslations('MarketplacePaymentStatusCard');
  const productText = useTranslations('ProductCopy');
  const flow = useTranslations('CommerceFlow');
  const locale = useLocale();
  const rail = paymentReviewRail(order);
  const isUsdt = rail === 'usdt';
  const outcome = form.watch('outcome');
  const refundReference = form.watch('externalRefundReference') ?? '';
  const refundAddress = usdtReviewRefundAddress(order);
  const totalLine = usdtReviewTotalLine(order, locale);
  const validRefundReference = isUsdt
    ? isUsdtResolutionReferenceInput(refundReference)
    : /^[\x20-\x7E]{1,64}$/.test(refundReference.trim());
  const refundBlocked = outcome === 'refunded' && (!validRefundReference || (isUsdt && refundAddress === null));
  const notOffered = (!allowPaid && outcome === 'paid') || (!allowRefunded && outcome === 'refunded');
  const canResolve = !isSubmitting && !!outcome && !notOffered && !refundBlocked;
  // Refunded asks the seller to send money, so the form doesn't go there by itself while the payment is gone.
  const startOutcome = allowPaid ? 'paid' : allowRefunded && !isPaymentGone(order) ? 'refunded' : 'abandoned';
  // A seller who picked an outcome, or typed a refund's reference, keeps it for as long as it is offered. An
  // untouched form follows the start. Once the seller has entered anything, a refresh that takes their outcome away
  // leaves none, so nothing they didn't pick can be sent.
  const reason = form.watch('reason') ?? '';
  // Remembered for this order: picking the default leaves the form clean, and an erased reference is still an entry.
  const [enteredFor, setEnteredFor] = useState<string | null>(null);
  const chosen = enteredFor === order.id || refundReference !== '';
  const stale = chosen ? notOffered : outcome !== startOutcome;
  useEffect(() => {
    if (!outcome || !stale) return;
    const next = chosen || reason !== '' ? '' : startOutcome;
    form.setValue('outcome', next as SellerPaymentResolutionForm['outcome']);
  }, [outcome, stale, chosen, reason, startOutcome, form]);
  return (
    <section
      className="grid gap-3 rounded-md bg-amber-500/5 p-4"
      aria-labelledby={`${rail}-resolution-title`}
      data-testid={`seller-${rail}-resolution`}
    >
      <Typography
        as="h3"
        id={`${rail}-resolution-title`}
        className="font-semibold"
        data-testid={`seller-${rail}-resolve-prompt`}
      >
        {/* Neutral when no payment was observed on the order. */}
        {observedPaymentRail(order) === null
          ? ui('resolvePaymentReview')
          : ui('resolveMethodPaymentReview', { method: isUsdt ? 'USDT' : 'Bitcoin' })}
      </Typography>
      <Typography as="p" className="text-sm text-muted-foreground">
        {ui('thisPaymentIsHeldForManualReviewChoose')}
        {isUsdt && ` ${ui('nothingHereIsCheckedOnArbitrum')}`}
      </Typography>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <ReviewFact label={ui('manualReviewEntered')} value={formatOrderInstant(enteredAt, locale)} />
        {isUsdt && <ReviewFact label={productText('orderTotal')} value={totalLine} testId="usdt-resolution-total" />}
        {/* The service keeps this current during a review for USDT only. */}
        {isUsdt && order.paykitObservation?.disappeared && <ReviewFact label={ui('paymentDisappeared')} value={true} />}
        {bothRails}
      </dl>
      <label className="grid gap-1 text-sm" htmlFor={`${rail}-resolution-outcome`}>
        {ui('outcome')}
        <Controller
          control={form.control}
          name="outcome"
          render={({ field }) => (
            <select
              {...field}
              onChange={(event) => {
                setEnteredFor(order.id);
                field.onChange(event);
              }}
              id={`${rail}-resolution-outcome`}
              className={`${secondarySelectClasses()} w-full`}
            >
              {!field.value && <option value="" disabled />}
              {allowPaid && <option value="paid">{ui('paid')}</option>}
              {allowRefunded && <option value="refunded">{ui('refunded')}</option>}
              <option value="abandoned">{ui('abandoned')}</option>
            </select>
          )}
        />
      </label>
      {outcome === 'refunded' && allowRefunded && (
        <div className="grid gap-3" data-testid={`${rail}-resolution-refund`}>
          {isUsdt &&
            (refundAddress ? (
              <>
                <dl className="grid gap-2 text-sm">
                  <ReviewFact label={productText('refundToSend')} value={totalLine} />
                  <ReviewFact
                    label={productText('buyerRefundAddress')}
                    value={refundAddress}
                    testId="usdt-resolution-address"
                    mono
                  >
                    <ArbiscanLookupLink kind="address" value={refundAddress} className="mt-1" />
                  </ReviewFact>
                </dl>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {flow('refundHint')}
                </Typography>
              </>
            ) : (
              <Typography
                as="p"
                role="status"
                className="text-sm text-warning-foreground"
                data-testid="usdt-resolution-no-address"
              >
                {flow('refundAddressMissing')}
              </Typography>
            ))}
          <Controller
            control={form.control}
            name="externalRefundReference"
            render={({ field }) => (
              <label className="grid gap-1 text-sm" htmlFor={`${rail}-refund-reference`}>
                {isUsdt ? flow('referenceLabel') : ui('externalRefundReferenceRequired')}
                <Input
                  theme="dashed"
                  {...field}
                  onChange={(event) => {
                    setEnteredFor(order.id);
                    field.onChange(event);
                  }}
                  id={`${rail}-refund-reference`}
                  maxLength={isUsdt ? 66 : 64}
                  placeholder={isUsdt ? ui('0x') : undefined}
                  aria-describedby={`${rail}-resolution-reference-error ${rail}-resolution-error`}
                  aria-invalid={!validRefundReference}
                  inputMode="text"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            )}
          />
          {!validRefundReference && (
            <Typography
              id={`${rail}-resolution-reference-error`}
              role="alert"
              className="text-sm text-warning-foreground"
              data-testid={`${rail}-resolution-reference-error`}
            >
              {isUsdt ? flow('referenceError') : ui('enterAPrintableAsciiRefundReferenceFrom1')}
            </Typography>
          )}
          {isUsdt && (
            <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-resolution-recorded-note">
              {productText('theRefundIsRecordedByTheSellerWithThis')}
            </Typography>
          )}
        </div>
      )}
      <Controller
        control={form.control}
        name="reason"
        render={({ field, fieldState }) => (
          <label className="grid gap-1 text-sm" htmlFor={`${rail}-resolution-reason`}>
            {ui('reasonOptional')}
            <Input theme="dashed" {...field} id={`${rail}-resolution-reason`} maxLength={500} />
            {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
          </label>
        )}
      />
      {error && (
        <Typography id={`${rail}-resolution-error`} role="alert" className="text-sm text-warning-foreground">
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

export function ReviewFact({
  label,
  value,
  testId,
  mono = false,
  children,
}: {
  label: string;
  value: string | number | boolean | null | undefined;
  testId?: string;
  mono?: boolean;
  children?: ReactNode;
}) {
  const ui = useTranslations('MarketplacePaymentStatusCard');
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={mono ? 'font-mono break-all' : 'break-all'}
        data-testid={testId}
        data-sentry-mask={mono || undefined}
      >
        {typeof value === 'boolean' ? ui(value ? 'yes' : 'no') : (value ?? ui('notProvided'))}
      </dd>
      {children}
    </div>
  );
}
