import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  REFUND_FIXTURE_ADDRESS,
  REFUND_FIXTURE_OTHER_ADDRESS,
  REFUND_FIXTURE_TX_HASH,
  USDT_REFUND_REFUSAL_REASONS,
} from '@/test/fixtures/commerce/usdt-refund.wire';
import { englishCommerceFlow } from '@/test-utils/english-commerce-flow';
import english from '../../../messages/en-US.json';
import brazilian from '../../../messages/pt-BR.json';
import portuguese from '../../../messages/pt-PT.json';
import { formatCommerceMoney } from './format';
import {
  formatUsdtParity,
  formatUsdtRefundAmount,
  isArbitrumTxHash,
  isUsdtRefundOrder,
  isValidArbitrumAddress,
  normalizeArbitrumTxHash,
  refundDestinationSchema,
  sameArbitrumAddress,
  USDT_REFUND_REFUSAL_COPY,
  USDT_REFUND_VALIDATION,
  USDT_SELLER_REFUND_REFUSAL_COPY,
  usdtParityMillionths,
  usdtRefundCap,
  usdtRefundCapMinor,
  usdtRefundDueMoney,
  type UsdtRefundOrder,
  usdtRefundRecordLine,
  usdtRefundRefusalMessage,
  usdtRefundSurface,
} from './usdt-refund';

const usd = (amountMinor: number) => ({ amountMinor, currency: 'USD', exponent: 2 });
const destination = {
  address: REFUND_FIXTURE_ADDRESS,
  network: 'arbitrum-one' as const,
  asset: 'USDT' as const,
  source: 'buyer_entered',
  confirmedAt: '2026-10-09T16:00:00.000Z',
};
const order = (overrides: Partial<UsdtRefundOrder> = {}): UsdtRefundOrder => ({
  state: 'paid',
  total: usd(2_500),
  paymentAsset: 'USDT',
  receiptId: 'receipt',
  ...overrides,
});

