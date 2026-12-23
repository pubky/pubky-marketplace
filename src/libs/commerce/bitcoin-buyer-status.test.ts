import { createTranslator } from 'use-intl/core';
import { describe, expect, it } from 'vitest';
import { marketplaceOrderSchema } from '@/core/services/marketplace/marketplace-projections';
import projectionSamples from '@/libs/commerce/contracts/samples/projections.json';
import { toCamelCaseWire } from '@/libs/commerce/wire-casing';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import {
  BITCOIN_BUYER_STATUS_TABLE,
  BITCOIN_WALLET_SENT_COPY,
  BITCOIN_WALLET_SENT_HELP_COPY,
  BITCOIN_WALLET_WAITING_COPY,
  bitcoinConfirmationExists,
  bitcoinPaidConfirmation,
  bitcoinPaidConfirmationCopy,
  bitcoinPaymentHasBeenSeen,
  bitcoinSeenBadgeLabel,
  buyerBitcoinWalletCopy,
  buyerCheckoutBadgeLabel,
  buyerCheckoutProgressCopy,
  holdCountdownCopy,
  PAYMENT_CONFIRMED_COPY,
  PAYMENT_CONFIRMED_ON_CHAIN_COPY,
  PAYMENT_CONFIRMED_ON_CHAIN_LABEL,
  PAYMENT_SEEN_LABEL,
  PAYMENT_SEEN_WAITING_COPY,
  PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY,
  SELLER_CONFIRMED_ON_CHAIN_COPY,
  SELLER_CONFIRMED_PAYMENT_COPY,
  sellerBitcoinConfirmPrompt,
  sellerBitcoinDecision,
} from './bitcoin-buyer-status';

setupFixedDateLocale();

const NOW = Date.parse('2026-09-28T11:00:00.000Z');
const SHORT_HOLD = '2026-09-28T11:05:00.000Z';
const SELLER_DEADLINE = '2026-09-29T10:56:41.980Z';

const COUNTDOWN = '23:56:41 left';

const seenOrder = {
  paymentMethod: 'bitcoin' as const,
  paykitRequestState: 'awaiting_seller_confirmation' as const,
  paykitDeliveryState: 'delivered',
  holdExpiresAt: SELLER_DEADLINE,
  paykitSellerConfirmationDeadline: SELLER_DEADLINE,
  paykitTotalSats: 1_303,
  merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
  bitcoinPayable: { amountMinor: 1_303, currency: 'SAT', exponent: 0 },
  subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
  shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
  total: { amountMinor: 1_303, currency: 'BTC', exponent: 8 },
};

