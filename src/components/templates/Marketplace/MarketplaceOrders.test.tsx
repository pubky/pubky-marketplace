import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { CHAT_COPY } from '@/libs/chat/copy';
import { REFUND_ORDER_NOTICES } from '@/libs/commerce/refund-copy';
import { MarketplacePaymentStatusCard } from '@/organisms/Marketplace/MarketplacePaymentStatusCard';
import { useMarketplaceDisplayStore } from '@/stores/marketplace-display/marketplace-display.store';
import {
  createOrderFixture,
  createPaymentFixture,
  createReceiptFixture,
  ORDER_FIXTURE_BUYER,
  ORDER_FIXTURE_SELLER,
} from '@/test/fixtures/commerce/orders';
import { REFUND_FIXTURE_ADDRESS, REFUND_FIXTURE_TX_HASH } from '@/test/fixtures/commerce/usdt-refund.wire';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { setHeavySuiteBudgets } from '@/test-utils/load-budget';
import { resetRegionState, setRegionModes, stubClientRegion } from '@/test-utils/region-modes';
import { MarketplaceOrders } from './MarketplaceOrders';

setupFixedDateLocale();

setHeavySuiteBudgets();

const CURRENT_USER = ORDER_FIXTURE_BUYER;
const OTHER_USER = 'o'.repeat(52);
const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());

const ordersState = vi.hoisted(() => ({
  currentUserPubky: 'b'.repeat(52),
  orders: [] as unknown[],
  parseErrors: [] as Array<{
    kind: 'parse_error';
    index: number;
    orderId: string | null;
    issues: Array<{ path: string; message: string }>;
  }>,
  adapterMode: 'sandbox' as string,
  needsSession: false,
  error: null as string | null,
}));

