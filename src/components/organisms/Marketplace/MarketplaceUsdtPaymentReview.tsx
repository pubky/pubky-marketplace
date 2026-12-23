'use client';

import { LoaderCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Input } from '@/atoms/Input/Input';
import { secondarySelectClasses } from '@/atoms/Select/Select.variants';
import { Typography } from '@/atoms/Typography/Typography';
import type {
  SellerPaymentResolutionForm,
  SellerPaymentResolutionSubmission,
} from '@/hooks/useMarketplaceSellerPaymentReview/useMarketplaceSellerPaymentReviewForm';
import { formatOrderInstant } from '@/libs/commerce/checkout-hold';
import {
  isUsdtResolutionReferenceInput,
  usdtReviewRefundAddress,
  usdtReviewTotalLine,
} from '@/libs/commerce/usdt-payment-review';
import { ArbiscanLookupLink } from '@/molecules/Marketplace/ArbiscanLookupLink';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';

/**
 * The seller's manual-review resolution of a USDT payment. It mirrors the
 * Bitcoin panel (same outcomes, same endpoint) with the USDT differences: the
 * order total shows beside its parity USDT amount, and a refund is recorded
 * with the Arbitrum transaction hash of the transfer the seller sent from
 * Bitkit to the address the buyer confirmed. The Shop never checks that
 * transfer, so the panel says the refund is recorded by the seller.
 *
 * Shown for an order's own USDT asset, never behind the new-offer flag, so an
 * existing USDT order can always be resolved.
 */
export function SellerUsdtResolutionReview({
  order,
  bothRails,
  enteredAt,
  form,
  isSubmitting,
  error,
  onResolve,
  allowPaid = true,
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
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceUsdtPaymentReview');
  const paymentText = useTranslations('MarketplacePaymentStatusCard');
  const flow = useTranslations('CommerceFlow');
  const locale = useLocale();
  const outcome = form.watch('outcome');
  const refundReference = form.watch('externalRefundReference') ?? '';
  const refundAddress = usdtReviewRefundAddress(order);
  const totalLine = usdtReviewTotalLine(order, locale);
  const validRefundReference = isUsdtResolutionReferenceInput(refundReference);
  const refundBlocked = outcome === 'refunded' && (refundAddress === null || !validRefundReference);
  const canResolve = !isSubmitting && (allowPaid || outcome !== 'paid') && !refundBlocked;
  return (
    <section
      className="grid gap-3 rounded-md bg-amber-500/5 p-4"
      aria-labelledby="usdt-resolution-title"
      data-testid="seller-usdt-resolution"
    >
      <Typography as="h3" id="usdt-resolution-title" className="font-semibold" data-testid="seller-usdt-resolve-prompt">
        {productText('resolveUsdtPaymentReview')}
      </Typography>
      <Typography as="p" className="text-sm text-muted-foreground">
        {productText('thisPaymentIsHeldForManualReviewChooseAn')}
      </Typography>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <ReviewFact
          label={ui('manualReviewEntered')}
          value={formatOrderInstant(enteredAt, locale) ?? paymentText('notProvided')}
        />
        <ReviewFact label={productText('orderTotal')} value={totalLine} testId="usdt-resolution-total" />
        {order.paykitObservation?.disappeared && (
          <ReviewFact label={paymentText('paymentDisappeared')} value={paymentText('yes')} />
        )}
        {bothRails}
      </dl>
      <label className="grid gap-1 text-sm" htmlFor="usdt-resolution-outcome">
        {ui('outcome')}
        <Controller
          control={form.control}
          name="outcome"
          render={({ field }) => (
            <select {...field} id="usdt-resolution-outcome" className={`${secondarySelectClasses()} w-full`}>
              {allowPaid && <option value="paid">{productText('paid')}</option>}
              <option value="refunded">{productText('refunded')}</option>
              <option value="abandoned">{productText('abandoned')}</option>
            </select>
          )}
        />
      </label>
      {outcome === 'refunded' && (
        <div className="grid gap-3" data-testid="usdt-resolution-refund">
          {refundAddress ? (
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
          ) : (
            <Typography
              as="p"
              role="status"
              className="text-sm text-warning-foreground"
              data-testid="usdt-resolution-no-address"
            >
              {flow('refundAddressMissing')}
            </Typography>
          )}
          {refundAddress && (
            <Typography as="p" className="text-sm text-muted-foreground">
              {flow('refundHint')}
            </Typography>
          )}
          <Controller
            control={form.control}
            name="externalRefundReference"
            render={({ field }) => (
              <label className="grid gap-1 text-sm" htmlFor="usdt-refund-reference">
                {flow('referenceLabel')}
                <Input
                  theme="dashed"
                  {...field}
                  id="usdt-refund-reference"
                  maxLength={66}
                  placeholder={ui('0x')}
                  aria-describedby="usdt-resolution-reference-error usdt-resolution-error"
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
              id="usdt-resolution-reference-error"
              role="alert"
              className="text-sm text-warning-foreground"
              data-testid="usdt-resolution-reference-error"
            >
              {flow('referenceError')}
            </Typography>
          )}
          <Typography as="p" className="text-xs text-muted-foreground" data-testid="usdt-resolution-recorded-note">
            {productText('theRefundIsRecordedByTheSellerWithThis')}
          </Typography>
        </div>
      )}
      <Controller
        control={form.control}
        name="reason"
        render={({ field, fieldState }) => (
          <label className="grid gap-1 text-sm" htmlFor="usdt-resolution-reason">
            {ui('reasonOptional')}
            <Input theme="dashed" {...field} id="usdt-resolution-reason" maxLength={500} />
            {fieldState.error && <span className="text-warning-foreground">{fieldState.error.message}</span>}
          </label>
        )}
      />
      {error && (
        <Typography id="usdt-resolution-error" role="alert" className="text-sm text-warning-foreground">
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

function ReviewFact({
  label,
  value,
  testId,
  mono = false,
  children,
}: {
  label: string;
  value: string;
  testId?: string;
  mono?: boolean;
  children?: ReactNode;
}) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={mono ? 'font-mono break-all' : 'break-all'}
        data-testid={testId}
        data-sentry-mask={mono || undefined}
      >
        {value}
      </dd>
      {children}
    </div>
  );
}
