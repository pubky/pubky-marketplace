import { act, renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { PropsWithChildren } from 'react';
import { expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { toast } from '@/molecules/Toaster/toast';
import { USDT_RESOLVE_TX_HASH } from '@/test/fixtures/commerce/usdt-payment-review.wire';
import { useMarketplaceSellerPaymentReview } from './useMarketplaceSellerPaymentReview';

vi.unmock('next-intl');
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

it.each(['en-US', 'pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
  'shows seller refund errors in %s for invalid hashes and service refusals',
  async (locale) => {
    const { default: messages } = await import(`../../../messages/${locale}.json`);
    const wrapper = ({ children }: PropsWithChildren) => (
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        {children}
      </NextIntlClientProvider>
    );
    const { result } = renderHook(() => useMarketplaceSellerPaymentReview(vi.fn(), 'usdt'), { wrapper });
    await act(() => result.current.resolve('order', 'refunded', undefined, 'invalid'));
    expect(result.current.error).toBe(messages.Validation.usdtRefundReference);

    for (const [reason, expected] of [
      ['refund_destination_required', messages.CheckoutFailures.refund_refund_destination_required],
      ['refund_payment_unknown', messages.SellerPaymentReviewErrors.refund_payment_unknown],
      ['not_in_manual_review', messages.SellerPaymentReviewErrors.not_in_manual_review],
    ]) {
      vi.spyOn(CommerceController, 'resolveBitcoinPayment').mockRejectedValueOnce(
        Err.client(ClientErrorCode.CONFLICT, 'Order changed', {
          service: ErrorService.Marketplace,
          operation: 'resolveBitcoinPayment',
          context: { reason },
        }),
      );
      await act(() => result.current.resolve('order', 'refunded', undefined, USDT_RESOLVE_TX_HASH));
      expect(expected).toBeTypeOf('string');
      expect(result.current.error).toBe(expected);
      expect(toast).toHaveBeenCalledWith({ variant: 'error', description: expected });
    }
  },
);
