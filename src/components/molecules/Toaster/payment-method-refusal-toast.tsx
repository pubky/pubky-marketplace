'use client';

import {
  BUYER_WALLET_REQUIRED_COPY,
  isBuyerWalletRequired,
  marketplacePaymentMethodFailureMessage,
} from '@/libs/commerce/failure-messages';
import { toast, type ToastHandle } from '@/molecules/Toaster/toast';

/** Long enough to finish wallet setup on the phone and come back to try again. */
export const BUYER_WALLET_REQUIRED_TOAST_MS = 60_000;

/**
 * Error toast for a refused payment-method bind. The missing-wallet refusal
 * gets its own title and a Try again action that re-runs the caller's step
 * on the buyer's click. Nothing retries on its own.
 */
export function showPaymentMethodRefusalToast({
  error,
  fallback,
  title,
  onRetry,
  text,
}: {
  error: unknown;
  fallback: string;
  title?: string;
  onRetry?: () => void;
  text?: (key: string) => string;
}): ToastHandle {
  if (isBuyerWalletRequired(error)) {
    const retry = text?.('walletRequiredRetry') ?? BUYER_WALLET_REQUIRED_COPY.retry;
    return toast({
      variant: 'error',
      title: text?.('walletRequiredTitle') ?? BUYER_WALLET_REQUIRED_COPY.title,
      description: text?.('walletRequired') ?? BUYER_WALLET_REQUIRED_COPY.description,
      durationMs: BUYER_WALLET_REQUIRED_TOAST_MS,
      dismissButton: true,
      ...(onRetry
        ? {
            action: {
              label: retry,
              altText: retry,
              onClick: onRetry,
            },
          }
        : {}),
    });
  }
  return toast({
    variant: 'error',
    ...(title ? { title } : {}),
    description: marketplacePaymentMethodFailureMessage(error, fallback),
  });
}
