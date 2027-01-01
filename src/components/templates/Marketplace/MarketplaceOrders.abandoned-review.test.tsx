import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAYMENT_RAIL_BADGE } from '@/libs/commerce/paykit-rail';
import type { MarketplaceOrder, MarketplacePayment } from '@/services/marketplace/marketplace';
import {
  createOrderFixture,
  createPaymentFixture,
  createUsdtOrderFixture,
  ORDER_FIXTURE_BUYER,
  ORDER_FIXTURE_SELLER,
} from '@/test/fixtures/commerce/orders';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { setHeavySuiteBudgets } from '@/test-utils/load-budget';
import { MarketplaceOrders } from './MarketplaceOrders';

// The Orders page with the real payment card: an abandoned USDT review has
// to read as received money owed back on every surface of the order, not as
// a payment that never came, and a review that ended with a refund as refunded.

setupFixedDateLocale();

setHeavySuiteBudgets();

const ordersState = vi.hoisted(() => ({
  currentUserPubky: 'b'.repeat(52),
  orders: [] as unknown[],
}));

vi.mock('@/hooks/useMarketplaceOrders/useMarketplaceOrders', () => ({
  useMarketplaceOrders: () => ({
    orders: ordersState.orders,
    isLoading: false,
    error: null,
    needsSession: false,
    adapterMode: 'transaction-service',
    refresh: vi.fn(),
    advancePayment: vi.fn(),
    actOnOrder: vi.fn(),
  }),
}));

vi.mock('@/hooks/useRequireAuth/useRequireAuth', () => ({
  useRequireAuth: () => ({ requireAuth: <T,>(action: () => T) => action() }),
}));

vi.mock('@/hooks/useMarketplaceOrderItemMedia/useMarketplaceOrderItemMedia', () => ({
  useMarketplaceOrderItemMedia: () => null,
}));

vi.mock('@/hooks/useUserDetails/useUserDetails', () => ({
  useUserDetails: () => ({ userDetails: null, isLoading: false }),
}));

vi.mock('@/hooks/useIndicativeBtcRate/useIndicativeBtcRate', () => ({
  useIndicativeBtcRate: () => null,
}));

vi.mock('@/hooks/useMarketplaceLocksPayment/useMarketplaceLocksPayment', () => ({
  useMarketplaceLocksPayment: () => ({
    enabled: false,
    correlation: null,
    isStarting: false,
    isUnlocking: false,
    delivery: null,
    error: null,
    start: vi.fn(),
    unlock: vi.fn(),
    resumePolling: vi.fn(),
    admission: null,
  }),
}));

vi.mock('@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment', () => ({
  useMarketplaceOrderPayment: () => ({
    availableMethods: null,
    paykitAssets: [],
    bitcoinOfferUnavailable: false,
    paykitOutage: false,
    configError: null,
    deliveryAddress: null,
    pendingAction: null,
    bind: vi.fn(),
    markPaid: vi.fn(),
    confirmReceived: vi.fn(),
  }),
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign(
    (selector: (state: { currentUserPubky: string }) => unknown) =>
      selector({ currentUserPubky: ordersState.currentUserPubky }),
    {
      getState: () => ({
        currentUserPubky: ordersState.currentUserPubky,
        selectCurrentUserPubky: () => ordersState.currentUserPubky,
      }),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
    },
  ),
}));

vi.mock('@/stores/commerce/commerce.store', () => ({
  useCommerceStore: (selector: (state: { receiptsPublicationStatus: string }) => unknown) =>
    selector({ receiptsPublicationStatus: 'idle' }),
}));

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceSessionConnectDialog', () => ({
  MarketplaceSessionConnectDialog: ({ triggerLabel }: { triggerLabel: string }) => <button>{triggerLabel}</button>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceMyReviews', () => ({
  MarketplaceMyReviews: () => <div data-testid="my-reviews" />,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/marketplace/orders',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

type ReviewReason = MarketplacePayment['reviewReason'];

