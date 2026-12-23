import { describe, expect, it } from 'vitest';
import { englishPaymentCopy } from '@/test-utils/english-commerce-flow';
import { USDT_RECHECKING_NEXT_STEP_COPY, USDT_SELLER_REVIEW_COPY, usdtSellerReviewCopy } from './usdt-buyer-status';

describe('USDT seller review and re-check copy', () => {
  const review = (reviewReason?: string | null) =>
    usdtSellerReviewCopy(englishPaymentCopy.text, { state: 'manual_review', reviewReason: reviewReason ?? null });

  it('keys the seller review line to why the payment needs a decision', () => {
    expect(review('late_settlement')).toBe(USDT_SELLER_REVIEW_COPY.late_settlement);
    expect(review('amount_mismatch')).toBe(USDT_SELLER_REVIEW_COPY.amount_mismatch);
    expect(review('used_elsewhere')).toBe(USDT_SELLER_REVIEW_COPY.used_elsewhere);
    expect(review('upstream_inconsistent')).toBe(USDT_SELLER_REVIEW_COPY.upstream_inconsistent);
    // Also true for a payment that came in time after the request ended or the seller disconnected.
    expect(USDT_SELLER_REVIEW_COPY.late_settlement).toMatch(/could no longer be paid automatically/);
    expect(USDT_SELLER_REVIEW_COPY.used_elsewhere).toMatch(/already paid for something else/);
    expect(USDT_SELLER_REVIEW_COPY.amount_mismatch).toMatch(/doesn't match the order total/);
    expect(USDT_SELLER_REVIEW_COPY.upstream_inconsistent).toMatch(/inconsistent state/i);
  });

  it('leaves the generic review line for every other reason, and for no payment', () => {
    expect(review('refund_required')).toBeNull();
    expect(review('unpinned_legacy')).toBeNull();
    expect(review(null)).toBeNull();
    expect(review('unknown')).toBeNull();
    expect(usdtSellerReviewCopy(englishPaymentCopy.text, null)).toBeNull();
  });

  it('names USDT, keeps the marketplace-holds-no-funds statement, and never says Bitcoin or verified', () => {
    for (const copy of Object.values(USDT_SELLER_REVIEW_COPY)) {
      expect(copy).toMatch(/USDT/);
      expect(copy).toMatch(/No funds are held by this marketplace\./);
      expect(copy).not.toMatch(/bitcoin|₿|verified/i);
    }
  });

  it('gives the seller a conditional next step in the re-checking state that follows the plan', () => {
    expect(USDT_RECHECKING_NEXT_STEP_COPY).toBe(
      "If the payment doesn't come back, check Bitkit before approving any cancellation.",
    );
    expect(USDT_RECHECKING_NEXT_STEP_COPY).not.toMatch(/bitcoin|₿|verified/i);
  });
});
