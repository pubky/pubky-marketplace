'use client';

import {
  isReaderWalletSetupNeeded,
  marketplacePaymentMethodFailureMessage,
  READER_WALLET_SETUP_COPY,
} from '@/libs/commerce/failure-messages';
import { toast, type ToastHandle } from '@/molecules/Toaster/toast';

/** Long enough to finish wallet setup on the phone and come back to try again. */
export const READER_WALLET_SETUP_TOAST_MS = 60_000;

/**
 * Error toast for a refused payment-method bind. The wallet-setup refusal
 * gets its own title and a Try again action that re-runs the caller's step
 * on the buyer's click. Nothing retries on its own.
 */
export function showPaymentMethodRefusalToast({
  error,
  fallback,
  title,
  onRetry,
}: {
  error: unknown;
  fallback: string;
  title?: string;
  onRetry?: () => void;
}): ToastHandle {
  if (isReaderWalletSetupNeeded(error)) {
    return toast({
      variant: 'error',
      title: READER_WALLET_SETUP_COPY.title,
      description: READER_WALLET_SETUP_COPY.description,
      durationMs: READER_WALLET_SETUP_TOAST_MS,
      dismissButton: true,
      ...(onRetry
        ? {
            action: {
              label: READER_WALLET_SETUP_COPY.retry,
              altText: READER_WALLET_SETUP_COPY.retry,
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
