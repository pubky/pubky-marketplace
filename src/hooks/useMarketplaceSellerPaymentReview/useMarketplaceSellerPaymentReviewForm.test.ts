import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarketplaceSellerPaymentReviewForm } from './useMarketplaceSellerPaymentReviewForm';

const mutation = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  resolve: vi.fn(async () => true),
  reset: vi.fn(),
  isSubmitting: false,
  error: null as string | null,
}));

vi.mock('./useMarketplaceSellerPaymentReview', () => ({
  useMarketplaceSellerPaymentReview: () => mutation,
}));

describe('useMarketplaceSellerPaymentReviewForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects oversized reasons before mutation and focuses the invalid field', async () => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}));
    await act(async () => {
      result.current.confirmForm.setValue('reason', 'x'.repeat(501));
      await result.current.submitConfirm();
    });

    expect(mutation.confirm).not.toHaveBeenCalled();
    expect(result.current.confirmForm.getFieldState('reason').error?.message).toContain('500');
  });

  it.each([
    ['', 'A refund reference is required.'],
    ['é', 'Invalid string: must match pattern /^[\\x20-\\x7E]{1,64}$/'],
    ['x'.repeat(65), 'Invalid string: must match pattern /^[\\x20-\\x7E]{1,64}$/'],
  ])('rejects invalid refund references: %s', async (reference) => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}));
    await act(async () => {
      result.current.resolveForm.setValue('outcome', 'refunded');
      result.current.resolveForm.setValue('externalRefundReference', reference);
      await result.current.submitResolve();
    });

    expect(mutation.resolve).not.toHaveBeenCalled();
    expect(result.current.resolveForm.getFieldState('externalRefundReference').error?.message).toBeTruthy();
  });

  it('keeps the outcome and the reason when a refresh names the rail, and drops the reference', () => {
    const { result, rerender } = renderHook(
      ({ rail }) => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, rail),
      { initialProps: { rail: 'bitcoin' as 'bitcoin' | 'usdt' } },
    );
    act(() => {
      result.current.resolveForm.setValue('outcome', 'abandoned');
      result.current.resolveForm.setValue('reason', 'returned by hand');
      result.current.resolveForm.setValue('externalRefundReference', 'tx-1');
    });
    mutation.reset.mockClear();

    rerender({ rail: 'usdt' });

    expect(result.current.resolveForm.getValues()).toEqual({
      outcome: 'abandoned',
      reason: 'returned by hand',
      externalRefundReference: '',
    });
    expect(mutation.reset).toHaveBeenCalled();
  });

  it('excludes a refund reference for non-refund outcomes', async () => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}));
    await act(async () => {
      result.current.resolveForm.setValue('outcome', 'paid');
      result.current.resolveForm.setValue('externalRefundReference', '');
      await result.current.submitResolve();
    });

    expect(mutation.resolve).toHaveBeenCalledWith('order-1', 'paid', '', undefined);
  });

  it.each([
    ['bitcoin', 'paid', 'tx-1'],
    ['bitcoin', 'abandoned', 'é'],
    ['usdt', 'abandoned', `0x${'ab'.repeat(32)}`],
  ] as const)('drops the hidden reference of a refused refund (%s, %s)', async (rail, outcome, reference) => {
    const { result } = renderHook(() => useMarketplaceSellerPaymentReviewForm('order-1', () => {}, rail));
    await act(async () => {
      result.current.resolveForm.setValue('outcome', 'refunded');
      result.current.resolveForm.setValue('externalRefundReference', reference);
      result.current.resolveForm.setValue('outcome', outcome);
      await result.current.submitResolve();
    });

    expect(mutation.resolve).toHaveBeenCalledWith('order-1', outcome, '', undefined);
  });
});