vi.mock('@/hooks/useMarketplaceOrders/useMarketplaceOrders', () => ({
  useMarketplaceOrders: () => ({
    orders: ordersState.orders,
    parseErrors: ordersState.parseErrors,
    isLoading: false,
    error: ordersState.error,
    needsSession: ordersState.needsSession,
    adapterMode: ordersState.adapterMode,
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
  useIndicativeBtcRate: (enabled: boolean) =>
    enabled ? { satUsd: 0.001, btcUsd: 100_000, lastUpdatedAt: new Date('2026-09-13T20:00:00Z') } : null,
}));

vi.mock('@/organisms/Marketplace/MarketplaceIndicativePrice', () => ({
  MarketplaceIndicativePrice: ({ money }: { money: { currency: string } }) =>
    money.currency === 'USD' ? <span>≈ ₿137,000</span> : null,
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

vi.mock('@/organisms/Marketplace/MarketplacePaymentStatusCard', () => ({
  MarketplacePaymentStatusCard: vi.fn(() => <div data-testid="payment-status" />),
}));

vi.mock('@/organisms/Marketplace/MarketplaceSessionConnectDialog', () => ({
  MarketplaceSessionConnectDialog: ({ triggerLabel }: { triggerLabel: string }) => <button>{triggerLabel}</button>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceMyReviews', () => ({
  MarketplaceMyReviews: () => <div data-testid="my-reviews" />,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: routerReplace, push: routerPush }),
  usePathname: () => '/marketplace/orders',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ordersState.parseErrors = [];
  useMarketplaceDisplayStore.setState({ showFxEstimate: false, measurementSystem: null });
});

function orderView(
  state: Parameters<typeof createOrderFixture>[0],
  title: string,
  role: 'buyer' | 'seller',
  overrides: Partial<ReturnType<typeof createOrderFixture>> = {},
  paymentState: Parameters<typeof createPaymentFixture>[0] = 'confirmed',
  paymentOverride: ReturnType<typeof createPaymentFixture> | null | undefined = undefined,
) {
  const id = `test-${title.toLowerCase().replaceAll(' ', '-')}`;
  const order = createOrderFixture(state, {
    id,
    paymentId: `${id}-payment`,
    buyerPubky: role === 'buyer' ? CURRENT_USER : OTHER_USER,
    sellerPubky: role === 'seller' ? CURRENT_USER : ORDER_FIXTURE_SELLER,
    lines: [
      {
        listingAggregateId: `listing:${ORDER_FIXTURE_SELLER}_${title.replaceAll(' ', '_')}`,
        listingRevision: 1,
        contentHash: 'a'.repeat(64),
        title,
        quantity: 1,
        unitPrice: { amountMinor: 10_000, currency: 'USD', exponent: 2 },
        subtotal: { amountMinor: 10_000, currency: 'USD', exponent: 2 },
      },
    ],
    ...overrides,
  });
  return {
    order,
    payment:
      paymentOverride === undefined
        ? createPaymentFixture(paymentState, { id: order.paymentId, orderId: order.id })
        : paymentOverride,
    receipt: null,
  };
}

describe('MarketplaceOrders tabs', () => {
  beforeEach(() => {
    routerPush.mockClear();
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.orders = [];
    ordersState.adapterMode = 'sandbox';
    ordersState.needsSession = false;
    ordersState.error = null;
    useMarketplaceDisplayStore.setState({ showFxEstimate: false, measurementSystem: null });
  });

  it('defaults to All when the user has seller orders without a next actor', async () => {
    ordersState.orders = [
      orderView('paid', 'Sold paid boots', 'seller', { nextActor: 'none' }),
      orderView('shipped', 'Bought shipped jacket', 'buyer', { nextActor: 'none' }),
    ];

    render(<MarketplaceOrders />);

    await waitFor(() => expect(screen.getByRole('tab', { name: /All 2/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByText(/Sold paid boots/)).toBeInTheDocument();
    expect(screen.getByText(/Bought shipped jacket/)).toBeInTheDocument();
  });

  it('defaults to All when seller orders have no service actor', async () => {
    ordersState.orders = [
      orderView('paid', 'Sold paid boots', 'seller', { nextActor: 'none' }),
      orderView('return_requested', 'Sold return requested gloves', 'seller', { nextActor: 'none' }),
      orderView('pending_payment', 'Bought pending jacket', 'buyer', { nextActor: 'none' }),
    ];

    render(<MarketplaceOrders />);

    await waitFor(() => expect(screen.getByRole('tab', { name: /All 2/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByText(/Sold return requested gloves/)).toBeInTheDocument();
    expect(screen.getByText(/Sold paid boots/)).toBeInTheDocument();
    expect(screen.getByText(/Bought pending jacket/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
  });

  it('does not infer an action tab for a seller pending payment without a service actor', () => {
    ordersState.orders = [
      orderView('pending_payment', 'Sold pending boots', 'seller', { nextActor: 'none' }, 'awaiting_entitlement'),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByRole('heading', { name: 'Reservations' })).toBeInTheDocument();
    expect(screen.getByText(/Sold pending boots/)).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('defaults to All when the user has no seller orders', () => {
    ordersState.orders = [
      orderView('pending_payment', 'Bought pending boots', 'buyer', { nextActor: 'none' }),
      orderView('shipped', 'Bought shipped jacket', 'buyer', { nextActor: 'none' }),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByRole('tab', { name: /All 1/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Bought pending boots/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
    expect(screen.getByText(/Bought shipped jacket/)).toBeInTheDocument();
  });

  const renderTabFilterFixture = async () => {
    ordersState.orders = [
      orderView('paid', 'Sold paid boots', 'seller', { nextActor: 'none' }),
      orderView('paid', 'Bought paid coat', 'buyer', { nextActor: 'none' }),
      orderView('shipped', 'Sold shipped bag', 'seller', { nextActor: 'none' }),
      orderView('delivered', 'Bought delivered hat', 'buyer', { nextActor: 'none' }),
      orderView('completed', 'Bought completed scarf', 'buyer'),
      orderView('refunded_external', 'Sold refunded belt', 'seller'),
      orderView('cancelled', 'Bought cancelled mittens', 'buyer', { receiptId: null }),
      orderView('return_requested', 'Sold return requested gloves', 'seller'),
    ];

    render(<MarketplaceOrders />);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Needs my action 1/i })).toHaveAttribute('aria-selected', 'true'),
    );
    return userEvent.setup();
  };

  it('keeps every tab count visible and opens on Needs my action', async () => {
    await renderTabFilterFixture();

    expect(screen.getByRole('tab', { name: /Needs my action 1/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /In transit 2/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Completed 2/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Cancelled 0/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /All 7/i })).toBeInTheDocument();
    expect(screen.getByText(/Sold return requested gloves/)).toBeInTheDocument();
    expect(screen.getByText(/Bought cancelled mittens/)).toBeInTheDocument();
    expect(screen.getByText('Checkout ended before payment.')).toBeInTheDocument();
  });

  it('filters the Needs my action tab by state and role', async () => {
    const user = await renderTabFilterFixture();

    await user.click(screen.getByRole('tab', { name: /Needs my action 1/i }));
    expect(screen.queryByText(/Sold paid boots/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sold return requested gloves/)).toBeInTheDocument();
  });

  it('filters the In transit tab by state and role', async () => {
    const user = await renderTabFilterFixture();

    await user.click(screen.getByRole('tab', { name: /In transit 2/i }));
    expect(screen.getByText(/Sold shipped bag/)).toBeInTheDocument();
    expect(screen.getByText(/Bought delivered hat/)).toBeInTheDocument();
    expect(screen.queryByText(/Sold paid boots/)).not.toBeInTheDocument();
  });

  it('filters the Completed tab by state and role', async () => {
    const user = await renderTabFilterFixture();

    await user.click(screen.getByRole('tab', { name: /Completed 2/i }));
    expect(screen.getByText(/Bought completed scarf/)).toBeInTheDocument();
    expect(screen.getByText(/Sold refunded belt/)).toBeInTheDocument();
    expect(screen.getByText(/Bought cancelled mittens/)).toBeInTheDocument();
    expect(screen.queryByText(/Sold return requested gloves/)).not.toBeInTheDocument();
  });

  it('lists the abandoned checkout on the Cancelled tab', async () => {
    const user = await renderTabFilterFixture();

    await user.click(screen.getByRole('tab', { name: /Cancelled 0/i }));
    expect(screen.getByText(/Bought cancelled mittens/)).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-abandoned-checkouts')).toHaveTextContent('Bought cancelled mittens');
  });

  it('returns to every order on the All tab', async () => {
    const user = await renderTabFilterFixture();

    await user.click(screen.getByRole('tab', { name: /All 7/i }));
    expect(screen.getByText(/Sold return requested gloves/)).toBeInTheDocument();
    expect(screen.getByText(/Sold paid boots/)).toBeInTheDocument();
  });

  it('names a refund below the order total on the order card', () => {
    ordersState.orders = [
      orderView('refunded_external', 'Sold partial belt', 'seller', {
        total: { amountMinor: 250, currency: 'USD', exponent: 2 },
        externalRefund: {
          amountMinor: 189,
          transactionId: 'PAYPAL-REFUND-189',
          recordedAt: '2026-08-19T18:00:00.000Z',
        },
      }),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByText('Refunded $1.89 of $2.50')).toBeInTheDocument();
    expect(screen.getByTestId('order-refund-record')).toHaveTextContent(
      'Refunded $1.89 of $2.50. Reference: PAYPAL-REFUND-189',
    );
  });

  it('names a PayPal full refund, a reversal, and held refund notices in plain words', () => {
    const refund = {
      amountMinor: 250,
      transactionId: '9RF12345AB678901C',
      recordedAt: '2026-09-24T18:00:00.000Z',
    };
    ordersState.orders = [
      orderView('refunded_external', 'Sold refunded lamp', 'seller', {
        total: { amountMinor: 250, currency: 'USD', exponent: 2 },
        externalRefund: refund,
      }),
      orderView('refunded_external', 'Sold reversed lamp', 'seller', {
        total: { amountMinor: 250, currency: 'USD', exponent: 2 },
        externalRefund: refund,
        paymentReversedAt: '2026-09-24T18:00:00.000Z',
        gatewayRefundUnmatched: true,
        gatewayRefundReviewAt: '2026-09-24T18:05:00.000Z',
      }),
    ];

    render(<MarketplaceOrders />);

    const refunded = screen.getByText(/Sold refunded lamp/).closest('[id^="order-"]') as HTMLElement;
    const reversed = screen.getByText(/Sold reversed lamp/).closest('[id^="order-"]') as HTMLElement;
    expect(within(refunded).getByText('Refunded')).toBeInTheDocument();
    expect(within(refunded).getByTestId('order-refund-record')).toHaveTextContent(
      'Refunded in full ($2.50). Reference: 9RF12345AB678901C',
    );
    expect(within(refunded).queryByTestId(/order-refund-notice-/)).not.toBeInTheDocument();
    expect(within(reversed).getByText('Payment reversed')).toBeInTheDocument();
    expect(within(reversed).getByTestId('order-refund-notice-reversed')).toHaveTextContent(
      REFUND_ORDER_NOTICES.reversed,
    );
    expect(within(reversed).getByTestId('order-refund-notice-refundOnHold')).toHaveTextContent(
      REFUND_ORDER_NOTICES.refundOnHold,
    );
    expect(within(reversed).getByTestId('order-refund-notice-refundNeedsCheck')).toHaveTextContent(
      REFUND_ORDER_NOTICES.refundNeedsCheck,
    );
    expect(screen.queryByText(/refunded external/i)).not.toBeInTheDocument();
  });

  it('records a Bitcoin refund with the payment-code equation', () => {
    ordersState.orders = [
      orderView('refunded_external', 'Sold bitcoin refund', 'seller', {
        paymentMethod: 'bitcoin',
        paykitTotalSats: 1_255,
        merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        bitcoinPayable: { amountMinor: 1_255, currency: 'SAT', exponent: 0 },
        subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
        total: { amountMinor: 1_255, currency: 'BTC', exponent: 8 },
        externalRefund: {
          amountMinor: 1_255,
          transactionId: 'txid-canary-refund',
          recordedAt: '2026-09-24T18:00:00.000Z',
        },
      }),
    ];
    render(<MarketplaceOrders />);
    expect(screen.getByTestId('order-refund-record')).toHaveTextContent(
      'Refunded in full (Items ₿1,000 · Shipping ₿0 · Payment code ₿255 = Total ₿1,255). Reference: txid-canary-refund',
    );
    // Hashes and addresses break anywhere, so the line can't make the page scroll sideways on a phone.
    expect(screen.getByTestId('order-refund-record')).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('explains a cancelled PayPal reversal on the reopened order', () => {
    ordersState.orders = [
      orderView('paid', 'Sold restored lamp', 'seller', {
        paymentReversalCancelledAt: '2026-09-24T19:00:00.000Z',
      }),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByTestId('order-refund-notice-reversalCancelled')).toHaveTextContent(
      REFUND_ORDER_NOTICES.reversalCancelled,
    );
  });

  it('names a partial-refund state even when the recorded amount matches the total', () => {
    ordersState.orders = [
      orderView('refunded_partial', 'Sold partial state belt', 'seller', {
        total: { amountMinor: 250, currency: 'USD', exponent: 2 },
        externalRefund: {
          amountMinor: 250,
          transactionId: 'PAYPAL-REFUND-250',
          recordedAt: '2026-08-19T18:00:00.000Z',
        },
      }),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getAllByText('Refunded $2.50 of $2.50').length).toBeGreaterThan(0);
    expect(screen.getByTestId('order-refund-record')).toHaveTextContent('Refunded $2.50 of $2.50');
  });

  it('shows seller unpaid holds as Reservations and buyer unpaid as Continue checkout', async () => {
    ordersState.orders = [
      orderView('pending_payment', 'Sold unpaid boots', 'seller', { nextActor: 'buyer' }, 'awaiting_entitlement'),
      orderView('pending_payment', 'Bought unpaid coat', 'buyer', { nextActor: 'buyer' }, 'awaiting_entitlement'),
      orderView('paid', 'Sold paid bag', 'seller', { nextActor: 'seller' }),
      orderView('pending_payment', 'Sold detected hat', 'seller', { nextActor: 'buyer' }, 'detected'),
      orderView('cancelled', 'Sold cancelled scarf', 'seller', { nextActor: 'none', receiptId: null }),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByRole('heading', { name: 'Reservations' })).toBeInTheDocument();
    expect(screen.getByText(/Sold unpaid boots/)).toBeInTheDocument();
    expect(screen.getByText(/Sold detected hat/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
    expect(screen.getByText(/Bought unpaid coat/)).toBeInTheDocument();
    expect(screen.queryByText(/Sold cancelled scarf/)).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /All 1/i })).toBeInTheDocument();
    expect(screen.getByText(/Sold paid bag/)).toBeInTheDocument();
  });

  it('lists a bound Bitcoin payment in sales, and keeps an unbound hold as a reservation', async () => {
    const user = userEvent.setup();
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Sold bitcoin awaiting',
        'seller',
        { paymentMethod: 'bitcoin', paykitRequestState: 'pending', nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
      orderView(
        'pending_payment',
        'Sold bitcoin confirm',
        'seller',
        { paymentMethod: 'bitcoin', paykitRequestState: 'awaiting_seller_confirmation', nextActor: 'seller' },
        'awaiting_entitlement',
      ),
      orderView(
        'pending_payment',
        'Sold bitcoin review',
        'seller',
        { paymentMethod: 'bitcoin', paykitRequestState: 'pending', nextActor: 'seller' },
        'manual_review',
      ),
      orderView(
        'pending_payment',
        'Sold unbound hold',
        'seller',
        { paymentMethod: null, nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
    ];

    render(<MarketplaceOrders />);

    const reservations = screen.getByTestId('marketplace-reservations');
    expect(within(reservations).getByText(/Sold unbound hold/)).toBeInTheDocument();
    expect(within(reservations).queryByText(/Sold bitcoin/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /All/i }));
    expect(screen.getByText(/Sold bitcoin awaiting/)).toBeInTheDocument();
    expect(screen.getByText(/Sold bitcoin confirm/)).toBeInTheDocument();
    expect(screen.getByText(/Sold bitcoin review/)).toBeInTheDocument();
    expect(screen.getAllByText('Sold').length).toBe(3);
    expect(screen.getAllByTestId('payment-status')).toHaveLength(3);
  });

  it('asks to approve the marketplace instead of saying there are no orders', () => {
    ordersState.needsSession = true;
    ordersState.error = 'A marketplace session is required.';

    render(<MarketplaceOrders />);

    expect(screen.getByRole('heading', { name: 'Approve the marketplace to see your orders' })).toBeInTheDocument();
    expect(screen.getByText('Your purchases and sales show here after one approval.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.queryByText('No orders yet')).not.toBeInTheDocument();
  });

  it('shows a USDT transfer that waits for the seller as received, with nothing left to pay', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-15T10:00:00.000Z'));
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought USDT boots',
        'buyer',
        {
          holdExpiresAt: '2026-09-15T10:05:00.000Z',
          paymentMethod: 'paykit',
          paymentAsset: 'USDT',
          paykitRequestState: 'awaiting_seller_confirmation',
          nextActor: 'seller',
        },
        'awaiting_entitlement',
      ),
    ];
    render(<MarketplaceOrders />);

    expect(screen.getByRole('link', { name: 'View payment' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue checkout' })).not.toBeInTheDocument();
    expect(
      screen.getByText('USDT payment received. The seller confirms it, then your order is paid.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment|Item reserved/)).not.toBeInTheDocument();
  });

  it('shows reserved checkout copy on Continue checkout, not a payment deadline on Orders', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-15T10:00:00.000Z'));
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought deadline boots',
        'buyer',
        {
          holdExpiresAt: '2026-09-15T10:05:00.000Z',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          nextActor: 'buyer',
        },
        'awaiting_entitlement',
      ),
    ];
    const { rerender } = render(<MarketplaceOrders />);
    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
    expect(screen.getByText(/Awaiting payment · Item reserved · 5:00/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bought deadline boots' })).toBeInTheDocument();
    const labels = screen.getByTestId('marketplace-checkout-status-labels');
    expect(labels).not.toHaveTextContent('Checkout in progress');
    expect(labels).toHaveTextContent('Awaiting payment');
    expect(labels).not.toHaveTextContent('Payment confirmed');
    expect(
      labels.compareDocumentPosition(screen.getByRole('link', { name: 'Bought deadline boots' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('Quantity 1')).toBeInTheDocument();
    expect(screen.queryByText(/Open Bitkit to pay/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Complete payment by/)).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    ordersState.orders = [
      orderView('pending_payment', 'Bought no deadline boots', 'buyer', { holdExpiresAt: null, nextActor: 'buyer' }),
    ];
    rerender(<MarketplaceOrders />);
    expect(screen.getByRole('heading', { name: 'Checkout in progress' })).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-continue-checkout')).toHaveTextContent('Checkout in progress');

    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought expired boots',
        'buyer',
        {
          holdExpiresAt: '2026-09-15T09:59:59.000Z',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          nextActor: 'buyer',
        },
        'awaiting_entitlement',
      ),
    ];
    rerender(<MarketplaceOrders />);
    expect(screen.getByText(/Awaiting payment · Item reserved · 0:00/)).toBeInTheDocument();
  });

  it('replaces the pay-by line with the seller confirm-by time after a Bitcoin payment is seen', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-28T11:00:00.000Z'));
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought seen boots',
        'buyer',
        {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'awaiting_seller_confirmation',
          paykitSellerConfirmationDeadline: '2026-09-29T10:56:41.980Z',
          holdExpiresAt: '2026-09-29T10:56:41.980Z',
          nextActor: 'buyer',
        },
        'awaiting_entitlement',
      ),
    ];
    render(<MarketplaceOrders />);
    expect(screen.getByText(`Seller confirms by Sep 29, 2026, 10:56 AM. 23:56:41 left`)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View payment' })).toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment · Item reserved/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
  });

  it('shows no countdown once the seller confirm-by time has passed', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-29T11:00:00.000Z'));
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought seen boots',
        'buyer',
        {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'awaiting_seller_confirmation',
          paykitSellerConfirmationDeadline: '2026-09-29T10:56:41.980Z',
          holdExpiresAt: '2026-09-29T10:56:41.980Z',
          nextActor: 'buyer',
        },
        'awaiting_entitlement',
      ),
    ];
    render(<MarketplaceOrders />);
    expect(screen.getByText(`Seller confirms by Sep 29, 2026, 10:56 AM.`)).toBeInTheDocument();
  });

  it('does not tell a buyer in unconfirmed manual review to pay again', () => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought review boots',
        'buyer',
        {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          holdExpiresAt: '2026-09-29T10:56:41.980Z',
          nextActor: 'buyer',
        },
        'manual_review',
      ),
    ];
    render(<MarketplaceOrders />);
    expect(screen.getByText('Payment received — the seller is reviewing it.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View payment' })).toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment · Item reserved/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/confirmed on-chain/)).not.toBeInTheDocument();
  });

  it.each([
    ['late_settlement', 'Payment received — the seller is reviewing it.'],
    ['amount_mismatch', 'The USDT amount does not match. The seller is reviewing it.'],
    ['refund_required', /^Your payment arrived after another buyer took this item\./],
    ['upstream_inconsistent', /^The payment provider reported an inconsistent payment status\./],
    ['unknown', 'The seller is reviewing this payment.'],
    [null, 'Payment received — the seller is reviewing it.'],
  ] as const)('does not list a USDT payment in review as unpaid (%s)', (reviewReason, copy) => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Bought USDT review boots',
        'buyer',
        {
          paymentMethod: 'paykit',
          paymentAsset: 'USDT',
          paykitRequestState: 'pending',
          holdExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        },
        'manual_review',
        createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason }),
      ),
    ];
    render(<MarketplaceOrders />);

    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View payment' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue checkout' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment/)).not.toBeInTheDocument();
  });

  it.each([
    ['PayPal', 'paypal', 'paypal'],
    ['Paykit without a known asset', 'paykit', 'paykit'],
  ] as const)('does not list a payment in review as unpaid (%s)', (name, paymentMethod, adapter) => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        `Bought ${name} review boots`,
        'buyer',
        { paymentMethod, holdExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString() },
        'manual_review',
        createPaymentFixture('manual_review', { adapter }),
      ),
    ];
    render(<MarketplaceOrders />);

    expect(screen.getByText('Payment received — the seller is reviewing it.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View payment' })).toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment/)).not.toBeInTheDocument();
  });

  it('prompts the seller to confirm a seen Bitcoin payment', () => {
    ordersState.adapterMode = 'transaction-service';
    const money = {
      paymentMethod: 'bitcoin' as const,
      paykitRequestState: 'awaiting_seller_confirmation' as const,
      paykitTotalSats: 1_303,
      merchandiseTotal: { amountMinor: 1_000, currency: 'BTC' as const, exponent: 8 as const },
      bitcoinPayable: { amountMinor: 1_303, currency: 'SAT' as const, exponent: 0 },
      subtotal: { amountMinor: 1_000, currency: 'BTC' as const, exponent: 8 as const },
      shipping: { amountMinor: 0, currency: 'BTC' as const, exponent: 8 as const },
      total: { amountMinor: 1_303, currency: 'BTC' as const, exponent: 8 as const },
      nextActor: 'buyer' as const,
    };
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Sold seen boots',
        'seller',
        money,
        'awaiting_entitlement',
        createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' }),
      ),
    ];
    render(<MarketplaceOrders />);
    expect(screen.queryByRole('heading', { name: 'Reservations' })).not.toBeInTheDocument();
    expect(screen.getByText(/Sold seen boots/)).toBeInTheDocument();
    expect(screen.getByText('Sold')).toBeInTheDocument();
    expect(screen.getByTestId('payment-status')).toBeInTheDocument();
    expect(screen.queryByText(/restocks/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
  });

  describe('a USDT payment held for manual review', () => {
    const usdtOrder = { paymentMethod: 'usdt' as const, paymentAsset: 'USDT' as const, nextActor: 'seller' as const };

    it('lists the seller a sale with the payment card to resolve, not a reservation', () => {
      ordersState.adapterMode = 'transaction-service';
      ordersState.orders = [
        orderView(
          'pending_payment',
          'Sold review boots',
          'seller',
          { ...usdtOrder, holdExpiresAt: '2026-09-29T10:56:41.980Z' },
          'manual_review',
          createPaymentFixture('manual_review', { adapter: 'paykit' }),
        ),
      ];
      render(<MarketplaceOrders />);

      expect(screen.queryByRole('heading', { name: 'Reservations' })).not.toBeInTheDocument();
      expect(screen.getByText(/Sold review boots/)).toBeInTheDocument();
      expect(screen.getByText('Sold')).toBeInTheDocument();
      expect(screen.getByTestId('payment-status')).toBeInTheDocument();
      expect(screen.queryByText(/restocks/)).not.toBeInTheDocument();
    });

    it('keeps an unpaid USDT order, and a method-less order in review, as reservations', () => {
      ordersState.orders = [
        orderView('pending_payment', 'Sold unpaid usdt bag', 'seller', usdtOrder, 'awaiting_entitlement'),
        orderView('pending_payment', 'Sold plain review bag', 'seller', { nextActor: 'buyer' }, 'manual_review'),
      ];
      render(<MarketplaceOrders />);

      expect(screen.getByRole('heading', { name: 'Reservations' })).toBeInTheDocument();
      expect(screen.getByText(/Sold unpaid usdt bag/)).toBeInTheDocument();
      expect(screen.getByText(/Sold plain review bag/)).toBeInTheDocument();
      expect(screen.queryByText('Sold')).not.toBeInTheDocument();
    });
  });

  it('keeps a cancelled paid order in buyer and seller history, never Abandoned', async () => {
    const user = userEvent.setup();
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.orders = [
      orderView('cancelled', 'Bought paid cancel coat', 'buyer', { nextActor: 'none' }),
      orderView('cancelled', 'Sold paid cancel scarf', 'seller', { nextActor: 'none' }),
    ];
    render(<MarketplaceOrders />);
    expect(screen.queryByText('Checkout ended before payment.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('marketplace-abandoned-checkouts')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Cancelled 2/i })).toBeInTheDocument();
    expect(screen.getByText(/Bought paid cancel coat/)).toBeInTheDocument();
    expect(screen.getByText(/Sold paid cancel scarf/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Cancelled 2/i }));
    expect(screen.getByText(/Bought paid cancel coat/)).toBeInTheDocument();
    expect(screen.getByText(/Sold paid cancel scarf/)).toBeInTheDocument();
  });

  it('does not label an elapsed unpaid order as Needs action', () => {
    ordersState.orders = [
      orderView(
        'cancelled',
        'Bought elapsed boots',
        'buyer',
        { cancellationReason: 'payment window elapsed', nextActor: 'none', receiptId: null },
        'expired',
      ),
    ];
    render(<MarketplaceOrders />);
    expect(screen.getByText('Checkout ended before payment.')).toBeInTheDocument();
    expect(screen.queryByText('Needs action')).not.toBeInTheDocument();
  });

  it('puts buyer pending payment under Continue checkout, not Needs my action', async () => {
    ordersState.orders = [
      orderView('pending_payment', 'Bought unpaid coat', 'buyer', { nextActor: 'buyer' }, 'awaiting_entitlement'),
    ];

    render(<MarketplaceOrders />);

    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
    expect(screen.getByText(/Bought unpaid coat/)).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('excludes buyer, confirmed, manual-review, null-payment, and same-party orders', async () => {
    const user = userEvent.setup();
    ordersState.orders = [
      orderView('pending_payment', 'Bought unpaid coat', 'buyer', { nextActor: 'buyer' }, 'awaiting_entitlement'),
      orderView('paid', 'Sold paid bag', 'seller', { nextActor: 'seller' }),
      orderView('pending_payment', 'Sold confirmed bag', 'seller', { nextActor: 'buyer' }, 'confirmed'),
      orderView('pending_payment', 'Sold manual review bag', 'seller', { nextActor: 'buyer' }, 'manual_review'),
      orderView(
        'pending_payment',
        'Sold null payment bag',
        'seller',
        { nextActor: 'buyer' },
        'awaiting_entitlement',
        null,
      ),
      orderView(
        'pending_payment',
        'Same-party bag',
        'seller',
        { buyerPubky: CURRENT_USER, nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /Waiting on buyer 0/i }));

    expect(screen.getAllByRole('link', { name: 'Continue checkout' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Reservations' })).toBeInTheDocument();
    expect(screen.queryByText(/Sold paid bag/)).not.toBeInTheDocument();
  });

  it('keeps the active tab semantically addressable for horizontal visibility management', () => {
    ordersState.orders = [orderView('return_requested', 'Sold return requested gloves', 'seller')];

    render(<MarketplaceOrders />);

    const activeTab = screen.getByRole('tab', { name: /Needs my action 1/i });
    expect(activeTab).toHaveAttribute('aria-selected', 'true');
    expect(activeTab).toHaveAttribute('role', 'tab');
  });

  it.each([
    { prefersReducedMotion: false, behavior: 'smooth' },
    { prefersReducedMotion: true, behavior: 'auto' },
  ])('scrolls a clipped active tab within the tab list ($behavior)', ({ prefersReducedMotion, behavior }) => {
    ordersState.orders = [
      orderView('pending_payment', 'Sold unpaid boots', 'seller', { nextActor: 'buyer' }, 'detected'),
      orderView('return_requested', 'Sold return requested gloves', 'seller'),
    ];
    const tabListScrollTo = vi.fn();
    const pageScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: prefersReducedMotion,
      }),
    );

    render(<MarketplaceOrders />);

    fireEvent.click(screen.getByRole('tab', { name: /All 1/i }));

    const tabList = screen.getByRole('tablist');
    const actionTab = screen.getByRole('tab', { name: /Needs my action 1/i });
    Object.defineProperties(tabList, {
      clientWidth: { configurable: true, value: 100 },
      scrollLeft: { configurable: true, value: 20, writable: true },
      scrollTo: { configurable: true, value: tabListScrollTo },
    });
    Object.defineProperties(actionTab, {
      offsetLeft: { configurable: true, value: 160 },
      offsetWidth: { configurable: true, value: 80 },
    });

    fireEvent.click(actionTab);

    expect(tabListScrollTo).toHaveBeenCalledWith({ left: 150, behavior });
    expect(tabListScrollTo).toHaveBeenCalledTimes(1);
    expect(pageScrollTo).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it('does not scroll a visible active tab or any page container', () => {
    ordersState.orders = [
      orderView('pending_payment', 'Sold unpaid boots', 'seller', { nextActor: 'buyer' }, 'detected'),
      orderView('return_requested', 'Sold return requested gloves', 'seller'),
    ];
    const tabListScrollTo = vi.fn();
    const pageScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
      }),
    );

    render(<MarketplaceOrders />);

    const tabList = screen.getByRole('tablist');
    const activeTab = screen.getByRole('tab', { name: /Needs my action 1/i });
    Object.defineProperties(tabList, {
      clientWidth: { configurable: true, value: 240 },
      scrollLeft: { configurable: true, value: 20, writable: true },
      scrollTo: { configurable: true, value: tabListScrollTo },
    });
    Object.defineProperties(activeTab, {
      offsetLeft: { configurable: true, value: 80 },
      offsetWidth: { configurable: true, value: 80 },
    });

    fireEvent.click(activeTab);

    expect(tabListScrollTo).not.toHaveBeenCalled();
    expect(pageScrollTo).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it('labels order direction from the signed-in user perspective', async () => {
    const user = userEvent.setup();
    ordersState.orders = [
      orderView('paid', 'Bought paid coat', 'buyer'),
      orderView('paid', 'Sold paid boots', 'seller'),
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /All 2/i }));

    const boughtCard = screen.getByText(/Bought paid coat/).closest('[data-slot="card"]');
    const soldCard = screen.getByText(/Sold paid boots/).closest('[data-slot="card"]');
    expect(within(boughtCard as HTMLElement).getByText('Bought')).toBeInTheDocument();
    expect(within(soldCard as HTMLElement).getByText('Sold')).toBeInTheDocument();
    expect(within(boughtCard as HTMLElement).getByTestId('order-reference-label')).toHaveTextContent('Order test-bou');
    expect(within(soldCard as HTMLElement).getByTestId('order-reference-label')).toHaveTextContent('Order test-sol');
  });

  it('places payment and action labels first, above the order products', () => {
    ordersState.orders = [
      orderView('ready_for_pickup', 'Pickup table', 'buyer', { fulfillment: 'pickup', nextActor: 'buyer' }),
    ];

    render(<MarketplaceOrders />);

    const labels = screen.getByTestId('marketplace-order-status-labels');
    expect(
      Array.from(labels.children)
        .slice(0, 2)
        .map((label) => label.textContent),
    ).toEqual(['Payment confirmed', 'Needs action']);
    expect(
      labels.compareDocumentPosition(screen.getByRole('link', { name: 'Pickup table' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows when each order was placed, and the day a held item restocks', async () => {
    const user = userEvent.setup();
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T09:00:00.000Z'));
    ordersState.orders = [
      orderView('paid', 'Bought dated coat', 'buyer', { createdAt: '2026-09-30T18:45:00.000Z' }),
      orderView(
        'pending_payment',
        'Sold held boots',
        'seller',
        { createdAt: '2026-10-01T08:10:00.000Z', holdExpiresAt: '2026-10-02T08:10:00.000Z', nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
      orderView(
        'pending_payment',
        'Bought checkout scarf',
        'buyer',
        { createdAt: '2026-10-01T08:55:00.000Z', holdExpiresAt: '2026-10-01T09:10:00.000Z', nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /^All/i }));

    const placedAt = (title: RegExp) => {
      const card = screen.getAllByText(title)[0].closest('[data-slot="card"]') as HTMLElement;
      return within(card).getByTestId('order-placed-at');
    };
    expect(placedAt(/Bought dated coat/)).toHaveTextContent(`Placed Sep 30, 2026, 6:45 PM`);
    expect(placedAt(/Bought dated coat/)).toHaveAttribute('dateTime', '2026-09-30T18:45:00.000Z');
    expect(placedAt(/Sold held boots/)).toHaveTextContent(`Placed Oct 1, 2026, 8:10 AM`);
    expect(placedAt(/Bought checkout scarf/)).toHaveTextContent(`Placed Oct 1, 2026, 8:55 AM`);
    expect(within(screen.getByTestId('marketplace-reservations')).getByText(/restocks/)).toHaveTextContent(
      `Held for a buyer · restocks Oct 2, 2026, 8:10 AM`,
    );
  });

  it('opens PayPal for the seller when the order stores a txn id', async () => {
    ordersState.orders = [
      orderView('paid', 'Bought paypal coat', 'buyer', {
        paymentMethod: 'paypal',
        fiatTransactionRef: '5TY05013RG002845M',
      }),
      orderView('paid', 'Sold paypal boots', 'seller', {
        paymentMethod: 'paypal',
        fiatTransactionRef: '5TY05013RG002845M',
      }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 2/i }));

    const boughtCard = screen.getByText(/Bought paypal coat/).closest('[data-slot="card"]') as HTMLElement;
    const soldCard = screen.getByText(/Sold paypal boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(boughtCard).queryByTestId('open-in-paypal')).toBeNull();
    const link = within(soldCard).getByTestId('open-in-paypal');
    expect(link).toHaveTextContent('Open in PayPal');
    expect(link).toHaveAttribute('href', 'https://www.paypal.com/myaccount/activities/details/5TY05013RG002845M');
  });

  it('shows next-actor hints from the signed-in user perspective', async () => {
    const user = userEvent.setup();
    ordersState.orders = [
      orderView('paid', 'Sold paid boots', 'seller'),
      orderView('paid', 'Bought paid coat', 'buyer'),
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /All 2/i }));

    const soldCard = screen.getByText(/Sold paid boots/).closest('[data-slot="card"]');
    const boughtCard = screen.getByText(/Bought paid coat/).closest('[data-slot="card"]');
    expect(within(soldCard as HTMLElement).getByText('Needs action')).toBeInTheDocument();
    expect(within(boughtCard as HTMLElement).getByText('Waiting on seller')).toBeInTheDocument();
  });

  it('omits the action hint when the service reports no pending actor', async () => {
    ordersState.orders = [orderView('completed', 'Completed order', 'buyer', { nextActor: 'none' })];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(screen.queryByText('No action pending')).not.toBeInTheDocument();
  });

  it('renders each service actor variant without inventing an actor', async () => {
    ordersState.orders = [
      orderView('paid', 'Seller config needed', 'buyer', { nextActor: 'seller' }),
      orderView('paid', 'Seller confirmation needed', 'seller', { nextActor: 'seller' }),
      orderView('delivered', 'Auto completion pending', 'buyer', { nextActor: 'none' }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 3/i }));

    expect(screen.getByText('Waiting on seller', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
    expect(screen.getAllByText('Needs action')).toHaveLength(1);
    expect(screen.queryByText('No action pending')).not.toBeInTheDocument();
  });

  it('names the waiting tab for the side a seller waits on', async () => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Sold unpaid lamp',
        'seller',
        { paymentMethod: 'bitcoin', paykitRequestState: 'pending', nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
    ];

    render(<MarketplaceOrders />);

    expect(await screen.findByRole('tab', { name: /Waiting on buyer 1/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Waiting on seller/i })).not.toBeInTheDocument();
  });

  it('names the waiting tab for both sides when the account buys and sells', async () => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        'Sold unpaid lamp',
        'seller',
        { paymentMethod: 'bitcoin', paykitRequestState: 'pending', nextActor: 'buyer' },
        'awaiting_entitlement',
      ),
      orderView('paid', 'Bought paid boots', 'buyer', { nextActor: 'seller' }),
    ];

    render(<MarketplaceOrders />);

    expect(await screen.findByRole('tab', { name: /Waiting on others 2/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Waiting on seller/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Waiting on buyer/i })).not.toBeInTheDocument();
  });

  it('names an empty waiting tab for the side a seller-only account waits on', async () => {
    ordersState.orders = [orderView('paid', 'Sold paid lamp', 'seller', { nextActor: 'seller' })];

    render(<MarketplaceOrders />);

    expect(await screen.findByRole('tab', { name: /Waiting on buyer 0/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Waiting on seller/i })).not.toBeInTheDocument();
  });

  it('uses next_actor to place buyer and seller work in Needs my action', async () => {
    ordersState.orders = [
      orderView('pending_payment', 'Bought pending boots', 'buyer'),
      orderView('paid', 'Sold paid boots', 'seller'),
      orderView('completed', 'Bought completed scarf', 'buyer'),
    ];

    render(<MarketplaceOrders />);

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Needs my action 1/i })).toHaveAttribute('aria-selected', 'true'),
    );
    expect(screen.getByRole('link', { name: 'Continue checkout' })).toBeInTheDocument();
    expect(screen.getByText(/Bought pending boots/)).toBeInTheDocument();
    expect(screen.getByText(/Sold paid boots/)).toBeInTheDocument();
    expect(screen.queryByText(/Bought completed scarf/)).not.toBeInTheDocument();
  });

  it('shows assumed-delivery copy and buyer message affordance only when delivery was assumed', async () => {
    const user = userEvent.setup();
    ordersState.orders = [
      orderView('delivered', 'Bought assumed boots', 'buyer', { deliveryAssumed: true }),
      orderView('delivered', 'Bought confirmed coat', 'buyer', { deliveryAssumed: false }),
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /All 2/i }));

    const assumedCard = screen.getByText(/Bought assumed boots/).closest('[data-slot="card"]');
    const confirmedCard = screen.getByText(/Bought confirmed coat/).closest('[data-slot="card"]');
    expect(within(assumedCard as HTMLElement).getByText(CHAT_COPY.assumedDelivery)).toBeInTheDocument();
    expect(within(assumedCard as HTMLElement).getByRole('button', { name: CHAT_COPY.orderCta })).toBeInTheDocument();
    expect(
      within(assumedCard as HTMLElement).getByText(
        /Completes automatically 14 days after delivery unless a return is requested/,
      ),
    ).toBeInTheDocument();
    expect(within(confirmedCard as HTMLElement).queryByText(CHAT_COPY.assumedDelivery)).not.toBeInTheDocument();
    expect(within(confirmedCard as HTMLElement).getByRole('button', { name: CHAT_COPY.orderCta })).toBeInTheDocument();
  });

  it.each([
    { role: 'buyer' as const, mode: 'sandbox', peer: ORDER_FIXTURE_SELLER },
    { role: 'buyer' as const, mode: 'transaction-service', peer: ORDER_FIXTURE_SELLER },
    { role: 'seller' as const, mode: 'sandbox', peer: OTHER_USER },
    { role: 'seller' as const, mode: 'transaction-service', peer: OTHER_USER },
  ])('opens the other party’s chat with order context for a $role in $mode', async ({ role, mode, peer }) => {
    const user = userEvent.setup();
    ordersState.adapterMode = mode;
    ordersState.orders = [orderView('paid', 'Paid boots', role, { nextActor: 'none' })];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /All 1/i }));

    const card = screen.getByText('Paid boots').closest('[data-slot="card"]');
    expect((card as HTMLElement).querySelector('[data-surface="marketplace-order-message-cta"]')).toBeTruthy();
    await user.click(within(card as HTMLElement).getByRole('button', { name: CHAT_COPY.orderCta }));
    expect(routerPush).toHaveBeenCalledWith(`/messages/${peer}?listing=Paid_boots&order=test-paid-boots`);
  });

  it('keeps icon-only order card buttons accessible when they render', () => {
    ordersState.orders = [orderView('paid', 'Sold paid boots', 'seller')];

    const { container } = render(<MarketplaceOrders />);
    const iconOnlyButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent?.trim() === '' && button.querySelector('svg') !== null,
    );

    expect(iconOnlyButtons.length).toBeGreaterThan(0);
    for (const button of iconOnlyButtons) {
      expect(button).toHaveAttribute('aria-label', expect.stringMatching(/\S/));
    }
  });

  // Quote values are the live capture of 2026-09-14 (`orders.wire.ts`); the
  // lock expired at 2026-09-13T20:15:09.050Z, so the clock is pinned on each
  // side of that instant instead of trusting the wall clock.
  const lockedQuoteOrder = (state: 'paid' | 'pending_payment' = 'paid') =>
    orderView(state, 'Locked quote boots', 'seller', {
      paymentMethod: 'bitcoin',
      bitcoinQuote: {
        quotedSats: 2_588,
        currency: 'USD',
        exponent: 2,
        rate: '77287',
        source: 'blocktank',
        fetchedAt: '2026-09-13T19:14:48.286Z',
        expiresAt: '2026-09-13T20:15:09.050Z',
        spreadBps: 0,
      },
    });

  it('shows the locked Bitcoin quote while the lock is current', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-13T20:00:00.000Z'));
    ordersState.orders = [lockedQuoteOrder()];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(screen.getByText(/Locked Bitcoin amount: ₿2,588/)).toBeInTheDocument();
    expect(screen.queryByText(/Bitcoin quote expired/)).not.toBeInTheDocument();
    expect(screen.queryByText(/≈ ₿/)).not.toBeInTheDocument();
  });

  it('marks the locked Bitcoin quote expired once the lock has lapsed on an unpaid order', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-13T20:15:09.051Z'));
    ordersState.orders = [lockedQuoteOrder('pending_payment')];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(screen.getByText(/Locked Bitcoin amount: ₿2,588/)).toBeInTheDocument();
    expect(screen.getByText(/ · Bitcoin quote expired/)).toBeInTheDocument();
    expect(screen.queryByText(/≈ ₿/)).not.toBeInTheDocument();
  });

  it('keeps a paid order final once its quote window has passed (#364)', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-13T20:15:09.051Z'));
    ordersState.orders = [lockedQuoteOrder('paid')];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(screen.getByText(/Locked Bitcoin amount: ₿2,588/)).toBeInTheDocument();
    expect(screen.queryByText(/Bitcoin quote expired/)).not.toBeInTheDocument();
  });

  it('shows items, shipping, and the payment code on the order and its receipt', async () => {
    const user = userEvent.setup();
    const order = createOrderFixture('paid', {
      paymentMethod: 'bitcoin',
      paykitTotalSats: 1_255,
      merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      bitcoinPayable: { amountMinor: 1_255, currency: 'SAT', exponent: 0 },
      subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
      total: { amountMinor: 1_255, currency: 'BTC', exponent: 8 },
      lines: [
        {
          listingAggregateId: `listing:${ORDER_FIXTURE_SELLER}_canary`,
          listingRevision: 1,
          contentHash: 'a'.repeat(64),
          title: 'Canary boots',
          quantity: 1,
          unitPrice: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        },
      ],
    });
    ordersState.orders = [
      {
        order,
        payment: createPaymentFixture('confirmed', { id: order.paymentId, orderId: order.id, adapter: 'paykit' }),
        receipt: createReceiptFixture({ orderId: order.id, total: order.total }),
      },
    ];

    render(<MarketplaceOrders />);
    await user.click(screen.getByRole('tab', { name: /All 1/i }));

    const breakdowns = screen.getAllByRole('table', { name: 'Bitcoin payment breakdown' });
    expect(breakdowns).toHaveLength(2);
    for (const breakdown of breakdowns) {
      expect(within(breakdown).getByRole('row', { name: 'Items ₿1,000' })).toBeInTheDocument();
      expect(within(breakdown).getByRole('row', { name: 'Shipping ₿0' })).toBeInTheDocument();
      expect(within(breakdown).getByRole('row', { name: 'Payment code ₿255' })).toBeInTheDocument();
      expect(within(breakdown).getByRole('row', { name: 'Total ₿1,255' })).toBeInTheDocument();
    }
    expect(
      within(screen.getByTestId('order-receipt-details')).getByRole('table', { name: 'Bitcoin payment breakdown' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Locked Bitcoin amount/)).not.toBeInTheDocument();
  });

  it.each([null, undefined])('shows the indicative Bitcoin estimate when the quote is %s', async (bitcoinQuote) => {
    useMarketplaceDisplayStore.setState({ showFxEstimate: true, measurementSystem: null });
    ordersState.orders = [
      orderView('paid', 'Indicative quote boots', 'buyer', {
        paymentMethod: 'bitcoin',
        bitcoinQuote,
      }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(await screen.findAllByText('≈ ₿137,000')).toHaveLength(2);
    expect(screen.queryByText(/Locked Bitcoin amount/)).not.toBeInTheDocument();
  });
});

describe('MarketplaceOrders local pickup cards (Wave 7, §A3/§A6)', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.orders = [];
  });

  it('renders plain-language pickup labels and the Local pickup badge on the buyer card', () => {
    ordersState.orders = [
      orderView('ready_for_pickup', 'Bought pickup boots', 'buyer', { fulfillment: 'pickup', nextActor: 'buyer' }),
    ];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Bought pickup boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Local pickup')).toBeInTheDocument();
    expect(within(card).getByText('Ready for pickup')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Meeting point' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Confirm handover' })).toBeInTheDocument();
  });

  it('labels a delivered pickup order as picked up', () => {
    ordersState.orders = [
      orderView('delivered', 'Bought pickup boots', 'buyer', { fulfillment: 'pickup', nextActor: 'none' }),
    ];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Bought pickup boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Picked up')).toBeInTheDocument();
  });

  it('warns the buyer when the pickup terms changed after payment (§A3)', () => {
    ordersState.orders = [
      orderView('paid', 'Bought pickup boots', 'buyer', {
        fulfillment: 'pickup',
        nextActor: 'seller',
        pickupTermsChanged: true,
      }),
    ];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Bought pickup boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText(/The seller changed the pickup terms since you paid/)).toBeInTheDocument();
  });

  it('shows the seller Mark ready for pickup on a paid pickup order', () => {
    ordersState.orders = [orderView('paid', 'Sold pickup boots', 'seller', { fulfillment: 'pickup' })];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Sold pickup boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByRole('button', { name: 'Mark ready for pickup' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Mark shipped' })).not.toBeInTheDocument();
  });
});

