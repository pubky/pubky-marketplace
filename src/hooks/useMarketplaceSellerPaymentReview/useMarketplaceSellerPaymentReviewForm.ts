'use client';

import { useEffect, useRef } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import {
  sellerPaymentConfirmationInputSchema,
  sellerPaymentResolutionInputSchema,
} from '@/libs/commerce/marketplace-payment-review';
import { type PaymentReviewRail, usdtPaymentResolutionInputSchema } from '@/libs/commerce/usdt-payment-review';
import type { MarketplacePayment } from '@/services/marketplace/marketplace';
import { useMarketplaceSellerPaymentReview } from './useMarketplaceSellerPaymentReview';

export type SellerPaymentConfirmationForm = z.input<typeof sellerPaymentConfirmationInputSchema>;
export type SellerPaymentConfirmationSubmission = z.output<typeof sellerPaymentConfirmationInputSchema>;
export type SellerPaymentResolutionForm = z.input<typeof sellerPaymentResolutionInputSchema>;
export type SellerPaymentResolutionSubmission = z.output<typeof sellerPaymentResolutionInputSchema>;

export function useMarketplaceSellerPaymentReviewForm(
  orderId: string,
  onChanged: () => void | Promise<void>,
  rail: PaymentReviewRail = 'bitcoin',
  {
    releaseDigital = false,
    reviewReason,
  }: {
    /** Release the order's instant digital lines in the same step as the confirmation. */
    releaseDigital?: boolean;
    reviewReason?: MarketplacePayment['reviewReason'];
  } = {},
): {
  confirmForm: UseFormReturn<SellerPaymentConfirmationForm, unknown, SellerPaymentConfirmationSubmission>;
  resolveForm: UseFormReturn<SellerPaymentResolutionForm, unknown, SellerPaymentResolutionSubmission>;
  submitConfirm: () => Promise<boolean>;
  submitResolve: () => Promise<boolean>;
  isSubmitting: boolean;
  error: string | null;
} {
  const mutation = useMarketplaceSellerPaymentReview(onChanged, rail);
  const confirmForm = useForm<SellerPaymentConfirmationForm, unknown, SellerPaymentConfirmationSubmission>({
    resolver: useLocalizedFormResolver(sellerPaymentConfirmationInputSchema),
    defaultValues: { reason: '' },
  });
  // Money that already counted for another payment must not pay this order by default.
  const defaultOutcome = reviewReason === 'used_elsewhere' ? 'abandoned' : 'paid';
  const outcomeChosen = useRef(false);
  const resolveForm = useForm<SellerPaymentResolutionForm, unknown, SellerPaymentResolutionSubmission>({
    resolver: useLocalizedFormResolver(
      rail === 'usdt' ? usdtPaymentResolutionInputSchema : sellerPaymentResolutionInputSchema,
    ),
    defaultValues: { outcome: defaultOutcome, reason: '', externalRefundReference: '' },
  });
  const { reset } = mutation;
  useEffect(() => {
    return () => {
      confirmForm.reset();
      resolveForm.reset();
      outcomeChosen.current = false;
      reset();
    };
  }, [orderId, rail, confirmForm, resolveForm, reset]);
  useEffect(
    () =>
      resolveForm.subscribe({
        name: 'outcome',
        formState: { values: true },
        // Only the seller's own choice carries a type; a value set here does not.
        callback: ({ type }) => {
          if (type === 'change') outcomeChosen.current = true;
        },
      }),
    [resolveForm],
  );
  // The reason can arrive or change after the form; a choice the seller made stays.
  useEffect(() => {
    if (!outcomeChosen.current) resolveForm.setValue('outcome', defaultOutcome);
  }, [orderId, rail, defaultOutcome, resolveForm]);

  const submitConfirm = async (): Promise<boolean> => {
    let submitted = false;
    let succeeded = false;
    await confirmForm.handleSubmit(async (input) => {
      submitted = true;
      succeeded = await mutation.confirm(orderId, input.reason, releaseDigital);
      if (succeeded) confirmForm.reset();
    })();
    return submitted && succeeded;
  };
  const submitResolve = async (): Promise<boolean> => {
    let submitted = false;
    let succeeded = false;
    // A reference typed for a refund stays in the form while its field is hidden, and the schema refuses it there.
    if (resolveForm.getValues('outcome') !== 'refunded') resolveForm.setValue('externalRefundReference', '');
    await resolveForm.handleSubmit(async (input) => {
      submitted = true;
      succeeded = await mutation.resolve(
        orderId,
        input.outcome,
        input.reason,
        input.outcome === 'refunded' ? input.externalRefundReference : undefined,
      );
      if (succeeded) {
        resolveForm.reset({ outcome: defaultOutcome, reason: '', externalRefundReference: '' });
        outcomeChosen.current = false;
      }
    })();
    return submitted && succeeded;
  };

  return {
    confirmForm,
    resolveForm,
    submitConfirm,
    submitResolve,
    isSubmitting: mutation.isSubmitting,
    error: mutation.error,
  };
}