/** A USDT order whose underpaid transfer was reviewed and then abandoned after seven days. */
function abandonedUsdtReview(overrides: Partial<ReturnType<typeof createOrderFixture>> = {}) {
  const base = createOrderFixture('cancelled');
  const order = createUsdtOrderFixture('cancelled', {
    id: '018f47d2-6a27-7c23-a49d-000000000901',
    paymentId: '018f47d2-6a27-7c23-a49d-000000000902',
    paymentMethod: 'paykit',
    receiptId: null,
    cancellationReason: 'closed after manual review',
    buyerPubky: ORDER_FIXTURE_BUYER,
    sellerPubky: ORDER_FIXTURE_SELLER,
    lines: [{ ...base.lines[0], title: 'Abandoned USDT boots' }],
    ...overrides,
  });
  const payment = createPaymentFixture('expired', {
    id: order.paymentId,
    orderId: order.id,
    adapter: 'paykit',
    reviewReason: 'amount_mismatch',
    resolutionOutcome: 'abandoned',
    resolutionBasis: 'seller_unresponsive',
  });
  return { order, payment, receipt: null };
}

async function openOrder(title = 'Abandoned USDT boots') {
  render(<MarketplaceOrders />);
  await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));
  await waitFor(() => expect(screen.getByText(title)).toBeInTheDocument());
}

describe('MarketplaceOrders with the real payment card: an abandoned USDT review', () => {
  it('tells the buyer the money arrived and asks for a refund address', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_BUYER;
    ordersState.orders = [abandonedUsdtReview()];
    await openOrder();

    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent(
      'Your payment arrived, but its review closed after seven days without the seller’s decision',
    );
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(/^Your USDT payment was received but not applied/);
    expect(
      within(screen.getByTestId('usdt-refund-buyer')).getByRole('button', { name: 'Confirm refund address' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/before a verified payment arrived/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for your USDT payment/)).not.toBeInTheDocument();
    expect(screen.queryByText('Checkout ended before payment.')).not.toBeInTheDocument();
  });

  it('tells the seller to return the money', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [abandonedUsdtReview()];
    await openOrder();

    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent(
      'Return it to the buyer and record the refund.',
    );
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(/^The buyer's USDT payment was received/);
    expect(screen.getByTestId('usdt-refund-seller')).toBeInTheDocument();
    expect(screen.queryByText(/before a verified payment arrived/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the buyer's USDT payment/)).not.toBeInTheDocument();
  });

  it('reads as refunded, with no refund still asked for, once the seller recorded it', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_BUYER;
    ordersState.orders = [
      abandonedUsdtReview({
        state: 'refunded_external',
        refundDestination: {
          address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045',
          network: 'arbitrum-one',
          asset: 'USDT',
          source: 'buyer_entered',
          confirmedAt: '2026-10-28T18:00:00.000Z',
        },
        externalRefund: {
          amountMinor: 13_600,
          transactionId: `0x${'ab'.repeat(32)}`,
          recordedAt: '2026-10-28T19:00:00.000Z',
        },
      }),
    ];
    await openOrder();

    expect(screen.getAllByText('Refunded').length).toBeGreaterThan(0);
    expect(screen.queryByText('Refund due')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payment-review-abandoned')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm refund address' })).not.toBeInTheDocument();
    expect(screen.queryByText(/before a verified payment arrived/)).not.toBeInTheDocument();
  });
});

/** A USDT order whose payment window ended before a transfer the seller has to review. */
function usdtReviewAfterTheWindow(reviewReason: ReviewReason) {
  const { order } = abandonedUsdtReview({ cancellationReason: 'payment window elapsed', nextActor: 'seller' });
  const payment = createPaymentFixture('manual_review', {
    id: order.paymentId,
    orderId: order.id,
    adapter: 'paykit',
    reviewReason,
    manualReviewEnteredAt: '2026-10-28T17:00:00.000Z',
  });
  return { order, payment, receipt: null };
}

const CONFIRMED_ADDRESS = {
  address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045',
  network: 'arbitrum-one',
  asset: 'USDT',
  source: 'buyer_entered',
  confirmedAt: '2026-10-28T18:00:00.000Z',
} as const;