describe('isValidArbitrumAddress', () => {
  it('accepts the EIP-55 specification vectors', () => {
    for (const address of [
      '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
      '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
      '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
      '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
    ]) {
      expect(isValidArbitrumAddress(address)).toBe(true);
    }
  });

  it('accepts all-lowercase and all-uppercase addresses, which carry no checksum', () => {
    expect(isValidArbitrumAddress(REFUND_FIXTURE_ADDRESS.toLowerCase())).toBe(true);
    expect(isValidArbitrumAddress(`0x${REFUND_FIXTURE_ADDRESS.slice(2).toUpperCase()}`)).toBe(true);
  });

  it('rejects a mixed-case address whose checksum is wrong', () => {
    const flipped = `0x${REFUND_FIXTURE_ADDRESS.slice(2).replace('a', 'A')}`;
    expect(flipped).not.toBe(REFUND_FIXTURE_ADDRESS);
    expect(isValidArbitrumAddress(flipped)).toBe(false);
  });

  it('rejects anything that is not 0x plus 40 hex characters', () => {
    for (const value of [
      '',
      '0x',
      REFUND_FIXTURE_ADDRESS.slice(0, -1),
      `${REFUND_FIXTURE_ADDRESS}0`,
      REFUND_FIXTURE_ADDRESS.slice(2),
      `0x${'g'.repeat(40)}`,
      ` ${REFUND_FIXTURE_ADDRESS}`,
      'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    ]) {
      expect(isValidArbitrumAddress(value)).toBe(false);
    }
  });

  it('compares addresses ignoring case', () => {
    expect(sameArbitrumAddress(REFUND_FIXTURE_ADDRESS, REFUND_FIXTURE_ADDRESS.toLowerCase())).toBe(true);
    expect(sameArbitrumAddress(REFUND_FIXTURE_ADDRESS, REFUND_FIXTURE_OTHER_ADDRESS)).toBe(false);
    expect(sameArbitrumAddress(null, REFUND_FIXTURE_ADDRESS)).toBe(false);
  });
});

describe('Arbitrum transaction hash', () => {
  it('accepts 0x plus 64 hex characters in either case and normalizes to lowercase', () => {
    expect(isArbitrumTxHash(REFUND_FIXTURE_TX_HASH)).toBe(true);
    expect(isArbitrumTxHash(REFUND_FIXTURE_TX_HASH.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(normalizeArbitrumTxHash(`  0x${'AB'.repeat(32)} `)).toBe(`0x${'ab'.repeat(32)}`);
  });

  it('rejects a short hash, a missing prefix, non-hex characters and an address', () => {
    for (const value of [
      '',
      `0x${'a'.repeat(63)}`,
      `0x${'a'.repeat(65)}`,
      'a'.repeat(64),
      `0x${'z'.repeat(64)}`,
      REFUND_FIXTURE_ADDRESS,
    ]) {
      expect(isArbitrumTxHash(value)).toBe(false);
    }
  });
});

describe('refund destination projection field', () => {
  it('reads the pinned S6 shape', () => {
    expect(refundDestinationSchema.parse(destination)).toEqual(destination);
  });

  it('rejects another network, another asset and a malformed address', () => {
    expect(refundDestinationSchema.safeParse({ ...destination, network: 'base' }).success).toBe(false);
    expect(refundDestinationSchema.safeParse({ ...destination, asset: 'DAI' }).success).toBe(false);
    expect(refundDestinationSchema.safeParse({ ...destination, address: '0x12' }).success).toBe(false);
  });
});

describe('usdtRefundSurface', () => {
  it('stays hidden for every order that is not paid in USDT', () => {
    for (const paymentAsset of [undefined, null, 'BTC']) {
      expect(usdtRefundSurface(order({ paymentAsset }), true)).toEqual({ kind: 'hidden' });
      expect(usdtRefundSurface(order({ paymentAsset }), false)).toEqual({ kind: 'hidden' });
    }
    expect(isUsdtRefundOrder({ paymentAsset: 'USDT' })).toBe(true);
    expect(isUsdtRefundOrder({})).toBe(false);
  });

  it('stays hidden until the payment settled', () => {
    expect(usdtRefundSurface(order({ state: 'pending_payment' }), true)).toEqual({ kind: 'hidden' });
    expect(usdtRefundSurface(order({ state: 'cancelled', receiptId: null }), true)).toEqual({ kind: 'hidden' });
  });

  it('asks the buyer for an address on a paid order and marks refund-due states', () => {
    expect(usdtRefundSurface(order(), true)).toEqual({ kind: 'buyer', phase: 'needed', refundDue: false });
    expect(usdtRefundSurface(order({ state: 'return_approved' }), true)).toEqual({
      kind: 'buyer',
      phase: 'needed',
      refundDue: true,
    });
    expect(usdtRefundSurface(order({ state: 'cancelled' }), true)).toEqual({
      kind: 'buyer',
      phase: 'needed',
      refundDue: true,
    });
  });

  it('offers the buyer the address while a payment is in manual review', () => {
    expect(
      usdtRefundSurface(order({ state: 'pending_payment', receiptId: null }), true, { state: 'manual_review' }),
    ).toEqual({
      kind: 'buyer',
      phase: 'needed',
      refundDue: true,
    });
  });

  it('keeps the address open on a cancelled order whose review ended abandoned', () => {
    const abandoned = order({ state: 'cancelled', receiptId: null });
    expect(usdtRefundSurface(abandoned, true, { state: 'expired', resolutionOutcome: 'abandoned' })).toEqual({
      kind: 'buyer',
      phase: 'needed',
      refundDue: true,
    });
    expect(usdtRefundSurface(abandoned, false, { state: 'expired', resolutionOutcome: 'abandoned' })).toEqual({
      kind: 'seller',
      phase: 'waiting',
      refundDue: true,
    });
    expect(
      usdtRefundSurface({ ...abandoned, refundDestination: destination }, false, {
        state: 'expired',
        resolutionOutcome: 'abandoned',
      }),
    ).toEqual({
      kind: 'seller',
      phase: 'confirmed',
      refundDue: true,
    });
  });

  it('moves the buyer from confirmed to recorded', () => {
    expect(usdtRefundSurface(order({ refundDestination: destination }), true)).toMatchObject({
      phase: 'confirmed',
    });
    expect(
      usdtRefundSurface(
        order({
          state: 'refunded_external',
          refundDestination: destination,
          externalRefund: { amountMinor: 2_500, transactionId: REFUND_FIXTURE_TX_HASH },
        }),
        true,
      ),
    ).toMatchObject({ phase: 'recorded' });
  });

  it('shows the seller nothing on a plain paid order, neutral on a paid order with a saved address, and refundDue once a refund is due', () => {
    expect(usdtRefundSurface(order(), false)).toEqual({ kind: 'hidden' });
    expect(usdtRefundSurface(order({ state: 'return_received' }), false)).toEqual({
      kind: 'seller',
      phase: 'waiting',
      refundDue: true,
    });
    expect(
      usdtRefundSurface(order({ refundDestination: destination }), false, {
        state: 'confirmed',
        resolutionOutcome: 'paid',
      }),
    ).toEqual({
      kind: 'seller',
      phase: 'confirmed',
      refundDue: false,
    });
    expect(
      usdtRefundSurface(order({ state: 'return_received', refundDestination: destination }), false, {
        state: 'confirmed',
        resolutionOutcome: 'paid',
      }),
    ).toEqual({
      kind: 'seller',
      phase: 'confirmed',
      refundDue: true,
    });
  });

  it.each(['cancel_requested', 'return_requested', 'return_approved'])(
    'collects the address early in %s, but asks the seller for nothing yet',
    (state) => {
      expect(usdtRefundSurface(order({ state }), true)).toEqual({ kind: 'buyer', phase: 'needed', refundDue: true });
      expect(usdtRefundSurface(order({ state }), false)).toEqual({
        kind: 'seller',
        phase: 'waiting',
        refundDue: false,
      });
      expect(usdtRefundSurface(order({ state, refundDestination: destination }), false)).toEqual({
        kind: 'seller',
        phase: 'confirmed',
        refundDue: false,
      });
    },
  );

  it.each(['cancelled', 'return_received'])('asks the seller for the refund in %s', (state) => {
    const surface = usdtRefundSurface(order({ state, receiptId: 'receipt-1', refundDestination: destination }), false);
    expect(surface).toEqual({ kind: 'seller', phase: 'confirmed', refundDue: true });
  });
});

describe('USDT parity amounts', () => {
  it('turns USD cents into exact USDT millionths', () => {
    expect(usdtParityMillionths(usd(2_500))).toBe(25_000_000);
    expect(formatUsdtParity(usd(2_500))).toBe('25.000000 USDT');
    expect(formatUsdtParity(usd(1))).toBe('0.010000 USDT');
  });

  it('has no parity amount for a non-USD or non-cent total', () => {
    expect(usdtParityMillionths({ amountMinor: 1_000, currency: 'SAT', exponent: 0 })).toBeNull();
    expect(usdtParityMillionths({ amountMinor: 1_000, currency: 'USD', exponent: 0 })).toBeNull();
  });

  it('asks for the requested return amount while a return is open, else the whole order', () => {
    expect(usdtRefundDueMoney(order())).toEqual(usd(2_500));
    expect(
      usdtRefundDueMoney(order({ returnRequest: { state: 'approved', requestedAmountMinor: 1_000 } })).amountMinor,
    ).toBe(1_000);
  });
});

describe('a USDT refund of what was received', () => {
  // A $25.00 order whose USDT transfer carried another amount than the 25.000000 quoted.
  const received = (paymentAmountMinor: number, overrides: Partial<UsdtRefundOrder> = {}) =>
    order({ state: 'cancelled', paymentAmountMinor, ...overrides });

  it('asks the seller to send what arrived, not the quote', () => {
    expect(usdtRefundDueMoney(received(24_000_000))).toEqual(usd(2_400));
    expect(usdtRefundDueMoney(received(26_000_000))).toEqual(usd(2_600));
    expect(formatUsdtRefundAmount(received(26_000_000), usdtRefundDueMoney(received(26_000_000)).amountMinor)).toBe(
      '26.000000 USDT',
    );
  });

  it('caps a USD order at the cents received, the lower cent between two', () => {
    expect(usdtRefundCapMinor(received(25_000_000))).toBe(2_500);
    expect(usdtRefundCapMinor(received(24_000_000))).toBe(2_400);
    expect(usdtRefundCapMinor(received(26_000_000))).toBe(2_600);
    expect(usdtRefundCapMinor(received(26_009_999))).toBe(2_600);
    expect(usdtRefundCapMinor(order())).toBe(2_500);
  });

  it.each([
    [0, 0],
    [1, 0],
    [9_999, 0],
    [10_000, 1],
  ])('never turns %i received millionths into the order total', (millionths, cents) => {
    expect(usdtRefundCapMinor(received(millionths))).toBe(cents);
    expect(usdtRefundDueMoney(received(millionths))).toEqual(usd(cents));
  });

  it('caps an order recorded in USDT at the millionths received', () => {
    const sat = { amountMinor: 30_000, currency: 'SAT', exponent: 0 };
    expect(usdtRefundCapMinor(received(24_999_999, { total: sat }))).toBe(24_999_999);
    expect(usdtRefundCapMinor(received(1, { total: sat }))).toBe(1);
    expect(usdtRefundCapMinor(received(0, { total: sat }))).toBe(0);
  });

  it('has no cap for an order paid another way', () => {
    expect(usdtRefundCapMinor(order({ paymentAsset: null, paymentAmountMinor: 26_000_000 }))).toBeNull();
  });

  it('never asks for more than arrived on an open return', () => {
    const returned = received(24_000_000, { returnRequest: { state: 'received', requestedAmountMinor: 2_500 } });
    expect(usdtRefundDueMoney(returned)).toEqual(usd(2_400));
  });

  it('reads a refund of everything that arrived as whole, and less as partial of what arrived', () => {
    const whole = received(24_000_000, {
      state: 'refunded_external',
      refundDestination: destination,
      externalRefund: { amountMinor: 2_400, transactionId: REFUND_FIXTURE_TX_HASH },
    });
    expect(usdtRefundRecordLine(englishCommerceFlow, whole)).toBe(
      `The seller recorded a refund of 24.000000 USDT to ${REFUND_FIXTURE_ADDRESS} (transaction ${REFUND_FIXTURE_TX_HASH}). The Shop hasn't checked it on Arbitrum.`,
    );
    const part = received(24_000_000, {
      state: 'refunded_external',
      refundDestination: destination,
      externalRefund: { amountMinor: 1_000, transactionId: REFUND_FIXTURE_TX_HASH },
    });
    expect(usdtRefundRecordLine(englishCommerceFlow, part)).toContain('a refund of 10.000000 USDT ($10.00 of $24.00)');
  });
});

describe('refusal copy', () => {
  it('maps every closed S6 reason to plan copy', () => {
    expect(USDT_REFUND_REFUSAL_COPY.size + USDT_SELLER_REFUND_REFUSAL_COPY.size).toBe(
      USDT_REFUND_REFUSAL_REASONS.length,
    );
    expect(usdtRefundRefusalMessage({ reason: 'refund_destination_required' })).toBe(
      "Ask the buyer to confirm a refund address first. It's on their order page.",
    );
    expect(usdtRefundRefusalMessage({ reason: 'invalid_refund_destination' })).toBe(
      "That isn't a valid Arbitrum address. Check it and try again.",
    );
    expect(usdtRefundRefusalMessage({ reason: 'refund_transaction_already_recorded' })).toBe(
      'This transaction is already recorded as the refund of another order. Send this refund in its own transaction.',
    );
    expect(usdtRefundRefusalMessage({ reason: 'invalid_refund_reference' })).toBe(
      'Enter the Arbitrum transaction hash (0x followed by 64 characters).',
    );
    expect(usdtRefundRefusalMessage({ reason: 'refund_rail_unknown' }, { seller: true })).toBe(
      english.CheckoutFailures.refund_refund_rail_unknown,
    );
    expect(usdtRefundRefusalMessage({ reason: 'refund_amount_unrecordable' }, { seller: true })).toBe(
      english.CheckoutFailures.refund_refund_amount_unrecordable,
    );
  });

  it('keeps seller-directed wording off the buyer path', () => {
    for (const reason of ['refund_rail_unknown', 'refund_amount_unrecordable']) {
      expect(usdtRefundRefusalMessage({ reason })).toBeNull();
      expect(usdtRefundRefusalMessage({ reason }, { seller: false })).toBeNull();
      expect(usdtRefundRefusalMessage({ message: reason })).toBeNull();
    }
    expect(usdtRefundRefusalMessage({ reason: 'invalid_refund_destination' }, { seller: true })).toBe(
      USDT_REFUND_VALIDATION.addressInvalid,
    );
  });

  it('tells the seller what to do about the two rail and amount refusals, never the raw token', () => {
    expect(english.CheckoutFailures.refund_refund_rail_unknown).toContain(
      'Resolve the order as paid or abandoned first',
    );
    expect(english.CheckoutFailures.refund_refund_amount_unrecordable).toContain('Contact the marketplace operator');
    for (const reason of ['refund_rail_unknown', 'refund_amount_unrecordable']) {
      expect(usdtRefundRefusalMessage({ reason }, { seller: true })).not.toContain(reason);
    }
  });

  it('also reads a message that is exactly the reason token, and never echoes other service text', () => {
    expect(usdtRefundRefusalMessage({ message: 'invalid_refund_reference' })).toBe(
      USDT_REFUND_VALIDATION.referenceRequired,
    );
    expect(usdtRefundRefusalMessage({ message: `Rejected ${REFUND_FIXTURE_ADDRESS}` })).toBeNull();
    expect(usdtRefundRefusalMessage({ reason: 'something_else', message: 'x' })).toBeNull();
    expect(usdtRefundRefusalMessage({})).toBeNull();
  });
});

describe('recorded refund copy', () => {
  it.each([
    { locale: 'pt-BR', messages: brazilian, reported: 'registrou um reembolso', unchecked: 'não verificou' },
    { locale: 'pt-PT', messages: portuguese, reported: 'registou um reembolso', unchecked: 'não verificou' },
  ])(
    'distinguishes a seller-reported refund from independently verified funds in $locale',
    ({ locale, messages, reported, unchecked }) => {
      const copy = {
        locale,
        text: createTranslator({ locale, messages: messages.CommerceFlow as Record<string, string> }),
      };
      const refund = { amountMinor: 2_500, transactionId: REFUND_FIXTURE_TX_HASH };
      const data = { state: 'refunded_external', refundDestination: destination };
      const recorded = usdtRefundRecordLine(copy, order({ ...data, externalRefund: refund }));
      expect(recorded).toContain(reported);
      expect(recorded).toContain(unchecked);
      expect(recorded).toContain('25,000000 USDT');
      expect(recorded).toContain(REFUND_FIXTURE_ADDRESS);
      expect(recorded).toContain(REFUND_FIXTURE_TX_HASH);
      const verified = usdtRefundRecordLine(
        copy,
        order({ ...data, externalRefund: { ...refund, receivedUnits: 25_000_000 } }),
      );
      expect(verified).toContain('Verificado na Arbitrum.');
    },
  );

  const recorded = order({
    state: 'refunded_external',
    refundDestination: destination,
    externalRefund: { amountMinor: 2_500, transactionId: REFUND_FIXTURE_TX_HASH },
  });

  it('says what the seller recorded and that the Shop has not checked it', () => {
    expect(usdtRefundRecordLine(englishCommerceFlow, recorded)).toBe(
      `The seller recorded a refund of 25.000000 USDT to ${REFUND_FIXTURE_ADDRESS} (transaction ${REFUND_FIXTURE_TX_HASH}). The Shop hasn't checked it on Arbitrum.`,
    );
  });

  it('says a refund was checked on Arbitrum when the buyer received it in full', () => {
    expect(
      usdtRefundRecordLine(englishCommerceFlow, {
        ...recorded,
        externalRefund: { amountMinor: 2_500, transactionId: REFUND_FIXTURE_TX_HASH, receivedUnits: 25_000_000 },
      }),
    ).toBe(
      `The seller refunded 25.000000 USDT to ${REFUND_FIXTURE_ADDRESS} (transaction ${REFUND_FIXTURE_TX_HASH}). Checked on Arbitrum.`,
    );
  });

  it('flags a refund Arbitrum shows short of what the seller recorded', () => {
    expect(
      usdtRefundRecordLine(englishCommerceFlow, {
        ...recorded,
        total: usd(100),
        externalRefund: { amountMinor: 100, transactionId: REFUND_FIXTURE_TX_HASH, receivedUnits: 970_435 },
      }),
    ).toBe(
      `The seller recorded a refund of 1.000000 USDT to ${REFUND_FIXTURE_ADDRESS} (transaction ${REFUND_FIXTURE_TX_HASH}). Arbitrum shows 0.970435 USDT received of 1.000000 USDT.`,
    );
  });

  it('groups the digits of a large refund amount, as a receipt does', () => {
    expect(
      usdtRefundRecordLine(englishCommerceFlow, {
        ...recorded,
        total: { amountMinor: 125_000, currency: 'USD', exponent: 2 },
        externalRefund: { amountMinor: 125_000, transactionId: REFUND_FIXTURE_TX_HASH },
      }),
    ).toContain('a refund of 1,250.000000 USDT to ');
  });

  it('keeps the amount the seller must send ungrouped', () => {
    const total = { amountMinor: 125_000, currency: 'USD', exponent: 2 };
    expect(formatUsdtParity(total)).toBe('1250.000000 USDT');
    expect(formatUsdtParity(total, { grouped: true })).toBe('1,250.000000 USDT');
  });

  it('names a partial amount', () => {
    expect(
      usdtRefundRecordLine(englishCommerceFlow, {
        ...recorded,
        externalRefund: { amountMinor: 1_000, transactionId: REFUND_FIXTURE_TX_HASH },
      }),
    ).toContain('a refund of 10.000000 USDT ($10.00 of $25.00) to ');
  });

  it('is empty for a non-USDT order or an unrecorded refund', () => {
    expect(usdtRefundRecordLine(englishCommerceFlow, { ...recorded, paymentAsset: null })).toBeNull();
    expect(usdtRefundRecordLine(englishCommerceFlow, order())).toBeNull();
  });

  it('never claims the refund was verified or confirmed on-chain', () => {
    const everyString = [
      ...Object.values(english.MarketplaceUsdtRefundAddress),
      ...USDT_REFUND_REFUSAL_COPY.values(),
      usdtRefundRecordLine(englishCommerceFlow, recorded) ?? '',
    ];
    for (const copy of everyString) {
      expect(copy.toLowerCase()).not.toMatch(/verified|verifies|proven|(?:confirmed|settled) on arbitrum/);
    }
  });
});

describe('a USDT refund on an order priced in another currency', () => {
  const sats = { amountMinor: 150_000, currency: 'SAT', exponent: 0 };
  const paid = order({
    state: 'refunded_external',
    total: sats,
    paymentAmountMinor: 41_250_000,
    refundDestination: destination,
    externalRefund: { amountMinor: 41_250_000, transactionId: REFUND_FIXTURE_TX_HASH },
  });

  it('is recorded in USDT millionths, capped at the amount paid', () => {
    expect(usdtRefundCap(paid)).toEqual({ amountMinor: 41_250_000, currency: 'USDT', exponent: 6 });
    expect(usdtRefundCap({ ...paid, paymentAmountMinor: null })).toBeNull();
    expect(usdtRefundCap({ ...paid, paymentAsset: null })).toBeNull();
    expect(usdtRefundDueMoney(paid)).toEqual({ amountMinor: 41_250_000, currency: 'USDT', exponent: 6 });
  });

  it('keeps cents at parity for a USD order, whatever was paid', () => {
    const usdOrder = order({ total: usd(2_500), paymentAmountMinor: 25_000_000 });
    expect(usdtRefundCap(usdOrder)).toBeNull();
    expect(formatUsdtRefundAmount(usdOrder, 2_500)).toBe('25.000000 USDT');
  });

  it('names the USDT amount of a refund, never the satoshi price as parity', () => {
    expect(formatUsdtRefundAmount(paid, 41_250_000)).toBe('41.250000 USDT');
    expect(formatUsdtRefundAmount(paid, 41_250_000, { grouped: true })).toBe('41.250000 USDT');
    expect(usdtRefundRecordLine(englishCommerceFlow, paid)).toContain('a refund of 41.250000 USDT to ');
  });

  it('names a partial refund in USDT of the amount paid', () => {
    expect(
      usdtRefundRecordLine(englishCommerceFlow, {
        ...paid,
        externalRefund: { amountMinor: 10_000_000, transactionId: REFUND_FIXTURE_TX_HASH },
      }),
    ).toContain('a refund of 10.000000 USDT (10.000000 USDT of 41.250000 USDT) to ');
  });
});

describe('a USDT refund on a non-USD fiat order', () => {
  it.each([
    ['EUR', 2],
    ['CHF', 2],
    ['GBP', 2],
    ['JPY', 0],
    ['CAD', 2],
    ['AUD', 2],
  ] as const)(
    'records a %s order in USDT millionths up to the amount paid and keeps its own price display',
    (currency, exponent) => {
      const total = { amountMinor: 1_500 * 10 ** exponent, currency, exponent };
      const paid = order({ total, paymentAmountMinor: 1_650_000_000 });
      expect(usdtRefundCap(paid)).toEqual({ amountMinor: 1_650_000_000, currency: 'USDT', exponent: 6 });
      expect(formatUsdtRefundAmount(paid, 100_000_000)).toBe('100.000000 USDT');
      expect(formatCommerceMoney(total)).toContain(currency === 'JPY' ? '¥' : '');
      expect(formatCommerceMoney(total)).not.toContain('USDT');
    },
  );
});