describe('MarketplaceOrders digital cards (digital delivery design §3 "After payment", §6 D1, E4)', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.orders = [];
  });

  function digitalView(state: 'paid' | 'delivered', role: 'buyer' | 'seller') {
    const view = orderView(state, 'Field guide', role, { fulfillment: 'digital', nextActor: 'none' });
    view.order.lines = view.order.lines.map((line) => ({ ...line, fulfillment: 'digital', digitalKind: 'file' }));
    return view;
  }

  it('shows the buyer a delivered file order as ready to download, with the purchase panel', () => {
    ordersState.orders = [digitalView('delivered', 'buyer')];

    render(<MarketplaceOrders />);

    const card = screen.getAllByText(/Field guide/)[0].closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Delivered · ready to download')).toBeInTheDocument();
    expect(within(card).getByText('Digital delivery')).toBeInTheDocument();
    expect(within(card).getByRole('heading', { name: 'Your purchase' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(within(card).queryByText(/Completes automatically/)).not.toBeInTheDocument();
  });

  it('shows no shipment or tracking line on a digital order, even when stale shipment data is present (review P2)', () => {
    const view = digitalView('delivered', 'buyer');
    view.order.shipment = {
      carrier: 'USPS',
      trackingNumber: '9400111899223197428490',
      state: 'shipped',
      shippedAt: '2026-08-14T10:00:00.000Z',
      deliveredAt: null,
    };
    ordersState.orders = [view];

    render(<MarketplaceOrders />);

    const card = screen.getAllByText(/Field guide/)[0].closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).queryByText(/9400111899223197428490/)).not.toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: /Track package/ })).not.toBeInTheDocument();
  });

  it('shows no shipping amount on a digital order card, for the buyer or the seller', () => {
    ordersState.orders = [digitalView('delivered', 'buyer'), digitalView('paid', 'seller')];

    render(<MarketplaceOrders />);

    for (const card of screen.getAllByText(/Field guide/).map((node) => node.closest('[data-slot="card"]'))) {
      expect(within(card as HTMLElement).queryByText(/Shipping/)).not.toBeInTheDocument();
      expect(within(card as HTMLElement).queryByRole('button', { name: /Packing slip/i })).not.toBeInTheDocument();
      expect(within(card as HTMLElement).queryByRole('button', { name: 'Mark shipped' })).not.toBeInTheDocument();
    }
  });

  it('shows the seller no purchase panel', () => {
    ordersState.orders = [digitalView('delivered', 'seller')];

    render(<MarketplaceOrders />);

    const card = screen.getAllByText(/Field guide/)[0].closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).queryByRole('heading', { name: 'Your purchase' })).not.toBeInTheDocument();
  });

  it('marks a paid email order To deliver for its seller, with the delivery panel (§3 "Seller\u2019s orders")', () => {
    const view = orderView('paid', 'Sewing pattern', 'seller', { fulfillment: 'digital', nextActor: 'seller' });
    view.order.lines = view.order.lines.map((line) => ({ ...line, fulfillment: 'digital', digitalKind: 'email' }));
    ordersState.orders = [view];

    render(<MarketplaceOrders />);

    const card = screen.getAllByText(/Sewing pattern/)[0].closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('To deliver')).toBeInTheDocument();
    expect(within(card).getByRole('region', { name: 'Delivery' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Mark emailed' })).toBeInTheDocument();
  });

  it('keeps Needs action on a paid shipped order', () => {
    ordersState.orders = [orderView('paid', 'Shipped lamp', 'seller', { nextActor: 'seller' })];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Shipped lamp/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Needs action')).toBeInTheDocument();
    expect(within(card).queryByText('To deliver')).not.toBeInTheDocument();
  });

  it('names the auto-complete period and the return window on a delivered shipped order', () => {
    ordersState.orders = [
      orderView('delivered', 'Shipped boots', 'buyer', {
        nextActor: 'none',
        returnPolicy: { acceptsReturns: true, returnWindowDays: 30 },
        autoCompleteDays: 14,
      }),
    ];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Shipped boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(
      within(card).getByText(
        'Completes automatically 14 days after delivery unless a return is requested. A return can be requested within 30 days of delivery, even after the order completes.',
      ),
    ).toBeInTheDocument();
    expect(within(card).queryByText('Delivered · ready to download')).not.toBeInTheDocument();
  });

  it('says a delivered final-sale order completes after its auto-complete period, with no return clause', () => {
    ordersState.orders = [
      orderView('delivered', 'Final boots', 'buyer', {
        nextActor: 'none',
        returnPolicy: { acceptsReturns: false, returnWindowDays: null },
        autoCompleteDays: 7,
      }),
    ];

    render(<MarketplaceOrders />);

    const card = screen.getByText(/Final boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Completes automatically 7 days after delivery.')).toBeInTheDocument();
    expect(within(card).queryByText(/unless a return is requested/)).not.toBeInTheDocument();
  });

  it.each(['buyer', 'seller'] as const)(
    'shows a completed order as Completed to the %s, with no auto-complete note beside it',
    (role) => {
      ordersState.orders = [
        orderView('completed', 'Done boots', role, {
          nextActor: 'none',
          returnPolicy: { acceptsReturns: false, returnWindowDays: null },
          autoCompleteDays: 14,
        }),
      ];

      render(<MarketplaceOrders />);

      const card = screen.getByText(/Done boots/).closest('[data-slot="card"]') as HTMLElement;
      expect(within(card).getByText('Completed')).toBeInTheDocument();
      expect(within(card).queryByText(/Completes automatically/)).not.toBeInTheDocument();
    },
  );

  it('shows the auto-complete note only while the order is still delivered', () => {
    const returnPolicy = { acceptsReturns: false, returnWindowDays: null };
    ordersState.orders = [orderView('delivered', 'Waiting boots', 'buyer', { nextActor: 'none', returnPolicy })];

    const { rerender } = render(<MarketplaceOrders />);
    const delivered = screen.getByText(/Waiting boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(delivered).getByText('Delivered')).toBeInTheDocument();
    expect(within(delivered).getByText(/Completes automatically 14 days after delivery/)).toBeInTheDocument();

    ordersState.orders = [orderView('completed', 'Waiting boots', 'buyer', { nextActor: 'none', returnPolicy })];
    rerender(<MarketplaceOrders />);
    const completed = screen.getByText(/Waiting boots/).closest('[data-slot="card"]') as HTMLElement;
    expect(within(completed).getByText('Completed')).toBeInTheDocument();
    expect(within(completed).queryByText(/Completes automatically/)).not.toBeInTheDocument();
  });
});

describe('MarketplaceOrders seen checkpoint', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.orders = [orderView('paid', 'Sold paid boots', 'seller')];
  });

  it.each([false, true])(
    'waits for a complete list before marking orders seen (has readable rows: %s)',
    async (hasReadableRows) => {
      if (!hasReadableRows) ordersState.orders = [];
      ordersState.parseErrors = [{ kind: 'parse_error', index: 0, orderId: null, issues: [] }];
      const markSeen = vi.spyOn(CommerceController, 'markOrdersAttentionSeen').mockResolvedValue();
      const { rerender } = render(<MarketplaceOrders />);
      await Promise.resolve();
      expect(markSeen).not.toHaveBeenCalled();

      ordersState.parseErrors = [];
      rerender(<MarketplaceOrders />);
      await waitFor(() => expect(markSeen).toHaveBeenCalledOnce());
    },
  );

  it('saves the Orders checkpoint once per opening, not on every polled order list', async () => {
    const markSeen = vi.spyOn(CommerceController, 'markOrdersAttentionSeen').mockResolvedValue();
    const { rerender } = render(<MarketplaceOrders />);
    await waitFor(() => expect(markSeen).toHaveBeenCalledOnce());

    for (let poll = 0; poll < 3; poll += 1) {
      ordersState.orders = [orderView('paid', 'Sold paid boots', 'seller')];
      rerender(<MarketplaceOrders />);
    }
    await Promise.resolve();

    expect(markSeen).toHaveBeenCalledOnce();
  });

  it('keeps the checkpoint when order timelines are unavailable', async () => {
    ordersState.adapterMode = 'unavailable';
    const markSeen = vi.spyOn(CommerceController, 'markOrdersAttentionSeen').mockResolvedValue();
    render(<MarketplaceOrders />);
    await Promise.resolve();
    expect(markSeen).not.toHaveBeenCalled();
  });
});