describe('MarketplaceOrders with the real payment card: an open USDT review', () => {
  it.each([
    { refundDestination: CONFIRMED_ADDRESS, address: 'a confirmed' },
    { refundDestination: null, address: 'no' },
  ])('lets the seller refund it through the resolve form only ($address address)', async ({ refundDestination }) => {
    const view = usdtReviewAfterTheWindow('late_settlement');
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [{ ...view, order: { ...view.order, refundDestination } }];
    await openOrder();

    expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText('Outcome'), 'refunded');
    const refund = within(screen.getByTestId('seller-usdt-resolution')).getByTestId('usdt-resolution-refund');
    if (refundDestination) expect(refund).toHaveTextContent(CONFIRMED_ADDRESS.address);
    else expect(refund).toHaveTextContent('Ask the buyer to confirm a refund address first.');
  });
});

describe('MarketplaceOrders with the real payment card: a USDT review whose reason the Shop does not know', () => {
  it('waits for the seller, who can decide it', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [usdtReviewAfterTheWindow('unknown')];
    await openOrder();

    expect(screen.getByText('Needs action')).toBeInTheDocument();
    expect(screen.queryByText(/The item is available again/)).not.toBeInTheDocument();
    expect(screen.queryByText(/verified event/)).not.toBeInTheDocument();
    expect(screen.getByTestId('seller-usdt-resolution')).toHaveTextContent('This payment is held for manual review.');
    expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
  });

  it('tells the buyer that the seller decides, without claiming that the payment arrived', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_BUYER;
    ordersState.orders = [usdtReviewAfterTheWindow('unknown')];
    await openOrder();

    expect(screen.queryByText(/The item is available again/)).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      /^The seller is reviewing this payment\.$/,
    );
  });
});

describe('MarketplaceOrders with the real payment card: a closed review whose reason the Shop does not know', () => {
  it.each([
    ['buyer', ORDER_FIXTURE_BUYER],
    ['seller', ORDER_FIXTURE_SELLER],
  ])('does not tell the %s that the window ended without a payment', async (_role, currentUserPubky) => {
    const view = abandonedUsdtReview({ cancellationReason: 'payment window elapsed' });
    ordersState.currentUserPubky = currentUserPubky;
    ordersState.orders = [{ ...view, payment: { ...view.payment, reviewReason: 'unknown' } }];
    await openOrder();

    expect(screen.getByTestId('payment-review-abandoned')).toBeInTheDocument();
    expect(screen.queryByText(/The item is available again/)).not.toBeInTheDocument();
  });
});

const RECORDED_USDT_REFUND = {
  state: 'refunded_external',
  refundDestination: CONFIRMED_ADDRESS,
  externalRefund: {
    amountMinor: 13_600,
    transactionId: `0x${'ab'.repeat(32)}`,
    recordedAt: '2026-10-28T19:00:00.000Z',
  },
} as const;

describe('MarketplaceOrders with the real payment card: a payment that came after the window', () => {
  it.each(
    [
      { role: 'buyer', pubky: ORDER_FIXTURE_BUYER },
      { role: 'seller', pubky: ORDER_FIXTURE_SELLER },
    ].flatMap((viewer) =>
      (['late_settlement', 'amount_mismatch'] as const).flatMap((reviewReason) => [
        { ...viewer, reviewReason, badge: 'Refund due', overrides: {} },
        { ...viewer, reviewReason, badge: 'Refunded', overrides: RECORDED_USDT_REFUND },
      ]),
    ),
  )(
    'does not tell the $role that the window ended without it once the review closed ($reviewReason, $badge)',
    async ({ pubky, reviewReason, badge, overrides }) => {
      const view = abandonedUsdtReview({ cancellationReason: 'payment window elapsed', ...overrides });
      ordersState.currentUserPubky = pubky;
      ordersState.orders = [{ ...view, payment: { ...view.payment, reviewReason } }];
      await openOrder();

      expect(screen.getAllByText(badge)).not.toHaveLength(0);
      expect(screen.queryByText(/The item is available again/)).not.toBeInTheDocument();
    },
  );
});

