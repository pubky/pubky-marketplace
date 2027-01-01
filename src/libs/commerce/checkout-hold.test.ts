import { describe, expect, it } from 'vitest';
import { createOrderFixture, ORDER_FIXTURE_BUYER } from '@/test/fixtures/commerce/orders';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import {
  approvalEndsBeforeHold,
  APPROVE_IN_BITKIT_FALLBACK_COPY,
  approveInBitkitCopy,
  approveInBitkitDeadline,
  buyerPayByDeadline,
  CHECKOUT_HOLD_COPY,
  findViewerAcceptedOfferHold,
  findViewerPendingHoldOrder,
  formatHoldDeadline,
  formatOrderInstant,
  holderBoundCopy,
  holderUnboundCopy,
  isApprovalInBitkitOver,
  isHoldExpiredNoLateMoney,
  isLateCompletionOrder,
  isPaykitPaymentTimeOver,
  isRefundOutstanding,
  isRefundRequiredPayment,
  PAYMENT_WINDOW_ELAPSED_REASON,
  refundRequiredCopyForRole,
  refundRequiredSellerCopy,
  UNBOUND_BACK_CANCEL_REASON,
} from './checkout-hold';

setupFixedDateLocale();

describe('buyerPayByDeadline', () => {
  const HOLD = '2026-08-20T21:15:00.000Z';
  const REQUEST = '2026-08-20T21:07:00.000Z';
  const activeAuction = {
    holdExpiresAt: HOLD,
    paykitExpiresAt: REQUEST,
    paykitRequestState: 'pending',
    auctionAggregateId: 'listing:seller_boots',
  };

  it('shows the activated request deadline on an auction order', () => {
    expect(buyerPayByDeadline(activeAuction)).toBe(REQUEST);
    expect(holderBoundCopy(buyerPayByDeadline(activeAuction))).toBe(
      `Pay by 20 Aug 2026, 21:07. If the window ends, the item restocks.`,
    );
  });

  it.each([
    ['not yet activated (preparing)', { paykitRequestState: 'preparing' }],
    ['no request state yet', { paykitRequestState: null }],
    ['no request deadline yet', { paykitExpiresAt: null }],
    ['a malformed request deadline', { paykitExpiresAt: 'not a date' }],
  ])('keeps the reservation-based hold deadline while %s', (_label, override) => {
    expect(buyerPayByDeadline({ ...activeAuction, ...override })).toBe(HOLD);
  });

  it('keeps the hold deadline on an order that is not an auction win', () => {
    expect(buyerPayByDeadline({ ...activeAuction, auctionAggregateId: null })).toBe(HOLD);
    expect(buyerPayByDeadline({ ...activeAuction, auctionAggregateId: undefined })).toBe(HOLD);
  });

  it('is null when nothing carries a deadline', () => {
    expect(buyerPayByDeadline({})).toBeNull();
  });
});