describe('MarketplaceOrders Activity link to an order no section lists', () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.orders = [
      orderView('paid', 'Sold paid boots', 'seller'),
      orderView('cancelled', 'Unpaid sold lamp', 'seller', { receiptId: null }),
    ];
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.spyOn(CommerceController, 'markOrdersAttentionSeen').mockResolvedValue();
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it.each(['buyer', 'seller'] as const)(
    'shows a cancelled order with an unresolved provider payment to its %s',
    async (role) => {
      const payment = createPaymentFixture('manual_review', {
        adapter: 'paykit',
        reviewReason: 'upstream_inconsistent',
        confirmations: 0,
      });
      const row = orderView(
        'cancelled',
        'Unresolved payment',
        role,
        {
          receiptId: null,
          paymentMethod: 'paykit',
          paykitRequestState: 'confirmed',
          nextActor: 'seller',
          cancellationReason: 'payment window elapsed',
        },
        'manual_review',
        payment,
      );
      ordersState.orders = [row];
      window.history.replaceState(null, '', '/marketplace/orders?order=' + row.order.id);
      render(<MarketplaceOrders />);
      expect(await screen.findByTestId('payment-status')).toBeInTheDocument();
      expect(MarketplacePaymentStatusCard).toHaveBeenLastCalledWith(
        expect.objectContaining({ order: row.order, payment, isBuyer: role === 'buyer' }),
        undefined,
      );
      expect(screen.queryByText(/ended before payment|cancelled before payment/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument();
    },
  );

  it('shows the linked order with its state and short ID, and scrolls to it', async () => {
    window.history.replaceState(null, '', '/marketplace/orders?order=test-unpaid-sold-lamp');

    render(<MarketplaceOrders />);

    const section = await screen.findByTestId('marketplace-linked-order');
    expect(within(section).getByRole('heading', { name: 'From Activity' })).toBeInTheDocument();
    expect(within(section).getByText('Your sale')).toBeInTheDocument();
    expect(within(section).getByTestId('marketplace-linked-order-state')).toHaveTextContent('Cancelled before payment');
    expect(within(section).getByText('Unpaid sold lamp')).toBeInTheDocument();
    expect(within(section).getByText('Quantity 1')).toBeInTheDocument();
    expect(within(section).getByTestId('order-reference-label')).toHaveTextContent('Order test-unp');
    const card = section.querySelector('[id="order-test-unpaid-sold-lamp"]');
    expect(card).not.toBeNull();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts.some((element) => element === card)).toBe(true);
  });

  it('scrolls to the linked order once, not again on each orders poll', async () => {
    window.history.replaceState(null, '', '/marketplace/orders?order=test-unpaid-sold-lamp');

    const view = render(<MarketplaceOrders />);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

    // A poll hands back the same orders as new objects.
    ordersState.orders = ordersState.orders.map((order) => ({ ...(order as object) }));
    view.rerender(<MarketplaceOrders />);

    await screen.findByTestId('marketplace-linked-order');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('keeps the unpaid cancel out of the page without an Activity link', () => {
    render(<MarketplaceOrders />);

    expect(screen.queryByTestId('marketplace-linked-order')).toBeNull();
    expect(screen.queryByText(/Unpaid sold lamp/)).toBeNull();
  });

  it('does not duplicate an order another section already lists', async () => {
    window.history.replaceState(null, '', '/marketplace/orders?order=test-sold-paid-boots');

    render(<MarketplaceOrders />);

    await waitFor(() => expect(screen.getByText('Sold paid boots')).toBeInTheDocument());
    expect(screen.queryByTestId('marketplace-linked-order')).toBeNull();
    expect(screen.getAllByText('Sold paid boots')).toHaveLength(1);
  });

  it('shows nothing for a linked order the signed-in account is not part of', async () => {
    const foreign = orderView('cancelled', 'Foreign unpaid lamp', 'seller', {
      receiptId: null,
      buyerPubky: OTHER_USER,
      sellerPubky: ORDER_FIXTURE_SELLER,
    });
    ordersState.orders = [orderView('paid', 'Sold paid boots', 'seller'), foreign];
    window.history.replaceState(null, '', `/marketplace/orders?order=${foreign.order.id}`);

    render(<MarketplaceOrders />);

    await waitFor(() => expect(screen.getByText('Sold paid boots')).toBeInTheDocument());
    expect(screen.queryByTestId('marketplace-linked-order')).toBeNull();
    expect(screen.queryByText(/Foreign unpaid lamp/)).toBeNull();
    expect(document.getElementById(`order-${foreign.order.id}`)).toBeNull();
  });

  it('follows a new ?order= while the page is open', async () => {
    const view = render(<MarketplaceOrders />);
    expect(screen.queryByTestId('marketplace-linked-order')).toBeNull();

    window.history.replaceState(null, '', '/marketplace/orders?order=test-unpaid-sold-lamp');
    view.rerender(<MarketplaceOrders />);

    expect(await screen.findByTestId('marketplace-linked-order-state')).toHaveTextContent('Cancelled before payment');
  });
});

describe('MarketplaceOrders links shared before #292', () => {
  beforeEach(() => {
    routerReplace.mockClear();
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.orders = [
      orderView('pending_payment', 'Unpaid offer boots', 'buyer', { paymentMethod: 'paykit' }),
      orderView('cancelled', 'Unpaid activity lamp', 'seller', { receiptId: null }),
    ];
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(CommerceController, 'markOrdersAttentionSeen').mockResolvedValue();
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('moves an old Activity #order-<id> link to ?order= once', async () => {
    window.history.replaceState(null, '', '/marketplace/orders#order-test-unpaid-activity-lamp');

    render(<MarketplaceOrders />);

    await waitFor(() => expect(window.location.search).toBe('?order=test-unpaid-activity-lamp'));
    expect(window.location.pathname).toBe('/marketplace/orders');
    expect(window.location.hash).toBe('');
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('stays on an unpaid order opened from its own checkout card (#363)', async () => {
    window.history.replaceState(null, '', '/marketplace/orders?order=test-unpaid-offer-boots&view=order');

    render(<MarketplaceOrders />);

    expect((await screen.findAllByText('Unpaid offer boots')).length).toBeGreaterThan(0);
    expect(routerReplace).not.toHaveBeenCalled();
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(document.getElementById('order-test-unpaid-offer-boots')).not.toBeNull();
  });

  // Next appends the fragment of the document load to every later in-app visit to Orders,
  // so the old Offers link to an unpaid order must open its checkout once, not on every visit.
  it('opens the unpaid checkout behind an old Offers #<id> link once per document, not on later visits', async () => {
    window.history.replaceState(null, '', '/marketplace/orders#test-unpaid-offer-boots');

    const view = render(<MarketplaceOrders />);
    await waitFor(() => expect(window.location.search).toBe('?order=test-unpaid-offer-boots'));
    expect(window.location.hash).toBe('');
    view.rerender(<MarketplaceOrders />);
    await waitFor(() =>
      expect(routerReplace).toHaveBeenCalledWith('/marketplace/checkout?order=test-unpaid-offer-boots'),
    );
    view.unmount();
    routerReplace.mockClear();

    window.history.replaceState(null, '', '/marketplace/orders#test-unpaid-offer-boots');
    render(<MarketplaceOrders />);
    await screen.findByText('Unpaid offer boots');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(routerReplace).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    expect(screen.queryByTestId('marketplace-linked-order')).toBeNull();
  });
});

describe('MarketplaceOrders USDT orders', () => {
  const usdtFields = {
    paymentMethod: 'usdt' as const,
    paymentAsset: 'USDT' as const,
    paymentNetwork: 'arbitrum-one' as const,
    paymentAmountMinor: 137_000_000,
    paymentExponent: 6,
    paymentQuoteBasis: 'parity' as const,
  };

  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.orders = [];
    ordersState.adapterMode = 'transaction-service';
    ordersState.needsSession = false;
    ordersState.error = null;
    useMarketplaceDisplayStore.setState({ showFxEstimate: true, measurementSystem: null });
  });

  it.each(['usdt', 'paykit'] as const)(
    'never shows a Bitcoin estimate on a USD order paid in USDT through %s',
    async (paymentMethod) => {
      ordersState.orders = [
        orderView('paid', 'USDT boots', 'buyer', { ...usdtFields, paymentMethod, paymentFinality: 'final' }),
      ];

      render(<MarketplaceOrders />);
      await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

      expect(await screen.findByText('USDT boots')).toBeInTheDocument();
      expect(screen.queryByText(/≈ ₿/)).not.toBeInTheDocument();
    },
  );

  it('links the recorded refund hash and address to Arbiscan as lookups, and never calls them verified', async () => {
    ordersState.orders = [
      orderView('refunded_external', 'USDT refunded boots', 'buyer', {
        ...usdtFields,
        paymentFinality: 'final',
        refundDestination: {
          address: REFUND_FIXTURE_ADDRESS,
          network: 'arbitrum-one',
          asset: 'USDT',
          source: 'buyer_entered',
          confirmedAt: '2026-10-09T16:00:00.000Z',
        },
        externalRefund: {
          amountMinor: 13_700,
          transactionId: REFUND_FIXTURE_TX_HASH,
          recordedAt: '2026-10-09T18:00:00.000Z',
        },
      }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    const lookups = await screen.findByTestId('order-refund-lookups');
    expect(within(lookups).getByRole('link', { name: 'Look up transaction on Arbiscan' })).toHaveAttribute(
      'href',
      `https://arbiscan.io/tx/${REFUND_FIXTURE_TX_HASH}`,
    );
    expect(within(lookups).getByRole('link', { name: 'Look up address on Arbiscan' })).toHaveAttribute(
      'href',
      `https://arbiscan.io/address/${REFUND_FIXTURE_ADDRESS.toLowerCase()}`,
    );
    expect(screen.getByTestId('order-refund-record')).toHaveTextContent("The Shop hasn't checked it on Arbitrum.");
    expect(screen.getByTestId('order-refund-record')).not.toHaveTextContent(/verified/i);
  });

  it('links no refund lookup for a recorded reference that is not an Arbitrum hash, or for a non-USDT order', async () => {
    ordersState.orders = [
      orderView('refunded_external', 'USDT odd reference boots', 'buyer', {
        ...usdtFields,
        paymentFinality: 'final',
        externalRefund: { amountMinor: 13_700, transactionId: 'BANK-REF-77', recordedAt: '2026-10-09T18:00:00.000Z' },
      }),
      orderView('refunded_external', 'Bitcoin refunded boots', 'buyer', {
        externalRefund: {
          amountMinor: 10_000,
          transactionId: REFUND_FIXTURE_TX_HASH,
          recordedAt: '2026-10-09T18:00:00.000Z',
        },
      }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 2/i }));

    expect(await screen.findAllByTestId('order-refund-record')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: /Arbiscan/ })).not.toBeInTheDocument();
  });

  it('groups the digits of a large paid-as amount in the receipt', async () => {
    const view = orderView('paid', 'USDT big receipt boots', 'buyer', {
      ...usdtFields,
      total: { amountMinor: 125_000, currency: 'USD', exponent: 2 },
      paymentAmountMinor: 1_250_000_000,
      paymentFinality: 'final',
    });
    ordersState.orders = [{ ...view, receipt: createReceiptFixture() }];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(
      within(await screen.findByTestId('order-receipt-details')).getByTestId('order-receipt-usdt-paid-as'),
    ).toHaveTextContent('$1,250.00, paid as 1,250.000000 USDT');
  });

  it('writes the paid-as line in the receipt', async () => {
    const view = orderView('paid', 'USDT receipt boots', 'buyer', { ...usdtFields, paymentFinality: 'final' });
    ordersState.orders = [{ ...view, receipt: createReceiptFixture() }];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    expect(
      within(await screen.findByTestId('order-receipt-details')).getByTestId('order-receipt-usdt-paid-as'),
    ).toHaveTextContent('$137.00, paid as 137.000000 USDT');
    expect(screen.getByTestId('order-receipt-details')).not.toHaveTextContent(/Bitcoin|₿/);
  });

  it('holds Mark shipped back for the seller until Arbitrum finalizes, then opens it', async () => {
    ordersState.orders = [
      orderView('paid', 'USDT pending boots', 'seller', { ...usdtFields, paymentFinality: 'pending' }),
    ];
    const { unmount } = render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));
    expect(await screen.findByRole('button', { name: 'Mark shipped' })).toBeDisabled();
    expect(screen.getByTestId('usdt-payment-not-final')).toBeInTheDocument();
    unmount();

    ordersState.orders = [orderView('paid', 'USDT final boots', 'seller', { ...usdtFields, paymentFinality: 'final' })];
    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));
    expect(await screen.findByRole('button', { name: 'Mark shipped' })).toBeEnabled();
    expect(screen.queryByTestId('usdt-payment-not-final')).not.toBeInTheDocument();
  });

  it('tells a seller with an unpaid USDT reservation that the buyer has not paid yet', async () => {
    ordersState.orders = [
      orderView(
        'pending_payment',
        'USDT reserved boots',
        'seller',
        { ...usdtFields, holdExpiresAt: '2026-09-13T20:00:00.000Z' },
        'awaiting_entitlement',
      ),
    ];

    render(<MarketplaceOrders />);

    expect(await screen.findByTestId('marketplace-reservations')).toHaveTextContent(
      "Waiting for the buyer's USDT payment",
    );
  });

  it('keeps Bitcoin, PayPal and unbound orders free of any USDT surface', async () => {
    ordersState.orders = [
      orderView('paid', 'Bitcoin boots', 'buyer', { paymentMethod: 'bitcoin' }),
      orderView('paid', 'PayPal boots', 'buyer', { paymentMethod: 'paypal' }),
      orderView('paid', 'Locked boots', 'buyer', { paymentMethod: null }),
    ];

    const { container } = render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 3/i }));

    expect(await screen.findByText('Bitcoin boots')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/USDT|Arbitrum/);
  });
});