describe('MarketplaceOrders with the real payment card: a review that ended because its transfer paid another order', () => {
  it.each([
    ['buyer', ORDER_FIXTURE_BUYER, 'Checkout ended before payment.'],
    ['seller', ORDER_FIXTURE_SELLER, null],
  ])('reads as any other unpaid order for the %s', (_role, currentUserPubky, copy) => {
    // The service takes the transfer and the review off the order again.
    const { order, payment } = abandonedUsdtReview({
      paymentAsset: null,
      paymentNetwork: undefined,
      paymentAmountMinor: undefined,
      paymentExponent: undefined,
    });
    const unpaid = { ...payment, reviewReason: null, resolutionOutcome: null, resolutionBasis: null };
    ordersState.currentUserPubky = currentUserPubky;
    ordersState.orders = [{ order, payment: unpaid, receipt: null }];
    render(<MarketplaceOrders />);

    if (copy) expect(screen.getByText(copy)).toBeInTheDocument();
    else expect(screen.queryByText('Abandoned USDT boots')).not.toBeInTheDocument();
    expect(screen.queryByText(/refund|needs action/i)).not.toBeInTheDocument();
  });
});

/** What the service stores once a review is resolved as Refunded: a `confirmed` payment on a refunded order. */
function refundedReview(rail: 'BTC' | 'USDT', orderOverrides: Partial<MarketplaceOrder>, reviewReason: ReviewReason) {
  const { order, payment } = abandonedUsdtReview({
    state: 'refunded_external',
    refundDestination: CONFIRMED_ADDRESS,
    externalRefund: {
      amountMinor: 13_700,
      transactionId: `0x${'ab'.repeat(32)}`,
      recordedAt: '2026-10-28T19:00:00.000Z',
    },
    ...(rail === 'BTC' && {
      paymentAsset: 'BTC',
      paymentNetwork: undefined,
      paymentAmountMinor: undefined,
      paymentExponent: undefined,
      refundDestination: null,
      paykitRequestState: 'confirmed',
      externalRefund: {
        amountMinor: 25_000,
        amountUnit: 'sat',
        transactionId: 'cd'.repeat(32),
        recordedAt: '2026-10-28T19:00:00.000Z',
      },
    }),
    ...orderOverrides,
  });
  return {
    order,
    payment: { ...payment, state: 'confirmed' as const, reviewReason, resolutionOutcome: 'refunded' as const },
    receipt: null,
  };
}

const CONFIRMATIONS = ['automatic', 'seller'] as const;
const REFUNDED_REVIEWS = [
  ...(['refund_required', 'late_settlement'] as const).flatMap((reason) =>
    (['final', 'pending'] as const).flatMap((paymentFinality) =>
      CONFIRMATIONS.map((paymentConfirmation) => ({
        rail: 'USDT' as const,
        reason,
        overrides: { paymentFinality, paymentConfirmation },
        name: `${paymentFinality}, ${paymentConfirmation}`,
      })),
    ),
  ),
  ...(['refund_required', 'late_settlement'] as const).flatMap((reason) =>
    CONFIRMATIONS.map((paymentConfirmation) => ({
      rail: 'BTC' as const,
      reason,
      overrides: { paymentConfirmation },
      name: paymentConfirmation,
    })),
  ),
];