describe('bitcoin buyer status', () => {
  it.each(['pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
    'distinguishes observed and confirmed payments in %s',
    async (locale) => {
      const { default: messages } = await import(`../../../messages/${locale}.json`);
      const text = createTranslator({ locale, messages, namespace: 'BitcoinStatus' });
      const payment = { state: 'manual_review', reviewReason: 'amount_mismatch', confirmations: 0 };
      const confirmed = { ...payment, confirmations: 1 };
      expect(buyerCheckoutProgressCopy(seenOrder, payment, NOW, text, locale)).toBe(
        messages.BitcoinStatus.amountMismatch,
      );
      expect(buyerBitcoinWalletCopy(seenOrder, confirmed, text)).toEqual({
        kind: 'review',
        text: messages.BitcoinStatus.amountMismatchChain,
      });
      expect(bitcoinSeenBadgeLabel(seenOrder, payment, text)).toBe(messages.BitcoinStatus.seen);
      expect(bitcoinSeenBadgeLabel(seenOrder, confirmed, text)).toBe(messages.BitcoinStatus.chainBadge);
    },
  );

  it.each(BITCOIN_BUYER_STATUS_TABLE)('$id', (row) => {
    const order = {
      paymentMethod: 'bitcoin' as const,
      paykitRequestState: row.paykitRequestState,
      paykitDeliveryState: 'delivered' as const,
      holdExpiresAt: row.forbidsPayLabels ? SELLER_DEADLINE : SHORT_HOLD,
      paykitSellerConfirmationDeadline: row.forbidsPayLabels ? SELLER_DEADLINE : null,
    };
    const payment = {
      state: row.paymentState,
      reviewReason: row.reviewReason,
      confirmations: row.confirmations,
    };
    expect(bitcoinConfirmationExists(order, payment)).toBe(row.confirmationExists);
    const progress = buyerCheckoutProgressCopy(order, payment, NOW);
    const wallet = buyerBitcoinWalletCopy(order, payment);
    const expectedProgress = row.progress.replace('Sep 29, 2026, 10:56 AM UTC', '29 Sept 2026, 10:56');
    expect(progress).toBe(
      expectedProgress.includes('Seller confirms by') ? `${expectedProgress} ${COUNTDOWN}` : expectedProgress,
    );
    expect(wallet.text).toBe(row.wallet);
    expect(buyerCheckoutBadgeLabel(order, payment)).toBe(
      row.forbidsPayLabels ? PAYMENT_SEEN_LABEL : 'Awaiting payment · Item reserved',
    );
    if (row.forbidsPayLabels) {
      expect(progress).not.toMatch(/Awaiting payment · Item reserved|Pay by/);
      expect(wallet.text).not.toMatch(/Awaiting payment · Item reserved|Pay by|Open Bitkit to (?:approve and )?pay/);
    }
    if (!row.confirmationExists) {
      expect(progress).not.toMatch(/confirmed on-chain/);
      expect(wallet.text).not.toMatch(/confirmed on-chain/);
    }
  });

  it('counts an auction winner down to the activated request deadline, not the reservation-based hold', () => {
    const auction = {
      paymentMethod: 'bitcoin' as const,
      paykitRequestState: 'preparing' as string | null,
      paykitExpiresAt: null as string | null,
      holdExpiresAt: '2026-09-28T11:20:00.000Z',
      auctionAggregateId: 'listing:seller_boots',
    };
    expect(buyerCheckoutProgressCopy(auction, null, NOW)).toBe('Awaiting payment · Item reserved · 20:00');
    const activated = { ...auction, paykitRequestState: 'pending', paykitExpiresAt: '2026-09-28T11:12:00.000Z' };
    expect(buyerCheckoutProgressCopy(activated, null, NOW)).toBe('Awaiting payment · Item reserved · 12:00');
    expect(buyerCheckoutProgressCopy({ ...activated, auctionAggregateId: null }, null, NOW)).toBe(
      'Awaiting payment · Item reserved · 20:00',
    );
  });

  it('names the seller confirm-by time once a payment is seen', () => {
    expect(buyerCheckoutProgressCopy(seenOrder, { state: 'awaiting_entitlement' }, NOW)).toBe(
      `Seller confirms by 29 Sept 2026, 10:56. ${COUNTDOWN}`,
    );
    expect(sellerBitcoinConfirmPrompt(seenOrder)).toBe('Confirm you received ₿1,303');
    expect(sellerBitcoinDecision(seenOrder, { state: 'awaiting_entitlement' })).toBe('confirm');
  });

  describe('an order that a matching payment pays by itself', () => {
    const automatic = {
      ...seenOrder,
      paymentConfirmation: 'automatic' as const,
      paykitRequestState: 'detected' as const,
      paykitSellerConfirmationDeadline: null,
      holdExpiresAt: SHORT_HOLD,
    };

    it('names no seller deadline while the payment waits for its block', () => {
      const payment = { state: 'awaiting_entitlement', confirmations: 0 };
      expect(buyerCheckoutProgressCopy(automatic, payment, NOW)).toBe(PAYMENT_SEEN_LABEL);
      expect(buyerBitcoinWalletCopy(automatic, payment)).toEqual({ kind: 'seen', text: PAYMENT_SEEN_WAITING_COPY });
    });

    it('waits for no seller once the block is there', () => {
      const payment = { state: 'awaiting_entitlement', confirmations: 1 };
      expect(buyerCheckoutProgressCopy(automatic, payment, NOW)).toBe(PAYMENT_CONFIRMED_ON_CHAIN_COPY);
      expect(buyerBitcoinWalletCopy(automatic, payment).text).toBe(PAYMENT_CONFIRMED_ON_CHAIN_COPY);
    });

    it('still names the deadline when the service waits for the seller, who chose to confirm Bitcoin payments', () => {
      const order = { ...seenOrder, paymentConfirmation: 'automatic' as const };
      expect(buyerCheckoutProgressCopy(order, { state: 'awaiting_entitlement' }, NOW)).toBe(
        `Seller confirms by 29 Sept 2026, 10:56. ${COUNTDOWN}`,
      );
    });
  });

  it('asks the seller to resolve a late settlement', () => {
    const reviewed = { ...seenOrder, paykitRequestState: 'confirmed' as const };
    expect(sellerBitcoinDecision(reviewed, { state: 'manual_review', reviewReason: 'late_settlement' })).toBe(
      'resolve',
    );
  });

  it('counts down the seller-confirmation hold as H:MM:SS and drops it once the window ends', () => {
    expect(holdCountdownCopy(SELLER_DEADLINE, NOW)).toBe(COUNTDOWN);
    expect(holdCountdownCopy(SELLER_DEADLINE, Date.parse('2026-09-29T10:56:40.000Z'))).toBe('0:00:01 left');
    expect(holdCountdownCopy(SELLER_DEADLINE, Date.parse('2026-09-29T10:06:41.000Z'))).toBe('0:50:00 left');
    expect(holdCountdownCopy(SELLER_DEADLINE, Date.parse('2026-09-29T10:56:00.000Z'))).toBe('0:00:41 left');
    expect(holdCountdownCopy(SELLER_DEADLINE, Date.parse('2026-09-29T10:56:41.980Z'))).toBeNull();
    expect(holdCountdownCopy(SELLER_DEADLINE, Date.parse('2026-09-30T00:00:00.000Z'))).toBeNull();
    expect(holdCountdownCopy(null, NOW)).toBeNull();
    expect(holdCountdownCopy('not a date', NOW)).toBeNull();
    expect(
      buyerCheckoutProgressCopy(seenOrder, { state: 'awaiting_entitlement' }, Date.parse('2026-09-30T00:00:00Z')),
    ).toBe(`Seller confirms by 29 Sept 2026, 10:56.`);
  });

  it('labels the badge Payment seen once the payment is seen and Confirmed on-chain after a confirmation', () => {
    const unpaid = { ...seenOrder, paykitRequestState: 'pending' as const };
    expect(bitcoinSeenBadgeLabel(unpaid, { state: 'awaiting_entitlement' })).toBeNull();
    expect(bitcoinSeenBadgeLabel(seenOrder, { state: 'awaiting_entitlement' })).toBe(PAYMENT_SEEN_LABEL);
    expect(
      bitcoinSeenBadgeLabel({ ...seenOrder, paykitRequestState: 'detected' }, { state: 'awaiting_entitlement' }),
    ).toBe(PAYMENT_SEEN_LABEL);
    expect(bitcoinSeenBadgeLabel(seenOrder, { state: 'awaiting_entitlement', confirmations: 1 })).toBe(
      PAYMENT_CONFIRMED_ON_CHAIN_LABEL,
    );
    expect(bitcoinSeenBadgeLabel({ paymentMethod: 'paypal' }, { state: 'awaiting_entitlement' })).toBeNull();
  });

  it('tells a buyer who already broadcast that the page follows the transaction', () => {
    const unpaid = { ...seenOrder, paykitRequestState: 'pending' as const };
    const wallet = buyerBitcoinWalletCopy(unpaid, { state: 'awaiting_entitlement' });
    expect(wallet).toEqual({ kind: 'pay', text: BITCOIN_WALLET_SENT_COPY });
    expect(BITCOIN_WALLET_SENT_HELP_COPY).toContain('After you pay, this page updates automatically.');
  });

  it('says the request was sent, never delivered, because Paykit cannot see the wallet accept it', () => {
    const unpaid = { ...seenOrder, paykitRequestState: 'pending' as const };
    const wallet = buyerBitcoinWalletCopy(unpaid, { state: 'awaiting_entitlement' });
    expect(wallet.text).toBe('Payment request sent. Open Bitkit to approve and pay.');
    expect(wallet.text).not.toMatch(/contact/);
    expect(wallet.text).not.toMatch(/[Dd]elivered/);
  });

  it('keeps the sent copy separate from help and uses the waiting copy before delivery', () => {
    const delivered = { ...seenOrder, paykitRequestState: 'pending' as const, paykitDeliveryState: 'delivered' };
    expect(buyerBitcoinWalletCopy(delivered, { state: 'awaiting_entitlement' })).toEqual({
      kind: 'pay',
      text: BITCOIN_WALLET_SENT_COPY,
    });
    expect(BITCOIN_WALLET_SENT_HELP_COPY).not.toMatch(/contact/);

    for (const paykitDeliveryState of ['pending', null]) {
      expect(buyerBitcoinWalletCopy({ ...delivered, paykitDeliveryState }, { state: 'awaiting_entitlement' })).toEqual({
        kind: 'pay',
        text: BITCOIN_WALLET_WAITING_COPY,
      });
    }
  });

  it('keeps guidance to settle a pending payment before ordering again in the help copy', () => {
    expect(BITCOIN_WALLET_SENT_HELP_COPY).toContain(
      'Let any pending payment finish, or resolve it in your wallet, before ordering again.',
    );
  });

  describe('paid order confirmation', () => {
    const paidOrder = {
      ...seenOrder,
      paykitRequestState: 'confirmed' as const,
      paykitSellerConfirmationDeadline: null,
    };

    it('names the seller and records no chain confirmation for a seller confirm at 0 confirmations', () => {
      const payment = { state: 'confirmed', confirmations: 0 };
      expect(bitcoinPaidConfirmation(paidOrder, payment)).toEqual({ sellerConfirmed: true, onChain: false });
      expect(bitcoinConfirmationExists(paidOrder, payment)).toBe(false);
      const copy = bitcoinPaidConfirmationCopy(bitcoinPaidConfirmation(paidOrder, payment)!);
      expect(copy).toBe(SELLER_CONFIRMED_PAYMENT_COPY);
      expect(copy).not.toMatch(/on-chain/);
    });

    it('adds the chain state when a confirmation was recorded', () => {
      const payment = { state: 'confirmed', confirmations: 2 };
      expect(bitcoinPaidConfirmation(paidOrder, payment)).toEqual({ sellerConfirmed: true, onChain: true });
      expect(bitcoinPaidConfirmationCopy(bitcoinPaidConfirmation(paidOrder, payment)!)).toBe(
        SELLER_CONFIRMED_ON_CHAIN_COPY,
      );
    });

    it.each(['late_settlement', 'amount_mismatch', 'refund_required'] as const)(
      'treats a resolved %s review as a chain observation the seller accepted',
      (reviewReason) => {
        const payment = { state: 'confirmed', confirmations: 0, reviewReason, resolutionOutcome: 'paid' };
        expect(bitcoinPaidConfirmation(paidOrder, payment)).toEqual({ sellerConfirmed: true, onChain: true });
      },
    );

    it.each([null, 'unpinned_legacy', 'upstream_inconsistent', 'unknown'] as const)(
      'does not count a resolved review with reason %s as on-chain',
      (reviewReason) => {
        const payment = { state: 'confirmed', confirmations: 0, reviewReason, resolutionOutcome: 'paid' };
        expect(bitcoinPaidConfirmation(paidOrder, payment)).toEqual({ sellerConfirmed: true, onChain: false });
      },
    );

    it('credits the chain, not the seller, for late money that completed the order', () => {
      const late = { ...paidOrder, cancellationReason: 'payment window elapsed' };
      const payment = { state: 'confirmed', confirmations: 0 };
      expect(bitcoinPaidConfirmation(late, payment)).toEqual({ sellerConfirmed: false, onChain: true });
      expect(bitcoinPaidConfirmationCopy(bitcoinPaidConfirmation(late, payment)!)).toBe(
        PAYMENT_CONFIRMED_ON_CHAIN_COPY,
      );
    });

    it('credits the chain, not the seller, for an automatic order with a recorded confirmation', () => {
      const automatic = { ...paidOrder, paymentConfirmation: 'automatic' as const };
      const payment = { state: 'confirmed', confirmations: 1 };
      expect(bitcoinPaidConfirmation(automatic, payment)).toEqual({ sellerConfirmed: false, onChain: true });
      expect(bitcoinPaidConfirmationCopy(bitcoinPaidConfirmation(automatic, payment)!)).toBe(
        PAYMENT_CONFIRMED_ON_CHAIN_COPY,
      );
    });

    it('credits nobody for an automatic order without a recorded confirmation', () => {
      const automatic = { ...paidOrder, paymentConfirmation: 'automatic' as const };
      for (const payment of [{ state: 'confirmed', confirmations: 0 }, { state: 'confirmed' }]) {
        expect(bitcoinPaidConfirmation(automatic, payment)).toEqual({ sellerConfirmed: false, onChain: false });
        expect(buyerCheckoutProgressCopy(automatic, payment, NOW)).toBe(PAYMENT_CONFIRMED_COPY);
        expect(buyerBitcoinWalletCopy(automatic, payment)).toEqual({ kind: 'seen', text: PAYMENT_CONFIRMED_COPY });
      }
    });

    it.each([0, 1])(
      'credits the seller of an automatic order for a review they resolved (count %i)',
      (confirmations) => {
        const automatic = { ...paidOrder, paymentConfirmation: 'automatic' as const };
        expect(
          bitcoinPaidConfirmation(automatic, { state: 'confirmed', confirmations, resolutionOutcome: 'paid' }),
        ).toEqual({ sellerConfirmed: true, onChain: confirmations > 0 });
      },
    );

    it('is null before payment and on other rails', () => {
      expect(bitcoinPaidConfirmation(paidOrder, { state: 'awaiting_entitlement' })).toBeNull();
      expect(bitcoinPaidConfirmation({ paymentMethod: 'paypal' }, { state: 'confirmed' })).toBeNull();
    });
  });

  describe('manual review after the seller-confirmation window', () => {
    const capturedReaperReview = () => {
      const body = JSON.parse(
        JSON.stringify(projectionSamples.buyer_manual_review_held.response.body, (_key, value: unknown) => {
          if (typeof value !== 'string') return value;
          const uuid = value.match(/^<uuid:(\d+)>$/);
          if (uuid) return `018f47d2-6a27-7c23-a49d-${uuid[1].padStart(12, '0')}`;
          if (value === '<pubky:buyer>') return 'b'.repeat(52);
          if (value === '<pubky:seller>') return 's'.repeat(52);
          if (value.startsWith('<timestamp:')) return '2026-09-28T10:00:00.000Z';
          if (value.startsWith('<paykit-reference:')) return 'paykit-reference-1';
          return value;
        }),
      ) as unknown;
      const order = marketplaceOrderSchema.parse(toCamelCaseWire(body));
      if (!order.payment) throw new TypeError('captured projection has no payment');
      return { order, payment: order.payment };
    };

    it('does not call the captured reaper review confirmed on-chain', () => {
      const { order, payment } = capturedReaperReview();
      expect(order.paykitRequestState).toBe('confirmed');
      expect(payment).toMatchObject({ state: 'manual_review', confirmations: 0 });
      expect(payment.reviewReason ?? null).toBeNull();
      expect(bitcoinConfirmationExists(order, payment)).toBe(false);
      expect(buyerCheckoutProgressCopy(order, payment, NOW)).toBe('Payment received — the seller is reviewing it.');
      expect(buyerBitcoinWalletCopy(order, payment).text).not.toMatch(/on-chain/);
    });

    it('claims no receipt for an unknown review reason without a confirmation', () => {
      const { order, payment } = capturedReaperReview();
      const unknown = { ...payment, reviewReason: 'unknown' };
      expect(buyerCheckoutProgressCopy(order, unknown, NOW)).toBe('The seller is reviewing this payment.');
      expect(buyerBitcoinWalletCopy(order, unknown)).toEqual({
        kind: 'review',
        text: 'The seller is reviewing this payment.',
      });
      expect(buyerCheckoutProgressCopy(order, { ...unknown, confirmations: 1 }, NOW)).toBe(
        'Payment confirmed on-chain. The seller is reviewing it.',
      );
    });

    it('says confirmed on-chain once the window had recorded a confirmation', () => {
      const { order, payment } = capturedReaperReview();
      const confirmed = { ...payment, confirmations: 1 };
      expect(bitcoinConfirmationExists(order, confirmed)).toBe(true);
      expect(buyerCheckoutProgressCopy(order, confirmed, NOW)).toBe(
        'Payment confirmed on-chain. The seller is reviewing it.',
      );
    });

    it.each(['late_settlement', 'amount_mismatch', 'refund_required'] as const)(
      'still counts a %s review on a confirmed request as on-chain',
      (reviewReason) => {
        const { order, payment } = capturedReaperReview();
        expect(bitcoinConfirmationExists(order, { ...payment, reviewReason })).toBe(true);
      },
    );

    it('does not count an upstream_inconsistent review on a confirmed request as on-chain', () => {
      const { order, payment } = capturedReaperReview();
      expect(bitcoinConfirmationExists(order, { ...payment, reviewReason: 'upstream_inconsistent' })).toBe(false);
    });

    it.each([
      { confirmations: 0, expected: false },
      { confirmations: 1, expected: true },
    ])(
      'counts a refunded review as on-chain by its confirmations only ($confirmations)',
      ({ confirmations, expected }) => {
        const { order, payment } = capturedReaperReview();
        const refunded = { ...payment, state: 'confirmed', resolutionOutcome: 'refunded', confirmations };
        expect(bitcoinConfirmationExists(order, refunded)).toBe(expected);
      },
    );

    it('does not count a confirmed request outside a review as on-chain', () => {
      const order = { ...seenOrder, paykitRequestState: 'confirmed' as const };
      expect(bitcoinConfirmationExists(order, { state: 'awaiting_entitlement', confirmations: 0 })).toBe(false);
      expect(bitcoinConfirmationExists(order, { state: 'expired', confirmations: 0 })).toBe(false);
    });
  });
});

describe('a USDT attempt on Paykit is never read as a Bitcoin order', () => {
  const usdtOrder = { ...seenOrder, paymentMethod: 'usdt' as const };

  it('shows no Bitcoin seen, confirmed or seller-confirm state for a USDT order that carries a Paykit request state', () => {
    expect(bitcoinPaymentHasBeenSeen(usdtOrder, { state: 'awaiting_entitlement' })).toBe(false);
    expect(bitcoinSeenBadgeLabel(usdtOrder, { state: 'awaiting_entitlement' })).toBeNull();
    expect(sellerBitcoinDecision(usdtOrder, { state: 'manual_review' })).toBeNull();
    expect(bitcoinPaidConfirmation(usdtOrder, { state: 'confirmed', confirmations: 1 })).toBeNull();
    expect(buyerCheckoutBadgeLabel(usdtOrder, { state: 'awaiting_entitlement' })).not.toBe(PAYMENT_SEEN_LABEL);
  });

  it.each(['paykit', 'usdt'] as const)(
    'shows the payment review instead of a pay-by countdown on a %s order paid in USDT',
    (paymentMethod) => {
      const order = { ...usdtOrder, paymentMethod, paymentAsset: 'USDT', holdExpiresAt: SHORT_HOLD };
      const payment = { state: 'manual_review', reviewReason: 'upstream_inconsistent', confirmations: 0 };

      expect(buyerCheckoutProgressCopy(order, payment, NOW)).toBe(PAYMENT_UPSTREAM_INCONSISTENT_BUYER_COPY);
    },
  );

  it('keeps the reserved-while-you-pay line, never the Bitcoin seller-confirm line, for a pending USDT checkout', () => {
    const progress = buyerCheckoutProgressCopy(usdtOrder, { state: 'awaiting_entitlement' }, NOW);

    expect(progress).toMatch(/^Awaiting payment · Item reserved · /);
    expect(progress).not.toMatch(/Seller confirms by|on-chain|Bitcoin/i);
  });
});