describe('MarketplaceOrders USDT refund address', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.needsSession = false;
    ordersState.error = null;
    useMarketplaceDisplayStore.setState({ showFxEstimate: false, measurementSystem: null });
    window.history.replaceState(null, '', '/marketplace/orders');
  });

  it.each([
    { role: 'buyer', hasDestination: false },
    { role: 'seller', hasDestination: false },
    { role: 'seller', hasDestination: true },
  ] as const)(
    'keeps an optional USDT refund destination available to the $role after an unverified review (confirmed address: $hasDestination)',
    ({ role, hasDestination }) => {
      const payment = createPaymentFixture('expired', {
        adapter: 'paykit',
        reviewReason: 'upstream_inconsistent',
        resolutionOutcome: 'abandoned',
        confirmations: 0,
      });
      const row = orderView(
        'cancelled',
        'Unverified USDT',
        role,
        {
          receiptId: null,
          paymentMethod: 'paykit',
          paymentAsset: 'USDT',
          paymentAmountMinor: 25000000,
          paymentFinality: 'reverted',
          refundDestination: hasDestination
            ? {
                address: REFUND_FIXTURE_ADDRESS,
                asset: 'USDT',
                network: 'arbitrum-one',
                source: 'buyer_entered',
                confirmedAt: '2026-10-09T16:00:00Z',
              }
            : null,
        },
        'expired',
        payment,
      );
      ordersState.orders = [row];
      render(<MarketplaceOrders />);
      const panel = screen.getByTestId('usdt-refund-' + role);
      expect(panel).toHaveTextContent(role === 'seller' ? /if you verify a transfer/i : /if you are ever refunded/i);
      expect(within(panel).queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
      if (role === 'buyer')
        expect(within(panel).getByRole('button', { name: 'Confirm refund address' })).toBeInTheDocument();
      else {
        expect(screen.queryByTestId('usdt-refund-address-hint')).not.toBeInTheDocument();
        const recordRefund = screen.getByRole('button', { name: 'Record refund' });
        if (hasDestination) expect(recordRefund).toBeEnabled();
        else expect(recordRefund).toBeDisabled();
      }
    },
  );

  it('shows the refund address only on a USDT order, to the buyer and the seller', async () => {
    ordersState.orders = [
      orderView('return_approved', 'Bought USDT boots', 'buyer', { paymentMethod: 'usdt', paymentAsset: 'USDT' }),
      orderView('return_approved', 'Sold USDT boots', 'seller', { paymentMethod: 'usdt', paymentAsset: 'USDT' }),
      orderView('return_approved', 'Bought Bitcoin boots', 'buyer', { paymentMethod: 'bitcoin' }),
      orderView('return_approved', 'Bought PayPal boots', 'buyer', { paymentMethod: 'paypal' }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));

    await waitFor(() => expect(screen.getByText('Bought USDT boots')).toBeInTheDocument());
    expect(screen.getAllByTestId('usdt-refund-buyer')).toHaveLength(1);
    expect(screen.getAllByTestId('usdt-refund-seller')).toHaveLength(1);
    expect(screen.getByText('Bought Bitcoin boots')).toBeInTheDocument();
    expect(screen.getByText('Bought PayPal boots')).toBeInTheDocument();
  });

  it('keeps the refund address open on a cancelled USDT order whose review ended abandoned', async () => {
    const usdt = { paymentMethod: 'paykit' as const, paymentAsset: 'USDT' as const, receiptId: null };
    const abandoned = (title: string) =>
      orderView('cancelled', title, 'buyer', usdt, 'expired', {
        ...createPaymentFixture('expired', { id: `test-${title.toLowerCase().replaceAll(' ', '-')}-payment` }),
        resolutionOutcome: 'abandoned',
        resolutionBasis: 'seller_unresponsive',
      });
    ordersState.orders = [
      abandoned('Abandoned USDT boots'),
      orderView('cancelled', 'Unpaid USDT boots', 'buyer', usdt, 'expired'),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));

    // The reviewed order is an Order with its refund address; the unpaid one
    // stays an abandoned checkout.
    await waitFor(() => expect(screen.getByText('Abandoned USDT boots')).toBeInTheDocument());
    expect(screen.getAllByTestId('usdt-refund-buyer')).toHaveLength(1);
    const abandonedCheckouts = screen.getByTestId('marketplace-abandoned-checkouts');
    expect(abandonedCheckouts).toHaveTextContent('Unpaid USDT boots');
    expect(abandonedCheckouts).not.toHaveTextContent('Abandoned USDT boots');
  });
});