describe('approveInBitkitCopy', () => {
  const CREATED = '2026-10-19T12:34:58.080Z';
  const REQUEST = '2026-10-19T13:04:58.080Z';
  const HOLD = '2026-10-19T13:05:58.080Z';
  const ordinary = { createdAt: CREATED, holdExpiresAt: HOLD, paykitExpiresAt: REQUEST, paykitRequestState: 'pending' };
  const NOW = Date.parse('2026-10-19T12:36:58.080Z');

  it.each([
    ['fork', '12:49'],
    ['upstream', '13:03'],
  ] as const)(
    'names an approval deadline before Pay by, as Bitkit expires an unapproved request first (#358): %s',
    (api, time) => {
      expect(approveInBitkitCopy(ordinary, api, NOW)).toBe(`Approve in Bitkit by 19 Oct 2026, ${time}.`);
      expect(holderBoundCopy(buyerPayByDeadline(ordinary))).toContain('Pay by 19 Oct 2026, 13:05.');
    },
  );

  it('ends before the hold only when both times are known and the hold is the time named', () => {
    expect(approvalEndsBeforeHold(ordinary, 'upstream', NOW)).toBe(true);
    expect(approvalEndsBeforeHold({ ...ordinary, paykitApprovalExpiresAt: HOLD }, 'upstream', NOW)).toBe(false);
    expect(approvalEndsBeforeHold({}, 'upstream', NOW)).toBe(false);
    const auction = {
      ...ordinary,
      auctionAggregateId: 'auction-1',
      paykitApprovalExpiresAt: '2026-10-19T13:03:58.080Z',
    };
    expect(approvalEndsBeforeHold(auction, 'upstream', NOW)).toBe(false);
  });

  describe('on the fork Paykit server', () => {
    it('names no time once half of the payment window has passed', () => {
      expect(approveInBitkitDeadline(ordinary, 'fork', Date.parse('2026-10-19T12:49:58.080Z'))).toBeNull();
      expect(approvalEndsBeforeHold(ordinary, 'fork', Date.parse('2026-10-19T12:49:58.080Z'))).toBe(false);
    });

    it('is never later than half of the payment window', () => {
      // The safe side: the fork sets proposal_expires_at to the payment deadline itself, and
      // pubky/paykit-server before v0.2 to activated_at + min(acceptance window, payment window / 2).
      const activatedAt = new Date('2026-10-19T12:36:58.080Z').getTime();
      const half = activatedAt + (new Date(REQUEST).getTime() - activatedAt) / 2;
      expect(new Date(approveInBitkitDeadline(ordinary, 'fork', NOW)!).getTime()).toBeLessThanOrEqual(half);
    });

    it('matches the 20 Oct mainnet order Bitkit expired at 21:35 CEST', () => {
      const order = {
        createdAt: '2026-10-20T19:17:00.000Z',
        paykitExpiresAt: '2026-10-20T19:47:00.000Z',
        holdExpiresAt: '2026-10-20T19:48:00.000Z',
      };
      expect(approveInBitkitDeadline(order, 'fork', NOW)).toBe('2026-10-20T19:32:00.000Z');
    });

    it('falls back to the hold, less its 60 s margin, when the request deadline is not projected', () => {
      const held = approveInBitkitDeadline({ createdAt: CREATED, holdExpiresAt: HOLD }, 'fork', NOW);
      expect(held).toBe(approveInBitkitDeadline({ createdAt: CREATED, paykitExpiresAt: REQUEST }, 'fork', NOW));
      expect(held).toBe('2026-10-19T12:49:58.080Z');
    });
  });

  describe('on the upstream Paykit server', () => {
    // paykit-server v0.2: proposal_expires_at = payment deadline - min(60 s, payment window / 2).
    const ACTIVATED = Date.parse('2026-10-19T21:12:40.000Z');
    const activeFor = (windowSeconds: number, createdAt = '2026-10-19T21:12:30.000Z') => ({
      createdAt,
      paykitExpiresAt: new Date(ACTIVATED + windowSeconds * 1000).toISOString(),
      paykitRequestState: 'pending',
    });

    it.each([
      [120, '2026-10-19T21:13:40.000Z'],
      [1_800, '2026-10-19T21:41:40.000Z'],
    ])("is the wallet's own deadline, a minute before the end of a window of %i seconds", (windowSeconds, wallet) => {
      expect(approveInBitkitDeadline(activeFor(windowSeconds), 'upstream', ACTIVATED)).toBe(wallet);
    });

    it.each([60, 90])(
      'names no time in a window of %i seconds, where paykit-server keeps less than a minute',
      (windowSeconds) => {
        for (let elapsed = 0; elapsed <= windowSeconds; elapsed += 5) {
          expect(approveInBitkitDeadline(activeFor(windowSeconds), 'upstream', ACTIVATED + elapsed * 1000)).toBeNull();
        }
      },
    );

    it('names no time for a short window that began long after the order was created', () => {
      // The wallet takes the approval until 21:13:10; a minute before the deadline would read 21:12.
      const late = activeFor(60, '2026-10-19T21:00:00.000Z');
      expect(late.paykitExpiresAt).toBe('2026-10-19T21:13:40.000Z');
      expect(approveInBitkitDeadline(late, 'upstream', ACTIVATED)).toBeNull();
      expect(approveInBitkitCopy(late, 'upstream', ACTIVATED)).toBe(APPROVE_IN_BITKIT_FALLBACK_COPY);
    });

    it('names the time until two minutes are left, when the window could also have been a short one', () => {
      const order = activeFor(1_800);
      const twoMinutesLeft = Date.parse(order.paykitExpiresAt) - 120_000;
      expect(approveInBitkitDeadline(order, 'upstream', twoMinutesLeft)).toBe('2026-10-19T21:41:40.000Z');
      expect(approveInBitkitDeadline(order, 'upstream', twoMinutesLeft + 1)).toBeNull();
    });

    it('keeps asking for the approval of a one-minute window that began a minute after the order was created', () => {
      const order = activeFor(60, '2026-10-19T21:11:40.000Z');
      // The wallet takes the approval for half of the window, which the order does not say.
      const walletEnd = ACTIVATED + 30_000;
      for (const now of [ACTIVATED, walletEnd - 1, walletEnd, Date.parse(order.paykitExpiresAt) - 1]) {
        expect(isApprovalInBitkitOver(order, now)).toBe(false);
        expect(approveInBitkitCopy(order, 'upstream', now)).toBe(APPROVE_IN_BITKIT_FALLBACK_COPY);
      }
      expect(isApprovalInBitkitOver(order, Date.parse(order.paykitExpiresAt))).toBe(true);
    });

    it('names no time before the request is active: the hold is still the longer one from the bind', () => {
      const preparing = {
        createdAt: CREATED,
        holdExpiresAt: '2026-10-19T13:20:58.080Z',
        paykitRequestState: 'preparing',
      };
      expect(approveInBitkitDeadline(preparing, 'upstream', NOW)).toBeNull();
      expect(approveInBitkitCopy(preparing, 'upstream', NOW)).toBe(APPROVE_IN_BITKIT_FALLBACK_COPY);
    });
  });

  describe('with the end of the approval on the order', () => {
    // A one-minute window: Bitkit takes the approval for half of it.
    const END = '2026-10-19T13:04:28.080Z';
    const named = { ...ordinary, paykitApprovalExpiresAt: END };

    it.each([
      ['an ordinary order', named],
      ['an auction order', { ...named, auctionAggregateId: 'listing:seller_boots' }],
      ['an order bound a day after it was created', { ...named, createdAt: '2026-10-18T12:34:58.080Z' }],
    ])('names it, and ends the approval then, not at the payment deadline: %s', (_label, order) => {
      const end = Date.parse(END);
      for (const now of [NOW, end - 1]) {
        expect(approveInBitkitDeadline(order, 'upstream', now)).toBe(END);
        expect(approveInBitkitCopy(order, 'upstream', now)).toBe('Approve in Bitkit by 19 Oct 2026, 13:04.');
        expect(isApprovalInBitkitOver(order, now)).toBe(false);
      }
      expect(isApprovalInBitkitOver(order, end)).toBe(true);
    });

    it.each([undefined, null, 'not a date'])('works the end out from the deadline without it: %s', (value) => {
      const order = { ...ordinary, paykitApprovalExpiresAt: value };
      expect(approveInBitkitDeadline(order, 'upstream', NOW)).toBe('2026-10-19T13:03:58.080Z');
      expect(isApprovalInBitkitOver(order, Date.parse(REQUEST) - 1)).toBe(false);
      expect(isApprovalInBitkitOver(order, Date.parse(REQUEST))).toBe(true);
    });
  });

  describe('isApprovalInBitkitOver', () => {
    const deadline = Date.parse(REQUEST);

    it.each([
      ['an ordinary order', ordinary],
      ['an auction order', { ...ordinary, auctionAggregateId: 'listing:seller_boots' }],
      ['an order bound a day after it was created', { ...ordinary, createdAt: '2026-10-18T12:34:58.080Z' }],
    ])('is true from the payment deadline on, not from the later hold: %s', (_label, order) => {
      expect(isApprovalInBitkitOver(order, deadline - 1)).toBe(false);
      expect(isApprovalInBitkitOver(order, deadline)).toBe(true);
    });

    it.each([
      ['no request deadline', { paykitExpiresAt: null }],
      ['a malformed request deadline', { paykitExpiresAt: 'not a date' }],
      ['a request deadline before creation', { createdAt: HOLD }],
      ['a request deadline at creation', { createdAt: REQUEST }],
    ])('is never true with %s', (_label, override) => {
      expect(isApprovalInBitkitOver({ ...ordinary, ...override }, Date.parse(HOLD))).toBe(false);
    });
  });

  describe('isPaykitPaymentTimeOver', () => {
    const holdEnd = Date.parse(HOLD);

    it("is true from the end of the request's own time on, before the hold ends", () => {
      expect(isPaykitPaymentTimeOver(ordinary, Date.parse(REQUEST) - 1)).toBe(false);
      expect(isPaykitPaymentTimeOver(ordinary, Date.parse(REQUEST))).toBe(true);
    });

    it.each([
      ['no time of its own', {}],
      ['an approval that would end after the hold', { paykitApprovalExpiresAt: '2026-10-19T13:06:58.080Z' }],
    ])('is true from the end of the hold on for a request with %s', (_label, override) => {
      const order = { ...ordinary, paykitExpiresAt: null, ...override };
      expect(isPaykitPaymentTimeOver(order, holdEnd - 1)).toBe(false);
      expect(isPaykitPaymentTimeOver(order, holdEnd)).toBe(true);
    });

    it('is never true without any time', () => {
      expect(isPaykitPaymentTimeOver({}, holdEnd)).toBe(false);
    });
  });

  describe.each(['fork', 'upstream'] as const)('on either Paykit server: %s', (api) => {
    it('names no time when the request was bound long after the order was created', () => {
      // Created at 12:00, re-bound at 13:30 with a 30-minute window: a midpoint of 12:30 would already be past.
      const order = {
        createdAt: '2026-10-19T12:00:00.000Z',
        paykitExpiresAt: '2026-10-19T14:00:00.000Z',
        holdExpiresAt: '2026-10-19T14:01:00.000Z',
      };
      expect(approveInBitkitCopy(order, api, NOW)).toBe(APPROVE_IN_BITKIT_FALLBACK_COPY);
    });

    it('names no time on an auction order, which activates long after it is created', () => {
      expect(approveInBitkitCopy({ ...ordinary, auctionAggregateId: 'listing:seller_boots' }, api, NOW)).toBe(
        APPROVE_IN_BITKIT_FALLBACK_COPY,
      );
    });

    it.each([
      ['no deadline at all', {}],
      ['a null hold', { createdAt: CREATED, holdExpiresAt: null }],
      ['a malformed hold', { createdAt: CREATED, holdExpiresAt: 'not a date' }],
      ['a malformed request deadline', { createdAt: CREATED, paykitExpiresAt: 'not a date' }],
      ['no creation time', { holdExpiresAt: HOLD, paykitExpiresAt: REQUEST }],
      ['a deadline before creation', { createdAt: HOLD, paykitExpiresAt: CREATED }],
    ])('names no time for %s', (_label, order) => {
      expect(approveInBitkitCopy(order, api, NOW)).toBe(APPROVE_IN_BITKIT_FALLBACK_COPY);
    });

    it('never states a length of time', () => {
      expect(APPROVE_IN_BITKIT_FALLBACK_COPY).not.toMatch(/\d|minute|hour/i);
      expect(approveInBitkitCopy(ordinary, api, NOW)).not.toMatch(/minute|hour/i);
    });
  });
});

