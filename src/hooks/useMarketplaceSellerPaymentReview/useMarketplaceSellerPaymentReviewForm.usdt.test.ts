import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { USDT_RESOLVE_TX_HASH } from '@/test/fixtures/commerce/usdt-payment-review.wire';
import { useMarketplaceSellerPaymentReviewForm } from './useMarketplaceSellerPaymentReviewForm';

const mutation = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  resolve: vi.fn(async () => true),
  reset: vi.fn(),
  isSubmitting: false,
  error: null as string | null,
}));
const mutationRail = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock('./useMarketplaceSellerPaymentReview', () => ({
  useMarketplaceSellerPaymentReview: (_onChanged: unknown, rail: unknown) => {
    mutationRail.calls.push(rail);
    return mutation;
  },
}));

type ReviewProps = { orderId: string; reviewReason: 'used_elsewhere' | null };

describe('useMarketplaceSellerPaymentReviewForm on the USDT rail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutationRail.calls = [];
  });

  it('hands the rail to the mutation and defaults to Bitcoin', () => {
    renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, 'usdt'));
    renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}));

    expect(mutationRail.calls).toContain('usdt');
    expect(mutationRail.calls).toContain('bitcoin');
  });

  it.each(['', 'tx-contract-refund', `0x${'a'.repeat(63)}`])(
    'rejects a refund reference that is not a transaction hash: %s',
    async (reference) => {
      const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, 'usdt'));
      await act(async () => {
        result.current.resolveForm.setValue('outcome', 'refunded');
        result.current.resolveForm.setValue('externalRefundReference', reference);
        await result.current.submitResolve();
      });

      expect(mutation.resolve).not.toHaveBeenCalled();
      expect(result.current.resolveForm.getFieldState('externalRefundReference').error?.message).toBeTruthy();
    },
  );

  it('submits a refund with the hash in lowercase', async () => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, 'usdt'));
    await act(async () => {
      result.current.resolveForm.setValue('outcome', 'refunded');
      result.current.resolveForm.setValue('externalRefundReference', `  0x${'CD34'.repeat(16)}`);
      await result.current.submitResolve();
    });

    expect(mutation.resolve).toHaveBeenCalledWith('order-1', 'refunded', '', USDT_RESOLVE_TX_HASH);
  });

  it('submits paid without a reference', async () => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, 'usdt'));
    await act(async () => {
      await result.current.submitResolve();
    });

    expect(mutation.resolve).toHaveBeenCalledWith('order-1', 'paid', '', undefined);
  });

  it.each([
    ['used_elsewhere', 'abandoned'],
    ['late_settlement', 'paid'],
    ['amount_mismatch', 'paid'],
    ['upstream_inconsistent', 'paid'],
    ['unpinned_legacy', 'paid'],
    ['unknown', 'paid'],
    [null, 'paid'],
    [undefined, 'paid'],
  ] as const)('starts a %s review with %s', async (reviewReason, outcome) => {
    const { result } = renderHook(() =>
      useMarketplaceSellerPaymentReviewForm('order-1', () => {}, 'usdt', false, reviewReason),
    );
    expect(result.current.resolveForm.getValues('outcome')).toBe(outcome);
    await act(async () => {
      await result.current.submitResolve();
    });

    expect(mutation.resolve).toHaveBeenCalledWith('order-1', outcome, '', undefined);
    expect(result.current.resolveForm.getValues('outcome')).toBe(outcome);
  });

  it('follows a reason that arrives after the form, before the seller chose anything', () => {
    const { result, rerender } = renderHook(
      ({ orderId, reviewReason }: ReviewProps) =>
        useMarketplaceSellerPaymentReviewForm(orderId, () => {}, 'usdt', false, reviewReason),
      { initialProps: { orderId: 'order-1', reviewReason: null } as ReviewProps },
    );
    act(() => result.current.resolveForm.setValue('reason', 'Seen before'));

    rerender({ orderId: 'order-1', reviewReason: 'used_elsewhere' });
    expect(result.current.resolveForm.getValues()).toMatchObject({ outcome: 'abandoned', reason: 'Seen before' });

    rerender({ orderId: 'order-2', reviewReason: null });
    expect(result.current.resolveForm.getValues()).toMatchObject({ outcome: 'paid', reason: '' });
  });
});