describe('MarketplaceOrders shipment tracking', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.needsSession = false;
    ordersState.error = null;
    window.history.replaceState(null, '', '/marketplace/orders');
  });

  const shipment = (carrier: string, trackingNumber: string) => ({
    carrier,
    trackingNumber,
    state: 'shipped' as const,
    shippedAt: '2026-08-14T10:00:00.000Z',
    deliveredAt: null,
  });

  it('tells the buyer the order shipped with no tracking yet, and shows no link', async () => {
    ordersState.orders = [orderView('shipped', 'Olive oil', 'buyer', { shipment: shipment('Other', '') })];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));

    const card = (await screen.findByText(/Olive oil/)).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('Shipped, no tracking yet')).toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: /Track package/ })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /tracking/i })).not.toBeInTheDocument();
  });

  it('shows the buyer the carrier, number and link once the seller adds tracking', async () => {
    ordersState.orders = [
      orderView('shipped', 'Olive oil', 'buyer', { shipment: shipment('UPS', '1Z999AA10123456784') }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));

    const card = (await screen.findByText(/Olive oil/)).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText('UPS · 1Z999AA10123456784 · Shipped')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Track package/ })).toHaveAttribute(
      'href',
      'https://www.ups.com/track?tracknum=1Z999AA10123456784',
    );
    expect(within(card).queryByText('Shipped, no tracking yet')).not.toBeInTheDocument();
  });

  it('gives the seller Add tracking on a shipped order with no number, and Edit tracking once there is one', async () => {
    ordersState.orders = [
      orderView('shipped', 'Olive oil', 'seller', { shipment: shipment('Other', '') }),
      orderView('shipped', 'Olive jar', 'seller', { shipment: shipment('UPS', '1Z999AA10123456784') }),
    ];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: /^All/ }));

    const oil = (await screen.findByText(/Olive oil/)).closest('[data-slot="card"]') as HTMLElement;
    const jar = (await screen.findByText(/Olive jar/)).closest('[data-slot="card"]') as HTMLElement;
    expect(within(oil).getByRole('button', { name: 'Add tracking' })).toBeInTheDocument();
    expect(within(jar).getByRole('button', { name: 'Edit tracking' })).toBeInTheDocument();
  });
});