describe('checkout-hold copy', () => {
  it('asks a Bitcoin buyer to settle a pending payment before ordering again, without claiming a wallet guards it', () => {
    expect(CHECKOUT_HOLD_COPY.pendingBitcoinPaymentBuyer).toBe(
      'If a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again.',
    );
    expect(CHECKOUT_HOLD_COPY.pendingBitcoinPaymentBuyer).not.toMatch(/duplicate|dedup|prevent|block/i);
    expect(CHECKOUT_HOLD_COPY.expiredNoLateMoney).toBe('Payment window elapsed. The item is available again.');
  });

  it("formats hold deadlines using Pubky's local date and time", () => {
    expect(formatHoldDeadline('2026-08-20T21:15:00.000Z')).toBe(`20 Aug 2026, 21:15`);
  });

  it('formats order timestamps with the day, and nothing for a missing or invalid value', () => {
    expect(formatOrderInstant('2026-10-01T08:10:00.000Z')).toBe(`1 Oct 2026, 08:10`);
    expect(formatOrderInstant(null)).toBeNull();
    expect(formatOrderInstant(undefined)).toBeNull();
    expect(formatOrderInstant('')).toBeNull();
    expect(formatOrderInstant('not a date')).toBeNull();
  });

  it('renders unbound and bound holder copy with the deadline', () => {
    expect(holderUnboundCopy('2026-08-20T21:15:00.000Z')).toBe(`The item is held for you until 20 Aug 2026, 21:15.`);
    expect(holderBoundCopy('2026-08-20T21:15:00.000Z')).toBe(
      `Pay by 20 Aug 2026, 21:15. If the window ends, the item restocks.`,
    );
    expect(holderUnboundCopy(null)).toBe('The item is held for you once a payment starts.');
  });

  it('detects late completion from paid plus leftover elapsed reason', () => {
    expect(isLateCompletionOrder({ state: 'paid', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON })).toBe(true);
    expect(isLateCompletionOrder({ state: 'paid', cancellationReason: null })).toBe(false);
    expect(isLateCompletionOrder({ state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON })).toBe(
      false,
    );
  });

  it('detects refund_required and elapsed-without-late-money', () => {
    expect(isRefundRequiredPayment({ reviewReason: 'refund_required' })).toBe(true);
    expect(
      isHoldExpiredNoLateMoney(
        { state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
        { state: 'expired', reviewReason: null },
      ),
    ).toBe(true);
    expect(
      isHoldExpiredNoLateMoney(
        { state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
        { state: 'manual_review', reviewReason: 'refund_required' },
      ),
    ).toBe(false);
  });

  it.each([
    { method: 'paypal', state: 'cancelled', refunded: null, outstanding: true },
    { method: 'paypal', state: 'cancelled', refunded: 2_500, outstanding: true },
    { method: 'paypal', state: 'pending_payment', refunded: 2_500, outstanding: true },
    { method: 'paypal', state: 'pending_payment', refunded: 13_700, outstanding: false },
    { method: 'paypal', state: 'refunded_external', refunded: 2_500, outstanding: false },
    { method: 'paypal', state: 'refunded_external', refunded: 13_700, outstanding: false },
    { method: 'paykit', state: 'cancelled', refunded: null, outstanding: true },
    { method: 'paykit', state: 'cancelled', refunded: 2_500, outstanding: false },
    { method: 'paykit', state: 'refunded_external', refunded: 2_500, outstanding: false },
  ])(
    'reads $refunded refunded on a $state $method order of 13700 as outstanding: $outstanding',
    ({ method, state, refunded, outstanding }) => {
      const order = {
        state,
        paymentMethod: method,
        total: { amountMinor: 13_700 },
        externalRefund: refunded === null ? null : { amountMinor: refunded },
      };
      expect(isRefundOutstanding(order, { reviewReason: 'refund_required' })).toBe(outstanding);
      expect(isRefundOutstanding(order, { reviewReason: 'refund_required', resolutionOutcome: 'refunded' })).toBe(
        false,
      );
      expect(isRefundOutstanding(order, { reviewReason: 'late_settlement' })).toBe(false);
    },
  );

  it.each(['late_settlement', 'amount_mismatch', 'unknown', null])(
    'never reads a payment that waits for the seller as an ended hold (%s)',
    (reviewReason) => {
      expect(
        isHoldExpiredNoLateMoney(
          { state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
          { state: 'manual_review', reviewReason },
        ),
      ).toBe(false);
    },
  );

  it.each(['upstream_inconsistent', 'unknown'])(
    'does not say that no money came once a review that proved nothing is closed (%s)',
    (reviewReason) => {
      expect(
        isHoldExpiredNoLateMoney(
          { state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
          { state: 'expired', reviewReason },
        ),
      ).toBe(false);
    },
  );

  it.each(['late_settlement', 'amount_mismatch'])(
    'does not read a review that ended abandoned as an ended hold (%s)',
    (reviewReason) => {
      expect(
        isHoldExpiredNoLateMoney(
          { state: 'cancelled', cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
          { state: 'expired', reviewReason, resolutionOutcome: 'abandoned' },
        ),
      ).toBe(false);
    },
  );

  it.each([
    { state: 'cancelled', externalRefund: { amountMinor: 100 } },
    { state: 'refunded_external', externalRefund: null },
  ])('does not say that no money came once a refund is recorded ($state)', (order) => {
    expect(
      isHoldExpiredNoLateMoney(
        { ...order, cancellationReason: PAYMENT_WINDOW_ELAPSED_REASON },
        { state: 'expired', reviewReason: null },
      ),
    ).toBe(false);
  });

  it('picks seller refund instructions per rail', () => {
    expect(refundRequiredSellerCopy('paypal')).toBe(CHECKOUT_HOLD_COPY.refundRequiredPaypalSeller);
    expect(refundRequiredSellerCopy('bitcoin')).toBe(CHECKOUT_HOLD_COPY.refundRequiredBitcoinSeller);
    expect(refundRequiredSellerCopy('usdt')).toBe(CHECKOUT_HOLD_COPY.refundRequiredUsdtSeller);
    expect(CHECKOUT_HOLD_COPY.refundRequiredUsdtSeller).not.toMatch(/bitcoin/i);
    expect(UNBOUND_BACK_CANCEL_REASON.length).toBeGreaterThanOrEqual(1);
    expect(UNBOUND_BACK_CANCEL_REASON.length).toBeLessThanOrEqual(500);
  });

  it('splits refund_required copy by buyer vs seller role', () => {
    expect(refundRequiredCopyForRole(true, 'bitcoin')).toBe(CHECKOUT_HOLD_COPY.refundRequiredBuyer);
    expect(refundRequiredCopyForRole(true, 'paypal')).toBe(CHECKOUT_HOLD_COPY.refundRequiredBuyer);
    expect(refundRequiredCopyForRole(false, 'bitcoin')).toBe(CHECKOUT_HOLD_COPY.refundRequiredBitcoinSeller);
    expect(refundRequiredCopyForRole(false, 'paypal')).toBe(CHECKOUT_HOLD_COPY.refundRequiredPaypalSeller);
  });
});

describe('findViewerPendingHoldOrder', () => {
  const listingAggregateId = 'listing:yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy_boots_01';
  const sessionId = 'sess_not-a-pubky-identifier';

  const ownHold = {
    order: createOrderFixture('pending_payment', {
      buyerPubky: ORDER_FIXTURE_BUYER,
      lines: [
        {
          ...createOrderFixture('pending_payment').lines[0],
          listingAggregateId,
        },
      ],
    }),
  };

  it('matches the viewer pubky to a pending_payment order on this listing', () => {
    expect(findViewerPendingHoldOrder([ownHold], listingAggregateId, ORDER_FIXTURE_BUYER)).toEqual({
      orderId: ownHold.order.id,
    });
  });

  it('does not treat a session id as the hold owner', () => {
    expect(findViewerPendingHoldOrder([ownHold], listingAggregateId, sessionId)).toBeNull();
    const sessionKeyed = {
      order: { ...ownHold.order, buyerPubky: sessionId },
    };
    expect(findViewerPendingHoldOrder([sessionKeyed], listingAggregateId, ORDER_FIXTURE_BUYER)).toBeNull();
  });

  it('ignores paid orders and holds on other listings', () => {
    const paid = { order: createOrderFixture('paid', { buyerPubky: ORDER_FIXTURE_BUYER }) };
    expect(findViewerPendingHoldOrder([paid], listingAggregateId, ORDER_FIXTURE_BUYER)).toBeNull();
    expect(findViewerPendingHoldOrder([ownHold], 'listing:other_item', ORDER_FIXTURE_BUYER)).toBeNull();
  });
});

describe('findViewerAcceptedOfferHold', () => {
  const listingAggregateId = 'listing:yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy_boots_01';
  const sessionPubky = 'b'.repeat(52);
  const otherPubky = 'c'.repeat(52);
  const activeAward = { state: 'active' as const };

  const ownOffer = {
    id: '018f47d2-6a27-7c23-b51e-000000000003',
    state: 'accepted',
    buyerPubky: sessionPubky,
    listingAggregateId,
    award: activeAward,
  };

  it('links the award buyer to checkout when the accepted offer buyerPubky matches the session pubky', () => {
    expect(findViewerAcceptedOfferHold([ownOffer], listingAggregateId, sessionPubky)).toEqual({
      offerId: ownOffer.id,
    });
  });

  it("does not treat another pubky accepted offer as the viewer's hold", () => {
    expect(
      findViewerAcceptedOfferHold([{ ...ownOffer, buyerPubky: otherPubky }], listingAggregateId, sessionPubky),
    ).toBeNull();
  });

  it('does not claim an offer hold without an active session pubky', () => {
    expect(findViewerAcceptedOfferHold([ownOffer], listingAggregateId, null)).toBeNull();
    expect(findViewerAcceptedOfferHold([ownOffer], listingAggregateId, undefined)).toBeNull();
  });

  it('ignores an accepted offer that does not hold this listing', () => {
    expect(findViewerAcceptedOfferHold([ownOffer], 'listing:other_item', sessionPubky)).toBeNull();
    expect(
      findViewerAcceptedOfferHold([{ ...ownOffer, award: { state: 'expired' } }], listingAggregateId, sessionPubky),
    ).toBeNull();
    expect(
      findViewerAcceptedOfferHold([{ ...ownOffer, state: 'pending' }], listingAggregateId, sessionPubky),
    ).toBeNull();
    expect(
      findViewerAcceptedOfferHold([{ ...ownOffer, award: undefined }], listingAggregateId, sessionPubky),
    ).toBeNull();
  });
});
