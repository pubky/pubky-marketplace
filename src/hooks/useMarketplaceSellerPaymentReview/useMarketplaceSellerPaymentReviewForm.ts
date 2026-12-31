'use client';

import { useEffect } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import {
  sellerPaymentConfirmationInputSchema,
  sellerPaymentResolutionInputSchema,
} from '@/libs/commerce/marketplace-payment-review';
import { type PaymentReviewRail, usdtPaymentResolutionInputSchema } from '@/libs/commerce/usdt-payment-review';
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
  }: {
    /** Release the order's instant digital lines in the same step as the confirmation. */
    releaseDigital?: boolean;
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
  const resolveForm = useForm<SellerPaymentResolutionForm, unknown, SellerPaymentResolutionSubmission>({
    resolver: useLocalizedFormResolver(
      rail === 'usdt' ? usdtPaymentResolutionInputSchema : sellerPaymentResolutionInputSchema,
    ),
    defaultValues: { outcome: 'paid', reason: '', externalRefundReference: '' },
  });
  const { reset } = mutation;
  useEffect(() => {
    return () => {
      confirmForm.reset();
      resolveForm.reset();
      reset();
    };
  }, [orderId, confirmForm, resolveForm, reset]);
  // A refresh can name the rail while the seller fills the form: their outcome and reason stay. The reference and
  // any refusal belonged to the other rail's rules.
  useEffect(() => {
    resolveForm.setValue('externalRefundReference', '');
    resolveForm.clearErrors('externalRefundReference');
    reset();
  }, [rail, resolveForm, reset]);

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
      if (succeeded) resolveForm.reset();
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
