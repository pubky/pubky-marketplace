'use client';

import { useCallback, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  sellerPaymentConfirmationInputSchema,
  sellerPaymentResolutionInputSchema,
  sellerPaymentReviewReasonSchema,
} from '@/libs/commerce/marketplace-payment-review';
import { type PaymentReviewRail, usdtPaymentResolutionInputSchema } from '@/libs/commerce/usdt-payment-review';
import { isAppError } from '@/libs/error/error';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { toast } from '@/molecules/Toaster/toast';

type ResolutionOutcome = 'paid' | 'refunded' | 'abandoned';

/**
 * `rail` picks the resolution rules of the order's payment: Bitcoin takes the
 * 1 to 64 character reference it always did, USDT an Arbitrum transaction hash
 * (usdt-payment-review.ts). It defaults to Bitcoin, so every existing caller
 * is unchanged.
 */
export function useMarketplaceSellerPaymentReview(
  onChanged: () => void | Promise<void>,
  rail: PaymentReviewRail = 'bitcoin',
) {
  const product = useTranslations('ProductCopy');
  const review = useTranslations('SellerPaymentReviewErrors');
  const failure = useTranslations('CheckoutFailures');
  const validation = useTranslations('Validation');
  const status = useTranslations('MarketplacePaymentStatusCard');

  function getReviewErrorMessage(error: unknown, paymentRail: PaymentReviewRail): string {
    if (isMarketplaceSessionRequiredError(error)) return failure('service_session');
    if (isAppError(error)) {
      const reason = sellerPaymentReviewReasonSchema.safeParse(error.context?.reason);
      if (reason.success) {
        switch (reason.data) {
          case 'invalid_refund_reference':
            return paymentRail === 'usdt' ? validation('usdtRefundReference') : review(reason.data);
          case 'refund_amount_unrecordable':
          case 'refund_destination_required':
          case 'refund_rail_unknown':
            return failure(`refund_${reason.data}`);
          default:
            return review(reason.data);
        }
      }
      if (error.code === 'CONFLICT') return product('thisPaymentChangedSinceYouLoadedItTheLatest');
      if (error.code === 'FORBIDDEN') return review('not_order_seller');
      if (error.code === 'NOT_FOUND') return review('order_not_found');
    }
    return review('failed');
  }

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intent = useRef<{ orderId: string; body: string; key: string } | null>(null);

  const confirm = async (orderId: string, reason?: string, releaseDigital = false): Promise<boolean> => {
    if (isSubmitting) return false;
    const parsedInput = sellerPaymentConfirmationInputSchema.safeParse({ reason });
    if (!parsedInput.success) {
      const message = review('reasonTooLong');
      setError(message);
      toast({ variant: 'error', description: message });
      return false;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await CommerceController.confirmBitcoinPayment(orderId, parsedInput.data.reason, releaseDigital);
      await onChanged();
      return true;
    } catch (actionError) {
      const message = getReviewErrorMessage(actionError, 'bitcoin');
      setError(message);
      if (isAppError(actionError) && actionError.code === 'CONFLICT') {
        await onChanged();
      }
      toast({ variant: 'error', description: message });
      if (isMarketplaceSessionRequiredError(actionError)) return false;
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolve = async (
    orderId: string,
    outcome: ResolutionOutcome,
    reason?: string,
    externalRefundReference?: string,
  ): Promise<boolean> => {
    if (isSubmitting) return false;
    const parsedInput = (
      rail === 'usdt' ? usdtPaymentResolutionInputSchema : sellerPaymentResolutionInputSchema
    ).safeParse({ outcome, reason, externalRefundReference });
    if (!parsedInput.success) {
      const message =
        parsedInput.error.issues[0]?.path[0] === 'externalRefundReference'
          ? rail === 'usdt'
            ? validation('usdtRefundReference')
            : status('enterAPrintableAsciiRefundReferenceFrom1')
          : review('reasonTooLong');
      setError(message);
      toast({ variant: 'error', description: message });
      return false;
    }
    const input = parsedInput.data;
    const body = JSON.stringify(input);
    if (!intent.current || intent.current.orderId !== orderId || intent.current.body !== body) {
      intent.current = { orderId, body, key: crypto.randomUUID() };
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await CommerceController.resolveBitcoinPayment(orderId, input, intent.current.key);
      intent.current = null;
      await onChanged();
      return true;
    } catch (actionError) {
      const message = getReviewErrorMessage(actionError, rail);
      setError(message);
      if (isAppError(actionError) && actionError.code === 'CONFLICT') {
        intent.current = null;
        await onChanged();
      }
      toast({ variant: 'error', description: message });
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const reset = useCallback(() => {
    intent.current = null;
    setError(null);
  }, []);

  return { confirm, resolve, reset, isSubmitting, error };
}