/** Everything on a paid order that would make a seller ship it, or send the money back once more. */
function expectNothingLeftToDo() {
  const order = within(screen.getByRole('main'));
  expect(
    order.queryByText(/Payment (confirmed|received)|confirmed payment|Confirmed on-chain/),
  ).not.toBeInTheDocument();
  expect(order.queryByText(/You confirmed this payment|The seller confirmed/)).not.toBeInTheDocument();
  expect(order.queryByText(/can ship|Don't ship|ships once/)).not.toBeInTheDocument();
  expect(order.queryByText(/Return (it|the)|must return your funds|record the refund/i)).not.toBeInTheDocument();
  expect(order.queryByRole('button', { name: /refund/i })).not.toBeInTheDocument();
}

describe('MarketplaceOrders with the real payment card: a review resolved as Refunded', () => {
  it.each(REFUNDED_REVIEWS)(
    'shows the seller the $rail refund and nothing left to do ($reason, $name)',
    async ({ rail, reason, overrides }) => {
      ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
      ordersState.orders = [refundedReview(rail, overrides, reason)];
      await openOrder();

      expect(screen.getByTestId('order-refund-record')).toBeInTheDocument();
      const labels = screen.getByTestId('marketplace-order-status-labels');
      expectNothingLeftToDo();
      expect(labels.firstElementChild).toHaveTextContent(/^Refunded$/);
      expect(labels.firstElementChild?.querySelector('svg')).toBeNull();
      expect(within(labels).getByText(PAYMENT_RAIL_BADGE[rail === 'BTC' ? 'bitcoin' : 'usdt'])).toBeInTheDocument();
    },
  );

  it.each(['BTC', 'USDT'] as const)('tells the buyer that the %s payment was refunded', async (rail) => {
    ordersState.currentUserPubky = ORDER_FIXTURE_BUYER;
    ordersState.orders = [refundedReview(rail, { paymentFinality: 'final' }, 'refund_required')];
    await openOrder();

    expect(screen.getByTestId('order-refund-record')).toBeInTheDocument();
    expectNothingLeftToDo();
    expect(screen.getByTestId('marketplace-order-status-labels').firstElementChild).toHaveTextContent(/^Refunded$/);
  });
});

/** An order that was paid without a review and that the seller refunded later with "Record refund". */
function paidThenRefunded(rail: 'BTC' | 'USDT', orderOverrides: Partial<MarketplaceOrder>) {
  const { order, payment } = refundedReview(rail, { cancellationReason: null, ...orderOverrides }, null);
  return { order, payment: { ...payment, resolutionOutcome: null, resolutionBasis: null }, receipt: null };
}

const VIEWERS = [
  { role: 'seller', pubky: ORDER_FIXTURE_SELLER },
  { role: 'buyer', pubky: ORDER_FIXTURE_BUYER },
];

describe('MarketplaceOrders with the real payment card: a paid order that was refunded later', () => {
  it.each(
    VIEWERS.flatMap((viewer) =>
      (['final', 'pending', 'reverted'] as const).flatMap((paymentFinality) =>
        (['refunded_external', 'return_received'] as const).map((state) => ({ ...viewer, paymentFinality, state })),
      ),
    ),
  )(
    'tells the $role nothing about shipping or settlement of the USDT payment ($paymentFinality, $state)',
    async ({ pubky, paymentFinality, state }) => {
      ordersState.currentUserPubky = pubky;
      ordersState.orders = [paidThenRefunded('USDT', { paymentFinality, state })];
      await openOrder();

      const summary = within(screen.getByTestId('usdt-payment-summary'));
      expect(summary.getByTestId('usdt-paid-as')).toBeInTheDocument();
      expect(summary.queryByTestId('usdt-phase-copy')).not.toBeInTheDocument();
      expect(summary.queryByTestId('usdt-recheck-next-step')).not.toBeInTheDocument();
      expect(screen.getByRole('main')).not.toHaveTextContent(/can ship|Don't ship|ships once|Shipping unlocks/);
    },
  );

  it.each(
    VIEWERS.flatMap((viewer) => [
      { ...viewer, paymentFinality: 'final' as const, badge: 'Payment confirmed', isChecked: true },
      { ...viewer, paymentFinality: 'reverted' as const, badge: 'Refunded', isChecked: false },
    ]),
  )(
    'shows the $role the badge "$badge" on the refunded USDT order ($paymentFinality)',
    async ({ pubky, paymentFinality, badge, isChecked }) => {
      ordersState.currentUserPubky = pubky;
      ordersState.orders = [paidThenRefunded('USDT', { paymentFinality })];
      await openOrder();

      const status = screen.getByTestId('marketplace-order-status-labels').firstElementChild;
      expect(status).toHaveTextContent(new RegExp(`^${badge}$`));
      expect(status?.querySelector('svg') !== null).toBe(isChecked);
      expect(screen.queryByText('Payment being re-checked')).not.toBeInTheDocument();
    },
  );

  it.each(VIEWERS.flatMap((viewer) => CONFIRMATIONS.map((confirmation) => ({ ...viewer, confirmation }))))(
    'tells the $role nothing about shipping of the BTC payment ($confirmation)',
    async ({ pubky, confirmation }) => {
      ordersState.currentUserPubky = pubky;
      ordersState.orders = [paidThenRefunded('BTC', { paymentConfirmation: confirmation })];
      await openOrder();

      expect(screen.getByTestId('order-refund-record')).toBeInTheDocument();
      expect(screen.getByRole('main')).not.toHaveTextContent(/can ship|Don't ship|ships once|Shipping unlocks/);
      expect(screen.queryByRole('button', { name: /ship/i })).not.toBeInTheDocument();
    },
  );
});

describe('MarketplaceOrders with the real payment card: an abandoned review that needed a refund', () => {
  it.each(['BTC', 'USDT'] as const)('stops asking for the %s refund once the seller recorded it', async (rail) => {
    const { order, payment } = refundedReview(rail, {}, 'refund_required');
    const abandoned = { ...payment, state: 'expired' as const, resolutionOutcome: 'abandoned' as const };
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [
      { order: { ...order, state: 'cancelled', externalRefund: null }, payment: abandoned, receipt: null },
    ];
    const { unmount } = render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));
    expect(screen.getByText(/^Return the (observed bitcoin|received USDT) to the buyer/)).toBeInTheDocument();
    unmount();

    ordersState.orders = [{ order, payment: abandoned, receipt: null }];
    await openOrder();
    expect(screen.getByTestId('order-refund-record')).toBeInTheDocument();
    expectNothingLeftToDo();
  });
});

describe('MarketplaceOrders with the real payment card: a late PayPal payment that has to go back', () => {
  const paypalRefund = (amountMinor: number) => ({
    amountMinor,
    transactionId: '5GD88465XN6147422',
    recordedAt: '2026-10-28T19:00:00.000Z',
  });
  const latePaypalPayment = (overrides: Partial<MarketplaceOrder>) => {
    const base = createOrderFixture('cancelled');
    const order = createOrderFixture('cancelled', {
      paymentMethod: 'paypal',
      receiptId: null,
      cancellationReason: 'payment window elapsed',
      buyerPubky: ORDER_FIXTURE_BUYER,
      sellerPubky: ORDER_FIXTURE_SELLER,
      lines: [{ ...base.lines[0], title: 'Late PayPal boots' }],
      ...overrides,
    });
    const payment = createPaymentFixture('manual_review', {
      id: order.paymentId,
      orderId: order.id,
      adapter: 'paypal',
      reviewReason: 'refund_required',
    });
    return { order, payment, receipt: null };
  };
  const roles = [
    {
      role: 'buyer',
      currentUserPubky: ORDER_FIXTURE_BUYER,
      guidance:
        'Your payment arrived after another buyer took this item. This order cannot be completed. The seller must return your funds.',
    },
    {
      role: 'seller',
      currentUserPubky: ORDER_FIXTURE_SELLER,
      guidance:
        'Refund this PayPal payment from your PayPal account. This marketplace cannot refund PayPal. Then record the refund.',
    },
  ];

  it.each(
    roles.flatMap((role) => [
      { ...role, refund: 'no refund', externalRefund: null, label: 'Cancelled' },
      {
        ...role,
        refund: 'a partial refund',
        externalRefund: paypalRefund(2_500),
        label: 'Refunded $25.00 of $137.00',
      },
    ]),
  )('tells the $role that the money is still due after $refund', async (testCase) => {
    ordersState.currentUserPubky = testCase.currentUserPubky;
    ordersState.orders = [latePaypalPayment({ externalRefund: testCase.externalRefund })];
    await openOrder('Late PayPal boots');

    expect(screen.getByText(testCase.guidance)).toBeInTheDocument();
    expect(screen.getAllByText(testCase.label)).not.toHaveLength(0);
  });

  it.each(
    roles.flatMap((role) => [
      { ...role, refund: 'a full refund', amountMinor: 13_700, label: 'Refunded' },
      {
        ...role,
        refund: 'a partial refund the seller closed the order at',
        amountMinor: 2_500,
        label: 'Refunded $25.00 of $137.00',
      },
    ]),
  )('asks the $role for nothing more after $refund', async (testCase) => {
    ordersState.currentUserPubky = testCase.currentUserPubky;
    ordersState.orders = [
      latePaypalPayment({ state: 'refunded_external', externalRefund: paypalRefund(testCase.amountMinor) }),
    ];
    await openOrder('Late PayPal boots');

    expect(screen.queryByText(testCase.guidance)).not.toBeInTheDocument();
    expect(screen.getAllByText(testCase.label)).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
  });
});

describe('MarketplaceOrders with the real payment card: a reservation whose payment is in review', () => {
  it.each(['unknown', 'upstream_inconsistent', 'amount_mismatch'] as const)(
    'says that it is under review, not that a payment was seen (%s)',
    async (reviewReason) => {
      const view = usdtReviewAfterTheWindow(reviewReason);
      ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
      ordersState.orders = [
        {
          ...view,
          order: {
            ...view.order,
            state: 'pending_payment',
            cancellationReason: null,
            paymentAsset: null,
            paymentFinality: undefined,
            paykitRequestState: 'pending',
          },
        },
      ];
      render(<MarketplaceOrders />);
      const reservations = within(await screen.findByTestId('marketplace-reservations'));

      expect(reservations.queryByText('Payment seen')).not.toBeInTheDocument();
      expect(reservations.getAllByText('Under manual review')).not.toHaveLength(0);
      expect(reservations.getByLabelText('Outcome')).toBeInTheDocument();
    },
  );
});

describe('MarketplaceOrders with the real payment card: seller refund guards', () => {
  it('keeps a retained USDT refund address neutral once review resolves as Paid, then shows amount on return_received', async () => {
    const { order, payment } = abandonedUsdtReview({
      state: 'paid',
      receiptId: 'receipt-paid-after-review',
      cancellationReason: null,
      refundDestination: CONFIRMED_ADDRESS,
    });
    const paidPayment = {
      ...payment,
      state: 'confirmed' as const,
      resolutionOutcome: 'paid' as const,
    };
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [{ order, payment: paidPayment, receipt: null }];
    const { unmount } = render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));
    await waitFor(() => expect(screen.getByText('Abandoned USDT boots')).toBeInTheDocument());

    const paidPanel = screen.getByTestId('usdt-refund-seller');
    expect(paidPanel).toHaveTextContent(CONFIRMED_ADDRESS.address);
    expect(paidPanel).not.toHaveTextContent(/Send this refund|Record refund/);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
    unmount();

    for (const state of ['cancel_requested', 'return_requested', 'return_approved'] as const) {
      ordersState.orders = [{ order: { ...order, state }, payment: paidPayment, receipt: null }];
      const pending = render(<MarketplaceOrders />);
      await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));
      const pendingPanel = await screen.findByTestId('usdt-refund-seller');
      expect(pendingPanel).toHaveTextContent(CONFIRMED_ADDRESS.address);
      expect(pendingPanel).not.toHaveTextContent(/Send this refund|Record refund/);
      expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
      pending.unmount();
    }

    ordersState.orders = [{ order: { ...order, state: 'return_received' }, payment: paidPayment, receipt: null }];
    await openOrder();

    expect(screen.getByRole('button', { name: 'Record refund' })).toBeInTheDocument();
    expect(screen.getByTestId('usdt-refund-seller')).toHaveTextContent(
      'Send this refund from Bitkit, then record the Arbitrum transaction hash',
    );
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent('Refund amount: 137.000000 USDT');
  });

  it('withholds send instructions and suggested amount in Record refund for a disappeared abandoned USDT review', async () => {
    ordersState.currentUserPubky = ORDER_FIXTURE_SELLER;
    ordersState.orders = [
      abandonedUsdtReview({
        refundDestination: CONFIRMED_ADDRESS,
        paykitObservation: { disappeared: true },
      }),
    ];
    await openOrder();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Record refund' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Amount (USD)')).toHaveValue('');
    expect(within(dialog).getByTestId('refund-usdt-destination')).toHaveTextContent(CONFIRMED_ADDRESS.address);
    expect(within(dialog).getByTestId('refund-usdt-destination')).not.toHaveTextContent(
      /Send the refund from Bitkit|Amount to send:/,
    );
    expect(within(dialog).queryByTestId('refund-usdt-fee-hint')).not.toBeInTheDocument();
  });
});