describe('MarketplaceOrders in a region where commerce is blocked', () => {
  beforeEach(() => {
    resetRegionState();
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'sandbox';
    ordersState.needsSession = false;
    ordersState.error = null;
    setRegionModes('EU=blocked,GB=blocked,US=blocked');
  });
  afterEach(() => resetRegionState());

  it('keeps fulfilling an existing sale: an existing order is never held for region', async () => {
    const fetchStub = stubClientRegion('GB');
    ordersState.orders = [orderView('paid', 'Sold paid boots', 'seller')];

    render(<MarketplaceOrders />);
    await userEvent.setup().click(screen.getByRole('tab', { name: /All 1/i }));

    const card = (await screen.findByText(/Sold paid boots/)).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByRole('button', { name: 'Mark shipped' })).toBeEnabled();
    expect(screen.queryByRole('status', { name: /region/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/aren't available in your region/)).not.toBeInTheDocument();
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe('MarketplaceOrders inline parse errors (#581)', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.adapterMode = 'transaction-service';
    ordersState.needsSession = false;
    ordersState.error = null;
    ordersState.orders = [];
    ordersState.parseErrors = [];
    window.history.replaceState(null, '', '/marketplace/orders');
  });

  it('renders valid orders alongside an inline parse error card for a malformed order', async () => {
    ordersState.orders = [orderView('pending_payment', 'Valid boots', 'buyer')];
    ordersState.parseErrors = [
      {
        kind: 'parse_error',
        index: 1,
        orderId: '470c02d8-9326-4d89-98f6-199df5a2ffcb',
        issues: [
          {
            path: 'orders[1].payment.reviewReason',
            message: 'invalid value "future_reason"',
          },
        ],
      },
    ];

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    window.history.replaceState(null, '', '/marketplace/orders?order=470c02d8-9326-4d89-98f6-199df5a2ffcb');
    render(<MarketplaceOrders />);

    expect(await screen.findByText('Valid boots')).toBeInTheDocument();
    const errorCard = screen.getByTestId('marketplace-order-parse-error');
    expect(scrollIntoView.mock.contexts).toContain(errorCard);
    expect(errorCard.closest('.sentry-block')).not.toBeNull();
    expect(errorCard.id).not.toContain('470c02d8-9326-4d89-98f6-199df5a2ffcb');
    expect(errorCard).toHaveAttribute('role', 'alert');
    expect(errorCard).toHaveTextContent('Order could not be displayed');
    expect(errorCard).toHaveTextContent('470c02d8-9326-4d89-98f6-199df5a2ffcb');
    expect(errorCard).toHaveTextContent('orders[1].payment.reviewReason: invalid value "future_reason"');
  });

  it('shows inline parse error cards instead of No orders yet when every order failed to parse', () => {
    ordersState.orders = [];
    ordersState.parseErrors = [
      {
        kind: 'parse_error',
        index: 0,
        orderId: null,
        issues: [{ path: 'orders[0]', message: 'Invalid input: expected object, received null' }],
      },
    ];

    render(<MarketplaceOrders />);

    expect(screen.queryByText('No orders yet')).not.toBeInTheDocument();
    const errorCard = screen.getByTestId('marketplace-order-parse-error');
    expect(errorCard).toHaveTextContent('Order entry #1');
    expect(errorCard).toHaveTextContent('orders[0]: Invalid input: expected object, received null');
  });
});

describe('MarketplaceOrders durable review editing', () => {
  beforeEach(() => {
    ordersState.currentUserPubky = CURRENT_USER;
    ordersState.parseErrors = [];
    ordersState.needsSession = false;
    ordersState.error = null;
    vi.spyOn(CommerceController, 'getOwnMarketplaceReview').mockResolvedValue(null);
    vi.spyOn(CommerceController, 'getOwnMarketplaceOrderReviews').mockResolvedValue([]);
    vi.spyOn(CommerceController, 'getAwaitingReleaseOwnMarketplaceReviews').mockResolvedValue([]);
  });

  function completedReviewedOrder() {
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    return orderView('completed', 'Reviewed camera', 'buyer', {
      reviews: [
        {
          id: '00000000-0000-4000-8000-000000004201',
          reviewerPubky: CURRENT_USER,
          subjectPubky: ORDER_FIXTURE_SELLER,
          listingAggregateId: `listing:${ORDER_FIXTURE_SELLER}_Reviewed_camera`,
          rating: 5,
          text: 'Great condition.',
          createdAt,
        },
      ],
    });
  }

  it.each(['transaction-service', 'locks-paykit'] as const)(
    'renders the 24-hour Edit review action in %s mode',
    async (mode) => {
      ordersState.adapterMode = mode;
      ordersState.orders = [completedReviewedOrder()];

      render(<MarketplaceOrders />);

      expect(await screen.findByRole('button', { name: 'Edit review' })).toBeInTheDocument();
    },
  );

  it('preserves per-item multi-listing reviews, sub-ratings, and Review more items in locks-paykit mode', async () => {
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    const firstListingId = `listing:${ORDER_FIXTURE_SELLER}_boots_01`;
    const secondListingId = `listing:${ORDER_FIXTURE_SELLER}_hat_02`;
    ordersState.adapterMode = 'locks-paykit';
    ordersState.orders = [
      orderView('delivered', 'Boots and hat', 'buyer', {
        lines: [
          {
            listingAggregateId: firstListingId,
            listingRevision: 1,
            contentHash: 'a'.repeat(64),
            title: 'Leather Boots',
            variantId: 'size-42',
            quantity: 1,
            unitPrice: { amountMinor: 5000, currency: 'USD', exponent: 2 },
            subtotal: { amountMinor: 5000, currency: 'USD', exponent: 2 },
          },
          {
            listingAggregateId: secondListingId,
            listingRevision: 1,
            contentHash: 'b'.repeat(64),
            title: 'Wool Hat',
            variantId: 'one-size',
            quantity: 1,
            unitPrice: { amountMinor: 2500, currency: 'USD', exponent: 2 },
            subtotal: { amountMinor: 2500, currency: 'USD', exponent: 2 },
          },
        ],
        reviews: [
          {
            id: '00000000-0000-4000-8000-000000004202',
            reviewerPubky: CURRENT_USER,
            subjectPubky: ORDER_FIXTURE_SELLER,
            listingAggregateId: firstListingId,
            rating: 5,
            shipping: 5,
            communication: 4,
            text: 'Great boots.',
            createdAt,
          },
        ],
      }),
    ];

    render(<MarketplaceOrders />);

    const reviewMoreButton = await screen.findByRole('button', { name: 'Review more items' });
    const editReviewButton = screen.getByRole('button', { name: 'Edit review' });
    expect(reviewMoreButton).toBeInTheDocument();
    expect(editReviewButton).toBeInTheDocument();

    // Opening Edit review preserves the per-item review text and shipping/communication sub-ratings.
    const user = userEvent.setup();
    await user.click(editReviewButton);
    const editDialog = await screen.findByRole('dialog');
    expect(within(editDialog).getByDisplayValue('Great boots.')).toBeInTheDocument();
    expect(
      within(within(editDialog).getByRole('radiogroup', { name: 'Shipping' })).getByRole('radio', { name: '5 stars' }),
    ).toBeChecked();
    expect(
      within(within(editDialog).getByRole('radiogroup', { name: 'Communication' })).getByRole('radio', {
        name: '4 stars',
      }),
    ).toBeChecked();
    await user.click(within(editDialog).getByRole('button', { name: 'Cancel' }));

    // Opening Review more items offers the remaining unreviewed listing on the order.
    await user.click(reviewMoreButton);
    const moreDialog = await screen.findByRole('dialog');
    expect(within(moreDialog).getByRole('radiogroup', { name: 'Rating for Wool Hat' })).toBeInTheDocument();
  });

  it('withholds Edit review in sandbox mode', () => {
    ordersState.adapterMode = 'sandbox';
    ordersState.orders = [completedReviewedOrder()];

    render(<MarketplaceOrders />);

    expect(screen.getByText('Reviewed camera')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit review' })).not.toBeInTheDocument();
  });
});
